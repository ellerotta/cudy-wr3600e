#!/usr/bin/env bun
// SPDX-License-Identifier: GPL-2.0-only
/*
 * r82-build.ts - helpers for tools/build_r82_from_release.sh (the WR3600E
 * repack build). build.sh copies this file into the port tree as
 * tools/r82/r82-build.ts.
 *
 *   symvers <module dir> <out Module.symvers>
 *       Every release module records the CRC of each symbol it imports in
 *       __versions (struct modversion_info: u32 crc + char name[60] on 32-bit
 *       ARM). Collect them all; they are the CRCs the running release kernel
 *       checks against, so a module built with them loads with plain insmod.
 *
 *   check-modules <reference.ko> <Module.symvers> <new.ko>...
 *       The new modules must look exactly like the release modules to the
 *       kernel: same vermagic, same struct module size, every import with a
 *       release CRC.
 *
 *   fit-its <release.its> <r82.dtb> <out.its>
 *       Put the R82 dtb (as /incbin/) and its sha256 into the fdt image of the
 *       decompiled release FIT. The kernel image node stays byte-identical.
 *
 *   fit-verify <release.itb> <new.itb> <r82.dtb>
 *       Check that only the fdt image and its hash changed.
 */
import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { join } from "node:path";

const fail = (msg: string): never => {
	console.error("FATAL: " + msg);
	process.exit(1);
};
const read = async (p: string) => new Uint8Array(await Bun.file(p).arrayBuffer());
const cstr = (d: Uint8Array, p: number) => {
	let e = p;
	while (e < d.length && d[e] !== 0) e++;
	return new TextDecoder("latin1").decode(d.subarray(p, e));
};

/** Section name -> contents of a 32-bit little-endian ELF file. */
function sections(path: string, d: Uint8Array): Map<string, Uint8Array> {
	if (d[0] !== 0x7f || d[1] !== 0x45 || d[2] !== 0x4c || d[3] !== 0x46 || d[4] !== 1) fail(`${path}: not a 32-bit ELF`);
	const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
	const shoff = v.getUint32(0x20, true), shentsize = v.getUint16(0x2e, true);
	const shnum = v.getUint16(0x30, true), shstrndx = v.getUint16(0x32, true);
	const hdr = Array.from({ length: shnum }, (_, i) => {
		const o = shoff + i * shentsize;
		return { name: v.getUint32(o, true), offset: v.getUint32(o + 16, true), size: v.getUint32(o + 20, true) };
	});
	const strtab = hdr[shstrndx].offset;
	return new Map(hdr.map((h) => [cstr(d, strtab + h.name), d.subarray(h.offset, h.offset + h.size)]));
}

function* versions(v: Uint8Array): Generator<[number, string]> {
	const dv = new DataView(v.buffer, v.byteOffset, v.byteLength);
	for (let i = 0; i + 64 <= v.length; i += 64) yield [dv.getUint32(i, true), cstr(v.subarray(i + 4, i + 64), 0)];
}

const modinfo = (s: Map<string, Uint8Array>) =>
	new Map(new TextDecoder("latin1").decode(s.get(".modinfo")).split("\0").filter((x) => x.includes("="))
		.map((x) => [x.slice(0, x.indexOf("=")), x.slice(x.indexOf("=") + 1)]));

async function symvers(dir: string, out: string) {
	const crc = new Map<string, number>();
	for (const f of readdirSync(dir).filter((f) => f.endsWith(".ko")).sort()) {
		const p = join(dir, f);
		for (const [c, n] of versions(sections(p, await read(p)).get("__versions") ?? new Uint8Array())) {
			if (!crc.has(n)) crc.set(n, c);
			else if (crc.get(n) !== c) fail(`CRC conflict for ${n}`);
		}
	}
	const names = [...crc.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
	await Bun.write(out, names.map((n) => `0x${crc.get(n)!.toString(16).padStart(8, "0")}\t${n}\tvmlinux\tEXPORT_SYMBOL_GPL\t\n`).join(""));
	console.log(`${crc.size} symbols`);
}

async function checkModules(ref: string, symversFile: string, mods: string[]) {
	const known = new Map((await Bun.file(symversFile).text()).split("\n").filter(Boolean)
		.map((l) => l.split("\t")).map(([c, n]) => [n, parseInt(c, 16)]));
	const r = sections(ref, await read(ref));
	const refMagic = modinfo(r).get("vermagic");
	for (const m of mods) {
		const s = sections(m, await read(m));
		const magic = modinfo(s).get("vermagic");
		if (magic !== refMagic) fail(`${m}: vermagic "${magic}" != "${refMagic}"`);
		if (s.get(".gnu.linkonce.this_module")?.length !== r.get(".gnu.linkonce.this_module")?.length)
			fail(`${m}: struct module size differs from the release modules`);
		const v = s.get("__versions") ?? new Uint8Array();
		for (const [c, n] of versions(v))
			if (known.get(n) !== c) fail(`${m}: import ${n} has CRC 0x${c.toString(16)}, not a release CRC`);
		console.log(`${m.split("/").pop()}: vermagic "${magic}", ${v.length / 64} imports, all with release CRCs`);
	}
}

async function fitIts(its: string, dtb: string, out: string) {
	let s = await Bun.file(its).text();
	const blob = await read(dtb);
	const m = /(fdt_96764SV1 \{.*?data = )\[[0-9a-f ]+\];(.*?hash-1 \{.*?value = )<[0-9a-fx ]+>;/s.exec(s);
	if (!m) fail("fdt node not found");
	const digest = createHash("sha256").update(blob).digest();
	const words = Array.from({ length: 8 }, (_, i) => "0x" + digest.readUInt32BE(i * 4).toString(16).padStart(8, "0")).join(" ");
	s = s.slice(0, m!.index) + m![1] + `/incbin/("${dtb}");` + m![2] + `<${words}>;` + s.slice(m!.index + m![0].length);
	await Bun.write(out, s);
}

/** "/path/node:prop" -> value, for every property of a flattened tree. */
function props(d: Uint8Array): Map<string, Uint8Array> {
	const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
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

async function fitVerify(rel: string, neu: string, dtbPath: string) {
	const a = props(await read(rel)), b = props(await read(neu)), dtb = await read(dtbPath);
	const eq = (x?: Uint8Array, y?: Uint8Array) => !!x && !!y && Buffer.from(x).equals(Buffer.from(y));
	const sha = (x: Uint8Array) => createHash("sha256").update(x).digest();
	const k = "/images/kernel:data";
	if (!eq(a.get(k), b.get(k))) fail("kernel image changed");
	if (!eq(b.get("/images/fdt_96764SV1:data"), dtb)) fail("fdt image is not the R82 dtb");
	if (!eq(b.get("/images/fdt_96764SV1/hash-1:value"), sha(dtb))) fail("fdt hash is wrong");
	if (!eq(b.get("/images/kernel/hash-1:value"), sha(b.get(k)!))) fail("kernel hash is wrong");
	const diff = [...new Set([...a.keys(), ...b.keys()])].filter((x) => !eq(a.get(x), b.get(x))).sort();
	if (diff.join() !== "/images/fdt_96764SV1/hash-1:value,/images/fdt_96764SV1:data") fail(`unexpected FIT changes: ${diff.join(", ")}`);
	console.log("FIT: kernel data + hash identical to the release; only the fdt image and its hash differ");
}

const [cmd, ...a] = Bun.argv.slice(2);
if (cmd === "symvers" && a.length === 2) await symvers(a[0], a[1]);
else if (cmd === "check-modules" && a.length >= 3) await checkModules(a[0], a[1], a.slice(2));
else if (cmd === "fit-its" && a.length === 3) await fitIts(a[0], a[1], a[2]);
else if (cmd === "fit-verify" && a.length === 3) await fitVerify(a[0], a[1], a[2]);
else {
	console.error("usage: r82-build.ts symvers DIR OUT | check-modules REF.ko SYMVERS NEW.ko... | fit-its IN.its DTB OUT.its | fit-verify REL.itb NEW.itb DTB");
	process.exit(2);
}
