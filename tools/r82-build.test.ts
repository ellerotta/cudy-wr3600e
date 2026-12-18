// SPDX-License-Identifier: GPL-2.0-only
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkModules, kernelExports, symvers } from "./r82-build.ts";

const dir = mkdtempSync(join(tmpdir(), "r82-build-test-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const quiet = console.log;
console.log = () => {};
afterAll(() => {
	console.log = quiet;
});

const BASE = 0xc0108000;
const PLAIN = Array.from({ length: 700 }, (_, i) => `ksym_${String(i).padStart(4, "0")}`);
const GPL = Array.from({ length: 500 }, (_, i) => `gsym_${String(i).padStart(4, "0")}`);
const crcOf = (n: string) => ([...n].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0, 7) ^ 0x5a5a0000) >>> 0;

function image(): Uint8Array {
	const names = [...PLAIN, ...GPL];
	let seed = 1;
	const order = names.map((n) => [n, (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0)] as const)
		.sort((a, b) => a[1] - b[1]).map(([n]) => n);
	const junk = Buffer.alloc(0x2000, 0xff);
	const strs: number[] = [0];
	const at = new Map<string, number>();
	for (const n of [...order, "TEST_NS"]) {
		at.set(n, junk.length + strs.length);
		strs.push(...Buffer.from(n + "\0"));
	}
	while (strs.length % 4) strs.push(0);
	const tab = junk.length + strs.length;
	const out = Buffer.alloc(tab + names.length * 16 + 64, 0xff);
	junk.copy(out);
	Buffer.from(strs).copy(out, junk.length);
	names.forEach((n, i) => {
		const o = tab + 12 * i;
		out.writeUInt32LE(BASE + 0x100 + 4 * i, o);
		out.writeUInt32LE(BASE + at.get(n)!, o + 4);
		out.writeUInt32LE(BASE + (n === "gsym_0007" ? at.get("TEST_NS")! : junk.length), o + 8);
		out.writeUInt32LE(crcOf(n), tab + 12 * names.length + 4 * i);
	});
	return out;
}

function ko(o: { imports: [string, number][]; undef?: string[]; vermagic?: string; exports?: [string, number][] }): Uint8Array {
	const secs: { name: string; type: number; data: Buffer; link?: number }[] = [
		{ name: "", type: 0, data: Buffer.alloc(0) },
	];
	const versions = Buffer.alloc(64 * o.imports.length);
	o.imports.forEach(([n, c], i) => {
		versions.writeUInt32LE(c, 64 * i);
		versions.write(n, 64 * i + 4);
	});
	secs.push({ name: "__versions", type: 1, data: versions });
	secs.push({ name: ".modinfo", type: 1, data: Buffer.from(`license=GPL\0vermagic=${o.vermagic ?? "6.6.93 SMP mod_unload modversions ARMv7 p2v8 "}\0`) });
	secs.push({ name: ".gnu.linkonce.this_module", type: 1, data: Buffer.alloc(576) });
	const exp = o.exports ?? [];
	const crcIdx = secs.length;
	if (exp.length) {
		const crcs = Buffer.alloc(4 * exp.length);
		exp.forEach(([, c], i) => crcs.writeUInt32LE(c, 4 * i));
		secs.push({ name: "__kcrctab", type: 1, data: crcs });
		secs.push({ name: "__ksymtab_strings", type: 1, data: Buffer.from(exp.map(([n]) => n + "\0").join("")) });
	}
	const syms: [string, number, number][] = [
		...(o.undef ?? o.imports.map(([n]) => n)).map((n) => [n, 0, 0] as [string, number, number]),
		...exp.map(([n], i) => [`__crc_${n}`, 4 * i, crcIdx] as [string, number, number]),
	];
	let strtab = "\0";
	const symtab = Buffer.alloc(16 * (syms.length + 1));
	syms.forEach(([n, v, sh], i) => {
		symtab.writeUInt32LE(strtab.length, 16 * (i + 1));
		symtab.writeUInt32LE(v, 16 * (i + 1) + 4);
		symtab[16 * (i + 1) + 12] = 0x10;
		symtab.writeUInt16LE(sh, 16 * (i + 1) + 14);
		strtab += n + "\0";
	});
	secs.push({ name: ".symtab", type: 2, data: symtab, link: secs.length + 1 });
	secs.push({ name: ".strtab", type: 3, data: Buffer.from(strtab) });
	let shstr = "";
	const nameOff = secs.map((s) => {
		const p = shstr.length;
		shstr += s.name + "\0";
		return p;
	});
	nameOff.push(shstr.length);
	shstr += ".shstrtab\0";
	secs.push({ name: ".shstrtab", type: 3, data: Buffer.from(shstr) });
	const offs: number[] = [];
	let p = 52;
	for (const s of secs) {
		offs.push(p);
		p += (s.data.length + 3) & ~3;
	}
	const out = Buffer.alloc(p + 40 * secs.length);
	out.set([0x7f, 0x45, 0x4c, 0x46, 1, 1, 1]);
	out.writeUInt16LE(1, 16);
	out.writeUInt16LE(40, 18);
	out.writeUInt32LE(p, 0x20);
	out.writeUInt16LE(40, 0x2e);
	out.writeUInt16LE(secs.length, 0x30);
	out.writeUInt16LE(secs.length - 1, 0x32);
	secs.forEach((s, i) => {
		s.data.copy(out, offs[i]);
		const h = p + 40 * i;
		out.writeUInt32LE(nameOff[i], h);
		out.writeUInt32LE(s.type, h + 4);
		out.writeUInt32LE(offs[i], h + 16);
		out.writeUInt32LE(s.data.length, h + 20);
		out.writeUInt32LE(s.link ?? 0, h + 24);
	});
	return out;
}

const imagePath = join(dir, "Image");
writeFileSync(imagePath, image());

function modDir(name: string, mods: Record<string, Uint8Array>) {
	const d = join(dir, name);
	mkdirSync(d);
	for (const [f, b] of Object.entries(mods)) writeFileSync(join(d, f), b);
	return d;
}

describe("kernel export table", () => {
	test("finds every export with its CRC, GPL part and namespace", () => {
		const e = kernelExports(readFileSync(imagePath));
		expect(e.size).toBe(1200);
		expect(e.get("ksym_0123")).toEqual([crcOf("ksym_0123"), "EXPORT_SYMBOL", ""]);
		expect(e.get("gsym_0499")).toEqual([crcOf("gsym_0499"), "EXPORT_SYMBOL_GPL", ""]);
		expect(e.get("gsym_0007")).toEqual([crcOf("gsym_0007"), "EXPORT_SYMBOL_GPL", "TEST_NS"]);
	});
	test("refuses an image without a table", () => {
		expect(() => kernelExports(Buffer.alloc(0x10000, 0xff))).toThrow(/no __ksymtab/);
	});
});

describe("symvers", () => {
	test("kernel and module exports, every release import confirmed", async () => {
		const d = modDir("rel-ok", {
			"enet.ko": ko({ imports: [["ksym_0001", crcOf("ksym_0001")]], exports: [["sf2_mdio_read", 0x1234abcd]] }),
			"user.ko": ko({ imports: [["sf2_mdio_read", 0x1234abcd], ["gsym_0002", crcOf("gsym_0002")]] }),
		});
		const out = join(dir, "ok.symvers");
		await symvers(out, imagePath, [d], 2);
		const lines = readFileSync(out, "utf8").split("\n");
		expect(lines).toContain(`0x${crcOf("ksym_0400").toString(16).padStart(8, "0")}\tksym_0400\tvmlinux\tEXPORT_SYMBOL\t`);
		expect(lines).toContain(`0x${crcOf("gsym_0007").toString(16).padStart(8, "0")}\tgsym_0007\tvmlinux\tEXPORT_SYMBOL_GPL\tTEST_NS`);
		expect(lines).toContain("0x1234abcd\tsf2_mdio_read\tenet\tEXPORT_SYMBOL\t");
	});
	test("a release import that disagrees with the kernel table is fatal", async () => {
		const d = modDir("rel-bad", { "a.ko": ko({ imports: [["ksym_0001", crcOf("ksym_0001") ^ 1]] }) });
		await expect(symvers(join(dir, "bad.symvers"), imagePath, [d], 0)).rejects.toThrow(/ksym_0001: exported by vmlinux/);
	});
	test("too few imports confirmed by the kernel table is fatal", async () => {
		const d = modDir("rel-few", { "a.ko": ko({ imports: [["ksym_0001", crcOf("ksym_0001")]] }) });
		await expect(symvers(join(dir, "few.symvers"), imagePath, [d])).rejects.toThrow(/only 1 module imports/);
	});
});

describe("check-modules", () => {
	const sv = join(dir, "check.symvers");
	writeFileSync(sv, `0x00000011\tmodule_layout\tvmlinux\tEXPORT_SYMBOL\t\n0x00000022\tnapi_build_skb\tvmlinux\tEXPORT_SYMBOL\t\n`);
	const ref = join(dir, "ref.ko");
	writeFileSync(ref, ko({ imports: [["module_layout", 0x11]], undef: [] }));
	const mod = (name: string, b: Uint8Array) => {
		const p = join(dir, name);
		writeFileSync(p, b);
		return p;
	};
	test("a module with release CRCs only passes", async () => {
		const m = mod("good.ko", ko({ imports: [["module_layout", 0x11], ["napi_build_skb", 0x22]], undef: ["napi_build_skb"] }));
		await checkModules(ref, sv, [m]);
	});
	test("an undefined symbol without a __versions entry is refused", async () => {
		const m = mod("bare.ko", ko({ imports: [["module_layout", 0x11]], undef: ["napi_build_skb"] }));
		await expect(checkModules(ref, sv, [m])).rejects.toThrow(/imports without a CRC: napi_build_skb/);
	});
	test("a CRC the release kernel does not have is refused", async () => {
		const m = mod("crc.ko", ko({ imports: [["napi_build_skb", 0x23]] }));
		await expect(checkModules(ref, sv, [m])).rejects.toThrow(/not a release CRC/);
	});
	test("another vermagic is refused", async () => {
		const m = mod("magic.ko", ko({ imports: [["module_layout", 0x11]], undef: [], vermagic: "6.6.93 SMP preempt" }));
		await expect(checkModules(ref, sv, [m])).rejects.toThrow(/vermagic/);
	});
});
