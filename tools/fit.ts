#!/usr/bin/env bun
// SPDX-License-Identifier: GPL-2.0-only
import { createHash } from "node:crypto";

export class Fatal extends Error {}
const fail = (msg: string): never => {
	throw new Fatal(msg);
};
const read = async (p: string) => new Uint8Array(await Bun.file(p).arrayBuffer());
const sha = (x: Uint8Array) => new Uint8Array(createHash("sha256").update(x).digest());
const cstr = (d: Uint8Array, p: number) => {
	let e = p;
	while (e < d.length && d[e] !== 0) e++;
	return new TextDecoder("latin1").decode(d.subarray(p, e));
};

export function props(d: Uint8Array): Map<string, Uint8Array> {
	const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
	if (d.length < 40 || v.getUint32(0) !== 0xd00dfeed) fail("not a flattened device tree");
	const offStruct = v.getUint32(8), offStr = v.getUint32(12);
	const path: string[] = [], res = new Map<string, Uint8Array>();
	for (let p = offStruct; ; ) {
		const tok = v.getUint32(p);
		p += 4;
		if (tok === 1) {
			const name = cstr(d, p);
			path.push(name);
			p = (p + name.length + 4) & ~3;
		} else if (tok === 2) {
			path.pop();
		} else if (tok === 3) {
			const len = v.getUint32(p), no = v.getUint32(p + 4);
			p += 8;
			res.set(path.join("/") + ":" + cstr(d, offStr + no), d.subarray(p, p + len));
			p = (p + len + 3) & ~3;
		} else if (tok === 9) {
			return res;
		} else if (tok !== 4) {
			fail(`bad FDT token ${tok}`);
		}
	}
}

export type Value = { s: string } | { u: number } | { b: Uint8Array; file?: string };
export type Node = [string, Value | Node][];

export const LOAD = 0x108000;
const IDENT = [
	"@(#) $imageversion: 5044p3GW_WL23D2D1GA_WLMLO1651633(BSPv1W13) $",
	"@(#) $imageversion: 5044p3GW_WL23D2D1GA_WLMLO1651633(BSPv1W13) $",
	"@(#) $imgversion: 5.04L.04p3 $",
	"@(#) $imgversion: 5.04L.04p3 $",
];

export function layout(kernel: Uint8Array, dtb: Uint8Array, timestamp: number, files?: { kernel: string; dtb: string }): Node {
	const hash = (x: Uint8Array): Node => [["value", { b: sha(x) }], ["algo", { s: "sha256" }]];
	return [
		["timestamp", { u: timestamp }],
		["description", { s: "Simple image with ATF and optional OP-TEE support" }],
		["#address-cells", { u: 1 }],
		...IDENT.map((s, i): [string, Value] => [`ident_${i + 1}`, { s }]),
		["images", [
			["kernel", [
				["description", { s: "Linux kernel" }],
				["data", { b: kernel, file: files?.kernel }],
				["type", { s: "kernel" }],
				["os", { s: "linux" }],
				["arch", { s: "arm" }],
				["compression", { s: "lzma" }],
				["load", { u: LOAD }],
				["entry", { u: LOAD }],
				["hash-1", hash(kernel)],
			]],
			["fdt_96764SV1", [
				["description", { s: "dtb" }],
				["data", { b: dtb, file: files?.dtb }],
				["type", { s: "flat_dt" }],
				["arch", { s: "arm" }],
				["compression", { s: "none" }],
				["hash-1", hash(dtb)],
			]],
		]],
		["configurations", [
			["default", { s: "conf_ub_96764SV1" }],
			["conf_lx_96764SV1", [
				["description", { s: "BRCM 63xxx linux" }],
				["kernel", { s: "kernel" }],
				["fdt", { s: "fdt_96764SV1" }],
			]],
		]],
	];
}

const isNode = (x: Value | Node): x is Node => Array.isArray(x);

export function encode(v: Value): Uint8Array {
	if ("s" in v) return new TextEncoder().encode(v.s + "\0");
	if ("u" in v) {
		const out = new Uint8Array(4);
		new DataView(out.buffer).setUint32(0, v.u);
		return out;
	}
	return v.b;
}

export function toIts(root: Node): string {
	const lines = ["/dts-v1/;", "", "/ {"];
	const walk = (n: Node, depth: number) => {
		const tab = "\t".repeat(depth);
		for (const [name, x] of n) {
			if (isNode(x)) {
				lines.push(`${tab}${name} {`);
				walk(x, depth + 1);
				lines.push(`${tab}};`);
			} else if ("s" in x) lines.push(`${tab}${name} = "${x.s}";`);
			else if ("u" in x) lines.push(`${tab}${name} = <0x${x.u.toString(16)}>;`);
			else if (x.file) lines.push(`${tab}${name} = /incbin/("${x.file}");`);
			else lines.push(`${tab}${name} = [${Buffer.from(x.b).toString("hex")}];`);
		}
	};
	walk(root, 1);
	lines.push("};", "");
	return lines.join("\n");
}

export function flatten(root: Node): Map<string, Uint8Array> {
	const res = new Map<string, Uint8Array>();
	const walk = (n: Node, path: string) => {
		for (const [name, x] of n) {
			if (isNode(x)) walk(x, `${path}/${name}`);
			else res.set(`${path}:${name}`, encode(x));
		}
	};
	walk(root, "");
	return res;
}

export function verifyFit(fit: Map<string, Uint8Array>, kernel: Uint8Array, dtb: Uint8Array) {
	const ts = fit.get(":timestamp") ?? fail("no timestamp");
	if (ts.length !== 4) fail("timestamp is not one cell");
	const want = flatten(layout(kernel, dtb, new DataView(ts.buffer, ts.byteOffset, 4).getUint32(0)));
	const eq = (x?: Uint8Array, y?: Uint8Array) => !!x && !!y && Buffer.from(x).equals(Buffer.from(y));
	const diff = [...new Set([...want.keys(), ...fit.keys()])].filter((k) => !eq(want.get(k), fit.get(k))).sort();
	if (diff.length) fail(`FIT differs from the bootfs layout: ${diff.join(", ")}`);
}

async function its(kernelPath: string, dtbPath: string, timestamp: string, out: string) {
	if (!/^[0-9]+$/.test(timestamp)) fail(`timestamp ${timestamp} is not a number`);
	const root = layout(await read(kernelPath), await read(dtbPath), Number(timestamp), { kernel: kernelPath, dtb: dtbPath });
	await Bun.write(out, toIts(root));
}

async function verify(fit: string, kernelPath: string, dtbPath: string) {
	verifyFit(props(await read(fit)), await read(kernelPath), await read(dtbPath));
	console.log("FIT: the built kernel and device tree, hashes correct, layout as the loader expects");
}

if (import.meta.main) {
	const [cmd, ...a] = Bun.argv.slice(2);
	try {
		if (cmd === "its" && a.length === 4) await its(a[0], a[1], a[2], a[3]);
		else if (cmd === "verify" && a.length === 3) await verify(a[0], a[1], a[2]);
		else {
			console.error("usage: fit.ts its IMAGE.lzma DTB TIMESTAMP OUT.its | verify NEW.itb IMAGE.lzma DTB");
			process.exit(2);
		}
	} catch (e) {
		if (!(e instanceof Fatal)) throw e;
		console.error("FATAL: " + e.message);
		process.exit(1);
	}
}
