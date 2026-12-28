// SPDX-License-Identifier: GPL-2.0-only
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync } from "node:fs";
import { sandbox } from "./sandbox.ts";

setDefaultTimeout(60000);

function platform(files: Record<string, string>, free = 9000) {
	const s = sandbox("platform-");
	s.put("proc/bcm96764_wdt_kick_secs", "600\n");
	s.put("etc/cudy-release", "version=1.2.0\n");
	s.put("proc/uptime", "400.00 1\n");
	for (const [p, body] of Object.entries(files)) s.put(p, body);
	s.fake("df", `echo "Filesystem 1K-blocks Used Available"; n=${free}; [ -e "$F/overlay/owrt25/boot.log.1" ] || n=$((n + 500)); echo "ubi 1 1 $n 1% /overlay"`);
	for (const c of ["logger", "ip", "ifstatus", "dmesg", "logread"]) s.fake(c, "exit 0");
	s.image("etc/init.d/cudy-platform");
	const call = (what: string) => s.run(["sh", "-c", `. ${s.at("etc/init.d/cudy-platform")}; ${what}; wait`]);
	const deadline = () => s.text("proc/bcm96764_wdt_kick_secs")!.trim();
	return { s, call, deadline };
}

describe("cudy-platform", () => {
	test("a trial has a deadline, a normal boot has none", () => {
		for (const [files, want] of [[{}, "0"], [{ "tmp/cudy-trial": "2\n" }, "900"]] as const) {
			const p = platform(files);
			expect(p.call("start").code).toBe(0);
			expect(p.deadline()).toBe(want);
			expect(p.s.text("tmp/cudy-trial-deadline")?.trim()).toBe(want);
			expect(existsSync(p.s.at("overlay/owrt25"))).toBe(false);
		}
	});
	test("a cpu that hangs for a minute ends in a restart", () => {
		const p = platform({
			"proc/sys/kernel/panic_on_rcu_stall": "0\n",
			"sys/module/rcupdate/parameters/rcu_cpu_stall_timeout": "21\n",
		});
		expect(p.call("start")).toEqual({ code: 0, out: "" });
		expect(p.s.text("proc/sys/kernel/panic_on_rcu_stall")).toBe("1\n");
		expect(p.s.text("sys/module/rcupdate/parameters/rcu_cpu_stall_timeout")).toBe("60\n");
		expect(p.deadline()).toBe("0");
	});
	test("/etc/cudy-keep counts for the version it names only", () => {
		for (const [keep, want] of [["1.2.0\n", "0"], ["1.1.0\n", "900"], ["", "900"]]) {
			const p = platform({ "tmp/cudy-trial": "2\n", "etc/cudy-keep": keep });
			p.call("start");
			expect(p.deadline()).toBe(want);
		}
	});
	test("the boot log leaves the last mb of the volume to the settings", () => {
		const logs = { "overlay/owrt25/boot.log": "last boot\n", "overlay/owrt25/boot.log.1": "older\n" };
		const boot = (free: number) => {
			const p = platform(logs, free);
			expect(p.call("boot")).toEqual({ code: 0, out: "" });
			return [p.s.text("overlay/owrt25/boot.log") !== null, p.s.text("overlay/owrt25/boot.log.1")];
		};
		expect(boot(9000)).toEqual([true, "last boot\n"]);
		expect(boot(900)).toEqual([true, null]);
		expect(boot(400)).toEqual([false, null]);
	});
});
