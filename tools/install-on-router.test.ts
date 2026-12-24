// SPDX-License-Identifier: GPL-2.0-only
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { metadata, sandbox } from "./sandbox.ts";

setDefaultTimeout(60000);

const SCRIPT = readFileSync(join(import.meta.dir, "install-on-router.sh"), "utf8");

/** stock in slot 1, slot 2 free to write */
function stock(free: number, names = ["", "metadata1", "metadata2", "bootfs1", "rootfs1", "bootfs2", "rootfs2", "uboot1", "uboot2"]) {
	const s = sandbox("install-");
	s.put("proc/device-tree/model", "Broadcom BCM96764/R82\0");
	s.put("proc/cmdline", s.local("root=/dev/ubiblock0_4 ubi.block=0,4\n"));
	s.put("proc/bootstate/reset_reason", "34");
	s.put("sys/class/ubi/ubi0/avail_eraseblocks", `${free}\n`);
	names.forEach((n, i) => {
		if (!n) return;
		s.put(`sys/class/ubi/ubi0_${i}/name`, `${n}\n`);
		s.put(`sys/class/ubi/ubi0_${i}/usable_eb_size`, "126976\n");
		s.put(`sys/class/ubi/ubi0_${i}/reserved_ebs`, "200\n");
		s.put(`dev/ubi0_${i}`, i < 3 ? metadata(1) : "");
	});
	s.put("img/bootfs.itb", "\xd0\x0d\xfe\xed....Broadcom BCM96764/R82\0....");
	s.put("img/rootfs.sq", Buffer.alloc(4096, 7));
	s.fake("bcm_bootstate", 'case "$1" in +*) echo "commit $1" >> "$F/calls" ;; *) echo "rd_metadata: committed 1 valid 1,2"; echo "  Booted Partition: First" ;; esac');
	s.fake("ubiupdatevol", 'echo "write ${1##*/}" >> "$F/calls"; cp "$2" "$1"');
	s.put("install.sh", s.local(SCRIPT));
	const run = (env: Record<string, string> = {}) =>
		s.run(["sh", s.at("install.sh"), s.at("img/bootfs.itb"), s.at("img/rootfs.sq")], { REBOOT: "no", ...env });
	return { s, run };
}

describe("install-on-router.sh", () => {
	test("boots the new slot once unless COMMIT=yes asks for more", () => {
		const t = stock(60);
		expect(t.run()).toMatchObject({ code: 0 });
		expect(t.s.calls()).toEqual(["write ubi0_5", "write ubi0_6"]);
		expect(t.s.text("proc/bootstate/reset_reason")).toBe("1\n");
		const c = stock(60);
		expect(c.run({ COMMIT: "yes" }).code).toBe(0);
		expect(c.s.calls()).toEqual(["write ubi0_5", "write ubi0_6", "commit +2"]);
		expect(c.s.text("proc/bootstate/reset_reason")).toBe("34");
	});
	test("refuses before writing when the settings volume would not fit", () => {
		const t = stock(33);
		expect(t.run().code).toBe(1);
		expect(t.s.calls()).toEqual([]);
		const again = stock(0, ["cudy66_data", "metadata1", "metadata2", "bootfs1", "rootfs1", "bootfs2", "rootfs2", "uboot1", "uboot2"]);
		expect(again.run()).toMatchObject({ code: 0 });
	});
});
