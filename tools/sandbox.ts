// SPDX-License-Identifier: GPL-2.0-only
// a router in a temporary directory: the image's shell scripts run with their
// absolute paths pointed into it, next to fake flash tools
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const FILES = join(import.meta.dir, "../openwrt/files");

/** the loader's metadata as openwrt/stage.sh makes it */
export function metadata(slot: 1 | 2): Buffer {
	const env = Buffer.alloc(252);
	env.write(`COMMITTED=${slot}\0VALID=1,2\0SEQ=1,2\0\0`, "latin1");
	const b = Buffer.alloc(1280);
	b.writeUInt32LE(256, 0);
	b.writeUInt32LE(256, 4);
	b.writeUInt32LE(Bun.hash.crc32(env), 8);
	env.copy(b, 12);
	return b;
}

export function sandbox(prefix: string) {
	const f = mkdtempSync(join(tmpdir(), prefix));
	const at = (p: string) => join(f, p);
	const dir = (p: string) => mkdirSync(at(p), { recursive: true });
	const put = (p: string, body: string | Uint8Array, mode?: number) => {
		dir(dirname(p));
		writeFileSync(at(p), body);
		if (mode) chmodSync(at(p), mode);
	};
	const text = (p: string) => (existsSync(at(p)) ? readFileSync(at(p), "utf8") : null);
	const fake = (name: string, body: string) => put(`bin/${name}`, `#!/bin/sh\nF="${f}"\n${body}\n`, 0o755);
	/** a script with its absolute paths pointed into the sandbox */
	const local = (script: string) =>
		script.replace(/(^|[\s"'=(:,<>])\/(proc|sys|tmp|dev|overlay|rom|mnt|etc|usr|lib)\b(?!\/null)/gm, `$1${f}/$2`);
	/** a file of the image, the same way. EDIT comes last: the paths it puts in
	 * may be sandbox paths, which local() would move again below /tmp */
	const image = (p: string, edit: (s: string) => string = (s) => s) =>
		put(p, edit(local(readFileSync(join(FILES, p), "utf8"))), 0o755);
	const run = (argv: string[], env: Record<string, string> = {}, stdin = "") => {
		const p = Bun.spawnSync(argv, { env: { PATH: `${at("bin")}:${process.env.PATH}`, ...env }, stdin: Buffer.from(stdin) });
		return { code: p.exitCode, out: p.stdout.toString() + p.stderr.toString() };
	};
	const calls = () => (text("calls") ?? "").split("\n").filter(Boolean);

	for (const d of ["proc", "sys", "dev", "tmp", "bin", "etc", "overlay", "mnt"]) dir(d);
	put("dev/kmsg", "");
	fake("sync", "exit 0");
	if (!Bun.which("sha256sum")) fake("sha256sum", 'exec shasum -a 256 "$@"');
	return { f, at, dir, put, text, fake, local, image, run, calls };
}
export type Sandbox = ReturnType<typeof sandbox>;

/** both metadata copies, the blobs and a ubiupdatevol; CUT=n takes the power
 * away in the middle of the n-th volume write */
export function flash(s: Sandbox, copy1: Uint8Array, copy2: Uint8Array) {
	s.put("dev/ubi0_1", copy1);
	s.put("dev/ubi0_2", copy2);
	for (const n of [1, 2] as const) s.put(`usr/share/cudy/meta-committed${n}.bin`, metadata(n));
	s.image("usr/share/cudy/metadata.sh");
	s.fake("ubiupdatevol", `echo "ubiupdatevol \${1##*/}" >> "$F/calls"
if [ "$(grep -c ^ubiupdatevol "$F/calls")" = "\${CUT:-0}" ]; then
	echo torn > "$1"
	kill -9 $PPID
	exit 1
fi
cp "$2" "$1"`);
}

/** the slot the loader (board_tpl.c get_fit_load_vol_id) boots: copy 1, or copy 2 when copy 1 is bad */
export function loaderBoots(s: Sandbox): number {
	for (const n of [1, 2]) {
		const b = readFileSync(s.at(`dev/ubi0_${n}`));
		if (b.length >= 264 && b.readUInt32LE(8) === Bun.hash.crc32(b.subarray(12, 264)))
			return Number(/COMMITTED=([12])/.exec(b.toString("latin1"))![1]);
	}
	return 0;
}
