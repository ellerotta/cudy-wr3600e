// SPDX-License-Identifier: GPL-2.0-only
import { afterAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BOOTFS_MAX, changelogFor, manifest } from "./mk-manifest.ts";

const dir = mkdtempSync(join(tmpdir(), "mk-manifest-test-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const buildSh = await Bun.file(join(import.meta.dir, "..", "build.sh")).text();

const CHANGELOG = `# Changelog

intro text

## Unreleased

- something in progress

## v25.12.7-2

Second.

## v25.12.7-1

First.
`;

const bootfsOf = (board: string) => `....Broadcom BCM96764/${board}\0....`;
function release(r82: Uint8Array | string = bootfsOf("R82"), r69: Uint8Array | string = bootfsOf("R69")) {
	const d = mkdtempSync(join(dir, "rel-"));
	writeFileSync(join(d, "cudy-wr3600-bootfs-r77.itb"), bootfsOf("R77"));
	writeFileSync(join(d, "cudy-wr3600-bootfs-r69.itb"), r69);
	writeFileSync(join(d, "cudy-wr3600-bootfs-r82.itb"), r82);
	writeFileSync(join(d, "cudy-wr3600-rootfs.sq"), Buffer.alloc(1000, 1));
	writeFileSync(join(d, "install-on-router.sh"), "#!/bin/sh\n");
	for (const v of ["25.12.7-2", "25.12.7-dev.abc1234"]) writeFileSync(join(d, `cudy-wr3600-sysupgrade-${v}.tar`), Buffer.alloc(2048, 2));
	return d;
}
const base = {
	version: "25.12.7-2", tag: "v25.12.7-2", sourceCommit: "a".repeat(40), built: "2026-12-08T00:00:00Z",
	changelog: CHANGELOG, buildSh,
};

describe("changelog", () => {
	test("a tag gets exactly its own section", () => {
		expect(changelogFor(CHANGELOG, "v25.12.7-2")).toBe("Second.");
		expect(changelogFor(CHANGELOG, "v25.12.7-1")).toBe("First.");
	});
	test("a tag without a section is an error, not an empty changelog", () => {
		expect(() => changelogFor(CHANGELOG, "v25.12.7-3")).toThrow(/no "## v25.12.7-3" section/);
	});
	test("a dev build uses Unreleased", () => {
		expect(changelogFor(CHANGELOG, undefined)).toBe("- something in progress");
	});
});

describe("manifest", () => {
	test("lists every file with its real size and sha256, and the pinned sources", async () => {
		const d = release();
		const m = await manifest({ ...base, dir: d });
		expect(m.boards.map((b) => `${b.board} ${b.bootfs}`)).toEqual([
			"R77 cudy-wr3600-bootfs-r77.itb", "R69 cudy-wr3600-bootfs-r69.itb", "R82 cudy-wr3600-bootfs-r82.itb",
		]);
		expect(m.base.openwrt.version).toBe("25.12.7");
		expect(buildSh).toContain(`OPENWRT_COMMIT=${m.base.openwrt.commit}`);
		expect(m.base.linux).toBe("6.12.123");
		expect(buildSh).toContain(`TP_COMMIT=${m.base.port25.commit}`);
		expect(buildSh).toContain(`PORT_COMMIT=${m.base.port.commit}`);
		expect(m.base.port.release).toBe("v2026-11-24-pre");
		expect(m.base.port.wifi_release).toBe("v2026-09-17");
		expect(m.files.map((f) => f.name)).toEqual([
			"cudy-wr3600-bootfs-r77.itb", "cudy-wr3600-bootfs-r69.itb", "cudy-wr3600-bootfs-r82.itb",
			"cudy-wr3600-rootfs.sq", "install-on-router.sh", "cudy-wr3600-sysupgrade-25.12.7-2.tar",
		]);
		expect(m.files[1]).toMatchObject({ role: "bootfs", board: "R69" });
		expect(m.files[5]).toMatchObject({ role: "sysupgrade", size: 2048 });
		const rootfs = m.files[3];
		expect(rootfs.size).toBe(1000);
		expect(rootfs.sha256).toBe(createHash("sha256").update(Buffer.alloc(1000, 1)).digest("hex"));
		expect(m.changelog).toBe("Second.");
	});
	test("refuses a bootfs with another board's device tree", async () => {
		await expect(manifest({ ...base, dir: release(bootfsOf("R77")) })).rejects.toThrow(/bootfs-r82\.itb has the "Broadcom BCM96764\/R77"/);
	});
	test("refuses a bootfs the loader would not boot", async () => {
		const big = Buffer.alloc(BOOTFS_MAX + 1);
		big.write("Broadcom BCM96764/R82", 0);
		await expect(manifest({ ...base, dir: release(big) })).rejects.toThrow(/over 27 LEB/);
	});
	test("refuses a tag that does not match the version", async () => {
		await expect(manifest({ ...base, tag: "v25.12.7-1", dir: release() })).rejects.toThrow(/does not match/);
	});
	test("refuses a version that is not a build of the pinned openwrt release", async () => {
		for (const v of ["25.12.6-1", "25.12.7", "25.12.7-0", "25.12.7-rc1", "0.0.0-dev.abc1234"])
			await expect(manifest({ ...base, version: v, tag: undefined, dir: release() })).rejects.toThrow(/is not 25\.12\.7-N/);
	});
	test("refuses a release without the sysupgrade tar of its version", async () => {
		await expect(manifest({ ...base, version: "25.12.7-3", tag: undefined, dir: release() })).rejects.toThrow(/cudy-wr3600-sysupgrade-25\.12\.7-3\.tar/);
	});
	test("a dev build has no tag and an Unreleased changelog", async () => {
		const m = await manifest({ ...base, version: "25.12.7-dev.abc1234", tag: undefined, dir: release() });
		expect(m.tag).toBeNull();
		expect(m.changelog).toBe("- something in progress");
		expect(m.files[5].name).toBe("cudy-wr3600-sysupgrade-25.12.7-dev.abc1234.tar");
	});
});

describe("release.sh version", () => {
	const version = (...tag: string[]) => {
		const p = Bun.spawnSync(["bash", join(import.meta.dir, "../scripts/release.sh"), "version", ...tag]);
		return p.exitCode === 0 ? p.stdout.toString().trim() : null;
	};
	test("a tag is the pinned openwrt release and our build number", () => {
		expect(version("v25.12.7-1")).toBe("25.12.7-1");
		expect(version("v25.12.7-12")).toBe("25.12.7-12");
		for (const t of ["v25.12.6-1", "v25.12.7", "v25.12.7-0", "v25.12.7-1x", "25.12.7-1", "v0.2.0"]) expect(version(t)).toBeNull();
	});
	test("no tag is a dev build of the commit", () => {
		expect(version()).toMatch(/^25\.12\.7-dev\.[0-9a-f]{7,}$/);
	});
});
