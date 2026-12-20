// SPDX-License-Identifier: GPL-2.0-only
import { describe, expect, test } from "bun:test";
import { encode, layout, type Node, props, toIts, verifyFit } from "./fit.ts";

function fdt(root: Node): Uint8Array {
	const strings: string[] = [];
	const words: number[] = [];
	const bytes = (b: Uint8Array) => {
		const padded = new Uint8Array((b.length + 3) & ~3);
		padded.set(b);
		const v = new DataView(padded.buffer);
		for (let i = 0; i < padded.length; i += 4) words.push(v.getUint32(i));
	};
	const walk = (name: string, n: Node) => {
		words.push(1);
		bytes(new TextEncoder().encode(name + "\0"));
		for (const [k, x] of n) {
			if (Array.isArray(x)) continue;
			let off = strings.join("").length;
			if (!strings.includes(k + "\0")) strings.push(k + "\0");
			else off = strings.join("").indexOf(k + "\0");
			const v = encode(x);
			words.push(3, v.length, off);
			bytes(v);
		}
		for (const [k, x] of n) if (Array.isArray(x)) walk(k, x);
		words.push(2);
	};
	walk("", root);
	words.push(9);
	const str = new TextEncoder().encode(strings.join(""));
	const offStruct = 40, offStr = offStruct + words.length * 4;
	const out = new Uint8Array(offStr + str.length);
	const v = new DataView(out.buffer);
	[0xd00dfeed, out.length, offStruct, offStr, 40, 17, 16, 0, str.length, words.length * 4].forEach((x, i) => v.setUint32(i * 4, x));
	words.forEach((w, i) => v.setUint32(offStruct + i * 4, w));
	out.set(str, offStr);
	return out;
}

const k = new Uint8Array([0x61, 0x62, 0x63]), dtb = new Uint8Array([8, 8, 8, 8, 8]);

function edit(root: Node, path: string[], f: (n: Node) => void): Node {
	const copy = structuredClone(root);
	let n = copy;
	for (const p of path) n = n.find(([name]) => name === p)?.[1] as Node;
	f(n);
	return copy;
}

describe("verify", () => {
	test("the layout with our kernel and tree passes, whatever the timestamp", () => {
		expect(() => verifyFit(props(fdt(layout(k, dtb, 1234))), k, dtb)).not.toThrow();
	});
	test("another load address is refused", () => {
		const bad = edit(layout(k, dtb, 1), ["images", "kernel"], (n) => n.splice(6, 1, ["load", { u: 0x8000 }]));
		expect(() => verifyFit(props(fdt(bad)), k, dtb)).toThrow(/differs from the bootfs layout: \/images\/kernel:load$/);
	});
	test("an extra configuration is refused", () => {
		const bad = edit(layout(k, dtb, 1), ["configurations"], (n) => n.push(["conf_x", [["kernel", { s: "kernel" }]]]));
		expect(() => verifyFit(props(fdt(bad)), k, dtb)).toThrow(/\/configurations\/conf_x:kernel/);
	});
	test("a kernel other than the one given is refused", () => {
		expect(() => verifyFit(props(fdt(layout(new Uint8Array([1]), dtb, 1))), k, dtb)).toThrow(/\/images\/kernel\/hash-1:value, \/images\/kernel:data/);
	});
	test("not a device tree", () => {
		expect(() => props(new Uint8Array(64))).toThrow(/not a flattened device tree/);
	});
});

describe("its", () => {
	const its = toIts(layout(k, dtb, 0x6b04d380, { kernel: "/w/Image.lzma", dtb: "/w/R82.dtb" }));
	test("the images are incbins and the hashes the sha256 of the files", () => {
		expect(its).toContain('\t\t\tdata = /incbin/("/w/Image.lzma");\n');
		expect(its).toContain("\t\t\t\tvalue = [ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad];\n");
	});
	test("load, entry and the dangling default configuration are the loader's", () => {
		expect(its).toContain("\t\t\tload = <0x108000>;\n\t\t\tentry = <0x108000>;\n");
		expect(its).toContain('\t\tdefault = "conf_ub_96764SV1";\n');
		expect(its).toContain("\ttimestamp = <0x6b04d380>;\n");
	});
});
