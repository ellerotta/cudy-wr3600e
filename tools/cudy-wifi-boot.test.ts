// SPDX-License-Identifier: GPL-2.0-only
import { afterAll, afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const REPO = join(import.meta.dir, "..");
const PKG = join(REPO, "openwrt/package");
const KVER = readFileSync(join(REPO, "build.sh"), "utf8").match(/^KVER=(.*)$/m)![1];
// not debian's: that one runs its own applets before anything in PATH, so also before the fakes
const busybox = Bun.which("busybox");
const BUSYBOX = busybox && Bun.spawnSync([busybox, "ash", "-c", "uname"], { env: { PATH: "/nonexistent" } }).exitCode !== 0 ? busybox : null;
const ASH = BUSYBOX ? [BUSYBOX, "ash"] : ["sh"];
const SLEEP = Bun.which("sleep")!;
const MARK = "etc/cudy-wifi-boot.trying";
const WDT = "proc/bcm96764_wdt_kick_secs";

const PROFILE = {
	enabled: "1", country: "RU",
	ssid2_2g: "74776f", ssid2_5g: "66697665", security_2g: "open", security_5g: "open",
	channel_2g: "6", channel_5g: "36", width_2g: "20", width_5g: "20", wide_width_5g: "80",
};

setDefaultTimeout(60_000);

// the commands of the router that the wi-fi start uses. $F is the sandbox;
// $F/knobs/NAME makes one of them fail
const FAKES: Record<string, string> = {
	uci: `dir=$F/etc/config
while :; do case "$1" in -c) dir=$2; shift 2 ;; -q) shift ;; *) break ;; esac; done
awk -v o="\${2##*.}" -v q="'" '$1 == "option" && $2 == o { gsub(q, "", $3); print $3; found = 1 } END { exit !found }' "$dir/cudy_wifi_boot"`,
	uname: `echo ${KVER}`,
	sync: "exit 0",
	logger: `while [ $# -gt 1 ]; do shift; [ "\${1#-}" != "$1" ] || [ $# = 1 ] || case "$2" in -*) ;; *) break ;; esac; done
echo "\${*#cudy-wifi-boot }" >> $F/syslog`,
	// time passes without waiting; the watch gets as many minutes as the test gives
	sleep: `read -r up rest < $F/proc/uptime
echo "$((\${up%.*} + $1)).00 0" > $F/proc/uptime
if [ "$1" = 60 ]; then
	n=$(cat $F/minutes); [ "$n" -gt 0 ] || exit 1
	echo $((n - 1)) > $F/minutes
fi
exec ${SLEEP} 0.05`,
	dmesg: "cat $F/dmesg",
	modprobe: "exit 0",
	rmmod: "rm -r $F/sys/module/$1",
	insmod: `m=\${1##*/}; m=\${m%.ko}; shift
echo "insmod $m $*" >> $F/calls
[ ! -e $F/knobs/no_$m ] || exit 1
if [ -e $F/knobs/hang_$m ]; then
	cp $F/${WDT} $F/wdt-at-reset
	kill -9 $PPID $(cat $F/start.pid)
	exit 1
fi
mkdir -p $F/sys/module/$m/parameters $F/sys/module/$m/sections
case "$m" in
h30_rx_snapshot) for c in 0 1 2 3; do echo "H30_CPU_ATTR cpu=$c x prrr=000a81a8 nmrr=555540e0 ttbr=00000a4a"; done >> $F/dmesg ;;
bcm_shim)
	for t in DMA419_SELFTEST SKB419_SELFTEST SKB419_BRIDGE NETDEV419_SELFTEST NETDEVWRITE_SELFTEST NETDEV419_LIFECYCLE \\
		WIPHY419_SELFTEST WIPHY419_LIFECYCLE_SELFTEST WIPHY419_VENDOR_SELFTEST WDEV419_SELFTEST WDEV419_ADOPT_SELFTEST \\
		CUSTOM_REG_RTNL_SELFTEST CUSTOM_REG_ASYNC_SELFTEST SKB419_TX_ROOM; do echo "$t PASS"; done >> $F/dmesg ;;
hnd) echo 0xbf000000 > $F/sys/module/hnd/sections/.text ;;
wl)
	cp $F/proc/sys/kernel/printk $F/printk-at-wl
	for d in wl0 wl1; do mkdir -p $F/sys/class/net/$d; echo 0x1002 > $F/sys/class/net/$d/flags; done ;;
esac
exit 0`,
	ip: `[ "$1 $2" = "link set" ] || exit 0
shift 2; [ "$1" != dev ] || shift
d=$F/sys/class/net/$1
case "$2" in
nomaster) rm -f $d/master $F/sys/class/net/br-lan/brif/$1 ;;
master) : > $d/master; : > $F/sys/class/net/br-lan/brif/$1 ;;
down) echo 0x1002 > $d/flags ;;
esac`,
	iw: `case "$*" in
"reg set "*) echo "$3" > $F/country ;;
"reg get") printf 'global\\ncountry %s: DFS-UNSET\\n\\t(5170 - 5330 @ 160), (N/A, 20), (N/A)\\n' "$(cat $F/country)" ;;
"dev wl0 info") echo 'wiphy 0' ;;
"dev wl1 info") echo 'wiphy 1' ;;
"dev "*" set type managed") rm -f $F/ap_$2 ;;
"phy phy"*)
	for c in 1 2 3 4 5 6 7 8 9 10 11 12 13; do echo "* $((2407 + 5 * c)) MHz [$c]"; done
	for c in 36 40 44 48; do
		[ ! -e $F/knobs/channel_5g ] || echo "* $((5000 + 5 * c)) MHz [$c] (disabled)" && echo "* $((5000 + 5 * c)) MHz [$c]"
	done | if [ -e $F/knobs/channel_5g ]; then grep disabled; else cat; fi ;;
esac`,
	wl66ctl: `d=$1; b=5g; [ "$d" = wl0 ] || b=2g; shift
case "$1" in
country) [ -e $F/knobs/country_$d ] && echo "country=US ccode=US revision=0" || echo "country=$2 ccode=$2 revision=0" ;;
bw_cap) if [ $# = 3 ]; then printf '0x%x\\n' "$3" > $F/bw_$d; else cat $F/bw_$d; fi ;;
chanspec) if [ $# = 2 ]; then echo "$2" > $F/spec_$d; else echo "$b$(cat $F/spec_$d) (0x1)"; fi ;;
esac`,
	hostapd: `for conf; do :; done
d=$(sed -n 's/^interface=//p' $conf)
echo "hostapd $d" >> $F/calls
# the vendor driver takes no beacon of an interface that already was an ap
[ ! -e $F/ap_$d ] || exit 1
: > $F/ap_$d
[ ! -e $F/knobs/hostapd_$d ] || exit 1
b=5g; [ "$d" = wl0 ] || b=2g
sh -c 'trap "rm -rf $1/proc/$$; exit 0" TERM; while :; do ${SLEEP} 0.02; done' hostapd $F > /dev/null 2>&1 < /dev/null &
echo $! >> $F/hostapds; echo $! > $F/tmp/cudy-ap-$b.pid
mkdir -p $F/proc/$! $F/tmp/cudy-ap-$b
printf 'hostapd\\0%s\\0' "$conf" > $F/proc/$!/cmdline
echo ENABLED > $F/state_$d
echo 0x1003 > $F/sys/class/net/$d/flags`,
	hostapd_cli: `b=\${2##*-}; d=$4
[ -e $F/proc/$(cat $F/tmp/cudy-ap-$b.pid 2>/dev/null || echo none)/cmdline ] || exit 255
case "$5" in
status) echo "state=$(cat $F/state_$d)" ;;
disable) echo DISABLED > $F/state_$d; echo OK ;;
esac`,
};
if (!Bun.which("flock")) FAKES.flock = "exit 0";
if (!Bun.which("sha256sum")) FAKES.sha256sum = 'exec shasum -a 256 "$@"';
FAKES["cudy-wifi-stage"] = `exec ${ASH.join(" ")} $F/usr/sbin/cudy-wifi-stage.sh "$@"`;

// one directory for all sandboxes: macos checks every new script at its first run
const BIN = mkdtempSync(join(tmpdir(), "wifi-boot-bin-"));
for (const [name, body] of Object.entries(FAKES)) writeFileSync(join(BIN, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
if (BUSYBOX) {
	mkdirSync(join(BIN, "busybox"));
	Bun.spawnSync([BUSYBOX, "--install", "-s", join(BIN, "busybox")]);
}
afterAll(() => rmSync(BIN, { recursive: true, force: true }));

const routers: Router[] = [];
afterEach(() => {
	for (const r of routers.splice(0)) {
		for (const pid of r.lines("hostapds")) try { process.kill(+pid, "SIGKILL"); } catch {}
		rmSync(r.f, { recursive: true, force: true });
	}
});

class Router {
	f = mkdtempSync(join(tmpdir(), "wifi-boot-"));
	profile: Record<string, string> = { ...PROFILE };

	constructor() {
		routers.push(this);
		this.install("cudy-wifi-boot/files/cudy-wifi-boot", "usr/sbin/cudy-wifi-boot.sh");
		this.put("usr/sbin/cudy-wifi-boot", `#!/bin/sh\necho $$ > ${this.f}/start.pid\nexec ${ASH.join(" ")} ${this.f}/usr/sbin/cudy-wifi-boot.sh "$@"\n`, 0o755);
		this.install("cudy-wifi-compat/files/cudy-wifi-stage", "usr/sbin/cudy-wifi-stage.sh");
		this.install("cudy-wifi-boot/files/cudy-wifi-boot.init", "etc/init.d/cudy-wifi-boot");
		this.install("cudy-wifi-boot/files/cudy-wifi-security", "usr/libexec/cudy-wifi-security");
		this.install("cudy-wifi-boot/files/cudy-wifi-mark", "usr/libexec/cudy-wifi-mark");
		this.install("../files/etc/init.d/cudy-platform", "etc/init.d/cudy-platform.sh");
		this.put("etc/init.d/cudy-platform", `#!/bin/sh\n. ${this.f}/etc/init.d/cudy-platform.sh\n"$1"\n`, 0o755);
		this.put("etc/cudy-storage-mode", "r82-cudy66-data\n");
		this.put("etc/cudy-public-release", "");
		this.put("etc/cudy-release", "version=1\n");
		this.put("usr/share/cudy-wifi/r82-board.nvm", "nvm");
		this.put("usr/share/cudy-wifi/cudy-ap-channels", "RU 8191 8191 268435455 268435455 268435455 268435455\n");
		let sums = "";
		for (const m of ["wlshared", "hnd", "wl"]) {
			this.put(`lib/modules/${KVER}/${m}.ko`, m);
			sums += `${new Bun.CryptoHasher("sha256").update(m).digest("hex")}  ${m}.ko\n`;
		}
		this.put("usr/share/cudy-wifi/vendor.SHA256SUMS", sums);
		this.save({});
		this.reset();
	}

	put(path: string, body: string, mode?: number) {
		mkdirSync(dirname(join(this.f, path)), { recursive: true });
		writeFileSync(join(this.f, path), body);
		if (mode) chmodSync(join(this.f, path), mode);
	}
	install(from: string, to: string) {
		this.put(to, readFileSync(join(PKG, from), "utf8")
			.replace(/(?<![\w.}$/])\/(proc|sys|tmp|etc|lib|usr)\//g, `${this.f}/$1/`)
			.replaceAll("/dev/kmsg", `${this.f}/kmsg`), 0o755);
	}
	text = (path: string) => (existsSync(join(this.f, path)) ? readFileSync(join(this.f, path), "utf8") : "");
	lines = (path: string) => this.text(path).split("\n").filter(Boolean);
	has = (path: string) => existsSync(join(this.f, path));
	knob(name: string, on = true) {
		if (on) this.put(`knobs/${name}`, "");
		else rmSync(join(this.f, "knobs", name), { force: true });
	}
	save(options: Record<string, string>) {
		Object.assign(this.profile, options);
		this.put("etc/config/cudy_wifi_boot", "config boot 'main'\n" +
			Object.entries(this.profile).map(([k, v]) => `\toption ${k} '${v}'\n`).join(""));
	}

	// everything that is not on flash
	reset(trial = false) {
		for (const d of ["tmp", "sys", "proc"]) rmSync(join(this.f, d), { recursive: true, force: true });
		for (const n of ["calls", "syslog", "kmsg", "dmesg", "wdt-at-reset"]) this.put(n, "");
		this.put("tmp/sysinfo/board_name", "cudy,wr3600e-v1\n");
		if (trial) this.put("tmp/cudy-trial", "2\n");
		this.put("sys/class/mtd/mtd3/name", "image\n");
		this.put("sys/class/ubi/ubi0/mtd_num", "3\n");
		this.put("sys/class/net/eth1/address", "02:00:00:00:00:10\n");
		mkdirSync(join(this.f, "sys/class/net/br-lan/brif"), { recursive: true });
		this.put("proc/uptime", "35.00 0\n");
		this.put("proc/cmdline", "\n");
		this.put("proc/sys/kernel/printk", "7\t4\t1\t7\n");
		this.put(WDT, trial ? "900\n" : "0\n");
		this.put("proc/interrupts", [129, 130, 131, 134, 132, 139, 140, 141, 144, 142]
			.map((h, i) => `${37 + i}: 0 0 0 0 GIC-0 ${h} Level wlpcie:x\n`).join(""));
	}
	sh(script: string) {
		const p = Bun.spawnSync([...ASH, "-c", script], {
			env: { PATH: `${BIN}:${BIN}/busybox:${process.env.PATH}`, F: this.f },
		});
		return { code: p.exitCode, out: p.stdout.toString() + p.stderr.toString() };
	}
	init = (action: string) => this.sh(`. ${this.f}/etc/init.d/cudy-wifi-boot; ${action}; rc=$?; wait; exit $rc`);
	boot = (trial = false) => (this.reset(trial), this.init("boot"));
	run = (command: string) => this.sh(`${this.f}/usr/sbin/cudy-wifi-boot ${command}`);
	watch(minutes: number) {
		this.put("minutes", `${minutes}\n`);
		this.run("watch");
	}
	// hostapd is gone without having taken its access point down
	hostapdDies(band: string) {
		const pid = this.text(`tmp/cudy-ap-${band}.pid`).trim();
		process.kill(+pid, "SIGKILL");
		rmSync(join(this.f, "proc", pid), { recursive: true });
	}
	deadline = () => this.text(WDT).trim();
	up = (dev: string) => this.has(`sys/class/net/br-lan/brif/${dev}`) && this.text(`state_${dev}`).trim() === "ENABLED";
	started = (dev: string) => this.lines("calls").filter((c) => c === `hostapd ${dev}`).length;
	loaded = (module: string) => this.lines("calls").some((c) => c.startsWith(`insmod ${module} `));
}

describe("a start that works", () => {
	test("both bands are up, the deadline and the mark are gone, multi-link is off, the console level is back", () => {
		const r = new Router();
		r.boot();
		expect(r.text("tmp/cudy-wifi-boot/phase")).toContain("Both APs started");
		expect([r.up("wl0"), r.up("wl1")]).toEqual([true, true]);
		expect(r.text("spec_wl0") + r.text("spec_wl1")).toBe("36/80\n6\n");
		expect(r.deadline()).toBe("0");
		expect(r.has(MARK)).toBe(false);
		expect(r.lines("calls").find((c) => c.startsWith("insmod bcm_shim"))).toContain('wl_mlo_config="-1 -1 -1 -1"');
		expect(r.text("printk-at-wl")).toStartWith("8");
		expect(r.text("proc/sys/kernel/printk").trim()).toStartWith("7");
	});
	test("in a trial boot the trial's deadline is in force again", () => {
		const r = new Router();
		r.boot(true);
		expect(r.up("wl0") && r.up("wl1")).toBe(true);
		expect(r.deadline()).toBe("900");
	});
	test("turned off in the settings, nothing is loaded", () => {
		const r = new Router();
		r.save({ enabled: "0" });
		r.boot();
		expect(r.lines("calls")).toEqual([]);
	});
});

describe("a failure the script sees leaves the router running", () => {
	const failures: [string, string[], Record<string, string>][] = [
		["the shim does not load", ["no_bcm_shim"], {}],
		["wl.ko does not load", ["no_wl"], {}],
		["the radios refuse the country", ["country_wl0", "country_wl1"], {}],
		["hostapd fails on both bands", ["hostapd_wl0", "hostapd_wl1"], {}],
	];
	for (const [what, knobs, options] of failures) {
		for (const trial of [false, true]) {
			test(`${what}${trial ? ", trial boot" : ""}`, () => {
				const r = new Router();
				r.save(options);
				for (const k of knobs) r.knob(k);
				r.boot(trial);
				expect(r.loaded("bcm_shim")).toBe(true);
				expect(r.deadline()).toBe(trial ? "900" : "0");
				expect(r.has(MARK)).toBe(false);
				expect(r.has("tmp/cudy-wifi-boot/failed")).toBe(true);
				expect(r.text("syslog")).toContain("Wi-Fi did not start");
				expect(r.text("proc/sys/kernel/printk").trim()).toStartWith("7");
			});
		}
	}
});

describe("one band fails", () => {
	const bands = [["5g", "wl0", "wl1", "2.4"], ["2g", "wl1", "wl0", "5"]];
	for (const [band, dev, other, otherName] of bands) {
		const failures: [string, string | null, Record<string, string>][] = [
			["a wrong channel in the settings", null, { [`channel_${band}`]: "200" }],
			["the radio refuses the country", `country_${dev}`, {}],
			["hostapd fails", `hostapd_${dev}`, {}],
		];
		if (band === "5g") failures.push(["the radio refuses the channel", "channel_5g", {}]);
		for (const [what, knob, options] of failures) {
			test(`${band}: ${what}, the other band is up`, () => {
				const r = new Router();
				r.save(options);
				if (knob) r.knob(knob);
				r.boot();
				expect(r.up(other)).toBe(true);
				expect(r.has(`sys/class/net/br-lan/brif/${dev}`)).toBe(false);
				expect(r.text("tmp/cudy-wifi-boot/phase")).toContain(`Only the ${otherName} GHz AP started`);
				expect(r.has(`tmp/cudy-wifi-boot/down_${band}`)).toBe(true);
				expect(r.deadline()).toBe("0");
				expect(r.has(MARK)).toBe(false);
				expect(r.run("status").out).toContain(`${band === "5g" ? "5" : "2.4"} GHz is down`);
				expect(r.run("shutdown").code).toBe(0);
				expect(r.has(`sys/class/net/br-lan/brif/${other}`)).toBe(false);
			});
		}
	}
});

describe("a reset while the drivers load", () => {
	const hung = () => {
		const r = new Router();
		r.knob("hang_wl");
		r.boot();
		return r;
	};
	test("the deadline is armed when wl.ko hangs, also in a trial boot", () => {
		expect(+hung().text("wdt-at-reset")).toBeWithin(300, 400);
		const r = new Router();
		r.knob("hang_wl");
		r.boot(true);
		expect(+r.text("wdt-at-reset")).toBeWithin(300, 901);
	});
	test("tried again once, off after the second reset, and still off in later boots", () => {
		const r = hung();
		expect(r.text(MARK)).toStartWith("1 ");
		r.boot();
		expect(r.loaded("wl")).toBe(true);
		expect(r.text("syslog")).toContain("ended in a reset");
		expect(r.text(MARK)).toStartWith("2 ");
		for (let i = 0; i < 2; i++) {
			r.boot();
			expect(r.lines("calls")).toEqual([]);
			expect(r.deadline()).toBe("0");
			expect(r.text("syslog")).toContain("Wi-Fi stays off: its start reset the router twice in a row");
			expect(r.text("kmsg")).toContain("Wi-Fi stays off");
			expect(r.run("status").out).toContain("reset the router twice in a row");
		}
	});
	test("the deadline is armed before the shim loads", () => {
		const r = new Router();
		r.knob("hang_bcm_shim");
		r.boot();
		expect(+r.text("wdt-at-reset")).toBeWithin(300, 400);
	});
	test("a good start after one reset forgets it", () => {
		const r = hung();
		expect(r.has(MARK)).toBe(true);
		r.knob("hang_wl", false);
		r.boot();
		expect(r.up("wl0") && r.up("wl1")).toBe(true);
		expect(r.has(MARK)).toBe(false);
	});
	for (const [what, change] of [
		["the settings changed", (r: Router) => r.save({ channel_5g: "40" })],
		["another firmware", (r: Router) => r.put("etc/cudy-release", "version=2\n")],
	] as const) {
		test(`off, then ${what}: the next boot tries again`, () => {
			const r = hung();
			r.boot();
			r.boot();
			expect(r.loaded("bcm_shim")).toBe(false);
			r.knob("hang_wl", false);
			change(r);
			r.boot();
			expect(r.up("wl0") && r.up("wl1")).toBe(true);
			expect(r.has(MARK)).toBe(false);
		});
	}
	test("off, then started by hand in the same boot", () => {
		const r = hung();
		r.boot();
		r.boot();
		expect(r.has("tmp/cudy-wifi-boot")).toBe(false);
		r.knob("hang_wl", false);
		expect(r.init("start").code).toBe(0);
		expect(r.up("wl0") && r.up("wl1")).toBe(true);
		expect(r.has(MARK)).toBe(false);
	});
});

describe("the watch", () => {
	const running = () => {
		const r = new Router();
		r.boot();
		return r;
	};
	test("leaves access points that are up alone", () => {
		const r = running();
		r.watch(5);
		expect([r.started("wl0"), r.started("wl1")]).toEqual([1, 1]);
	});
	test("a hostapd that died is started again, the other band is not touched", () => {
		const r = running();
		r.hostapdDies("5g");
		r.watch(1);
		expect([r.started("wl0"), r.started("wl1")]).toEqual([2, 1]);
		expect(r.up("wl0")).toBe(true);
		expect(r.has("tmp/cudy-wifi-boot/down_5g")).toBe(false);
		expect(r.text("syslog")).toContain("5 GHz AP is back");
	});
	test("an access point that hostapd reports as disabled is started again", () => {
		const r = running();
		r.put("state_wl1", "DISABLED\n");
		r.watch(1);
		expect([r.started("wl0"), r.started("wl1")]).toEqual([1, 2]);
		expect(r.up("wl1")).toBe(true);
	});
	test("a radio that a network restart left without the bridge goes back into it", () => {
		const r = running();
		rmSync(join(r.f, "sys/class/net/br-lan/brif/wl0"));
		r.watch(1);
		expect(r.up("wl0")).toBe(true);
		expect(r.started("wl0")).toBe(1);
	});
	test("one entry with advice after ten failures, no deadline, and it comes back by itself", () => {
		const r = running();
		r.knob("hostapd_wl0");
		r.hostapdDies("5g");
		r.watch(9);
		expect(r.text("syslog")).not.toContain("reboot the router");
		r.watch(20);
		expect(r.lines("syslog").filter((l) => l.includes("reboot the router")).length).toBe(1);
		expect(r.started("wl0")).toBeLessThan(15);
		expect(r.deadline()).toBe("0");
		expect(r.up("wl1")).toBe(true);
		r.knob("hostapd_wl0", false);
		r.watch(10);
		expect(r.up("wl0")).toBe(true);
	});
	test("a band whose hostapd failed at boot comes up later", () => {
		const r = new Router();
		r.knob("hostapd_wl0");
		r.boot();
		r.knob("hostapd_wl0", false);
		r.watch(1);
		expect(r.up("wl0")).toBe(true);
	});
	test("stands still during a sysupgrade and after a shutdown", () => {
		const r = running();
		r.put("tmp/cudy-sysupgrade.force", "0\n");
		r.hostapdDies("5g");
		r.watch(2);
		expect(r.started("wl0")).toBe(1);
		rmSync(join(r.f, "tmp/cudy-sysupgrade.force"));
		expect(r.run("shutdown").code).toBe(0);
		r.watch(2);
		expect([r.started("wl0"), r.started("wl1")]).toEqual([1, 1]);
		expect(r.has("sys/class/net/br-lan/brif/wl1")).toBe(false);
	});
});
