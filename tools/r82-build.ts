#!/usr/bin/env bun
// SPDX-License-Identifier: GPL-2.0-only
import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { join } from "node:path";

export class Fatal extends Error {}
const fail = (msg: string): never => {
	throw new Fatal(msg);
};
const read = async (p: string) => new Uint8Array(await Bun.file(p).arrayBuffer());
const cstr = (d: Uint8Array, p: number) => {
	let e = p;
	while (e < d.length && d[e] !== 0) e++;
	return new TextDecoder("latin1").decode(d.subarray(p, e));
};

type Sec = { name: string; type: number; link: number; data: Uint8Array };

function elf(path: string, d: Uint8Array): Sec[] {
	if (d[0] !== 0x7f || d[1] !== 0x45 || d[2] !== 0x4c || d[3] !== 0x46 || d[4] !== 1) fail(`${path}: not a 32-bit ELF`);
	const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
	const shoff = v.getUint32(0x20, true), shentsize = v.getUint16(0x2e, true);
	const shnum = v.getUint16(0x30, true), shstrndx = v.getUint16(0x32, true);
	const hdr = Array.from({ length: shnum }, (_, i) => {
		const o = shoff + i * shentsize;
		return {
			name: v.getUint32(o, true), type: v.getUint32(o + 4, true), offset: v.getUint32(o + 16, true),
			size: v.getUint32(o + 20, true), link: v.getUint32(o + 24, true),
		};
	});
	const strtab = hdr[shstrndx].offset;
	return hdr.map((h) => ({
		name: cstr(d, strtab + h.name), type: h.type, link: h.link,
		data: h.type === 8 ? new Uint8Array() : d.subarray(h.offset, h.offset + h.size),
	}));
}

const sections = (s: Sec[]) => new Map(s.map((x) => [x.name, x.data]));

type Sym = { name: string; value: number; shndx: number; bind: number };
function symbols(path: string, s: Sec[]): Sym[] {
	const st = s.find((x) => x.type === 2 ) ?? fail(`${path}: no .symtab`);
	const str = s[st.link].data;
	const v = new DataView(st.data.buffer, st.data.byteOffset, st.data.byteLength);
	const out: Sym[] = [];
	for (let o = 16; o + 16 <= st.data.length; o += 16)
		out.push({
			name: cstr(str, v.getUint32(o, true)), value: v.getUint32(o + 4, true),
			shndx: v.getUint16(o + 14, true), bind: st.data[o + 12] >> 4,
		});
	return out;
}

function* versions(v: Uint8Array): Generator<[number, string]> {
	const dv = new DataView(v.buffer, v.byteOffset, v.byteLength);
	for (let i = 0; i + 64 <= v.length; i += 64) yield [dv.getUint32(i, true), cstr(v.subarray(i + 4, i + 64), 0)];
}

const modinfo = (s: Map<string, Uint8Array>) =>
	new Map(new TextDecoder("latin1").decode(s.get(".modinfo")).split("\0").filter((x) => x.includes("="))
		.map((x) => [x.slice(0, x.indexOf("=")), x.slice(x.indexOf("=") + 1)]));

export function kernelExports(d: Uint8Array): Map<string, [number, string, string]> {
	const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
	const lo = 0xc0000000, hi = lo + 0x4000000;
	const kptr = (o: number) => { const w = v.getUint32(o, true); return w >= lo && w < hi; };
	let best = 0, bestLen = 0;
	const words = Math.floor(d.length / 4);
	const run = new Uint32Array(words + 3);
	for (let i = words - 3; i >= 0; i--) {
		run[i] = kptr(4 * i + 4) && kptr(4 * i + 8) ? 1 + run[i + 3] : 0;
		if (run[i] >= bestLen) { bestLen = run[i]; best = 4 * i; }
	}
	if (bestLen < 1000) fail(`no __ksymtab in the kernel image (longest pointer run ${bestLen})`);
	const ident = /^[A-Za-z_][A-Za-z0-9_]*$/;
	const nameAt = (base: number, o: number) => {
		const p = v.getUint32(o + 4, true) - base;
		if (p < 0 || p >= d.length) return undefined;
		const s = cstr(d, p);
		return ident.test(s) ? s : undefined;
	};
	const entryAt = (base: number, o: number) => {
		const name = nameAt(base, o), nsp = v.getUint32(o + 8, true) - base;
		if (!name || nsp < 0 || nsp >= d.length) return undefined;
		const ns = cstr(d, nsp);
		return ns === "" || ident.test(ns) ? { name, ns } : undefined;
	};
	const runEnd = best + 12 * bestLen + 8;
	const mid = best + 12 * Math.floor(bestLen / 2);
	const found: { start: number; n: number; base: number }[] = [];
	for (const shift of [0, 4, 8]) {
		for (let b = lo; b < hi && b <= v.getUint32(mid + shift + 4, true); b += 0x1000) {
			let prev = "", descents = 0, i = 0;
			for (; i < 64; i++) {
				const e = nameAt(b, mid + shift + 12 * i);
				if (e === undefined) break;
				if (e <= prev) descents++;
				prev = e;
			}
			if (i < 64 || descents > 1) continue;
			let s = mid + shift, e = mid + shift;
			while (s - 12 >= best && entryAt(b, s - 12)) s -= 12;
			while (e + 12 <= runEnd && entryAt(b, e)) e += 12;
			found.push({ start: s, n: (e - s) / 12, base: b });
		}
	}
	if (found.length !== 1) fail(`__ksymtab phase/base not unique (${found.length} candidates)`);
	const { start, n, base } = found[0];
	if (n < 1000) fail(`__ksymtab has only ${n} entries`);
	const ents = Array.from({ length: n }, (_, i) => entryAt(base, start + 12 * i)!);
	const cuts = ents.map((_, i) => i).filter((i) => i > 0 && ents[i].name < ents[i - 1].name);
	if (cuts.length !== 1) fail(`expected 2 sorted ksymtab parts, found ${cuts.length + 1}`);
	const crcAt = start + 12 * n;
	if (crcAt + 4 * n > d.length) fail("__kcrctab runs past the kernel image");
	const res = new Map<string, [number, string, string]>();
	ents.forEach((e, i) => {
		if (res.has(e.name)) fail(`${e.name} twice in __ksymtab`);
		res.set(e.name, [v.getUint32(crcAt + 4 * i, true), i < cuts[0] ? "EXPORT_SYMBOL" : "EXPORT_SYMBOL_GPL", e.ns]);
	});
	console.log(`vmlinux: ${n} exports (${cuts[0]} plain, ${n - cuts[0]} GPL) at Image+0x${start.toString(16)}, base 0x${base.toString(16)}`);
	return res;
}

export async function symvers(out: string, image: string, dirs: string[], minKernelMatches = 1000) {
	const imp = new Map<string, [number, string]>();
	const exp = new Map<string, [number, string, string, string]>();
	for (const [n, [c, t, ns]] of kernelExports(await read(image))) exp.set(n, [c, "vmlinux", t, ns]);
	let mods = 0;
	for (const dir of dirs) {
		for (const f of readdirSync(dir).filter((f) => f.endsWith(".ko")).sort()) {
			const p = join(dir, f), s = elf(p, await read(p)), mod = f.slice(0, -3);
			mods++;
			for (const [c, n] of versions(sections(s).get("__versions") ?? new Uint8Array())) {
				const o = imp.get(n);
				if (!o) imp.set(n, [c, mod]);
				else if (o[0] !== c) fail(`CRC conflict for ${n}: ${mod} 0x${c.toString(16)}, ${o[1]} 0x${o[0].toString(16)}`);
			}
			const crcSecs = new Map(s.map((x, i) => [i, x] as const).filter(([, x]) => x.name === "__kcrctab" || x.name === "__kcrctab_gpl"));
			if (!crcSecs.size) continue;
			let k = 0;
			for (const y of symbols(p, s).filter((y) => y.name.startsWith("__crc_"))) {
				const sec = crcSecs.get(y.shndx) ?? fail(`${p}: ${y.name} not in a __kcrctab section`);
				const name = y.name.slice(6);
				if (exp.has(name)) fail(`${name} exported by both ${exp.get(name)![1]} and ${mod}`);
				const c = new DataView(sec.data.buffer, sec.data.byteOffset, sec.data.byteLength).getUint32(y.value, true);
				exp.set(name, [c, mod, sec.name === "__kcrctab_gpl" ? "EXPORT_SYMBOL_GPL" : "EXPORT_SYMBOL", ""]);
				k++;
			}
			const total = [...crcSecs.values()].reduce((a, x) => a + x.data.length / 4, 0);
			if (k !== total) fail(`${p}: ${total} export CRCs but ${k} __crc_ symbols`);
			const strs = new TextDecoder("latin1").decode(sections(s).get("__ksymtab_strings")).split("\0").filter(Boolean);
			if (strs.length !== k) fail(`${p}: module exports with a symbol namespace are not supported`);
		}
	}
	let kmatch = 0;
	for (const [n, [c, m]] of exp) {
		const i = imp.get(n);
		if (i && i[0] !== c) fail(`${n}: exported by ${m} with 0x${c.toString(16)}, imported by ${i[1]} with 0x${i[0].toString(16)}`);
		if (i && m === "vmlinux") kmatch++;
	}
	if (kmatch < minKernelMatches) fail(`only ${kmatch} module imports confirmed by the kernel's CRC table`);
	const orphans = [...imp.keys()].filter((n) => !exp.has(n));
	if (orphans.length) fail(`imports exported by nothing in the release: ${orphans.join(" ")}`);
	const names = [...exp.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
	await Bun.write(out, names.map((n) => {
		const [c, m, t, ns] = exp.get(n)!;
		return `0x${c.toString(16).padStart(8, "0")}\t${n}\t${m}\t${t}\t${ns}\n`;
	}).join(""));
	console.log(`${names.length} symbols; the ${imp.size} imports of ${mods} release modules agree (${kmatch} checked against the kernel's table)`);
}

export async function checkModules(ref: string, symversFile: string, mods: string[]) {
	const known = new Map((await Bun.file(symversFile).text()).split("\n").filter(Boolean)
		.map((l) => l.split("\t")).map(([c, n]) => [n, parseInt(c, 16)]));
	const r = sections(elf(ref, await read(ref)));
	const refMagic = modinfo(r).get("vermagic");
	for (const m of mods) {
		const e = elf(m, await read(m)), s = sections(e);
		const magic = modinfo(s).get("vermagic");
		if (magic !== refMagic) fail(`${m}: vermagic "${magic}" != "${refMagic}"`);
		if (s.get(".gnu.linkonce.this_module")?.length !== r.get(".gnu.linkonce.this_module")?.length)
			fail(`${m}: struct module size differs from the release modules`);
		const v = s.get("__versions") ?? new Uint8Array();
		const have = new Set<string>();
		for (const [c, n] of versions(v)) {
			if (known.get(n) !== c) fail(`${m}: import ${n} has CRC 0x${c.toString(16)}, not a release CRC`);
			have.add(n);
		}
		const und = symbols(m, e).filter((y) => y.shndx === 0 && y.name && y.bind !== 0).map((y) => y.name);
		const bare = und.filter((n) => !have.has(n));
		if (bare.length) fail(`${m}: imports without a CRC: ${bare.join(" ")}`);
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

async function fitKernel(itb: string, out: string) {
	const k = props(await read(itb)).get("/images/kernel:data") ?? fail(`${itb}: no /images/kernel data`);
	await Bun.write(out, k);
	console.log(`kernel image: ${k.length} bytes`);
}

async function fitVerify(rel: string, neu: string, dtbPath: string) {
	const a = props(await read(rel)), b = props(await read(neu)), dtb = await read(dtbPath);
	const eq = (x?: Uint8Array, y?: Uint8Array) => !!x && !!y && Buffer.from(x).equals(Buffer.from(y));
	const sha = (x: Uint8Array) => createHash("sha256").update(x).digest();
	const k = "/images/kernel:data";
	if (!eq(a.get(k), b.get(k))) fail("kernel image changed");
	if (!eq(b.get("/images/fdt_96764SV1:data"), dtb)) fail(`fdt image is not ${dtbPath}`);
	if (!eq(b.get("/images/fdt_96764SV1/hash-1:value"), sha(dtb))) fail("fdt hash is wrong");
	if (!eq(b.get("/images/kernel/hash-1:value"), sha(b.get(k)!))) fail("kernel hash is wrong");
	const diff = [...new Set([...a.keys(), ...b.keys()])].filter((x) => !eq(a.get(x), b.get(x))).sort();
	if (!diff.length) return console.log("FIT: identical to the release");
	if (diff.join() !== "/images/fdt_96764SV1/hash-1:value,/images/fdt_96764SV1:data") fail(`unexpected FIT changes: ${diff.join(", ")}`);
	console.log("FIT: kernel data + hash identical to the release; only the fdt image and its hash differ");
}

if (import.meta.main) {
	const [cmd, ...a] = Bun.argv.slice(2);
	try {
		if (cmd === "fit-kernel" && a.length === 2) await fitKernel(a[0], a[1]);
		else if (cmd === "symvers" && a.length >= 3) await symvers(a[0], a[1], a.slice(2));
		else if (cmd === "check-modules" && a.length >= 3) await checkModules(a[0], a[1], a.slice(2));
		else if (cmd === "fit-its" && a.length === 3) await fitIts(a[0], a[1], a[2]);
		else if (cmd === "fit-verify" && a.length === 3) await fitVerify(a[0], a[1], a[2]);
		else {
			console.error("usage: r82-build.ts fit-kernel ITB OUT | symvers OUT IMAGE DIR... | check-modules REF.ko SYMVERS NEW.ko... | fit-its IN.its DTB OUT.its | fit-verify REL.itb NEW.itb DTB");
			process.exit(2);
		}
	} catch (e) {
		if (!(e instanceof Fatal)) throw e;
		console.error("FATAL: " + e.message);
		process.exit(1);
	}
}
