#!/usr/bin/env bun
// SPDX-License-Identifier: GPL-2.0-only
/*
 * mk-r82-dtb.ts - derive the Linux 6.6 device tree of the Cudy WR3600E
 * (board BCM96764/R82) from the port's WR3600 (R77) tree and the stock R82
 * tree that Cudy ships in its WR3600E firmware.
 *
 *   bun tools/mk-r82-dtb.ts stock <WR3600E-R82-...-sysupgrade.bin> stock-r82.dtb
 *       Pull the stock R82 tree (the fdt_* image of the bootfs FIT) out of a
 *       Cudy WR3600E firmware file, e.g. WR3600E-R82-2.5.4b-20260113-174642-
 *       sysupgrade.bin from cudy.com. It holds no per-unit data: the MACs
 *       live in the bdinfo volume of each unit.
 *
 *   bun tools/mk-r82-dtb.ts gen <fdt_96764SV1-66.dtb> stock-r82.dtb out.dtb [out.dts]
 *       fdt_96764SV1-66.dtb is the port's R77 tree (kernel/port/ in the port).
 *       With out.dts, also write the DTS (header comment + `dtc -I dtb -O dts`;
 *       needs dtc in PATH or $DTC).
 *
 * Every R82 difference is copied by node PATH, and phandle-valued properties
 * are re-resolved into the R77 tree (missing pinmux phandles are added). The
 * 6.6 port's own deviations from the stock tree (hsspi "v1.1", no pinctrl on
 * spi/sf2: there is no pinctrl driver on 6.6) are kept.
 *
 * The output is byte-identical to what the original generator (python-fdt
 * 0.3.3, to_dtb(version=17)) wrote: properties keep their order, a property
 * that is set is removed and appended at the end of its node, and the
 * strings block is rebuilt in first-use order with suffix sharing. The
 * memory reservation map is the R77 map followed by the stock map (python-fdt
 * shared one entry list between the two parsed trees), so the shipped tree
 * reserves 0..0x108000 twice; that is harmless and what runs on hardware.
 */

const BEGIN_NODE = 1, END_NODE = 2, PROP = 3, NOP = 4, END = 9;

type Prop = { name: string; value: Uint8Array };
type Node = { name: string; props: Prop[]; nodes: Node[] };
type Tree = { root: Node; rsv: [bigint, bigint][]; lastComp: number; bootCpu: number };

function parse(d: Uint8Array): Tree {
	const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
	if (v.getUint32(0) !== 0xd00dfeed) throw new Error("not a flattened device tree");
	const offStruct = v.getUint32(8), offStr = v.getUint32(12), offRsv = v.getUint32(16);
	const rsv: [bigint, bigint][] = [];
	for (let p = offRsv; ; p += 16) {
		const a = v.getBigUint64(p), s = v.getBigUint64(p + 8);
		if (a === 0n && s === 0n) break;
		rsv.push([a, s]);
	}
	const cstr = (p: number) => {
		let e = p;
		while (d[e] !== 0) e++;
		return [new TextDecoder("latin1").decode(d.subarray(p, e)), e] as const;
	};
	const stack: Node[] = [];
	let root: Node | undefined;
	for (let p = offStruct; ; ) {
		const tok = v.getUint32(p);
		p += 4;
		if (tok === BEGIN_NODE) {
			const [name, e] = cstr(p);
			p = (e + 4) & ~3;
			const n: Node = { name, props: [], nodes: [] };
			if (stack.length) stack[stack.length - 1].nodes.push(n);
			else root = n;
			stack.push(n);
		} else if (tok === END_NODE) {
			stack.pop();
		} else if (tok === PROP) {
			const len = v.getUint32(p), no = v.getUint32(p + 4);
			p += 8;
			stack[stack.length - 1].props.push({ name: cstr(offStr + no)[0], value: d.slice(p, p + len) });
			p = (p + len + 3) & ~3;
		} else if (tok === NOP) {
			continue;
		} else if (tok === END) {
			break;
		} else {
			throw new Error(`bad FDT token ${tok} at ${p - 4}`);
		}
	}
	if (!root) throw new Error("empty tree");
	return { root, rsv, lastComp: v.getUint32(24), bootCpu: v.getUint32(28) };
}

function serialize(t: Tree): Uint8Array {
	const enc = new TextEncoder();
	let strings = "";
	const parts: number[] = [];
	const word = (x: number) => parts.push((x >>> 24) & 255, (x >>> 16) & 255, (x >>> 8) & 255, x & 255);
	const bytes = (b: Uint8Array) => {
		for (const x of b) parts.push(x);
		while (parts.length % 4) parts.push(0);
	};
	const node = (n: Node) => {
		word(BEGIN_NODE);
		bytes(enc.encode(n.name + "\0"));
		for (const p of n.props) {
			let off = strings.indexOf(p.name + "\0");
			if (off < 0) {
				off = strings.length;
				strings += p.name + "\0";
			}
			word(PROP);
			word(p.value.length);
			word(off);
			bytes(p.value);
		}
		n.nodes.forEach(node);
		word(END_NODE);
	};
	node(t.root);
	word(END);
	const struct = Uint8Array.from(parts);
	const str = enc.encode(strings);
	const rsvLen = (t.rsv.length + 1) * 16;
	const offStruct = 40 + rsvLen, offStr = offStruct + struct.length, total = offStr + str.length;
	const out = new Uint8Array(total);
	const v = new DataView(out.buffer);
	[0xd00dfeed, total, offStruct, offStr, 40, 17, t.lastComp, t.bootCpu, str.length, struct.length]
		.forEach((x, i) => v.setUint32(i * 4, x));
	t.rsv.forEach(([a, s], i) => {
		v.setBigUint64(40 + i * 16, a);
		v.setBigUint64(48 + i * 16, s);
	});
	out.set(struct, offStruct);
	out.set(str, offStr);
	return out;
}

function index(t: Tree) {
	const nodes = new Map<string, Node>(), phandles = new Map<number, string>();
	const walk = (n: Node, path: string) => {
		nodes.set(path, n);
		for (const p of n.props)
			if (p.name === "phandle") phandles.set(new DataView(p.value.buffer).getUint32(0), path);
		for (const c of n.nodes) walk(c, path === "/" ? "/" + c.name : path + "/" + c.name);
	};
	walk(t.root, "/");
	return { nodes, phandles };
}

const words = (...xs: number[]) => {
	const b = new Uint8Array(xs.length * 4), v = new DataView(b.buffer);
	xs.forEach((x, i) => v.setUint32(i * 4, x));
	return b;
};
const toWords = (b: Uint8Array) => {
	const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
	return Array.from({ length: b.length / 4 }, (_, i) => v.getUint32(i * 4));
};
const has = (n: Node, name: string) => n.props.some((p) => p.name === name);
const del = (n: Node, name: string) => {
	n.props = n.props.filter((p) => p.name !== name);
};
const setRaw = (n: Node, name: string, value: Uint8Array) => {
	del(n, name);
	n.props.push({ name, value });
};
const setWords = (n: Node, name: string, xs: number[]) => setRaw(n, name, words(...xs));
const setString = (n: Node, name: string, s: string) => setRaw(n, name, new TextEncoder().encode(s + "\0"));
const getProp = (n: Node, name: string) => {
	const p = n.props.find((p) => p.name === name);
	if (!p) throw new Error(`property ${name} missing in ${n.name}`);
	return p.value;
};

function generate(r77: Uint8Array, stock: Uint8Array): Uint8Array {
	const base = parse(r77), src = parse(stock);
	const b = index(base), s = index(src);
	const node = (m: Map<string, Node>, path: string) => {
		const n = m.get(path);
		if (!n) throw new Error(`node ${path} missing`);
		return n;
	};
	const inv = new Map<string, number>();
	for (const [h, path] of b.phandles) inv.set(path, h);
	let next = Math.max(...b.phandles.keys()) + 1;
	const ph = (path: string) => {
		let h = inv.get(path);
		if (h === undefined) {
			h = next++;
			node(b.nodes, path).props.push({ name: "phandle", value: words(h) });
			inv.set(path, h);
		}
		return h;
	};

	const PF = "/periph/pinctrl/pincontroller-functions/";
	const L = "/periph/led_ctrl/";
	setString(node(b.nodes, "/"), "model", "Broadcom BCM96764/R82");
	// SoC GPHY port: not wired on R82 (stock: disabled, no MAC)
	const g = node(b.nodes, "/ubus-bus/sf2@200000/ports/port_gphy");
	setString(g, "status", "disabled");
	del(g, "mtd-mac-address");
	del(g, "mtd-mac-address-increment");
	// external switch port 3 = WAN jack: factory WAN MAC = base + 1
	setWords(node(b.nodes, "/0/ports/port_ext_gphy3"), "mtd-mac-address-increment", [1]);
	// reset button pin
	const r = node(b.nodes, "/gpio-keys-polled/reset");
	const gp = toWords(getProp(r, "gpios"));
	gp[1] = ph(PF + "a_i2s_rx_mclk_pinmux");
	setWords(r, "gpios", gp);
	// LED crossbar pins and labels
	for (const [led, pin] of [
		["sw_parallel_led_4", "a_per_led_22_pinmux"],
		["sw_parallel_led_7", "a_per_led_30_pinmux"],
		["sw_parallel_led_8", "a_per_led_15_pinmux"],
		["sw_parallel_led_9", "b_per_led_03_pinmux"],
	])
		setWords(node(b.nodes, L + led), "pinctrl-0", [ph(PF + pin)]);
	setString(node(b.nodes, L + "sw_parallel_led_7"), "label", "oem:green:lan1");
	for (const [led, label, pin] of [
		["sw_parallel_led_10", "oem:green:lan2", "a_per_led_11_pinmux"],
		["sw_parallel_led_11", "oem:green:lan3", "a_per_led_13_pinmux"],
		["sw_parallel_led_12", "oem:red:internet", "a_per_led_29_pinmux"],
	]) {
		const n = node(b.nodes, L + led);
		setString(n, "status", "okay");
		if (!has(n, "active_low")) n.props.push({ name: "active_low", value: new Uint8Array(0) });
		setWords(n, "brightness", [0xff]);
		setWords(n, "flash_rate", [0]);
		setString(n, "label", label);
		setWords(n, "pinctrl-0", [ph(PF + pin)]);
		for (const p of node(s.nodes, L + led).props)
			if (p.name !== "phandle" && p.name !== "pinctrl-0" && !has(n, p.name)) n.props.push(p);
	}
	base.rsv = [...base.rsv, ...src.rsv];
	return serialize(base);
}

const HEADER = `/*
 * Cudy WR3600E (board BCM96764/R82), Linux 6.6 port.
 * Generated by tools/mk-r82-dtb.ts from fdt_96764SV1-66.dtb (R77) and the
 * stock R82 tree of a WR3600E V1.0 (firmware 2.5.4b): SoC GPHY port disabled,
 * WAN MAC (base+1) on external-switch port 3, reset-button and LED pins as
 * stock R82, LEDs lan1/lan2/lan3 + red internet. Do not edit; regenerate.
 */
`;

function usage(): never {
	console.error(
		"usage: bun tools/mk-r82-dtb.ts stock <cudy-wr3600e-firmware.bin> <stock-r82.dtb>\n" +
			"       bun tools/mk-r82-dtb.ts gen <fdt_96764SV1-66.dtb> <stock-r82.dtb> <out.dtb> [out.dts]",
	);
	process.exit(2);
}

// The fdt_* image of the bootfs FIT inside a Cudy firmware file (itself a FIT).
// The bootfs FIT stores its images externally (mkimage -E): data-offset counts
// from the end of the FIT structure, rounded up to 4 bytes.
function stockTree(fw: Uint8Array): Uint8Array {
	const image = (fit: Uint8Array, pred: (name: string) => boolean, what: string) => {
		const images = parse(fit).root.nodes.find((n) => n.name === "images");
		const n = images?.nodes.find((n) => pred(n.name));
		if (!n) throw new Error(`no ${what} image in the FIT`);
		if (has(n, "data")) return getProp(n, "data");
		const [off] = toWords(getProp(n, "data-offset")), [size] = toWords(getProp(n, "data-size"));
		const start = ((new DataView(fit.buffer, fit.byteOffset).getUint32(4) + 3) & ~3) + off;
		return fit.subarray(start, start + size);
	};
	return image(image(fw, (n) => n === "bootfs", "bootfs"), (n) => n.startsWith("fdt_"), "fdt_*");
}

if (import.meta.main) {
	const [cmd, ...a] = Bun.argv.slice(2);
	const read = async (p: string) => new Uint8Array(await Bun.file(p).arrayBuffer());
	if (cmd === "stock" && a.length === 2) {
		await Bun.write(a[1], stockTree(await read(a[0])));
	} else if (cmd === "gen" && (a.length === 3 || a.length === 4)) {
		const dtb = generate(await read(a[0]), await read(a[1]));
		await Bun.write(a[2], dtb);
		if (a[3]) {
			const p = Bun.spawnSync([process.env.DTC || "dtc", "-I", "dtb", "-O", "dts", "-q", a[2]]);
			if (p.exitCode !== 0) throw new Error(`dtc failed: ${p.stderr.toString()}`);
			await Bun.write(a[3], HEADER + p.stdout.toString());
		}
	} else {
		usage();
	}
}

export { generate, parse, serialize, stockTree };
