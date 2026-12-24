// SPDX-License-Identifier: GPL-2.0-only
// bun test tools/  - no router needed: SSH and HTTP are fakes.
import { afterAll, describe, expect, test } from "bun:test";
import { createHash, constants, generateKeyPairSync, privateDecrypt } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type Deps, Die, type Proc, main, parseCli, parseRsaPubkey, parseSlots, realDeps, rsaOaepEncrypt, stockPasshash,
} from "./cudy-install.ts";

const dir = mkdtempSync(join(tmpdir(), "cudy-install-test-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const sha = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");
// a bootfs only needs the device-tree model string for the board check
const bootR82 = join(dir, "cudy-wr3600-bootfs-r82.itb");
const bootR77 = join(dir, "cudy-wr3600-bootfs-r77.itb");
const bootR69 = join(dir, "cudy-wr3600-bootfs-r69.itb");
const rootfs = join(dir, "rootfs.sq");
writeFileSync(bootR82, "\xd0\x0d\xfe\xed....model\0Broadcom BCM96764/R82\0....");
writeFileSync(bootR77, "\xd0\x0d\xfe\xed....model\0Broadcom BCM96764/R77\0....");
writeFileSync(bootR69, "\xd0\x0d\xfe\xed....model\0Broadcom BCM96764/R69\0....");
writeFileSync(rootfs, Buffer.alloc(300_000, 7));

function ustar(entries: [string, Uint8Array | string][], magic = "ustar\x0000") {
	const blocks: Buffer[] = [];
	for (const [name, body] of entries) {
		const data = Buffer.from(body);
		const h = Buffer.alloc(512);
		h.write(name, 0, "latin1");
		h.write("0000644\0", 100);
		h.write(data.length.toString(8).padStart(11, "0") + "\0", 124);
		h.write("0", 156);
		h.write(magic, 257, "latin1");
		h.write("        ", 148);
		h.write(h.reduce((s, b) => s + b, 0).toString(8).padStart(6, "0") + "\0 ", 148);
		blocks.push(h, data, Buffer.alloc((512 - (data.length % 512)) % 512));
	}
	return Buffer.concat([...blocks, Buffer.alloc(1024)]);
}
async function boardTar(boards: [string, string][] = [["bootfs-r77.itb", bootR77], ["bootfs-r69.itb", bootR69], ["bootfs-r82.itb", bootR82]]) {
	const entries: [string, Uint8Array | string][] = [];
	for (const [n, f] of boards) entries.push([n, await Bun.file(f).bytes()]);
	entries.push(["rootfs.sq", await Bun.file(rootfs).bytes()]);
	entries.push(["SHA256SUMS", entries.map(([n, d]) => `${sha(d)}  ${n}\n`).join("")]);
	const p = join(dir, `cudy-wr3600-sysupgrade-${Math.random().toString(16).slice(2)}.tar`);
	writeFileSync(p, ustar(entries));
	return p;
}
async function sysupgradeTar(bootfs: string, sums?: string, magic?: string) {
	const [b, r] = [await Bun.file(bootfs).bytes(), await Bun.file(rootfs).bytes()];
	const entries: [string, Uint8Array | string][] = [["bootfs-release.itb", b], ["rootfs.sq", r]];
	entries.push(["SHA256SUMS", sums ?? `${sha(b)}  bootfs-release.itb\n${sha(r)}  rootfs.sq\n`]);
	const p = join(dir, `sysupgrade-${Math.random().toString(16).slice(2)}.tar`);
	writeFileSync(p, ustar(entries, magic));
	return p;
}

// What the stock 2.5.4b firmware prints for the slot probe, slot 2 running.
// The metadata has a header byte before COMMITTED= and newline-separated fields.
const probe = (cmdlineSlot: 4 | 6, committed: 1 | 2, booted = cmdlineSlot === 4 ? "First" : "Second") => [
	`CMDLINE console=ttyAMA0 root=/dev/ubiblock0_${cmdlineSlot} ubi.block=0,${cmdlineSlot}`,
	"VOL 1 metadata1", "VOL 2 metadata2", "VOL 3 bootfs1", "VOL 4 rootfs1",
	"VOL 5 bootfs2", "VOL 6 rootfs2", "VOL 7 uboot1", "VOL 8 uboot2",
	`META 1 \x01COMMITTED=${committed}`, `META 2 \x01COMMITTED=${committed}`,
	`BOOTED ${booted}`, `RDMETA committed ${committed} valid 1,2`,
].join("\n");

type Board = "R82" | "R77" | "R69" | "R69port" | "R99";
/** A fake router behind ssh/scp: records every command, answers like stock. */
function fakeRouter(board: Board = "R82") {
	const calls: string[] = [];
	const files = new Map<string, string>();
	let resetReason = "ffffffff", room = "LEFT 60";
	const ok = (stdout = ""): Proc => ({ code: 0, stdout, stderr: "" });
	const said: string[] = [];
	const deps: Deps = {
		...realDeps,
		which: () => true,
		portOpen: async () => true,
		sleep: async () => {},
		say: (m) => said.push(m),
		home: dir,
		readPassword: () => "unused",
		fetch: (() => {
			throw new Error("no HTTP in these tests");
		}) as unknown as typeof fetch,
		async exec(argv) {
			if (argv[0] === "scp") {
				const [local, remote] = argv.slice(-2);
				calls.push(`scp ${remote.split(":")[1]}`);
				files.set(remote.split(":")[1], sha(await Bun.file(local).bytes()));
				return ok();
			}
			const cmd = argv[argv.length - 1];
			calls.push(cmd);
			if (cmd.includes("/proc/device-tree/model"))
				return ok(`Broadcom BCM96764/${board === "R69port" ? "R77" : board}\n4.19.294\n/usr/sbin/ubiupdatevol\n/usr/bin/bcm_bootstate\nrd_metadata: committed 2 valid 1,2\n` +
					`sgmii1 ${board === "R69port" || board === "R69" ? "okay" : "disabled"}\n`);
			if (cmd.includes("CMDLINE")) return ok(probe(6, 2));
			if (cmd.includes("LEFT $left")) return ok(room);
			if (cmd.includes("usable_eb_size")) return ok(cmd.includes("apply=1") ? "GREW 1 2" : "WOULDGROW 23363584 24887296");
			if (cmd.startsWith("sha256sum /tmp/"))
				return ok(`${files.get("/tmp/bootfs.itb")}  /tmp/bootfs.itb\n${files.get("/tmp/rootfs.sq")}  /tmp/rootfs.sq\n`);
			if (cmd.startsWith("head -c"))
				return ok(`${files.get("/tmp/bootfs.itb")}  -\n${files.get("/tmp/rootfs.sq")}  -\n`);
			if (cmd.startsWith("echo 1 > /proc/bootstate/reset_reason")) return ok(resetReason + "\n");
			return ok();
		},
	};
	return { deps, calls, said, files, setResetReason: (v: string) => (resetReason = v), setRoom: (v: string) => (room = v) };
}
const writes = (calls: string[]) => calls.filter((c) => /ubiupdatevol \/dev|ubirsvol \/dev|bcm_bootstate \+|reset_reason|reboot|^scp/.test(c) && !c.includes("apply=0"));

describe("arguments", () => {
	test("defaults match the Python installer", () => {
		const a = parseCli(["b.itb", "r.sq"]);
		expect(a).toMatchObject({ bootfs: "b.itb", rootfs: "r.sq", router: "192.168.10.1", rootPassword: "12345678", commit: false, slot: undefined });
	});
	test("usage errors exit with 2", () => {
		for (const argv of [["--slot", "3"], ["--bogus"], ["a", "b", "c"]]) {
			try {
				parseCli(argv);
				throw new Error("accepted " + argv.join(" "));
			} catch (e) {
				expect(e).toBeInstanceOf(Die);
				expect((e as Die).code).toBe(2);
			}
		}
	});
	test("missing images without --ssh-only is a usage error", async () => {
		expect(await main(["--skip-ssh-setup", "--key", "k"], fakeRouter().deps)).toBe(2);
	});
});

describe("slot probe", () => {
	test("reads the running and committed slot", () => {
		expect(parseSlots(probe(6, 2))).toEqual({ running: 2, committed: 2 });
		expect(parseSlots(probe(4, 1))).toEqual({ running: 1, committed: 1 });
	});
	test("refuses a pending trial (running != committed)", () => {
		expect(() => parseSlots(probe(4, 2, "First"))).toThrow(/runs slot 1 but slot 2 is committed/);
	});
	test("refuses when bcm_bootstate and the command line disagree", () => {
		expect(() => parseSlots(probe(6, 2, "First"))).toThrow(/booted the first partition/);
	});
	test("refuses an unknown UBI layout", () => {
		expect(() => parseSlots(probe(6, 2).replace("VOL 7 uboot1", "VOL 7 data"))).toThrow(/unexpected UBI layout: ubi0_7/);
	});
	test("refuses when only one metadata copy is readable", () => {
		expect(() => parseSlots(probe(6, 2).replace("META 2 \x01COMMITTED=2", "META 2 "))).toThrow(/consistently/);
	});
});

describe("stock login crypto", () => {
	test("password hash matches the Python installer", () => {
		expect(stockPasshash("hunter2", "00112233445566778899aabbccddeeff", "n0nce", 1000))
			.toBe("25d67e6a1c693c7f1c2a5080d25dea37395cc93dcc76d6d49751b669a510cc75");
		expect(stockPasshash("hunter2", "abc", undefined, 0))
			.toBe("b8a729d7d195d572c1bbe5f90192af55f316120edcc0d5b1ac30931fd2b98f2e");
	});
	test("RSA-OAEP output decrypts with SHA-256 OAEP, for SPKI and PKCS#1 keys", () => {
		const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
		for (const type of ["spki", "pkcs1"] as const) {
			for (const format of ["der", "pem"] as const) {
				const exported = publicKey.export({ type, format });
				const [n, e] = parseRsaPubkey(typeof exported === "string" ? Buffer.from(exported) : exported);
				const c = rsaOaepEncrypt("a".repeat(64), n, e);
				const m = privateDecrypt({ key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" }, Buffer.from(c, "base64"));
				expect(m.toString()).toBe("a".repeat(64));
			}
		}
	});
});

describe("ssh output decoding", () => {
	test("non-UTF-8 bytes from the router are replaced, not fatal", async () => {
		const r = await realDeps.exec(["/bin/sh", "-c", "printf 'COMMITTED=2\\377\\376\\n'"], 10);
		expect(r.code).toBe(0);
		expect(r.stdout).toBe("COMMITTED=2\uFFFD\uFFFD\n");
	});
});

describe("install flow against a fake router", () => {
	const base = ["--skip-ssh-setup", "--key", join(dir, "key")];
	test("--dry-run runs the preflight and writes nothing", async () => {
		const f = fakeRouter();
		expect(await main([...base, "--dry-run", bootR82, rootfs], f.deps)).toBe(0);
		expect(writes(f.calls)).toEqual([]);
		expect(f.said).toContain("stock runs from slot 2 (committed 2); installing into slot 1");
		expect(f.said.join("\n")).toContain("dry run: would write slot 1: /dev/ubi0_3 <- cudy-wr3600-bootfs-r82.itb");
		expect(f.said.join("\n")).toContain("/dev/ubi0_4 holds 23363584 bytes; it would be grown");
	});
	test("refuses a WR3600 (R77) bootfs on a WR3600E", async () => {
		const f = fakeRouter("R82");
		expect(await main([...base, bootR77, rootfs], f.deps)).toBe(1);
		expect(writes(f.calls)).toEqual([]);
	});
	test("refuses --slot naming the running slot", async () => {
		const f = fakeRouter();
		expect(await main([...base, "--slot", "2", bootR82, rootfs], f.deps)).toBe(1);
		expect(writes(f.calls)).toEqual([]);
	});
	test("a normal install writes the other slot and only sets ACTIVATE", async () => {
		const f = fakeRouter();
		expect(await main([...base, bootR82, rootfs], f.deps)).toBe(0);
		expect(writes(f.calls)).toEqual([
			"scp /tmp/bootfs.itb", "scp /tmp/rootfs.sq",
			expect.stringContaining("ubirsvol /dev/ubi0 -n $v"), expect.stringContaining("ubirsvol /dev/ubi0 -n $v"),
			"ubiupdatevol /dev/ubi0_3 /tmp/bootfs.itb && ubiupdatevol /dev/ubi0_4 /tmp/rootfs.sq && sync",
			"echo 1 > /proc/bootstate/reset_reason; cat /proc/bootstate/reset_reason",
			"sync; (sleep 1; reboot) >/dev/null 2>&1 &",
		]);
	});
	test("a trial does not reboot when ACTIVATE did not stick", async () => {
		const f = fakeRouter();
		f.setResetReason("00000034");
		expect(await main([...base, bootR82, rootfs], f.deps)).toBe(1);
		expect(f.calls.some((c) => c.includes("reboot"))).toBe(false);
	});
	test("refuses when the settings volume of the first boot would not fit", async () => {
		const f = fakeRouter();
		f.setRoom("LEFT 33");
		expect(await main([...base, "--dry-run", bootR82, rootfs], f.deps)).toBe(1);
		expect(await main([...base, bootR82, rootfs], f.deps)).toBe(1);
		expect(f.calls.filter((c) => /ubiupdatevol \/dev|apply=1|reset_reason/.test(c))).toEqual([]);
		f.setRoom("HAVE");
		expect(await main([...base, bootR82, rootfs], f.deps)).toBe(0);
	});
	test("a sysupgrade tar installs exactly like its two images", async () => {
		for (const magic of ["ustar\x0000", "ustar  \0"]) {
			const f = fakeRouter();
			expect(await main([...base, await sysupgradeTar(bootR82, undefined, magic)], f.deps)).toBe(0);
			expect(f.said[0]).toMatch(/: bootfs-release\.itb and rootfs\.sq, SHA256SUMS verified$/);
			expect(writes(f.calls)).toEqual([
				"scp /tmp/bootfs.itb", "scp /tmp/rootfs.sq",
				expect.stringContaining("ubirsvol /dev/ubi0 -n $v"), expect.stringContaining("ubirsvol /dev/ubi0 -n $v"),
				"ubiupdatevol /dev/ubi0_3 /tmp/bootfs.itb && ubiupdatevol /dev/ubi0_4 /tmp/rootfs.sq && sync",
				"echo 1 > /proc/bootstate/reset_reason; cat /proc/bootstate/reset_reason",
				"sync; (sleep 1; reboot) >/dev/null 2>&1 &",
			]);
		}
	});
	test("refuses a sysupgrade tar whose SHA256SUMS does not match", async () => {
		const f = fakeRouter();
		const tar = await sysupgradeTar(bootR82, `${"0".repeat(64)}  bootfs-release.itb\n${sha(await Bun.file(rootfs).bytes())}  rootfs.sq\n`);
		expect(await main([...base, tar], f.deps)).toBe(1);
		expect(f.calls).toEqual([]);
	});
	test("refuses the WR3600 (R77) sysupgrade tar on a WR3600E", async () => {
		const f = fakeRouter("R82");
		expect(await main([...base, await sysupgradeTar(bootR77)], f.deps)).toBe(1);
		expect(writes(f.calls)).toEqual([]);
	});
	test("the release tar installs the bootfs of the board it finds", async () => {
		for (const [board, want] of [["R82", bootR82], ["R77", bootR77], ["R69", bootR69], ["R69port", bootR69]] as const) {
			const f = fakeRouter(board);
			expect(await main([...base, await boardTar()], f.deps)).toBe(0);
			expect(f.files.get("/tmp/bootfs.itb")).toBe(sha(await Bun.file(want).bytes()));
			const b = board === "R69port" ? "R69" : board;
			expect(f.said).toContain(`board ${b}, bootfs for ${b}`);
		}
	});
	test("refuses a tar without a bootfs for the board", async () => {
		const f = fakeRouter("R77");
		expect(await main([...base, await boardTar([["bootfs-r82.itb", bootR82]])], f.deps)).toBe(1);
		expect(writes(f.calls)).toEqual([]);
	});
	test("refuses an unknown board", async () => {
		const f = fakeRouter("R99");
		expect(await main([...base, await boardTar()], f.deps)).toBe(1);
		expect(writes(f.calls)).toEqual([]);
	});
	test("refuses the R77 bootfs on a WR3600H whose tree says R77", async () => {
		const f = fakeRouter("R69port");
		expect(await main([...base, bootR77, rootfs], f.deps)).toBe(1);
		expect(writes(f.calls)).toEqual([]);
	});
	test("a single file that is not a tar is refused before anything runs", async () => {
		const f = fakeRouter();
		expect(await main([...base, bootR82], f.deps)).toBe(1);
		expect(f.calls).toEqual([]);
	});
	test("--commit commits the new slot and arms nothing", async () => {
		const f = fakeRouter();
		expect(await main([...base, "--commit", bootR82, rootfs], f.deps)).toBe(0);
		expect(f.calls).toContain("bcm_bootstate +1");
		expect(f.calls.some((c) => c.includes("reset_reason"))).toBe(false);
	});
});
