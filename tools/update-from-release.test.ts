// SPDX-License-Identifier: GPL-2.0-only
import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = readFileSync(join(import.meta.dir, "../openwrt/files/usr/bin/update-from-release.sh"), "utf8");

function router(otherBlock: boolean) {
	const f = mkdtempSync(join(tmpdir(), "ufr-"));
	const dir = (p: string) => mkdirSync(join(f, p), { recursive: true });
	const put = (p: string, body: string | Uint8Array, mode?: number) => {
		writeFileSync(join(f, p), body);
		if (mode) chmodSync(join(f, p), mode);
	};
	for (const d of ["proc/device-tree", "proc/self", "proc/bootstate", "dev", "tmp", "bin", "usr/share/cudy", "img"]) dir(d);
	put("proc/device-tree/model", "Broadcom BCM96764/R82\0");
	put("proc/bootstate/reset_reason", "ffffffff\n");
	put("proc/bootstate/reset_reason_word", "1d350101\n");
	put("proc/bootstate/reset_status", "0\n");
	put("tmp/.cudy-rootdev", "/dev/ubiblock0_4\n");
	["cudy66_data", "metadata1", "metadata2", "bootfs1", "rootfs1", "bootfs2", "rootfs2", "uboot1", "uboot2"].forEach((n, i) => {
		dir(`sys/class/ubi/ubi0_${i}`);
		put(`sys/class/ubi/ubi0_${i}/name`, `${n}\n`);
		put(`sys/class/ubi/ubi0_${i}/usable_eb_size`, "126976\n");
		put(`sys/class/ubi/ubi0_${i}/reserved_ebs`, "200\n");
		put(`dev/ubi0_${i}`, "");
	});
	put("dev/ubi0_1", "COMMITTED=1\0");
	put("dev/ubi0_2", "COMMITTED=1\0");
	put("dev/ubiblock0_4", "");
	if (otherBlock) put("dev/ubiblock0_6", "");
	put("img/bootfs.itb", "\xd0\x0d\xfe\xed....Broadcom BCM96764/R82\0....");
	put("img/rootfs.sq", Buffer.alloc(4096, 7));
	put("bin/ubiblock", `#!/bin/sh
echo "ubiblock $1 \${2##*/}" >> ${f}/calls
case "$1" in
-c) : > "${f}/dev/ubiblock0_\${2##*_}" ;;
-r) rm -f "${f}/dev/ubiblock0_\${2##*_}" ;;
esac
`, 0o755);
	put("bin/mount", `#!/bin/sh
for a; do src=$t; t=$a; done
[ -e "$src" ] || exit 32
echo "mount \${src##*/}" >> ${f}/calls
mkdir -p "$t/etc" "$t/usr/sbin" "$t/lib/preinit" "$t/usr/share/cudy"
echo version=9.9.9 > "$t/etc/cudy-release"
`, 0o755);
	put("bin/umount", "#!/bin/sh\nexit 0\n", 0o755);
	put("bin/ubiupdatevol", `#!/bin/sh\necho "ubiupdatevol \${1##*/}" >> ${f}/calls\ncp "$2" "$1"\n`, 0o755);
	if (!Bun.which("sha256sum")) put("bin/sha256sum", '#!/bin/sh\nexec shasum -a 256 "$@"\n', 0o755);
	put("bin/sync", "#!/bin/sh\nexit 0\n", 0o755);
	const script = SCRIPT
		.replace(/(-b|! -b) "\$UBIBLK"/g, (_, op) => `${op === "-b" ? "-e" : "! -e"} "$UBIBLK"`)
		.replace(/\/(proc|sys|tmp)\//g, `${f}/$1/`)
		.replace(/([ "=(])\/dev\//g, `$1${f}/dev/`)
		.replace(/\/usr\/share\/cudy/g, `${f}/usr/share/cudy`);
	put("ufr.sh", script);
	const run = (env: Record<string, string>) => {
		const p = Bun.spawnSync(["sh", join(f, "ufr.sh"), join(f, "img/bootfs.itb"), join(f, "img/rootfs.sq")], {
			env: { PATH: `${join(f, "bin")}:${process.env.PATH}`, UPD66_DETACHED: "1", REBOOT: "no", ...env },
		});
		return { code: p.exitCode, out: p.stdout.toString() + p.stderr.toString() };
	};
	const calls = () => (existsSync(join(f, "calls")) ? readFileSync(join(f, "calls"), "utf8").trim().split("\n") : []);
	return { f, run, calls };
}

describe("update-from-release.sh and the other slot's ubiblock", () => {
	test("a missing ubiblock is made for the foreign check and removed again", () => {
		const r = router(false);
		const res = r.run({ COMMIT: "no", DRYRUN: "1" });
		expect(res.out).not.toContain("foreign");
		expect(res.code).toBe(0);
		expect(r.calls()).toEqual(["ubiblock -c ubi0_6", "mount ubiblock0_6", "ubiblock -r ubi0_6"]);
		expect(existsSync(join(r.f, "dev/ubiblock0_6"))).toBe(false);
	});
	test("a trial write into a slot without ubiblock verifies the rootfs and arms the one-time boot", () => {
		const r = router(false);
		const res = r.run({ COMMIT: "no" });
		expect(res.out).toContain("rootfs mounts, reports version 9.9.9");
		expect(res.out).toContain("slot 2 boots once");
		expect(res.code).toBe(0);
		expect(r.calls()).toEqual([
			"ubiblock -c ubi0_6", "mount ubiblock0_6", "ubiblock -r ubi0_6",
			"ubiupdatevol ubi0_5", "ubiupdatevol ubi0_6",
			"ubiblock -c ubi0_6", "mount ubiblock0_6", "ubiblock -r ubi0_6",
		]);
		expect(readFileSync(join(r.f, "proc/bootstate/reset_reason"), "utf8").trim()).toBe("1");
		expect(existsSync(join(r.f, "dev/ubiblock0_6"))).toBe(false);
	});
	test("an existing ubiblock is used and left alone", () => {
		const r = router(true);
		const res = r.run({ COMMIT: "no" });
		expect(res.code).toBe(0);
		expect(r.calls().filter((c) => c.startsWith("ubiblock"))).toEqual([]);
		expect(existsSync(join(r.f, "dev/ubiblock0_6"))).toBe(true);
	});
});
