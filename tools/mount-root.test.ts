// SPDX-License-Identifier: GPL-2.0-only
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, symlinkSync } from "node:fs";
import { sandbox } from "./sandbox.ts";

setDefaultTimeout(30000);

/** preinit on a router whose settings volume holds a login and two boot logs */
function router(volume = true, sizes = { free: 60, rootfs1: 200, rootfs2: 200 }) {
	const s = sandbox("mr-");
	s.put("proc/mounts", s.local("tmpfs /tmp tmpfs rw 0 0\n"));
	s.put("proc/filesystems", "nodev\tubifs\n");
	s.put("sys/class/ubi/ubi0/avail_eraseblocks", `${sizes.free}\n`);
	s.put("sys/class/ubi/ubi0/eraseblock_size", "126976\n");
	s.put("sys/class/ubi/ubi0_4/name", "rootfs1\n");
	s.put("sys/class/ubi/ubi0_4/reserved_ebs", `${sizes.rootfs1}\n`);
	s.put("sys/class/ubi/ubi0_6/name", "rootfs2\n");
	s.put("sys/class/ubi/ubi0_6/reserved_ebs", `${sizes.rootfs2}\n`);
	if (volume) {
		s.put("sys/class/ubi/ubi0_0/name", "cudy66_data\n");
		s.put("overlay/owrt25/upper/etc/shadow", "secret\n");
		s.put("overlay/owrt25/boot.log", "log\n");
		s.put("overlay/owrt25/boot.log.1", "log\n");
		s.put("overlay/upper/etc/shadow", "old secret\n");
	}
	s.put("usr/libexec/cudy-overlay-tidy", 'echo tidy >> "$F/calls"\n'.replace("$F", s.f));
	s.fake("ubimkvol", `echo "ubimkvol $5" >> "$F/calls"; mkdir -p "$F/sys/class/ubi/ubi0_0"; echo cudy66_data > "$F/sys/class/ubi/ubi0_0/name"`);
	// UBIFS: how the volume mounts (rw, ro, no). OVERLAY: what overlayfs makes of an upper directory on it
	s.fake("mount", `a="$*"
case "$a" in
*"-t ubifs -o rw"*) [ "\${UBIFS:-rw}" = rw ] || exit 1; echo "ubifs rw" >> "$F/calls" ;;
*"-t ubifs -o ro"*) [ "$UBIFS" = ro ] || exit 1; echo "ubifs ro" >> "$F/calls" ;;
*"-t overlay"*)
	case "$a" in
	*upperdir=$F/overlay/*) [ "$OVERLAY" != ro ] || [ -e "$F/ram" ] || { echo "overlayfs:$F/overlay $F/mnt overlay ro,noatime 0 0" >> "$F/proc/mounts"; exit 0; } ;;
	esac
	echo "$a" | sed "s,$F,,g; s,.*lowerdir=\\([^,]*\\)\\,upperdir=\\([^,]*\\).*,lower \\1 upper \\2," >> "$F/calls" ;;
*"tmpfs $F/overlay") : > "$F/ram"; echo "ram overlay" >> "$F/calls" ;;
esac`);
	s.fake("umount", `grep -v "/mnt overlay" "$F/proc/mounts" > "$F/m"; mv "$F/m" "$F/proc/mounts"`);
	s.fake("pivot_root", "exit 0");
	// FULL: "logs" is full until the boot logs are gone, "yes" stays full
	s.fake("df", `n=9000; case "$FULL" in yes) n=0 ;; logs) [ ! -e "$F/overlay/owrt25/boot.log.1" ] || n=0 ;; esac
echo "Filesystem 1K-blocks Used Available"; echo "/dev/ubi0_0 1 1 $n 1% /overlay"`);
	s.fake("touch", `[ -z "$NOTOUCH" ] || exit 1; exec /usr/bin/touch "$@"`);
	s.image("lib/preinit/80_mount_root");
	const boot = (env: Record<string, string> = {}) => s.run(["sh", "-c",
		`boot_hook_add() { :; }; boot_run_hook() { :; }; mount_root() { echo "mount_root $1" >> ${s.f}/calls; }; compose_rootfs_mount_options() { :; }
. ${s.at("lib/preinit/80_mount_root")}; do_mount_root`], env);
	const overlays = () => s.calls().filter((c) => c.startsWith("lower"));
	const state = () => s.text("tmp/cudy-overlay")?.trim();
	return { s, boot, overlays, state };
}
const NORMAL = ["lower / upper /overlay/owrt25/upper"];

describe("80_mount_root", () => {
	test("a volume with room: the saved settings, tidied for the version", () => {
		const r = router();
		expect(r.boot()).toEqual({ code: 0, out: "" });
		expect(r.state()).toBe("ok");
		expect(r.overlays()).toEqual(NORMAL);
		expect(r.s.calls()).toContain("tidy");
		expect(existsSync(r.s.at("overlay/owrt25/boot.log"))).toBe(true);
	});
	test("a full volume loses its boot logs first", () => {
		const r = router();
		r.boot({ FULL: "logs" });
		expect(r.state()).toBe("ok");
		expect(r.overlays()).toEqual(NORMAL);
		expect(existsSync(r.s.at("overlay/owrt25/boot.log.1"))).toBe(false);
		expect(r.s.text("overlay/owrt25/upper/etc/shadow")).toBe("secret\n");
	});
	test("a volume that stays full still gives the saved settings", () => {
		const r = router();
		r.boot({ FULL: "yes" });
		expect(r.state()).toBe("full");
		expect(r.overlays()).toEqual(NORMAL);
		expect(r.s.text("dev/kmsg")).toContain("FULL");
	});
	test("a volume that takes no file although it has room", () => {
		const r = router();
		r.boot({ NOTOUCH: "1" });
		expect(r.state()).toBe("full");
		expect(r.overlays()).toEqual(NORMAL);
	});
	test("no room for the overlay's work directory, or a volume that only mounts read-only: saved settings below a ram layer", () => {
		for (const env of [{ FULL: "yes", OVERLAY: "ro" }, { UBIFS: "ro" }]) {
			const r = router();
			r.boot(env);
			expect(r.state()).toBe("readonly");
			expect(r.overlays()).toEqual(["lower /overlay/owrt25/upper:/ upper /tmp/.cudy-overlay-ram/upper"]);
			expect(r.s.calls()).not.toContain("ram overlay");
		}
	});
	test("only a volume that does not mount leaves the settings in ram", () => {
		const r = router();
		r.boot({ UBIFS: "no" });
		expect(r.state()).toBe("ram");
		expect(r.s.calls()).toContain("ram overlay");
		expect(r.s.calls()).not.toContain("tidy");
	});
	test("an interrupted factory reset is finished: both settings layers go, hidden files too", () => {
		const r = router();
		symlinkSync("1", r.s.at("overlay/.fs_state"));
		r.s.put("overlay/.hidden/key", "secret\n");
		r.boot();
		for (const p of ["overlay/upper", "overlay/owrt25/upper/etc", "overlay/.hidden", "overlay/.fs_state"]) expect(existsSync(r.s.at(p))).toBe(false);
		expect(r.state()).toBe("ok");
		expect(r.s.text("tmp/.cudy-seeded")).toBeNull();
		const n = router();
		symlinkSync("2", n.s.at("overlay/.fs_state"));
		n.boot();
		expect(n.s.text("overlay/owrt25/upper/etc/shadow")).toBe("secret\n");
	});
	test("a new volume takes the free flash but what the smaller slot needs to grow", () => {
		for (const [sizes, lebs] of [
			[{ free: 90, rootfs1: 184, rootfs2: 213 }, 45],
			[{ free: 400, rootfs1: 213, rootfs2: 213 }, 128],
			[{ free: 34, rootfs1: 184, rootfs2: 213 }, 34],
		] as const) {
			const r = router(false, sizes);
			r.boot();
			expect(r.s.calls()[0]).toBe(`ubimkvol ${lebs * 126976}`);
			expect(r.state()).toBe("ok");
		}
		const r = router(false, { free: 33, rootfs1: 200, rootfs2: 200 });
		r.boot();
		expect(r.state()).toBe("ram");
		expect(r.s.calls().some((c) => c.startsWith("ubimkvol"))).toBe(false);
	});
	test("a volume whose file system may grow takes the flash that became free, before it is mounted", () => {
		for (const [free, most, lebs] of [[182, 998, 380], [182, 300, 300], [182, 230, 0], [39, 998, 0], [10, 998, 0]] as const) {
			const r = router(true, { free, rootfs1: 197, rootfs2: 213 });
			const sb = Buffer.alloc(4096);
			sb.writeUInt32LE(0x06101831, 0);
			sb.writeUInt32LE(most, 44);
			r.s.put("dev/ubi0_0", sb);
			r.s.put("sys/class/ubi/ubi0_0/reserved_ebs", "230\n");
			r.s.fake("ubirsvol", `echo "ubirsvol $3 $5" >> "$F/calls"; exit \${NOGROW:-0}`);
			expect(r.boot({ NOGROW: most === 300 ? "1" : "0" }).out).toBe("");
			expect(r.s.calls().slice(0, lebs ? 2 : 1)).toEqual([...(lebs ? [`ubirsvol 0 ${lebs * 126976}`] : []), "ubifs rw"]);
			expect(r.state()).toBe("ok");
			expect(r.overlays()).toEqual(NORMAL);
		}
	});
});
