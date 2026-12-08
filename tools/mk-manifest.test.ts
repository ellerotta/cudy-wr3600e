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

## v0.2.0

Second.

## v0.1.0

First.
`;

function release(bootfs: Uint8Array | string) {
	const d = mkdtempSync(join(dir, "rel-"));
	writeFileSync(join(d, "bootfs-wr3600e.itb"), bootfs);
	writeFileSync(join(d, "rootfs-wr3600e.sq"), Buffer.alloc(1000, 1));
	writeFileSync(join(d, "install-on-router.sh"), "#!/bin/sh\n");
	writeFileSync(join(d, "update-from-release.sh"), "#!/bin/sh\n");
	writeFileSync(join(d, "busybox-initramfs"), Buffer.alloc(16, 2));
	return d;
}
const base = {
	version: "0.2.0", tag: "v0.2.0", sourceCommit: "a".repeat(40), built: "2026-12-08T00:00:00Z",
	minCudywrd: "0.1.0", changelog: CHANGELOG, buildSh,
};
const goodBootfs = "....Broadcom BCM96764/R82\0....";

describe("changelog", () => {
	test("a tag gets exactly its own section", () => {
		expect(changelogFor(CHANGELOG, "v0.2.0")).toBe("Second.");
		expect(changelogFor(CHANGELOG, "v0.1.0")).toBe("First.");
	});
	test("a tag without a section is an error, not an empty changelog", () => {
		expect(() => changelogFor(CHANGELOG, "v0.3.0")).toThrow(/no "## v0.3.0" section/);
	});
	test("a dev build uses Unreleased", () => {
		expect(changelogFor(CHANGELOG, undefined)).toBe("- something in progress");
	});
});

describe("manifest", () => {
	test("lists every file with its real size and sha256, and the pinned port base", async () => {
		const d = release(goodBootfs);
		const m = await manifest({ ...base, dir: d });
		expect(m.board).toBe("R82");
		expect(m.base.commit).toMatch(/^[0-9a-f]{40}$/);
		expect(buildSh).toContain(`PORT_COMMIT=${m.base.commit}`);
		expect(m.base.release).toBe("v2026-11-24-pre");
		expect(m.files.map((f) => f.name)).toEqual([
			"bootfs-wr3600e.itb", "rootfs-wr3600e.sq", "install-on-router.sh", "update-from-release.sh", "busybox-initramfs",
		]);
		const rootfs = m.files[1];
		expect(rootfs.size).toBe(1000);
		expect(rootfs.sha256).toBe(createHash("sha256").update(Buffer.alloc(1000, 1)).digest("hex"));
		expect(m.changelog).toBe("Second.");
	});
	test("refuses a WR3600 (R77) bootfs", async () => {
		await expect(manifest({ ...base, dir: release("....Broadcom BCM96764/R77\0....") })).rejects.toThrow(/BCM96764\/R82/);
	});
	test("refuses a bootfs the loader would not boot", async () => {
		const big = Buffer.alloc(BOOTFS_MAX + 1);
		big.write("Broadcom BCM96764/R82", 0);
		await expect(manifest({ ...base, dir: release(big) })).rejects.toThrow(/over 27 LEB/);
	});
	test("refuses a tag that does not match the version", async () => {
		await expect(manifest({ ...base, tag: "v0.1.0", dir: release(goodBootfs) })).rejects.toThrow(/does not match/);
	});
	test("a dev build has no tag and an Unreleased changelog", async () => {
		const m = await manifest({ ...base, version: "0.0.0-dev.abc1234", tag: undefined, dir: release(goodBootfs) });
		expect(m.tag).toBeNull();
		expect(m.changelog).toBe("- something in progress");
	});
});
