// SPDX-License-Identifier: GPL-2.0-only
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sandbox } from "./sandbox.ts";

setDefaultTimeout(60000);

type Pkg = [name: string, version: string, ...files: string[]];
const db = (pkgs: Pkg[]) => pkgs.map(([p, v, ...files]) =>
	[`C:Q1${p}${v}=`, `P:${p}`, `V:${v}`, ...files.flatMap((f) => [`F:${f.replace(/\/[^/]*$/, "")}`, `R:${f.replace(/.*\//, "")}`, "Z:Q1x="])].join("\n") + "\n\n").join("");

/** put a package database below root */
function putDb(s: ReturnType<typeof sandbox>, root: string, pkgs: Pkg[], world: string[]) {
	s.put(`${root}/lib/apk/db/installed`, db(pkgs));
	s.put(`${root}/lib/apk/db/triggers`, "");
	s.put(`${root}/etc/apk/world`, world.join("\n") + "\n");
	const dir = s.at(`${root}.scripts`);
	rmSync(dir, { recursive: true, force: true });
	mkdirSync(dir, { recursive: true });
	for (const [p, v] of pkgs) writeFileSync(join(dir, `${p}-${v}.X1.post-install`), "");
	Bun.spawnSync(["sh", "-c", `tar -czf ${s.at(root)}/lib/apk/db/scripts.tar.gz *`], { cwd: dir });
}

const U = "overlay/owrt25/upper";
function router() {
	const s = sandbox("tidy-");
	const boot = (version: string, httpd: string, env: Record<string, string> = {}) => {
		rmSync(s.at("img"), { recursive: true, force: true });
		s.put("etc/cudy-release", `version=${version}\n`);
		s.put("img/usr/sbin/httpd", `httpd ${httpd}\n`);
		s.put("img/usr/sbin/dns", "dns\n");
		s.put("img/etc/config/httpd", "default\n");
		putDb(s, "img", [["httpd", httpd, "usr/sbin/httpd"], ["dns", "1", "usr/sbin/dns"]], ["dns", `httpd=${httpd}`]);
		return s.run(["sh", s.at("usr/libexec/cudy-overlay-tidy")], env);
	};
	s.image("usr/libexec/cudy-overlay-tidy", (t) => t.replace("\nIMG=/\n", `\nIMG=${s.f}/img\n`));
	// the overlay as the kernel would show it: upper over the image, HIDDEN stays opaque
	s.fake("mount", `U=$F/${U}
rm -rf "$F/mnt"; mkdir "$F/mnt"
cp -R "$F/img/." "$F/mnt"; [ -z "$HIDDEN" ] || rm -rf "$F/mnt/$HIDDEN"
cp -R "$U/." "$F/mnt"`);
	s.fake("umount", 'rm -rf "$F/mnt"; mkdir "$F/mnt"');
	// CUT=n: the power goes at the n-th move
	s.fake("mv", `echo mv >> "$F/moves"
if [ "$(grep -c mv "$F/moves")" = "\${CUT:-0}" ]; then kill -9 $PPID; exit 1; fi
exec /bin/mv "$@"`);
	const packages = () => [...(s.text(`${U}/lib/apk/db/installed`) ?? "").matchAll(/^P:(.*)\nV:(.*)$/gm)].map((m) => `${m[1]} ${m[2]}`);
	const world = () => s.text(`${U}/etc/apk/world`)?.trim().split("\n");
	return { s, boot, packages, world };
}

/** version A with httpd upgraded by hand to 2, vpn installed and a changed config */
function used() {
	const r = router();
	r.boot("A", "1");
	r.s.put(`${U}/usr/sbin/httpd`, "httpd 2\n");
	r.s.put(`${U}/usr/bin/vpn`, "vpn\n");
	r.s.put(`${U}/etc/config/httpd`, "mine\n");
	r.s.put(`${U}/root/notes`, "mine\n");
	putDb(r.s, U, [["dns", "1", "usr/sbin/dns"], ["httpd", "2", "usr/sbin/httpd"], ["vpn", "7", "usr/bin/vpn"]], ["dns", "httpd", "vpn><Q1abc="]);
	return r;
}
const after = (r: ReturnType<typeof router>) => {
	expect(existsSync(r.s.at(`${U}/usr/sbin/httpd`))).toBe(false);
	expect(r.s.text(`${U}/usr/bin/vpn`)).toBe("vpn\n");
	expect(r.s.text(`${U}/etc/config/httpd`)).toBe("mine\n");
	expect(r.s.text(`${U}/root/notes`)).toBe("mine\n");
	expect(r.packages()).toEqual(["httpd 3", "dns 1", "vpn 7"]);
	expect(r.world()).toEqual(["dns", "httpd=3", "vpn><Q1abc="]);
};
const back = (r: ReturnType<typeof router>) => {
	expect(r.s.text(`${U}/usr/sbin/httpd`)).toBe("httpd 2\n");
	expect(r.packages().sort()).toEqual(["dns 1", "httpd 2", "vpn 7"]);
	expect(r.world()!.sort()).toEqual(["dns", "httpd", "vpn><Q1abc="]);
};

describe("cudy-overlay-tidy", () => {
	test("the same version again changes nothing", () => {
		const r = used();
		r.boot("A", "1");
		back(r);
	});
	test("another version gets its own files and package entries, settings and extra packages stay", () => {
		const r = used();
		r.boot("B", "3");
		after(r);
		expect(r.s.text("overlay/owrt25/shadowed.log")).toBe("usr/sbin/httpd\n");
		expect(r.s.text("dev/kmsg")).toContain("1 files that hid those of version B");
		const scripts = Bun.spawnSync(["tar", "-tzf", r.s.at(`${U}/lib/apk/db/scripts.tar.gz`)]).stdout.toString();
		expect(scripts).toContain("vpn-7.X1.post-install");
		expect(scripts).toContain("httpd-3.X1.post-install");
	});
	test("going back restores them, with what was installed meanwhile", () => {
		const r = used();
		r.boot("B", "3");
		r.s.put(`${U}/usr/bin/top`, "top\n");
		r.s.put(`${U}/lib/apk/db/installed`, r.s.text(`${U}/lib/apk/db/installed`) + db([["top", "1", "usr/bin/top"]]));
		r.boot("A", "1");
		expect(r.s.text(`${U}/usr/sbin/httpd`)).toBe("httpd 2\n");
		expect(r.packages().sort()).toEqual(["dns 1", "httpd 2", "top 1", "vpn 7"]);
	});
	test("kept for one version only", () => {
		const r = used();
		r.boot("B", "3");
		expect(readdirSync(r.s.at("overlay/owrt25/shadowed")).sort()).toEqual(["A", "A.db"]);
		r.boot("C", "4");
		expect(readdirSync(r.s.at("overlay/owrt25/shadowed"))).toEqual(["B.db"]);
	});
	test("a package that replaces one of the image keeps its files, and the replaced one stays out", () => {
		const r = used();
		r.s.put(`${U}/usr/sbin/dns`, "dns-full\n");
		putDb(r.s, U, [["dns-full", "1", "usr/sbin/dns"], ["httpd", "2", "usr/sbin/httpd"]], ["dns-full", "httpd"]);
		r.boot("B", "3");
		expect(r.s.text(`${U}/usr/sbin/dns`)).toBe("dns-full\n");
		expect(r.packages()).toEqual(["httpd 3", "dns-full 1"]);
		expect(r.world()).toEqual(["httpd=3", "dns-full"]);
	});
	test("a file whose directory hides the image's goes back", () => {
		const r = used();
		r.boot("B", "3", { HIDDEN: "usr/sbin" });
		expect(r.s.text(`${U}/usr/sbin/httpd`)).toBe("httpd 2\n");
	});
	test("a power cut at any move: the next boot finishes the change or undoes it", () => {
		let n = 0;
		for (let cut = 1; ; cut++) {
			const r = used();
			rmSync(r.s.at("moves"), { force: true });
			const code = r.boot("B", "3", { CUT: `${cut}` }).code;
			if (code === 0) break;
			n++;
			r.boot("B", "3");
			after(r);
			const t = used();
			rmSync(t.s.at("moves"), { force: true });
			t.boot("B", "3", { CUT: `${cut}` });
			t.boot("A", "1");
			back(t);
		}
		expect(n).toBeGreaterThan(5);
	});
});
