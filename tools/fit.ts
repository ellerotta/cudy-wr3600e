#!/usr/bin/env bun
// SPDX-License-Identifier: GPL-2.0-only
/*
 * fit.ts - the bootfs FIT of the WR3600E images, built from the port's
 * release FIT as a template so that everything U-Boot looks at (the ident
 * strings, the dangling default configuration, load and entry addresses,
 * node names) stays exactly as the release has it.
 *
 *   kernel <release.itb> <out>
 *       Write the kernel image data (the lzma'd Image) of a FIT to <out>.
 *
 *   its <release.its> <Image.lzma> <fdt.dtb> <out.its>
 *       Put our kernel and device tree (as /incbin/) and their sha256 into
 *       the decompiled release FIT (dtc -I dtb -O dts).
 *
 *   verify <release.itb> <new.itb> <Image.lzma> <fdt.dtb>
 *       Check that the new FIT carries exactly these two images with correct
 *       hashes, and that nothing else differs from the release.
 */
import { createHash } from "node:crypto";

const fail = (msg: string): never => {
	console.error("FATAL: " + msg);
	process.exit(1);
};
const read = async (p: string) => new Uint8Array(await Bun.file(p).arrayBuffer());
const sha = (x: Uint8Array) => createHash("sha256").update(x).digest();
const cstr = (d: Uint8Array, p: number) => {
	let e = p;
	while (e < d.length && d[e] !== 0) e++;
	return new TextDecoder("latin1").decode(d.subarray(p, e));
};

/** "/path/node:prop" -> value, for every property of a flattened tree. */
export function props(d: Uint8Array): Map<string, Uint8Array> {
	const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
	if (v.getUint32(0) !== 0xd00dfeed) fail("not a flattened device tree");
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

/** Replace the data and hash-1 value of one image node in dtc output. */
export function setImage(its: string, node: string, file: string, blob: Uint8Array): string {
	const re = new RegExp(`(\\t\\t${node} \\{[^]*?data = )(?:\\[[0-9a-f ]*\\]|<[0-9a-fx ]*>);([^]*?hash-1 \\{[^]*?value = )<[0-9a-fx ]+>;`);
	const m = re.exec(its);
	if (!m) fail(`image node ${node} not found`);
	const digest = sha(blob);
	const cells = Array.from({ length: 8 }, (_, i) => "0x" + digest.readUInt32BE(i * 4).toString(16).padStart(8, "0")).join(" ");
	return its.slice(0, m!.index) + m![1] + `/incbin/("${file}");` + m![2] + `<${cells}>;` +
		its.slice(m!.index + m![0].length);
}

async function kernel(itb: string, out: string) {
	const k = props(await read(itb)).get("/images/kernel:data") ?? fail("no kernel image in the FIT");
	await Bun.write(out, k);
}

async function its(inp: string, kernelPath: string, dtbPath: string, out: string) {
	let s = await Bun.file(inp).text();
	s = setImage(s, "kernel", kernelPath, await read(kernelPath));
	s = setImage(s, "fdt_96764SV1", dtbPath, await read(dtbPath));
	await Bun.write(out, s);
}

async function verify(rel: string, neu: string, kernelPath: string, dtbPath: string) {
	const a = props(await read(rel)), b = props(await read(neu));
	const k = await read(kernelPath), dtb = await read(dtbPath);
	const eq = (x?: Uint8Array, y?: Uint8Array) => !!x && !!y && Buffer.from(x).equals(Buffer.from(y));
	if (!eq(b.get("/images/kernel:data"), k)) fail("kernel image is not ours");
	if (!eq(b.get("/images/kernel/hash-1:value"), sha(k))) fail("kernel hash is wrong");
	if (!eq(b.get("/images/fdt_96764SV1:data"), dtb)) fail("fdt image is not ours");
	if (!eq(b.get("/images/fdt_96764SV1/hash-1:value"), sha(dtb))) fail("fdt hash is wrong");
	const expected = [
		"/images/fdt_96764SV1/hash-1:value", "/images/fdt_96764SV1:data",
		"/images/kernel/hash-1:value", "/images/kernel:data",
	];
	const diff = [...new Set([...a.keys(), ...b.keys()])].filter((x) => !eq(a.get(x), b.get(x))).sort();
	const extra = diff.filter((x) => !expected.includes(x));
	if (extra.length) fail(`unexpected FIT changes: ${extra.join(", ")}`);
	console.log("FIT: our kernel and device tree, hashes correct, everything else as in the release");
}

if (import.meta.main) {
	const [cmd, ...a] = Bun.argv.slice(2);
	if (cmd === "kernel" && a.length === 2) await kernel(a[0], a[1]);
	else if (cmd === "its" && a.length === 4) await its(a[0], a[1], a[2], a[3]);
	else if (cmd === "verify" && a.length === 4) await verify(a[0], a[1], a[2], a[3]);
	else {
		console.error("usage: fit.ts kernel ITB OUT | its IN.its IMAGE.lzma DTB OUT.its | verify REL.itb NEW.itb IMAGE.lzma DTB");
		process.exit(2);
	}
}
