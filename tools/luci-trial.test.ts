// SPDX-License-Identifier: GPL-2.0-only
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { flash, metadata, sandbox } from "./sandbox.ts";

setDefaultTimeout(60000);

function backend(files: Record<string, string> = {}, free = 9000) {
	const s = sandbox("luci-");
	flash(s, metadata(1), metadata(1));
	s.image("usr/sbin/cudy-trial-keep");
	s.image("usr/libexec/rpcd/cudy-trial");
	s.put("etc/cudy-release", "version=1.2.0\nopenwrt=x\n");
	s.put("proc/uptime", "300.50 1\n");
	s.put("tmp/cudy-overlay", "ok\n");
	for (const [p, body] of Object.entries(files)) s.put(p, body);
	s.fake("df", `echo "Filesystem 1K-blocks Used Available"; echo "ubi 1 1 ${free} 1% /overlay"`);
	s.fake("cudy-trial-keep", `exec sh "$F/usr/sbin/cudy-trial-keep" "$@"`);
	s.fake("reboot", 'echo reboot >> "$F/calls"');
	s.fake("sleep", "exit 0");
	const call = (method: string) => JSON.parse(s.run(["sh", s.at("usr/libexec/rpcd/cudy-trial"), "call", method], {}, "{}").out);
	return { s, call };
}
const TRIAL = { "tmp/cudy-trial": "2\n", "tmp/cudy-trial-deadline": "900\n", "proc/bcm96764_wdt_kick_secs": "" };

describe("rpcd cudy-trial", () => {
	test("status: a normal boot, a trial with and without a deadline", () => {
		expect(backend().call("status")).toEqual({ trial: false, version: "1.2.0", seconds: 0, settings: "ok" });
		expect(backend(TRIAL).call("status")).toEqual({ trial: true, version: "1.2.0", seconds: 600, settings: "ok" });
		expect(backend({ ...TRIAL, "tmp/cudy-trial-deadline": "0\n" }).call("status").seconds).toBe(0);
	});
	test("status: what became of the settings volume, at boot or since", () => {
		for (const state of ["full", "readonly", "ram"]) expect(backend({ "tmp/cudy-overlay": `${state}\n` }).call("status").settings).toBe(state);
		expect(backend({}, 100).call("status").settings).toBe("full");
	});
	test("keep commits the trial, and says when it could not", () => {
		const b = backend(TRIAL);
		expect(b.call("keep")).toEqual({ ok: true });
		expect(b.s.text("dev/ubi0_1")).toContain("COMMITTED=2");
		expect(b.call("status").trial).toBe(false);
		const broken = backend(TRIAL);
		broken.s.fake("ubiupdatevol", "exit 1");
		expect(broken.call("keep")).toEqual({ ok: false });
		expect(broken.call("status").trial).toBe(true);
	});
	test("back restarts during a trial only", async () => {
		const b = backend(TRIAL);
		expect(b.call("back")).toEqual({ ok: true });
		for (let i = 0; i < 50 && !b.s.calls().length; i++) await Bun.sleep(100);
		expect(b.s.calls()).toEqual(["reboot"]);
		const n = backend();
		expect(n.call("back")).toEqual({ ok: false });
	});
});

type El = { tag: string; attr: Record<string, unknown>; kids: unknown[]; remove: () => void };
const words = (e: unknown): string => (e && typeof e === "object" ? (e as El).kids.map(words).join("") : String(e ?? ""));
const buttons = (e: unknown): El[] => (e && typeof e === "object" ? [...((e as El).tag === "button" ? [e as El] : []), ...(e as El).kids.flatMap(buttons)] : []);

/** the banner in as much of LuCI as it uses */
async function page(status: object, replies: Record<string, object> = {}) {
	const shown = new Map<string, El>(), notes: string[] = [], calls: string[] = [], modals: string[] = [];
	const E = (tag: string, attr: Record<string, unknown>, kids: unknown[]): El => ({ tag, attr, kids, remove: () => shown.delete(attr.id as string) });
	const view = { parentNode: { insertBefore: (n: El) => shown.set(n.attr.id as string, n) } };
	const src = readFileSync(join(import.meta.dir, "../openwrt/files/www/luci-static/resources/preload/cudy-trial.js"), "utf8");
	(String.prototype as unknown as { format: unknown }).format = function (this: string, ...a: unknown[]) {
		return this.replace(/%[sd]/g, () => String(a.shift()));
	};
	let st = status;
	const cls = new Function("baseclass", "rpc", "ui", "L", "E", "_", "document", "window", "confirm", src)(
		{ extend: (o: Record<string, unknown>) => o },
		{ declare: (d: { method: string }) => async () => {
			calls.push(d.method);
			return d.method === "status" ? st : (replies[d.method] ?? { ok: true });
		} },
		{ createHandlerFn: (o: Record<string, () => unknown>, f: string) => o[f].bind(o), addNotification: (_: null, e: El) => notes.push(words(e)),
			showModal: (t: string) => modals.push(t), awaitReconnect: () => calls.push("reconnect") },
		{ isObject: (o: unknown) => o !== null && typeof o === "object" }, E, (t: string) => t,
		{ getElementById: (id: string) => (id === "view" ? view : shown.get(id)) },
		{ setTimeout: () => 0, location: { host: "router" } }, () => true);
	cls.__init__();
	await Bun.sleep(0);
	return { shown, notes, calls, modals, set: (s: object) => (st = s) };
}

describe("LuCI banner", () => {
	const trial = { trial: true, version: "1.2.0", seconds: 610, settings: "ok" };
	test("nothing on a normal boot, nor without permission", async () => {
		expect((await page({ ...trial, trial: false })).shown.size).toBe(0);
		expect((await page(6 as unknown as object)).shown.size).toBe(0);
	});
	test("a trial names the version and the time left; keep removes it", async () => {
		const p = await page(trial);
		const banner = p.shown.get("cudy-trial")!;
		expect(words(banner)).toContain("1.2.0");
		expect(words(banner)).toContain("by itself in 11 min");
		const keep = buttons(banner).find((b) => words(b) === "Keep")!;
		p.set({ ...trial, trial: false });
		await (keep.attr.click as () => Promise<void>)();
		expect(p.calls).toEqual(["status", "keep", "status"]);
		expect(p.shown.size).toBe(0);
	});
	test("a keep that failed leaves the banner and says so", async () => {
		const p = await page(trial, { keep: { ok: false } });
		await (buttons(p.shown.get("cudy-trial")).find((b) => words(b) === "Keep")!.attr.click as () => Promise<void>)();
		expect(p.shown.has("cudy-trial")).toBe(true);
		expect(p.notes[0]).toContain("still a trial");
	});
	test("go back restarts and waits for the router", async () => {
		const p = await page(trial);
		await (buttons(p.shown.get("cudy-trial")).find((b) => words(b) === "Go back")!.attr.click as () => Promise<void>)();
		expect(p.calls).toEqual(["status", "back", "reconnect"]);
		expect(p.modals).toHaveLength(1);
	});
	test("settings that are not saved are said, trial or not", async () => {
		for (const settings of ["full", "readonly", "ram"]) expect((await page({ ...trial, trial: false, settings })).shown.has("cudy-settings")).toBe(true);
	});
});
