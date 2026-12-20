// SPDX-License-Identifier: GPL-2.0-only
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { props, setImage, verifyFit } from "./fit.ts";

type Node = { [name: string]: Uint8Array | Node };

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
		for (const [k, v] of Object.entries(n)) {
			if (!(v instanceof Uint8Array)) continue;
			let off = strings.join("").length;
			if (!strings.includes(k + "\0")) strings.push(k + "\0");
			else off = strings.join("").indexOf(k + "\0");
			words.push(3, v.length, off);
			bytes(v);
		}
		for (const [k, v] of Object.entries(n)) if (!(v instanceof Uint8Array)) walk(k, v);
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

const sha = (x: Uint8Array) => new Uint8Array(createHash("sha256").update(x).digest());
const enc = (s: string) => new TextEncoder().encode(s + "\0");
const fit = (k: Uint8Array, dtb: Uint8Array, desc = "release") =>
	fdt({
		description: enc(desc),
		images: {
			kernel: { data: k, load: new Uint8Array([0, 0x10, 0x80, 0]), "hash-1": { value: sha(k) } },
			fdt_96764SV1: { data: dtb, "hash-1": { value: sha(dtb) } },
		},
	});
const relK = new Uint8Array([1, 2, 3, 4, 5]), relD = new Uint8Array([9, 9]);
const k = new Uint8Array([7, 7, 7]), dtb = new Uint8Array([8, 8, 8, 8, 8]);

describe("verify", () => {
	test("our kernel and tree in the release FIT pass", () => {
		expect(() => verifyFit(props(fit(relK, relD)), props(fit(k, dtb)), k, dtb)).not.toThrow();
	});
	test("any other change to the release FIT is refused", () => {
		expect(() => verifyFit(props(fit(relK, relD)), props(fit(k, dtb, "ours")), k, dtb)).toThrow(/unexpected FIT changes: :description/);
	});
	test("a kernel other than the one given is refused", () => {
		expect(() => verifyFit(props(fit(relK, relD)), props(fit(relK, dtb)), k, dtb)).toThrow(/kernel image is not ours/);
	});
	test("not a device tree", () => {
		expect(() => props(new Uint8Array(64))).toThrow(/not a flattened device tree/);
	});
});

describe("its", () => {
	const its = "/ {\n\timages {\n\t\tkernel {\n\t\t\tdata = [01 02];\n\t\t\thash-1 {\n\t\t\t\tvalue = <0x1 0x2>;\n\t\t\t};\n\t\t};\n\t};\n};\n";
	test("the data becomes an incbin and the hash the sha256 of the file", () => {
		const out = setImage(its, "kernel", "Image.lzma", new Uint8Array([0x61, 0x62, 0x63]));
		expect(out).toContain('data = /incbin/("Image.lzma");');
		expect(out).toContain("value = <0xba7816bf 0x8f01cfea 0x414140de 0x5dae2223 0xb00361a3 0x96177a9c 0xb410ff61 0xf20015ad>;");
	});
	test("a missing image node is an error", () => {
		expect(() => setImage(its, "fdt_96764SV1", "x.dtb", new Uint8Array(1))).toThrow(/image node fdt_96764SV1 not found/);
	});
});
