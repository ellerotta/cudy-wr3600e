#!/usr/bin/env bun
// SPDX-License-Identifier: GPL-2.0-only
/*
 * mk-manifest.ts - write manifest.json for a release directory, the file an
 * updater on the router reads (and verifies with usign) before it downloads
 * anything else. scripts/release.sh calls it; see "Releases" in README.md.
 *
 *   bun tools/mk-manifest.ts <release dir> --version 0.1.0 [--tag v0.1.0]
 *       --source-commit <sha> --built <ISO time> --min-cudywrd 0.1.0
 *       [--changelog CHANGELOG.md] [--build-sh build.sh]
 */
import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";

export const FORMAT = 2;
export const BOOTFS_MAX = 27 * 126976; // the loader does not boot a bigger bootfs
export const BOARDS = [
	{ board: "R77", device: "Cudy WR3600", dt_model: "Broadcom BCM96764/R77" },
	{ board: "R69", device: "Cudy WR3600H", dt_model: "Broadcom BCM96764/R69" },
	{ board: "R82", device: "Cudy WR3600E", dt_model: "Broadcom BCM96764/R82" },
] as const;
export const bootfsName = (board: string) => `cudy-wr3600-bootfs-${board.toLowerCase()}.itb`;
export const files = (version: string): { name: string; role: string; board?: string }[] => [
	...BOARDS.map((b) => ({ name: bootfsName(b.board), role: "bootfs", board: b.board })),
	{ name: "cudy-wr3600-rootfs.sq", role: "rootfs" },
	{ name: "install-on-router.sh", role: "installer" },
	{ name: `cudy-wr3600-sysupgrade-${version}.tar`, role: "sysupgrade" },
];

const SEMVER = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

/** The "## <tag>" section of a changelog, without its heading. A tagged
 * release must have one; a dev build falls back to "## Unreleased". */
export function changelogFor(text: string, tag: string | undefined): string {
	const sections = new Map<string, string>();
	let head: string | undefined, body: string[] = [];
	const flush = () => head !== undefined && sections.set(head, body.join("\n").trim());
	for (const line of text.split("\n")) {
		const m = /^## +(\S+)/.exec(line);
		if (m) {
			flush();
			head = m[1];
			body = [];
		} else if (head !== undefined) {
			body.push(line);
		}
	}
	flush();
	if (tag) {
		const s = sections.get(tag);
		if (!s) throw new Error(`CHANGELOG.md has no "## ${tag}" section`);
		return s;
	}
	return sections.get("Unreleased") ?? "";
}

/** PORT_URL, PORT_COMMIT and the release tag out of build.sh, so the pin lives in one place. */
export function portBase(buildSh: string) {
	const get = (name: string) => {
		const m = new RegExp(`^${name}=(\\S+)$`, "m").exec(buildSh);
		if (!m) throw new Error(`build.sh has no ${name}=`);
		return m[1];
	};
	const release = /\/releases\/download\/([^/\s]+)$/.exec(get("REL_URL"))?.[1];
	if (!release) throw new Error("cannot read the release tag from REL_URL in build.sh");
	return { repo: get("PORT_URL"), commit: get("PORT_COMMIT"), release };
}

export type ManifestInput = {
	dir: string; version: string; tag?: string; sourceCommit: string; built: string;
	minCudywrd: string; changelog: string; buildSh: string;
};

export async function manifest(o: ManifestInput) {
	if (!SEMVER.test(o.version)) throw new Error(`version "${o.version}" is not x.y.z[-pre]`);
	if (o.tag && o.tag !== `v${o.version}`) throw new Error(`tag ${o.tag} does not match version ${o.version}`);
	if (!SEMVER.test(o.minCudywrd)) throw new Error(`min cudywrd "${o.minCudywrd}" is not x.y.z`);
	if (!/^[0-9a-f]{40}$/.test(o.sourceCommit)) throw new Error("source commit must be a full sha1");
	const listed = [];
	for (const f of files(o.version)) {
		const path = join(o.dir, f.name);
		const data = await Bun.file(path).bytes();
		if (f.role === "bootfs") {
			const model = BOARDS.find((b) => b.board === f.board)!.dt_model;
			if (data.length > BOOTFS_MAX) throw new Error(`${f.name} is ${data.length} bytes, over 27 LEB`);
			const found = /Broadcom BCM96764\/R\d+/.exec(new TextDecoder("latin1").decode(data))?.[0];
			if (found !== model) throw new Error(`${f.name} has the "${found ?? "no"}" device tree, not "${model}"`);
		}
		listed.push({
			name: basename(path), role: f.role, ...(f.board ? { board: f.board } : {}),
			size: statSync(path).size, sha256: createHash("sha256").update(data).digest("hex"),
		});
	}
	return {
		format: FORMAT,
		name: "cudy-wr3600",
		device: BOARDS.map((b) => b.device).join(", "),
		boards: BOARDS.map((b) => ({ ...b, bootfs: bootfsName(b.board) })),
		version: o.version,
		tag: o.tag ?? null,
		built: o.built,
		min_cudywrd: o.minCudywrd,
		base: portBase(o.buildSh),
		source: { repo: "https://github.com/ellerotta/cudy-wr3600e", commit: o.sourceCommit },
		bootfs_max: BOOTFS_MAX,
		files: listed,
		changelog: changelogFor(o.changelog, o.tag),
	};
}

if (import.meta.main) {
	const { values: v, positionals } = parseArgs({
		args: Bun.argv.slice(2), allowPositionals: true,
		options: {
			version: { type: "string" }, tag: { type: "string" }, "source-commit": { type: "string" },
			built: { type: "string" }, "min-cudywrd": { type: "string" },
			changelog: { type: "string", default: join(import.meta.dir, "..", "CHANGELOG.md") },
			"build-sh": { type: "string", default: join(import.meta.dir, "..", "build.sh") },
		},
	});
	if (positionals.length !== 1 || !v.version || !v["source-commit"] || !v.built || !v["min-cudywrd"]) {
		console.error("usage: bun tools/mk-manifest.ts DIR --version X.Y.Z [--tag vX.Y.Z] --source-commit SHA --built TIME --min-cudywrd X.Y.Z");
		process.exit(2);
	}
	try {
		const m = await manifest({
			dir: positionals[0], version: v.version, tag: v.tag || undefined, sourceCommit: v["source-commit"],
			built: v.built, minCudywrd: v["min-cudywrd"],
			changelog: await Bun.file(v.changelog!).text(), buildSh: await Bun.file(v["build-sh"]!).text(),
		});
		await Bun.write(join(positionals[0], "manifest.json"), JSON.stringify(m, null, 2) + "\n");
	} catch (e) {
		console.error(`mk-manifest: ${e instanceof Error ? e.message : e}`);
		process.exit(1);
	}
}
