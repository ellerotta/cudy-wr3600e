// SPDX-License-Identifier: GPL-2.0-only
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { flash, metadata, sandbox } from "./sandbox.ts";

setDefaultTimeout(60000);

function router(otherBlock: boolean) {
	const s = sandbox("ufr-");
	const { f, put, calls } = s;
	flash(s, metadata(1), metadata(1));
	put("proc/device-tree/model", "Broadcom BCM96764/R82\0");
	put("proc/bootstate/reset_reason", "ffffffff\n");
	put("proc/bootstate/reset_reason_word", "1d350101\n");
	put("proc/bootstate/reset_status", "0\n");
	put("tmp/.cudy-rootdev", "/dev/ubiblock0_4\n");
	["cudy66_data", "metadata1", "metadata2", "bootfs1", "rootfs1", "bootfs2", "rootfs2", "uboot1", "uboot2"].forEach((n, i) => {
		put(`sys/class/ubi/ubi0_${i}/name`, `${n}\n`);
		put(`sys/class/ubi/ubi0_${i}/usable_eb_size`, "126976\n");
		put(`sys/class/ubi/ubi0_${i}/reserved_ebs`, "200\n");
		if (i < 1 || i > 2) put(`dev/ubi0_${i}`, "");
	});
	put("dev/ubiblock0_4", "");
	if (otherBlock) put("dev/ubiblock0_6", "");
	put("img/bootfs.itb", "\xd0\x0d\xfe\xed....Broadcom BCM96764/R82\0....");
	put("img/rootfs.sq", Buffer.alloc(4096, 7));
	// nobody makes the node in /dev: procd waits for the script, or is gone
	put("bin/ubiblock", `#!/bin/sh
echo "ubiblock $1 \${2##*/}" >> ${f}/calls
d=${f}/sys/class/block/ubiblock0_\${2##*_}
case "$1" in
-c) mkdir -p "$d"; echo 254:4 > "$d/dev" ;;
-r) rm -r "$d" ;;
esac
`, 0o755);
	put("bin/mknod", `#!/bin/sh
[ "$2 $3 $4" = "b 254 4" ] && : > "$1"
`, 0o755);
	put("bin/mount", `#!/bin/sh
for a; do src=$t; t=$a; done
[ -e "$src" ] || exit 32
echo "mount \${src##*/}" >> ${f}/calls
mkdir -p "$t/etc" "$t/usr/sbin" "$t/lib/preinit" "$t/usr/share/cudy"
echo version=9.9.9 > "$t/etc/cudy-release"
`, 0o755);
	put("bin/umount", "#!/bin/sh\nexit 0\n", 0o755);
	s.image("usr/bin/update-from-release.sh", (t) => t.replace(/-b "\$UBIBLK"/g, '-e "$UBIBLK"'));
	const run = (env: Record<string, string>) =>
		s.run(["sh", s.at("usr/bin/update-from-release.sh"), s.at("img/bootfs.itb"), s.at("img/rootfs.sq")], { UPD66_DETACHED: "1", REBOOT: "no", ...env });
	const slots = () => [1, 2].map((n) => /COMMITTED=([12])/.exec(readFileSync(join(f, `dev/ubi0_${n}`), "latin1"))?.[1]);
	const armed = () => readFileSync(join(f, "proc/bootstate/reset_reason"), "utf8").trim() === "1";
	return { f, put, run, calls, slots, armed };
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

describe("update-from-release.sh and the committed slot", () => {
	test("without COMMIT it is a trial: the metadata stays and the one-time boot is armed", () => {
		const r = router(true);
		expect(r.run({}).code).toBe(0);
		expect(r.slots()).toEqual(["1", "1"]);
		expect(r.armed()).toBe(true);
	});
	test("COMMIT=yes commits the new slot in both copies", () => {
		const r = router(true);
		expect(r.run({ COMMIT: "yes" }).code).toBe(0);
		expect(r.slots()).toEqual(["2", "2"]);
		expect(r.armed()).toBe(false);
	});
	test("nothing is written during a trial boot, with COMMIT=yes neither", () => {
		for (const trial of [true, false]) {
			const r = router(true);
			r.put("dev/ubi0_1", metadata(2));
			r.put("dev/ubi0_2", metadata(2));
			if (trial) r.put("tmp/cudy-trial", "1\n");
			expect(r.run({ COMMIT: "yes" }).code).toBe(1);
			expect(r.calls()).toEqual([]);
		}
	});
	test("copies that differ are repaired from the one the loader reads, then the update goes on", () => {
		for (const [copy1, copy2, fixed] of [[metadata(1), metadata(2), "ubi0_2"], ["torn", metadata(1), "ubi0_1"]] as const) {
			const r = router(true);
			r.put("dev/ubi0_1", copy1);
			r.put("dev/ubi0_2", copy2);
			expect(r.run({ DRYRUN: "1" }).code).toBe(0);
			expect(r.calls().filter((c) => c.startsWith("ubiupdatevol"))).toEqual([]);
			expect(r.run({}).code).toBe(0);
			expect(r.calls().filter((c) => c.startsWith("ubiupdatevol"))).toEqual([`ubiupdatevol ${fixed}`, "ubiupdatevol ubi0_5", "ubiupdatevol ubi0_6"]);
			expect(r.slots()).toEqual(["1", "1"]);
			expect(r.armed()).toBe(true);
		}
	});
	test("the PPPoE session is ended before the restart, which waits for that but not for ever", () => {
		for (const [ppp, polls] of [["", 1], ["wan", 3], ["wan", 100]] as const) {
			const r = router(true);
			const fake = (name: string, body: string) => r.put(`bin/${name}`, `#!/bin/sh\n${body}\n`, 0o755);
			fake("ubus", 'echo "$*"');
			fake("jsonfilter", `read -r q; [ "$q" = "call network.interface dump" ] && echo "${ppp}"`);
			fake("ifdown", `echo "ifdown $1" >> ${r.f}/calls; exit 1`);
			fake("pidof", `echo . >> ${r.f}/polls; [ $(wc -l < ${r.f}/polls) -lt ${polls} ]`);
			fake("sleep", "exit 0");
			fake("reboot", `echo "reboot $1 after $(wc -l < ${r.f}/polls | tr -d " ")" >> ${r.f}/calls`);
			expect(r.run({ REBOOT: "yes" }).code).toBe(0);
			const after = r.calls().slice(r.calls().lastIndexOf("mount ubiblock0_6") + 1);
			expect(after).toEqual([...(ppp ? ["ifdown wan"] : []), `reboot -f after ${Math.min(polls, 9)}`]);
		}
	});
	test("two bad copies: nothing is written", () => {
		const r = router(true);
		r.put("dev/ubi0_1", "torn");
		r.put("dev/ubi0_2", "torn");
		expect(r.run({}).code).toBe(1);
		expect(r.calls()).toEqual([]);
	});
});
