// SPDX-License-Identifier: GPL-2.0-only
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { flash, loaderBoots, metadata, sandbox } from "./sandbox.ts";

setDefaultTimeout(60000);

const torn = Buffer.from("torn");

function router(copy1: Uint8Array, copy2: Uint8Array, trial?: 1 | 2) {
	const s = sandbox("keep-");
	flash(s, copy1, copy2);
	s.image("usr/sbin/cudy-trial-keep");
	s.put("proc/bcm96764_wdt_kick_secs", "900\n");
	if (trial) s.put("tmp/cudy-trial", `${trial}\n`);
	const keep = (env: Record<string, string> = {}, ...args: string[]) => s.run(["sh", s.at("usr/sbin/cudy-trial-keep"), ...args], env);
	const copies = () => [1, 2].map((n) => readFileSync(s.at(`dev/ubi0_${n}`)));
	return { s, keep, copies };
}

describe("cudy-trial-keep", () => {
	test("keeps the slot of the trial in both copies and clears the deadline", () => {
		const r = router(metadata(1), metadata(1), 2);
		expect(r.keep().code).toBe(1);
		expect(r.s.calls()).toEqual([]);
		expect(r.keep({}, "--yes").code).toBe(0);
		expect(r.copies()).toEqual([metadata(2), metadata(2)]);
		expect(existsSync(r.s.at("tmp/cudy-trial"))).toBe(false);
		expect(r.s.text("proc/bcm96764_wdt_kick_secs")).toBe("0\n");
	});
	test("a power cut in either write leaves a bootable slot, and the next run repairs the copies", () => {
		for (const [cut, boots] of [["1", 1], ["2", 2]] as const) {
			const r = router(metadata(1), metadata(1), 2);
			r.keep({ CUT: cut }, "--yes");
			expect(loaderBoots(r.s)).toBe(boots);
			r.s.run(["rm", r.s.at("tmp/cudy-trial"), r.s.at("calls")]);
			expect(r.keep().code).toBe(1);
			expect(r.s.calls()).toEqual([]);
			expect(r.keep({}, "--yes").code).toBe(0);
			expect(r.copies()).toEqual([metadata(boots), metadata(boots)]);
		}
	});
	test("a cut between the two writes: copy 1 is what the loader goes by", () => {
		const r = router(metadata(2), metadata(1));
		expect(r.keep({}, "--yes").code).toBe(0);
		expect(r.copies()).toEqual([metadata(2), metadata(2)]);
	});
	test("a bad second copy is repaired before the first one is touched", () => {
		const r = router(metadata(1), torn, 2);
		r.keep({ CUT: "2" }, "--yes");
		expect(r.s.calls().slice(0, 2)).toEqual(["ubiupdatevol ubi0_2", "ubiupdatevol ubi0_1"]);
		expect(loaderBoots(r.s)).toBe(1);
	});
	test("a copy with a wrong crc does not count, whatever it says", () => {
		const bad = metadata(2);
		bad[200] ^= 1;
		const r = router(bad, metadata(1));
		expect(r.keep({}, "--yes").code).toBe(0);
		expect(r.copies()).toEqual([metadata(1), metadata(1)]);
	});
	test("nothing to do on a normal boot with equal copies", () => {
		const r = router(metadata(1), metadata(1));
		expect(r.keep({}, "--yes").code).toBe(0);
		expect(r.s.calls()).toEqual([]);
	});
});
