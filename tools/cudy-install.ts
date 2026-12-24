#!/usr/bin/env bun
// SPDX-License-Identifier: GPL-2.0-only
const DOC = `cudy-install.ts - install the OpenWrt 25.12 / Linux 6.12 firmware on a
Cudy WR3600 (R77), WR3600H (R69) or WR3600E (R82) (BCM6764) from your
computer, over the network, without UART, TFTP recovery or the bootloader.

What it does, step by step:

  1. logs into the stock web interface (you give it the admin password);
  2. turns on root SSH on the stock firmware. The stock firmware has no SSH
     switch; the installer uses the documented OpenVPN profile injection of
     the stock web UI to install a fresh SSH key and start dropbear on port
     2222. Nothing is flashed at this point;
  3. finds the slot the stock firmware runs from (it changes with every stock
     update) and picks the OTHER slot;
  4. copies the bootfs and rootfs images to the router;
  5. writes them into that slot (UBI volumes bootfsN / rootfsN) with the stock
     ubiupdatevol and verifies the readback checksum;
  6. reboots into that slot once, as a trial: the factory slot stays
     committed, and every reset after that returns to it until you keep the
     new firmware from the banner in LuCI or with "cudy-trial-keep --yes".
     Left alone, the trial goes back by itself 15 minutes after boot.

The running (factory) slot, the bootloader (loader, u-boot) and the board data
(bdinfo) are never written. Rollback: --to-stock from the new firmware. A
watchdog reset is no rollback: the loader boots the committed slot again.

Requirements on your computer: Bun 1.1+, OpenSSH client (ssh, scp,
ssh-keygen). Linux and macOS work; on Windows the password prompt echoes.

Usage:
    bun cudy-install.ts --router 192.168.10.1 --password 'WebUiPassword' \\
        cudy-wr3600-sysupgrade-VERSION.tar

    bun cudy-install.ts --router 192.168.10.1 --password 'WebUiPassword' \\
        cudy-wr3600-bootfs-r82.itb cudy-wr3600-rootfs.sq
        (the two images as separate files; the bootfs must be the one for
        this board: r77 WR3600, r69 WR3600H, r82 WR3600E. From the tar the
        installer takes the bootfs of the board it finds)

    bun cudy-install.ts --router 192.168.10.1 --password ... --ssh-only
        (only turn on root SSH, then stop; e.g. to look around first)

    bun cudy-install.ts ... --dry-run bootfs.itb rootfs.sq
        (log in and enable root SSH if needed, run every preflight check and
        print the plan; nothing is copied, resized or written)

    bun cudy-install.ts ... --slot N
        (only accepted when N is the slot the stock firmware does NOT run from)

    bun cudy-install.ts ... --commit
        (no trial: make the new slot the boot slot (bcm_bootstate +N) before
        it ever booted. If it does not start, only UART or Cudy's recovery
        brings the router back)

    bun cudy-install.ts --to-stock [--root-password PW] [--force]
        (the router runs THIS firmware: make the factory slot the boot slot)`;

import { createHash, pbkdf2Sync, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";

const UA = "cudy-install/1.0";
export const SSH_PORT = 2222;
const LEB = 126976;
const BOOTFS_MAX = 27 * LEB;
const SLOT_VOLUMES: Record<number, [string, string]> = {
	1: ["/dev/ubi0_3", "/dev/ubi0_4"], // bootfs1, rootfs1
	2: ["/dev/ubi0_5", "/dev/ubi0_6"], // bootfs2, rootfs2
};
// The only UBI volumes this installer may ever write (ubiupdatevol / ubirsvol),
// per slot. loader, bdinfo (calibration + MACs), the uboot1/uboot2 volumes, the
// metadata volumes (except through bcm_bootstate) and the other slot are never
// written; writeGuard() enforces it right before every write.
const UBI_LAYOUT: Record<number, string> = {
	1: "metadata1", 2: "metadata2", 3: "bootfs1", 4: "rootfs1",
	5: "bootfs2", 6: "rootfs2", 7: "uboot1", 8: "uboot2",
};

export const SLOT_PROBE_SH = `
echo "CMDLINE $(cat /proc/cmdline)"
for v in 1 2 3 4 5 6 7 8; do echo "VOL $v $(cat /sys/class/ubi/ubi0_$v/name 2>/dev/null)"; done
for v in 1 2; do echo "META $v $(head -c 1280 /dev/ubi0_$v 2>/dev/null | tr '\\000' '\\n' | grep -m1 COMMITTED=)"; done
echo "BOOTED $(bcm_bootstate 2>/dev/null | sed -n 's/^ *Booted Partition: *//p')"
echo "RDMETA $(bcm_bootstate 2>&1 | grep -m1 -o 'committed [12] valid [0-9,]*')"
`;

export class Die extends Error {
	constructor(message: string, readonly code = 1) {
		super(message);
	}
}
const die = (msg: string, code = 1): never => {
	throw new Die(msg, code);
};

// ---------------------------------------------------------------------------
// process / network seams (replaced by fakes in the tests)
// ---------------------------------------------------------------------------
export type Proc = { code: number; stdout: string; stderr: string };
export type Deps = {
	exec: (argv: string[], timeoutSec: number) => Promise<Proc>;
	which: (prog: string) => boolean;
	portOpen: (host: string, port: number) => Promise<boolean>;
	fetch: typeof fetch;
	sleep: (sec: number) => Promise<void>;
	say: (msg: string) => void;
	home: string;
	readPassword: (prompt: string) => string;
};

// Lossy UTF-8, like Python's errors="replace": the router's shell can print
// bytes that are not UTF-8 (raw metadata, binary grep hits); a strict decode
// crashed the first real install before anything was written.
const lossy = new TextDecoder("utf-8", { fatal: false });
const text = (b: Uint8Array) => lossy.decode(b).replace(/\r\n?/g, "\n");

export const realDeps: Deps = {
	async exec(argv, timeoutSec) {
		const p = Bun.spawn(argv, {
			stdin: "ignore", stdout: "pipe", stderr: "pipe",
			timeout: timeoutSec * 1000, killSignal: "SIGKILL",
		});
		const [out, err, code] = await Promise.all([
			new Response(p.stdout).bytes(), new Response(p.stderr).bytes(), p.exited,
		]);
		if (p.signalCode === "SIGKILL") die(`${argv[0]} timed out after ${timeoutSec} s`);
		return { code, stdout: text(out), stderr: text(err) };
	},
	which: (prog) => Bun.which(prog) !== null,
	portOpen(host, port) {
		const { promise, resolve } = Promise.withResolvers<boolean>();
		const s = connect({ host, port, timeout: 3000 });
		const done = (ok: boolean) => {
			s.destroy();
			resolve(ok);
		};
		s.once("connect", () => done(true));
		s.once("timeout", () => done(false));
		s.once("error", () => done(false));
		return promise;
	},
	fetch,
	sleep: (sec) => Bun.sleep(sec * 1000),
	say: (msg) => console.log("==> " + msg),
	home: homedir(),
	readPassword(prompt) {
		process.stderr.write(prompt);
		if (process.platform === "win32") return globalThis.prompt("") ?? "";
		const p = Bun.spawnSync(["/bin/sh", "-c", 'stty -echo; IFS= read -r p; stty echo; printf %s "$p"'], {
			stdin: "inherit", stdout: "pipe", stderr: "inherit",
		});
		process.stderr.write("\n");
		return p.stdout.toString();
	},
};

const sha256 = (data: Uint8Array | string) => createHash("sha256").update(data).digest("hex");
const sha256File = async (path: string) => sha256(await Bun.file(path).bytes());
const fileSize = (path: string) => statSync(path).size;

// ---------------------------------------------------------------------------
// slot detection
// ---------------------------------------------------------------------------
/** Running and committed slot from three independent sources; refuses unless
 * they agree: the kernel command line (root=/dev/ubiblock0_4 or _6), the UBI
 * metadata (COMMITTED=N, both copies) and bcm_bootstate's "Booted Partition". */
export function parseSlots(out: string): { running: number; committed: number } {
	const vols = new Map<number, string>();
	for (const m of out.matchAll(/^VOL (\d) ?(.*)$/gm)) vols.set(Number(m[1]), m[2].trim());
	for (const [vid, name] of Object.entries(UBI_LAYOUT))
		if (vols.get(Number(vid)) !== name)
			die(`unexpected UBI layout: ubi0_${vid} is '${vols.get(Number(vid)) ?? "None"}', expected '${name}'. Nothing was written.`);
	const root = /root=\/dev\/ubiblock0_(\d)/.exec(out);
	const running = root ? ({ "4": 1, "6": 2 } as Record<string, number>)[root[1]] : undefined;
	if (running === undefined) die(`cannot tell the running slot from /proc/cmdline:\n${out}\nNothing was written.`);
	// committed slot: the raw metadata volumes and libbcm_flashutil's own
	// reading ("rd_metadata: committed N valid 1,2", printed by bcm_bootstate
	// on the WR3600E). At least one must be readable; all that are must agree.
	const meta = [...out.matchAll(/^META \d .*COMMITTED=([12])/gm)].map((m) => m[1]);
	const rd = /^RDMETA committed ([12]) valid ([0-9,]+)/m.exec(out);
	const seen = rd ? [...meta, rd[1]] : meta;
	if (!seen.length || new Set(seen).size !== 1 || (meta.length && meta.length !== 2))
		die(`cannot read the committed slot consistently (metadata [${meta.join(", ")}], bcm_bootstate ${rd ? rd[0] : "None"}). Nothing was written.`);
	const committed = Number(seen[0]);
	const booted = /^BOOTED (First|Second)/m.exec(out);
	if (booted && (booted[1] === "First" ? 1 : 2) !== running)
		die(`bcm_bootstate says the router booted the ${booted[1].toLowerCase()} partition, the kernel command line says slot ${running}. Nothing was written.`);
	if (committed !== running)
		die(`the router runs slot ${running} but slot ${committed} is committed (a trial boot is pending, or the metadata was changed by hand). Reboot into the committed slot first. Nothing was written.`);
	return { running: running!, committed };
}

/** Last check before anything is written to flash. */
export function writeGuard(target: number, running: number, vol: string) {
	if (target === running) die(`refusing to write slot ${target}: it is the slot the stock firmware runs from`);
	if (!SLOT_VOLUMES[target].includes(vol)) die(`refusing to write ${vol}: not a volume of slot ${target}`);
}

/** Board revision baked into a bootfs FIT (its device tree model). */
export async function imageBoard(path: string): Promise<string | null> {
	const s = new TextDecoder("latin1").decode(await Bun.file(path).bytes());
	return /Broadcom BCM96764\/(R\d+)/.exec(s)?.[1] ?? null;
}

export const BOARDS = ["R77", "R69", "R82"];
export const BOARD_PROBE_SH = "cat /proc/device-tree/model 2>/dev/null; echo; uname -r; " +
	"which ubiupdatevol bcm_bootstate; bcm_bootstate 2>&1 | grep -m1 committed; " +
	"for f in /proc/device-tree/*/sf2*/ports/port_sgmii1/status /proc/device-tree/sf2*/ports/port_sgmii1/status; do " +
	"[ -f \"$f\" ] && echo \"sgmii1 $(tr -d '\\000' < \"$f\")\"; done";

// the port's WR3600H tree keeps the R77 model and enables port_sgmii1
export function boardOf(out: string): string | null {
	const b = /BCM96764\/(R\d+)/.exec(out)?.[1] ?? null;
	return b === "R77" && /^sgmii1 okay$/m.test(out) ? "R69" : b;
}

const TAR_BOOTFS = ["bootfs-r77.itb", "bootfs-r69.itb", "bootfs-r82.itb", "bootfs-release.itb"];
const TAR_ROOTFS = "rootfs.sq";
const TAR_SUMS = "SHA256SUMS";
const TAR_HOLDS = `bootfs-<board>.itb or bootfs-release.itb, ${TAR_ROOTFS} and ${TAR_SUMS}`;

export function tarBootfsFor(board: string, names: string[]): string | null {
	const own = `bootfs-${board.toLowerCase()}.itb`;
	return names.includes(own) ? own : names.includes("bootfs-release.itb") ? "bootfs-release.itb" : null;
}

export function readSysupgradeTar(data: Uint8Array, what: string) {
	const latin1 = new TextDecoder("latin1");
	const members = new Map<string, Uint8Array>();
	if (data.length < 512) die(`${what} is not a tar archive`);
	for (let off = 0; off + 512 <= data.length;) {
		const h = data.subarray(off, off + 512);
		if (h.every((b) => b === 0)) break;
		const field = (at: number, len: number) => latin1.decode(h.subarray(at, at + len)).replace(/\0.*$/s, "");
		const magic = latin1.decode(h.subarray(257, 263));
		if (!magic.startsWith("ustar")) die(`${what} is not a tar archive`);
		const size = parseInt(field(124, 12).trim() || "0", 8);
		if (!Number.isFinite(size) || off + 512 + size > data.length) die(`${what} is truncated`);
		const prefix = magic === "ustar\0" ? field(345, 155) : "";
		const name = (prefix ? `${prefix}/${field(0, 100)}` : field(0, 100)).replace(/^\.\//, "");
		const type = field(156, 1);
		off += 512;
		if (type !== "x" && type !== "g") {
			if ((type !== "0" && type !== "") || ![...TAR_BOOTFS, TAR_ROOTFS, TAR_SUMS].includes(name))
				die(`unexpected '${name}' in ${what} (a sysupgrade tar holds ${TAR_HOLDS})`);
			members.set(name, data.subarray(off, off + size));
		}
		off += Math.ceil(size / 512) * 512;
	}
	const bootfs = new Map(TAR_BOOTFS.filter((n) => members.has(n)).map((n) => [n, members.get(n)!]));
	const rootfs = members.get(TAR_ROOTFS), sums = members.get(TAR_SUMS);
	if (!bootfs.size) die(`${what} has no bootfs`);
	if (!rootfs) die(`${what} has no ${TAR_ROOTFS}`);
	if (sums) {
		const listed = new Map([...latin1.decode(sums).matchAll(/^([0-9a-f]{64}) [ *]?(\S+)$/gm)].map((m) => [m[2], m[1]]));
		for (const [n, d] of [...bootfs, [TAR_ROOTFS, rootfs!] as const]) {
			if (!listed.has(n)) die(`${TAR_SUMS} in ${what} does not list ${n}`);
			if (listed.get(n) !== sha256(d)) die(`checksum mismatch inside ${what}: ${n}`);
		}
	}
	return { bootfs, rootfs: rootfs!, verified: !!sums };
}

// ---------------------------------------------------------------------------
// ssh helpers
// ---------------------------------------------------------------------------
export class Ssh {
	readonly base: string[];
	constructor(readonly deps: Deps, readonly host: string, readonly port: number, key: string) {
		this.base = ["-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=no",
			"-o", `UserKnownHostsFile=${process.platform === "win32" ? "NUL" : "/dev/null"}`,
			"-o", "ConnectTimeout=8", "-i", key];
	}
	async run(cmd: string, check = true, timeout = 600): Promise<Proc> {
		const r = await this.deps.exec(["ssh", ...this.base, "-p", String(this.port), `root@${this.host}`, cmd], timeout);
		if (check && r.code !== 0) die(`ssh command failed (${r.code}): ${cmd}\n${r.stderr.trim()}`);
		return r;
	}
	async scp(local: string, remote: string) {
		// -O: the router's dropbear only speaks the legacy scp protocol
		const r = await this.deps.exec(["scp", "-O", ...this.base, "-P", String(this.port), local, `root@${this.host}:${remote}`], 1800);
		if (r.code !== 0) die(`scp failed: ${r.stderr.trim()}`);
	}
}

export const GROW_SH = (vol: number, need: number, apply: boolean) => `
v=${vol}; need=${need}; apply=${apply ? 1 : 0}
d=/sys/class/ubi/ubi0_$v
[ -d "$d" ] || { echo "NODEV"; exit 1; }
leb=$(cat $d/usable_eb_size); ebs=$(cat $d/reserved_ebs)
cap=$((leb * ebs))
if [ "$cap" -ge "$need" ]; then echo "OK $cap"; exit 0; fi
want=$(( (need + leb - 1) / leb ))
add=$((want - ebs))
avail=$(cat /sys/class/ubi/ubi0/avail_eraseblocks 2>/dev/null || echo 0)
if [ "$avail" -lt "$add" ]; then
	echo "NOSPACE $cap $need $add $avail"; exit 1
fi
command -v ubirsvol >/dev/null || { echo "NORSVOL"; exit 1; }
[ "$apply" = 1 ] || { echo "WOULDGROW $cap $((want * leb))"; exit 0; }
ubirsvol /dev/ubi0 -n $v -S $want || { echo "RSVOLFAIL"; exit 1; }
cap2=$(( $(cat $d/usable_eb_size) * $(cat $d/reserved_ebs) ))
[ "$cap2" -ge "$need" ] || { echo "TOOSMALL $cap2"; exit 1; }
echo "GREW $cap $cap2"
`;

/** The first boot makes the settings volume, 34 LEB at least (80_mount_root);
 * without room for it the settings would live in RAM. */
export const SETTINGS_LEBS = 34;
export const ROOM_SH = (vols: (readonly [string, number])[]) => `
grep -qx cudy66_data /sys/class/ubi/ubi0_*/name 2>/dev/null && { echo "HAVE"; exit 0; }
left=$(cat /sys/class/ubi/ubi0/avail_eraseblocks)
for x in ${vols.map(([vol, need]) => `${vol.split("_").pop()}:${need}`).join(" ")}; do
	d=/sys/class/ubi/ubi0_\${x%:*}; leb=$(cat $d/usable_eb_size)
	add=$(( (\${x#*:} + leb - 1) / leb - $(cat $d/reserved_ebs) ))
	[ "$add" -le 0 ] || left=$((left - add))
done
echo "LEFT $left"
`;
async function settingsRoom(ssh: Ssh, vols: (readonly [string, number])[]) {
	const out = (await ssh.run(ROOM_SH(vols), false)).stdout.trim();
	if (out === "HAVE") return;
	const left = Number(/^LEFT (-?\d+)$/.exec(out)?.[1] ?? die(`cannot read the free flash space (${out}). Nothing was written.`));
	if (left < SETTINGS_LEBS)
		die(`only ${left} free eraseblocks would be left and the settings volume needs ${SETTINGS_LEBS}: settings would live in RAM. Nothing was written.`);
}

/** Grow the UBI volume behind /dev/ubi0_N so `need` bytes fit (or, with
 * apply=false, only check that it can be grown). */
async function growVolume(ssh: Ssh, vol: string, need: number, apply: boolean) {
	const vid = Number(vol.split("_").pop());
	const r = await ssh.run(GROW_SH(vid, need, apply), false);
	const out = (r.stdout + r.stderr).trim();
	const first = out ? out.split("\n")[0].split(/\s+/) : [""];
	const say = ssh.deps.say;
	switch (first[0]) {
		case "OK":
			return;
		case "GREW":
			return say(`${vol} grown from ${first[1]} to ${first[2]} bytes (the image needs ${need})`);
		case "WOULDGROW":
			return say(`${vol} holds ${first[1]} bytes; it would be grown to ${first[2]} (the image needs ${need})`);
		case "NORSVOL":
			die(`${vol} is too small for the image and this firmware has no ubirsvol to grow it. Nothing was written.`);
		case "NOSPACE":
			die(`${vol} holds ${first[1]} bytes, the image needs ${first[2]}, and UBI has only ${first[4]} free eraseblocks (${first[3]} more are required).\n` +
				"     Nothing was written. This router's flash layout leaves no room; please report it with the output of 'ubinfo -a'.");
	}
	die(`could not resize ${vol}: ${out}`);
}

// ---------------------------------------------------------------------------
// Stock 2.5.x login: challenge + RSA-OAEP
//
// The older firmware put "salt" and "token" straight into the login form and
// wanted sha256(sha256(pw+salt)+token). From 2.5.x the form carries neither:
// the page POSTs to /cgi-bin/luci/admin/login first and gets back
// {salt, nonce, kdfiter, key}, hashes the password with PBKDF2-HMAC-SHA256 (or
// plain sha256 when kdfiter is 0), folds the nonce in, and sends the result
// RSA-OAEP encrypted with the router's public key. Reading the firmware's own
// jsencrypt (the padding reserves 2*32 bytes and draws a 32-byte seed) pins the
// OAEP digest to SHA-256, MGF1-SHA-256, empty label.
// ---------------------------------------------------------------------------
const bigFrom = (b: Uint8Array) => (b.length ? BigInt("0x" + Buffer.from(b).toString("hex")) : 0n);

function derLen(buf: Uint8Array, i: number): [number, number] {
	const n = buf[i++];
	if (n < 0x80) return [n, i];
	const k = n & 0x7f;
	return [Number(bigFrom(buf.subarray(i, i + k))), i + k];
}
function derSeq(buf: Uint8Array, i: number): [number, number] {
	if (buf[i] !== 0x30) throw new Error("not a DER sequence");
	const [len, j] = derLen(buf, i + 1);
	return [j, j + len];
}
function derInt(buf: Uint8Array, i: number): [bigint, number] {
	if (buf[i] !== 0x02) throw new Error("not a DER integer");
	const [len, j] = derLen(buf, i + 1);
	return [bigFrom(buf.subarray(j, j + len)), j + len];
}

/** (n, e) from a PKCS#1 RSAPublicKey or a SubjectPublicKeyInfo, DER or PEM. */
export function parseRsaPubkey(blob: Uint8Array): [bigint, bigint] {
	const asText = new TextDecoder("latin1").decode(blob);
	if (asText.includes("-----BEGIN"))
		blob = Buffer.from(asText.split(/\r?\n/).filter((l) => !l.includes("-----")).map((l) => l.trim()).join(""), "base64");
	let [i] = derSeq(blob, 0);
	if (blob[i] !== 0x02) {
		// SubjectPublicKeyInfo: SEQUENCE { AlgorithmIdentifier, BIT STRING }
		i = derSeq(blob, i)[1];
		if (blob[i] !== 0x03) throw new Error("no BIT STRING in the public key");
		const [len, j] = derLen(blob, i + 1);
		blob = blob.subarray(j + 1, j + len); // skip the unused-bits byte
		[i] = derSeq(blob, 0);
	}
	const [n, k] = derInt(blob, i);
	return [n, derInt(blob, k)[0]];
}

function mgf1(seed: Uint8Array, length: number): Uint8Array {
	const out: Buffer[] = [];
	for (let c = 0; out.length * 32 < length; c++) {
		const ctr = Buffer.alloc(4);
		ctr.writeUInt32BE(c);
		out.push(createHash("sha256").update(seed).update(ctr).digest());
	}
	return Buffer.concat(out).subarray(0, length);
}

function modPow(b: bigint, e: bigint, m: bigint): bigint {
	let r = 1n;
	b %= m;
	for (; e > 0n; e >>= 1n, b = (b * b) % m) if (e & 1n) r = (r * b) % m;
	return r;
}

/** RSA-OAEP (SHA-256, MGF1-SHA-256, empty label) -> base64. */
export function rsaOaepEncrypt(message: string, n: bigint, e: bigint, seed = randomBytes(32)): string {
	const msg = Buffer.from(message);
	const k = Math.ceil(n.toString(2).length / 8), hlen = 32;
	if (msg.length > k - 2 * hlen - 2) throw new Error("message too long for this key");
	const db = Buffer.concat([createHash("sha256").digest(), Buffer.alloc(k - msg.length - 2 * hlen - 2), Buffer.from([1]), msg]);
	const dbMask = mgf1(seed, k - hlen - 1);
	const maskedDb = db.map((x, i) => x ^ dbMask[i]);
	const seedMask = mgf1(maskedDb, hlen);
	const maskedSeed = seed.map((x, i) => x ^ seedMask[i]);
	const c = modPow(bigFrom(Buffer.concat([Buffer.from([0]), maskedSeed, maskedDb])), e, n);
	return Buffer.from(c.toString(16).padStart(k * 2, "0"), "hex").toString("base64");
}

/** The hash the 2.5.x login page computes (sysauth.js). */
export function stockPasshash(password: string, salt: string, nonce?: string, kdfiter?: number | string): string {
	let h = kdfiter && Number(kdfiter) > 0
		? pbkdf2Sync(password, Buffer.from(salt, "hex"), Number(kdfiter), 32, "sha256").toString("hex")
		: sha256(password + salt);
	if (nonce) h = sha256(h + nonce);
	return h;
}

// ---------------------------------------------------------------------------
// stock web interface (LuCI-based, custom login hashing)
// ---------------------------------------------------------------------------
const FORM = { "Content-Type": "application/x-www-form-urlencoded" };
const form = (fields: Record<string, string>) => new URLSearchParams(fields).toString();

export class StockWeb {
	readonly cookies = new Map<string, string>();
	readonly base: string;
	constructor(readonly deps: Deps, base: string, readonly password: string) {
		this.base = base.replace(/\/+$/, "");
	}

	/** [status, body]; status 0 when the router did not answer (the "apply"
	 * requests can time out while it reconfigures). Redirects are followed by
	 * hand so that every Set-Cookie on the way lands in the jar. */
	async fetch(path: string, body?: string | Uint8Array, headers: Record<string, string> = {}, timeout = 40): Promise<[number, string]> {
		let url = this.base + path;
		let method = body === undefined ? "GET" : "POST";
		try {
			for (let hop = 0; hop < 10; hop++) {
				const r = await this.deps.fetch(url, {
					method, body: method === "POST" ? body : undefined, redirect: "manual",
					signal: AbortSignal.timeout(timeout * 1000),
					headers: {
						"User-Agent": UA, Referer: this.base + "/cgi-bin/luci/",
						...(this.cookies.size ? { Cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ") } : {}),
						...(method === "POST" ? headers : {}),
					},
				});
				for (const c of r.headers.getSetCookie()) {
					const [kv] = c.split(";");
					const eq = kv.indexOf("=");
					if (eq > 0) this.cookies.set(kv.slice(0, eq).trim(), kv.slice(eq + 1).trim());
				}
				const loc = r.headers.get("location");
				if (r.status >= 300 && r.status < 400 && loc) {
					url = new URL(loc, url).toString();
					if (r.status !== 307 && r.status !== 308) method = "GET";
					continue;
				}
				return [r.status, text(await r.bytes())];
			}
			return [0, "too many redirects"];
		} catch (e) {
			return [0, String(e)];
		}
	}

	static grab(name: string, body: string): string {
		const re = new RegExp(`name="${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"[^>]*value="([^"]*)"`);
		return re.exec(body)?.[1] ?? "";
	}

	async login() {
		const say = this.deps.say;
		const [st, html] = await this.fetch("/cgi-bin/luci/");
		if (st === 0) die(`web interface at ${this.base} is not reachable`);
		if (html.includes("Create an administrator password"))
			die(`the router is in the first-run wizard: open ${this.base} in a browser, set an admin password, then run this again`);
		const salt = StockWeb.grab("salt", html), token = StockWeb.grab("token", html);
		const fields: Record<string, string> = {
			_csrf: StockWeb.grab("_csrf", html), zonename: "UTC",
			timeclock: String(Math.floor(Date.now() / 1000)), luci_username: "admin",
		};
		if (salt) {
			// <= 2.3.x: the form carries salt and token
			Object.assign(fields, { salt, token, luci_password: sha256(sha256(this.password + salt) + token) });
		} else {
			// >= 2.5.x: ask for the challenge, answer it RSA-OAEP encrypted
			const [, body] = await this.fetch("/cgi-bin/luci/admin/login", form({ username: "admin" }),
				{ ...FORM, "X-Requested-With": "XMLHttpRequest" });
			let ch: { key?: string; salt?: string; nonce?: string; kdfiter?: number | string };
			try {
				ch = JSON.parse(body);
			} catch {
				return die(`this does not look like the stock web interface of a Cudy router: no salt in the login form and /admin/login did not answer with JSON (${this.base})`);
			}
			if (!ch.key || !ch.salt) die(`the router's login challenge has no key/salt: ${body.slice(0, 200)}`);
			const passhash = stockPasshash(this.password, ch.salt!, ch.nonce, ch.kdfiter);
			try {
				const [n, e] = parseRsaPubkey(Buffer.from(ch.key!, "base64"));
				fields.luci_password = rsaOaepEncrypt(passhash, n, e);
			} catch (exc) {
				die(`cannot use the router's login key: ${exc instanceof Error ? exc.message : exc}`);
			}
			say("stock 2.5-style login (challenge + RSA-OAEP)");
		}
		await this.fetch("/cgi-bin/luci/admin/wizard", form(fields), FORM);
		// The session cookie is the truth. The response body is not: a
		// successful login can be a 302, or a 200 with the setup wizard page
		// (seen on 2.3.16 after the stock config was reset), and that page
		// happens to contain the string "luci_password" too.
		let loggedIn = [...this.cookies.keys()].some((k) => k.includes("sysauth"));
		if (!loggedIn) {
			// some builds only set the cookie on the redirect; do a sanity GET
			const [s, b] = await this.fetch("/cgi-bin/luci/admin/network/vpn/openvpn");
			loggedIn = !b.includes('name="salt"') && !b.includes("luci_password2") && s === 200;
		}
		if (!loggedIn) die("web login failed - wrong password?");
		say("web login ok");
	}

	static multipart(fields: Record<string, string>, files: Record<string, [string, Uint8Array]>): [Uint8Array, string] {
		const b = "----CudyInstall" + randomBytes(8).toString("hex");
		const out: Buffer[] = [];
		for (const [k, v] of Object.entries(fields))
			out.push(Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
		for (const [k, [fn, content]] of Object.entries(files))
			out.push(Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="${k}"; filename="${fn}"\r\nContent-Type: application/octet-stream\r\n\r\n`),
				Buffer.from(content), Buffer.from("\r\n"));
		out.push(Buffer.from(`--${b}--\r\n`));
		return [Buffer.concat(out), "multipart/form-data; boundary=" + b];
	}

	/**
	 * Run one shell command as root on the stock firmware.
	 *
	 * Documented method (github.com/AkihaZhang/cudy-tr3000-ssh-root, the Cudy
	 * TR3000 guide): when the OpenVPN page regenerates its config it
	 * interpolates the profile's `remote` value into a shell command, so a
	 * value like 1.2.3.4';<cmd>;# executes <cmd> as root on apply. Unlike a
	 * user_up hook this does NOT need the stock's VPN client to start.
	 */
	async runCommand(command: string) {
		const packed = command.replaceAll(" ", "${IFS}"); // the generator eats spaces
		const ovpn = Buffer.from(`client\ndev tun\nproto udp\nremote 1.2.3.4';${packed};# 1194\nverb 3\n`);
		const vpn = "/cgi-bin/luci/admin/network/vpn/openvpn";
		let [, page] = await this.fetch(vpn);
		const [body, ctype] = StockWeb.multipart(
			{ token: StockWeb.grab("token", page), "cbid.openvpn.client.ovpn.upload": "true" },
			{ "cbid.openvpn.client.ovpn": ["payload.ovpn", ovpn] });
		const [st] = await this.fetch(vpn, body, { "Content-Type": ctype });
		if (st !== 200) die(`profile upload failed (HTTP ${st})`);
		[, page] = await this.fetch(vpn);
		// long commands can make uhttpd answer 502 after running: the answer is ignored
		await this.fetch(vpn, form({
			token: StockWeb.grab("token", page), timeclock: "", "cbi.submit": "1", "cbi.apply": "1",
			"cbi.rlf.client.ovpn": "", "cbid.openvpn.client.enabled": "0",
		}), FORM);
	}
}

// ---------------------------------------------------------------------------
// --to-stock
// ---------------------------------------------------------------------------
/** Switch back to the factory firmware from THIS firmware (root SSH on port
 * 22, password auth). Uses /usr/bin/cudy-update on the router when present,
 * otherwise writes the slot metadata itself. */
async function toStock(a: Args, deps: Deps) {
	whichOrDie(deps, "ssh");
	if (!(await deps.portOpen(a.router, 22)))
		die(`${a.router}:22 does not answer - is the router running this firmware? (on the factory firmware there is nothing to switch)`);
	const base = ["-o", "StrictHostKeyChecking=no", "-o", "UserKnownHostsFile=/dev/null",
		"-o", "LogLevel=ERROR", "-o", "PreferredAuthentications=password",
		"-o", "PubkeyAuthentication=no", "-p", "22", `root@${a.router}`];
	let cmd: string[];
	if (deps.which("sshpass")) {
		cmd = ["sshpass", "-p", a.rootPassword, "ssh", ...base];
	} else {
		deps.say("no sshpass on this computer: type the router's root password when asked");
		cmd = ["ssh", ...base];
	}
	const force = a.force ? "--force" : "";
	const remote = `
if [ -x /usr/bin/cudy-update ]; then exec /usr/bin/cudy-update to-stock ${force}; fi
dev=$(cat /tmp/.cudy-rootdev 2>/dev/null); [ -n "$dev" ] || dev=$(awk '$2=="/rom"{print $1}' /proc/mounts)
case "$dev" in *ubiblock0_4*) run=1;; *ubiblock0_6*) run=2;; *) echo "cannot tell the running slot"; exit 1;; esac
other=$((3-run)); vol=/dev/ubi0_$((2*other+2)); blk=/dev/ubiblock0_$((2*other+2))
made=; if [ ! -b $blk ]; then ubiblock -c $vol >/dev/null 2>&1 && made=1; i=0; while [ ! -b $blk ] && [ $i -lt 20 ]; do sleep 1; i=$((i+1)); done; fi
unblk() { [ -z "$made" ] || ubiblock -r $vol >/dev/null 2>&1; }
mkdir -p /tmp/ts; mount -t squashfs -o ro $blk /tmp/ts 2>/dev/null || { unblk; echo "slot $other is empty"; exit 1; }
if [ -f /tmp/ts/etc/cudy-release ] && [ -z "${force}" ]; then umount /tmp/ts; unblk; echo "slot $other is not the factory firmware (--force to boot it anyway)"; exit 1; fi
umount /tmp/ts; unblk
w=ubiupdatevol; command -v ubiupdatevol >/dev/null || w=ubiwrite
$w /dev/ubi0_1 /usr/share/cudy/meta-committed$other.bin >/dev/null && $w /dev/ubi0_2 /usr/share/cudy/meta-committed$other.bin >/dev/null || { echo "metadata write failed"; exit 1; }
sync; echo "slot $other is now the boot slot, rebooting"; ( sleep 2; reboot ) >/dev/null 2>&1 &
`;
	const r = await deps.exec([...cmd, remote], 120);
	const out = (r.stdout + r.stderr).trim();
	if (r.code !== 0) die("router said: " + out);
	deps.say(out);
	deps.say("in about two minutes the factory firmware answers at 192.168.10.1");
}

function whichOrDie(deps: Deps, prog: string) {
	if (!deps.which(prog)) die(`'${prog}' not found - install the OpenSSH client`);
}

// ---------------------------------------------------------------------------
// arguments
// ---------------------------------------------------------------------------
export type Args = {
	bootfs?: string; rootfs?: string; boardBootfs?: Map<string, string>; router: string; password?: string; slot?: number;
	commit: boolean; sshOnly: boolean; dryRun: boolean; key?: string; skipSshSetup: boolean;
	toStock: boolean; rootPassword: string; force: boolean; help: boolean;
};

const USAGE = "usage: cudy-install.ts [-h] [--router ROUTER] [--password PASSWORD] [--slot {1,2}] [--commit]\n" +
	"                       [--ssh-only] [--dry-run] [--key KEY] [--skip-ssh-setup] [--to-stock]\n" +
	"                       [--root-password ROOT_PASSWORD] [--force] [bootfs rootfs | sysupgrade.tar]";
const OPTIONS = `
options:
  --router ROUTER       stock LAN address (default 192.168.10.1)
  --password PASSWORD   stock web UI admin password (asked if omitted)
  --slot {1,2}          slot to write; must be the slot the stock firmware is NOT running from (the default)
  --commit              no trial: make the new slot the boot slot at once (default: boot it once, every later reset returns to the factory slot)
  --ssh-only            only enable root SSH and exit
  --dry-run             run every preflight check and print the plan; copy, resize and write nothing
  --key KEY             use this private key instead of generating one
  --skip-ssh-setup      root SSH on port 2222 is already up (with --key)
  --to-stock            the router runs THIS firmware: make the factory slot the boot slot and reboot
  --root-password PW    root password of this firmware for --to-stock (default 12345678)
  --force               with --to-stock: boot the other slot even if it is not the factory firmware`;

/** argparse-compatible: a usage error exits with 2. */
export function parseCli(argv: string[]): Args {
	let v;
	try {
		v = parseArgs({
			args: argv, allowPositionals: true, strict: true,
			options: {
				router: { type: "string", default: "192.168.10.1" }, password: { type: "string" },
				slot: { type: "string" }, commit: { type: "boolean", default: false },
				"ssh-only": { type: "boolean", default: false }, "dry-run": { type: "boolean", default: false },
				key: { type: "string" }, "skip-ssh-setup": { type: "boolean", default: false },
				"to-stock": { type: "boolean", default: false }, "root-password": { type: "string", default: "12345678" },
				force: { type: "boolean", default: false }, help: { type: "boolean", short: "h", default: false },
			},
		});
	} catch (e) {
		return die(`${USAGE}\ncudy-install.ts: error: ${e instanceof Error ? e.message : e}`, 2);
	}
	const o = v.values, pos = v.positionals;
	if (pos.length > 2) die(`${USAGE}\ncudy-install.ts: error: unrecognized arguments: ${pos.slice(2).join(" ")}`, 2);
	if (o.slot !== undefined && o.slot !== "1" && o.slot !== "2")
		die(`${USAGE}\ncudy-install.ts: error: argument --slot: invalid choice: '${o.slot}' (choose from 1, 2)`, 2);
	return {
		bootfs: pos[0], rootfs: pos[1], router: o.router!, password: o.password,
		slot: o.slot === undefined ? undefined : Number(o.slot), commit: o.commit!, sshOnly: o["ssh-only"]!,
		dryRun: o["dry-run"]!, key: o.key, skipSshSetup: o["skip-ssh-setup"]!, toStock: o["to-stock"]!,
		rootPassword: o["root-password"]!, force: o.force!, help: o.help!,
	};
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------
export async function install(a: Args, deps: Deps): Promise<void> {
	const say = deps.say;
	if (a.help) return console.log(`${USAGE}\n\n${DOC}\n${OPTIONS}`);
	if (a.toStock) return toStock(a, deps);
	for (const p of ["ssh", "scp", "ssh-keygen"]) whichOrDie(deps, p);

	if (!a.sshOnly && a.bootfs && !a.rootfs) {
		if (!existsSync(a.bootfs) || !statSync(a.bootfs).isFile()) die("no such file: " + a.bootfs);
		const img = readSysupgradeTar(await Bun.file(a.bootfs).bytes(), basename(a.bootfs));
		say(`${basename(a.bootfs)}: ${[...img.bootfs.keys()].join(", ")} and ${TAR_ROOTFS}` + (img.verified ? `, ${TAR_SUMS} verified` : ` (no ${TAR_SUMS} in it)`));
		for (const [n, d] of img.bootfs)
			if (d.length > BOOTFS_MAX) die(`${n} is ${d.length} bytes; anything over 27 LEB (${BOOTFS_MAX}) does not boot on this board`);
		const tmp = mkdtempSync(join(tmpdir(), "cudy-install-"));
		try {
			const boardBootfs = new Map<string, string>();
			for (const [n, d] of img.bootfs) {
				writeFileSync(join(tmp, n), d);
				boardBootfs.set(n, join(tmp, n));
			}
			writeFileSync(join(tmp, TAR_ROOTFS), img.rootfs);
			return await install({ ...a, bootfs: undefined, boardBootfs, rootfs: join(tmp, TAR_ROOTFS) }, deps);
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	}

	let bootSha = "", rootSha = "", bootSize = 0;
	const images = async (bootfs: string) => {
		[bootSha, rootSha] = [await sha256File(bootfs), await sha256File(a.rootfs!)];
		say(`bootfs ${basename(bootfs)}  sha256 ${bootSha.slice(0, 16)}`);
		say(`rootfs ${basename(a.rootfs!)}  sha256 ${rootSha.slice(0, 16)}`);
		bootSize = fileSize(bootfs);
		if (bootSize > BOOTFS_MAX) die(`bootfs is ${bootSize} bytes; anything over 27 LEB (${BOOTFS_MAX}) does not boot on this board`);
	};
	if (!a.sshOnly && !a.boardBootfs) {
		if (!a.bootfs || !a.rootfs)
			die(`${USAGE}\ncudy-install.ts: error: a sysupgrade tar or the bootfs and rootfs files are required (or use --ssh-only)`, 2);
		for (const p of [a.bootfs!, a.rootfs!]) if (!existsSync(p) || !statSync(p).isFile()) die("no such file: " + p);
		await images(a.bootfs!);
	}

	// ---- keys -----------------------------------------------------------
	let key = a.key;
	if (!key) {
		const kdir = join(deps.home, ".cudy-install");
		mkdirSync(kdir, { recursive: true, mode: 0o700 });
		key = join(kdir, "id_ed25519");
		if (!existsSync(key)) {
			const r = await deps.exec(["ssh-keygen", "-t", "ed25519", "-N", "", "-q", "-C", "cudy-install", "-f", key], 60);
			if (r.code !== 0) die(`ssh-keygen failed: ${r.stderr.trim()}`);
			say("generated SSH key " + key);
		}
	}

	// ---- 1+2: web login, root ssh -----------------------------------------
	if (!a.skipSshSetup) {
		const pubkey = (await Bun.file(key + ".pub").text()).trim();
		const web = new StockWeb(deps, "http://" + a.router, a.password ?? deps.readPassword("stock web UI admin password: "));
		await web.login();
		// SSH may already be up with somebody else's key. Never assume: try this host's
		// own key first and install it only when it is not accepted.
		let needBootstrap = true;
		if (await deps.portOpen(a.router, SSH_PORT)) {
			say(`root SSH already answers on ${a.router}:${SSH_PORT} - checking this host's key`);
			if ((await new Ssh(deps, a.router, SSH_PORT, key).run("true", false)).code === 0) {
				say("this host's key is already authorised");
				needBootstrap = false;
			}
		}
		if (needBootstrap) {
			// Spaces in the payload become ${IFS} (the generator splits on
			// whitespace, so the value must stay space-free); do NOT use a tab
			// for the key - a tab is a field separator too and truncates the
			// command (verified on hardware). Absolute paths: the injected
			// command runs in the web server's shell, whose PATH is not the
			// login one.
			const cmd = `umask 077;/bin/mkdir -p /etc/dropbear;echo ${pubkey.replaceAll("'", "")} >/etc/dropbear/authorized_keys;` +
				"/bin/mkdir -p /tmp/cudy-ssh;" +
				"test -s /tmp/cudy-ssh/h||/usr/bin/dropbearkey -t ed25519 -f /tmp/cudy-ssh/h >/dev/null 2>&1;" +
				`/usr/sbin/dropbear -r /tmp/cudy-ssh/h -p ${SSH_PORT}`;
			say("installing this host's key through the OpenVPN config injection");
			await web.runCommand(cmd);
			const probe = new Ssh(deps, a.router, SSH_PORT, key);
			let i = 0;
			for (; i < 40; i++) {
				if ((await probe.run("true", false)).code === 0) break;
				await deps.sleep(3);
			}
			if (i === 40)
				die(`root SSH did not accept this host's key on ${a.router}:${SSH_PORT}.\n` +
					"The OpenVPN config injection is the documented way in, so if it\n" +
					"failed the web UI probably rejected the profile (check the VPN\n" +
					"page) or the dropbear start command did not run. Re-flash the\n" +
					"stock firmware, then run --ssh-only again. (The web password and\n" +
					"the stock firmware itself are fine if the login above succeeded.)");
			say(`root SSH accepted this host's key (took ~${i * 3} s)`);
		}
	}

	const ssh = new Ssh(deps, a.router, SSH_PORT, key);
	let r = await ssh.run(BOARD_PROBE_SH, false);
	const out = r.stdout.trim();
	if (r.code !== 0 || !out.includes("ubiupdatevol"))
		die(`cannot run commands over SSH, or ubiupdatevol is missing:\n${out}\n${r.stderr}`);
	say("router: " + out.split("\n").filter(Boolean).join(" | "));
	if (!out.includes("6764")) die(`this does not look like a BCM6764 board (model: ${out.split("\n")[0]})`);
	const board = boardOf(out);
	if (!board || !BOARDS.includes(board))
		die(`unknown board ${board ?? "(no BCM96764/Rnn model)"}: this firmware is for the WR3600 (R77), WR3600H (R69) and WR3600E (R82)`);

	// Which slot does the factory firmware run from? It changes with every
	// stock update (each one writes the inactive slot and commits it), so it
	// is detected every time, never assumed. Only the OTHER slot is written.
	const { running, committed } = parseSlots((await ssh.run(SLOT_PROBE_SH, false)).stdout);
	const target = 3 - running;
	if (a.slot !== undefined && a.slot !== target)
		die(`--slot ${a.slot} refused: the stock firmware runs from slot ${running}, so slot ${target} is the only one this installer writes`);
	say(`stock runs from slot ${running} (committed ${committed}); installing into slot ${target}`);
	if (a.sshOnly) return say(`done. Connect with: ssh -p ${SSH_PORT} -i ${key} root@${a.router}`);

	let bootfs = a.bootfs!;
	if (a.boardBootfs) {
		const n = tarBootfsFor(board!, [...a.boardBootfs.keys()]) ?? die(`the sysupgrade tar has no bootfs for this board (${board})`);
		bootfs = a.boardBootfs.get(n)!;
		await images(bootfs);
	}
	const imgBoard = await imageBoard(bootfs);
	if (board !== imgBoard)
		die(`board ${board} but the bootfs is built for ${imgBoard ?? "no known board"}: refusing`);
	say(`board ${board}, bootfs for ${imgBoard}`);

	const [bvol, rvol] = SLOT_VOLUMES[target];
	const rootSize = fileSize(a.rootfs!);
	if (a.dryRun) {
		for (const [vol, size] of [[bvol, bootSize], [rvol, rootSize]] as const) {
			writeGuard(target, running, vol);
			await growVolume(ssh, vol, size, false);
		}
		await settingsRoom(ssh, [[bvol, bootSize], [rvol, rootSize]]);
		say(`dry run: would write slot ${target}: ${bvol} <- ${basename(bootfs)} (${bootSize} bytes), ${rvol} <- ${basename(a.rootfs!)} (${rootSize} bytes)`);
		say(a.commit
			? `dry run: then commit slot ${target} (bcm_bootstate +${target}) and reboot`
			: `dry run: then boot slot ${target} ONCE (slot ${running} stays committed) and reboot`);
		return say("dry run: nothing was copied or written");
	}

	// ---- 3: copy ----------------------------------------------------------
	say("copying images to /tmp on the router (rootfs is ~24 MB, be patient)");
	await ssh.scp(bootfs, "/tmp/bootfs.itb");
	await ssh.scp(a.rootfs!, "/tmp/rootfs.sq");
	r = await ssh.run("sha256sum /tmp/bootfs.itb /tmp/rootfs.sq");
	const got = new Map(r.stdout.split("\n").filter((l) => l.trim()).map((l) => {
		const [h, f] = l.split(/\s+/);
		return [f, h] as const;
	}));
	if (got.get("/tmp/bootfs.itb") !== bootSha || got.get("/tmp/rootfs.sq") !== rootSha)
		die("checksum mismatch after copy:\n" + r.stdout);
	say("copied, checksums match");

	// ---- 4: make sure the volumes are big enough ---------------------------
	// The factory rootfs1 is 184 LEB (23 363 584 bytes) and this rootfs is
	// larger, so a fresh router refuses the write with "will not fit volume
	// /dev/ubi0_4". UBI can grow a volume in place and the stock firmware
	// ships ubirsvol, so do that first - before anything is written, so a
	// router that has no free eraseblocks is left exactly as it was.
	await settingsRoom(ssh, [[bvol, bootSize], [rvol, rootSize]]);
	for (const [vol, size] of [[bvol, bootSize], [rvol, rootSize]] as const) {
		writeGuard(target, running, vol);
		await growVolume(ssh, vol, size, true);
	}

	// ---- 5: write the slot -------------------------------------------------
	writeGuard(target, running, bvol);
	writeGuard(target, running, rvol);
	// re-check right before writing: nothing may have changed the boot state
	if (parseSlots((await ssh.run(SLOT_PROBE_SH, false)).stdout).running !== running)
		die("the running slot changed under us; nothing was written");
	say(`writing slot ${target}: ${bvol} <- bootfs, ${rvol} <- rootfs`);
	await ssh.run(`ubiupdatevol ${bvol} /tmp/bootfs.itb && ubiupdatevol ${rvol} /tmp/rootfs.sq && sync`, true, 900);
	r = await ssh.run(`head -c ${bootSize} ${bvol} | sha256sum; head -c ${rootSize} ${rvol} | sha256sum`, true, 900);
	const back = r.stdout.split("\n").filter((l) => l.trim()).map((l) => l.split(/\s+/)[0]);
	if (back.length !== 2 || back[0] !== bootSha || back[1] !== rootSha)
		die("readback checksum mismatch - NOT switching the boot slot:\n" + r.stdout);
	say("written and verified");

	// ---- 6: boot slot ------------------------------------------------------
	if (!a.commit) {
		// One-time boot, done by the loader (Broadcom TPL, get_fit_load_vol_id):
		// the factory slot stays COMMITTED and the boot reason gets ACTIVATE (1);
		// on the next reset the TPL boots the NON-committed slot once and clears
		// ACTIVATE. Committing the new slot as well would invert this: the
		// factory slot would boot once and the new slot after that for good.
		r = await ssh.run("echo 1 > /proc/bootstate/reset_reason; cat /proc/bootstate/reset_reason", false);
		const rr = r.stdout.trim();
		// ffffffff: this boot was no software reset, so the driver does not read
		// the register back; the write still sets bit 0.
		if (rr !== "ffffffff" && !(/^[0-9a-f]+$/.test(rr) && (parseInt(rr.slice(-1), 16) & 0xf) === 1))
			die(`the boot reason reads '${rr}' after writing ACTIVATE; not rebooting. Slot ${running} (factory) stays the boot slot.`);
		say(`slot ${target} will boot ONCE; every reset after that returns to slot ${running} (committed). To keep it: cudy-trial-keep --yes on the new firmware`);
	} else {
		await ssh.run(`bcm_bootstate +${target}`);
		say(`slot ${target} committed as the boot slot`);
	}
	r = await ssh.run("bcm_bootstate 2>&1 | grep -m1 committed", false);
	say("bootstate: " + r.stdout.trim());
	await ssh.run("sync; (sleep 1; reboot) >/dev/null 2>&1 &", false);
	say("rebooting. In about two minutes the router comes up as Wi-Fi 'CudyWR3600' " +
		"(password 12345678), address 192.168.10.1 over Wi-Fi.\n" +
		"    Plug your internet cable into the WAN port; the LAN ports and Wi-Fi are the\n" +
		"    home network (192.168.10.1/24). Settings and Wi-Fi: LuCI at\n" +
		"    http://192.168.10.1 (root, no password until you set one).");
	if (!a.commit)
		say(`This is a trial: 15 minutes after boot the router goes back to slot ${running} unless you keep it,\n` +
			"    with the button in LuCI or cudy-trial-keep --yes over SSH.");
}

export async function main(argv: string[], deps: Deps = realDeps): Promise<number> {
	try {
		await install(parseCli(argv), deps);
		return 0;
	} catch (e) {
		if (!(e instanceof Die)) throw e;
		console.error(e.code === 2 ? e.message : "ERROR: " + e.message);
		return e.code;
	}
}

if (import.meta.main) {
	process.on("SIGINT", () => {
		console.error("ERROR: interrupted");
		process.exit(130);
	});
	process.exit(await main(Bun.argv.slice(2)));
}
