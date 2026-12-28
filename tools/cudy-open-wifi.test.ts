// SPDX-License-Identifier: GPL-2.0-only
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sandbox } from "./sandbox.ts";

const PKG = join(import.meta.dir, "../openwrt/package");
const KVER = readFileSync(join(import.meta.dir, "../build.sh"), "utf8").match(/^KVER=(.*)$/m)![1];
const BUSYBOX = Bun.which("busybox");
const ASH = BUSYBOX ? [BUSYBOX, "ash"] : ["sh"];
const MARK = "etc/cudy-wifi-boot.trying";
const WDT = "proc/bcm96764_wdt_kick_secs";
const NODES = { wl0: "90000000.vpcie", wl1: "98000000.vpcie" };

setDefaultTimeout(60_000);
// one directory for all sandboxes: macos checks every new script at its first run
const BIN = mkdtempSync(join(tmpdir(), "open-wifi-bin-"));
const dirs = [BIN];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

// $F/config is uci, one "config.section.option=value" a line; $F/knobs/NAME makes
// something fail; $F/at/SECONDS is a script that runs when that time has come
const BOARD = '{ "model": { "id": "cudy,wr3600e-v1" } }\n';
// the commands of the router
const fake = (name: string, body: string) => writeFileSync(join(BIN, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
{
	fake("uci", `[ "$1" != -q ] || shift
k=\${2%%=*}
case "$1" in
get) sed -n "s#^$k=##p" $F/config | grep . ;;
set) grep -v "^$k=" $F/config > $F/config.n; echo "$2" >> $F/config.n; mv $F/config.n $F/config
	case "$k" in cudy_wifi_boot.*) echo "$2" >> $F/etc/config/cudy_wifi_boot ;; esac ;;
delete) grep -v "^$k=" $F/config > $F/config.n; mv $F/config.n $F/config ;;
esac`);
	fake("uname", `echo ${KVER}`);
	fake("logger", 'shift 2; echo "$*" >> $F/syslog');
	fake("cudy-wifi-stage", `[ ! -e $F/knobs/identity ] || exit 1
mkdir -p $F/lib/firmware/cudy; echo nvm > $F/lib/firmware/cudy/board.nvm
echo 02:00:00:00:00:12 02:00:00:00:00:13`);
	fake("board_detect", 'echo board_detect >> $F/calls; [ ! -e $F/knobs/board ] || exit 1; echo made > $F/etc/board.json');
	fake("modprobe", 'mkdir -p $F/sys/module/$1');
	fake("insmod", `m=\${1##*/}; m=\${m%.ko}; shift
echo "insmod $m $*" >> $F/calls
[ ! -e $F/knobs/$m ] || exit 1
mkdir -p $F/sys/module/$m
[ "$m" = b43-next ] || exit 0
cp $F/${WDT} $F/wdt-at-load
for i in 0 1; do
	case "$2$i" in *=10|*=21|*=30|*=31) ;; *) continue ;; esac
	n=9$((i * 8))000000.vpcie
	mkdir -p $F/sys/devices/platform/ubus/$n/bcmn$i:3 $F/sys/class/ieee80211/phy$i
	ln -sfn $F/sys/devices/platform/ubus/$n/bcmn$i:3 $F/sys/class/ieee80211/phy$i/device
done`);
	fake("wifi", 'echo "wifi $*" >> $F/calls; touch $F/aps');
	fake("ubus", `if [ -e $F/aps ] && [ ! -e $F/knobs/aps ]; then echo up; else echo down; fi`);
	// what the script asks of the two status calls, answered from up or down
	fake("jsonfilter", `[ "$1" != -i ] || { grep -ao cudy, $2; exit; }
read -r state
case "$2" in
@.status) [ $state = up ] && echo ENABLED ;;
*.up) [ $state = up ] && echo true || echo false ;;
*.section) echo ap ;;
*.ifname) [ $state = down ] || echo wlx ;;
esac`);
	fake("sleep", `read -r up rest < $F/proc/uptime
now=\${up%.*}; end=$((now + \${1%.*}))
for t in $(ls $F/at 2>/dev/null | sort -n); do
	[ $t -le $end ] || break
	echo "$t.00 0" > $F/proc/uptime
	mv $F/at/$t $F/now; . $F/now
done
echo "$end.00 0" > $F/proc/uptime`);
	fake("dmesg", "echo kernel");
	fake("logread", `echo 'hostapd: Using interface wl0 with hwaddr 02:00:00:00:00:12 and ssid "Another one"'
echo 'dnsmasq-dhcp[1]: DHCPACK(br-lan) 192.168.10.5 02:00:00:00:00:13 Marias-phone'
echo 'dnsmasq-dhcp[1]: not giving name Ivans-laptop to the DHCP lease of 192.168.10.6'`);
	fake("iw", `printf 'phy#0\\n\\tInterface wl0\\n\\t\\taddr 02:00:00:00:00:12\\n\\t\\tssid My network\\n\\t\\tchannel 36 (5180 MHz)\\n'`);
	fake("reboot", 'echo reboot >> $F/calls');
	fake("cudy-open-wifi", `exec ${ASH.join(" ")} $F/usr/sbin/cudy-open-wifi "$@"`);
}

class Router {
	s = sandbox("open-wifi-");
	constructor(options: Record<string, string> = {}) {
		const { s } = this;
		dirs.push(s.f);
		const conf = { enabled: "1", driver: "open", ...options };
		this.config(Object.entries(conf).map(([k, v]) => `cudy_wifi_boot.main.${k}=${v}`));
		s.put("etc/config/cudy_wifi_boot", JSON.stringify(options));
		s.put("etc/cudy-release", "version=1\n");
		s.put("overlay/owrt25/.keep", "");
		s.put("etc/board.json", BOARD);
		for (const [from, to] of [
			["cudy-open-wifi/files/cudy-open-wifi", "usr/sbin/cudy-open-wifi"],
			["cudy-open-wifi/files/cudy-open-wifi.init", "etc/init.d/cudy-open-wifi"],
			["cudy-open-wifi/files/cudy-open-wifi.hotplug", "etc/hotplug.d/net/30-cudy-open-wifi"],
			["cudy-wifi-boot/files/cudy-wifi-mark", "usr/libexec/cudy-wifi-mark"],
			["cudy-wifi-boot/files/cudy-wifi-security", "usr/libexec/cudy-wifi-security"],
			["cudy-wifi-boot/files/cudy-wifi-boot", "usr/sbin/cudy-wifi-boot"],
		]) s.put(to, s.local(readFileSync(join(PKG, from), "utf8")), 0o755);
		s.image("etc/init.d/cudy-platform", (t) => t.replace(/^#!.*/, "#!/bin/sh") + '\n"$1"\n');
		s.put("etc/init.d/packet_steering", `#!/bin/sh\necho "packet_steering $1" >> ${s.f}/calls\n`, 0o755);
		s.put("usr/libexec/cudy-open-wifi-config", `#!/bin/sh\necho "config $*" >> ${s.f}/calls
for b in 5g 2g; do uci set wireless.open$b.macaddr=x; done\n`, 0o755);
		this.reset();
	}
	config(lines: string[]) { this.s.put("config", lines.map((l) => `${l}\n`).join("")); }
	knob = (name: string) => this.s.put(`knobs/${name}`, "");
	at = (seconds: number, script: string) => this.s.put(`at/${seconds}`, script);
	/** everything that is not on flash */
	reset(trial = false) {
		const { s } = this;
		for (const d of ["tmp", "sys", "proc", "at", "aps", "calls"]) rmSync(s.at(d), { recursive: true, force: true });
		s.put("tmp/sysinfo/board_name", "cudy,wr3600e-v1\n");
		if (trial) s.put("tmp/cudy-trial", "2\n");
		s.put("proc/uptime", "40.00 0\n");
		s.put(WDT, trial ? "900\n" : "0\n");
		mkdirSync(s.at("sys/bus/platform/devices"), { recursive: true });
		for (const n of Object.values(NODES)) {
			s.dir(`sys/devices/platform/ubus/${n}`);
			symlinkSync(s.at(`sys/devices/platform/ubus/${n}`), s.at(`sys/bus/platform/devices/${n}`));
		}
	}
	sh = (script: string) => this.s.run([...ASH, "-c", script], { F: this.s.f, PATH: `${this.s.at("bin")}:${BIN}:${process.env.PATH}` });
	boot(trial = false) {
		this.reset(trial);
		return this.sh(`. ${this.s.at("etc/init.d/cudy-open-wifi")}; boot; wait`);
	}
	/** a boot that is reset at that time, by a panic or a hang */
	bootReset(seconds: number) {
		this.reset();
		this.at(seconds, "kill -9 $PPID; exit 0");
		return this.sh(`. ${this.s.at("etc/init.d/cudy-open-wifi")}; boot; wait`);
	}
	vendor = (what: string) => this.sh(`${ASH.join(" ")} ${this.s.at("usr/sbin/cudy-wifi-boot")} ${what}`);
	get = (option: string) => (this.s.text("config") ?? "").match(new RegExp(`^${option}=(.*)$`, "m"))?.[1] ?? null;
	driver = () => this.get("cudy_wifi_boot.main.driver");
	mark = () => this.s.text(MARK)?.trim().replace(/[0-9a-f]{64}/, "ID") ?? null;
	deadline = () => +this.s.text(WDT)!;
	loaded = () => this.s.calls().some((c) => c.startsWith("insmod b43-next"));
	rebooted = () => this.s.calls().includes("reboot");
	status = () => this.sh(`${ASH.join(" ")} ${this.s.at("usr/sbin/cudy-open-wifi")} status`).out.trim();
}

describe("who has the radios", () => {
	test("the vendor driver, unless the switch says open", () => {
		for (const options of [{ driver: "stock" }, { driver: "" }, { enabled: "0" }]) {
			const r = new Router(options);
			r.boot();
			expect(r.s.calls()).toEqual([]);
			expect(r.s.text("tmp/cudy-open-wifi/boot.log")).toBeNull();
			expect(r.mark()).toBeNull();
		}
	});
	test("the open driver: it may transmit, the vendor start and its watch stand back", () => {
		const r = new Router();
		r.boot();
		expect(r.s.calls().find((c) => c.startsWith("insmod b43-next")))
			.toBe("insmod b43-next ax_tx=1 buses=3 be_aps=4 be_160=1 be_eht=1 be_ed=-62 ax_mac=02:00:00:00:00:12,02:00:00:00:00:13");
		expect(r.get("wireless.open5g.path")).toBe("platform/ubus/90000000.vpcie/bcmn0:3");
		expect(r.get("wireless.open2g.path")).toBe("platform/ubus/98000000.vpcie/bcmn1:3");
		expect(r.driver()).toBe("open");
		expect(r.status()).toContain("started");
		for (const how of ["boot", "start"]) expect(r.vendor(how).out).toContain("open driver");
		expect(r.vendor("status").out).toContain("Open driver: started");
		expect(r.s.text("tmp/cudy-wifi-boot/phase")).toBeNull();
	});
	test("on the WR3600 too, but not on the WR3600H, where nobody has tried it", () => {
		for (const [board, driver] of [["cudy,wr3600-v1", "open"], ["cudy,wr3600h-v1", "stock"]]) {
			const r = new Router();
			r.reset();
			r.s.put("tmp/sysinfo/board_name", `${board}\n`);
			r.sh(`. ${r.s.at("etc/init.d/cudy-open-wifi")}; boot; wait`);
			expect(r.driver()).toBe(driver);
			expect(r.loaded()).toBe(driver === "open");
			expect(r.rebooted()).toBe(false);
		}
	});
	test("more parameters of the driver from the settings, but nothing else", () => {
		const load = (open_options: string) => {
			const r = new Router({ open_options });
			r.boot();
			expect(r.driver()).toBe("open");
			return r.s.calls().find((c) => c.startsWith("insmod b43-next"))!.split("00:13")[1];
		};
		expect(load("ax_txbf=1 be_watch=0")).toBe(" ax_txbf=1 be_watch=0");
		for (const bad of ["ax_txbf=1; reboot", "$(reboot)", "a=* b=/"]) expect(load(bad)).toBe("");
	});
	test("the board's file, which a power cut leaves empty or full of zeros, is made again before the radios are there", () => {
		for (const [left, made] of [["", true], ["\0".repeat(900), true], [null, true], [BOARD, false]] as const) {
			const r = new Router();
			if (left === null) rmSync(r.s.at("etc/board.json"));
			else r.s.put("etc/board.json", left);
			r.boot();
			const calls = r.s.calls(), at = calls.indexOf("board_detect");
			expect(at >= 0).toBe(made);
			expect(at).toBeLessThan(calls.findIndex((c) => c.startsWith("insmod mac80211")));
			expect(r.s.text("etc/board.json")).toBe(made ? "made\n" : BOARD);
			expect(r.driver()).toBe("open");
		}
		const bad = new Router();
		bad.s.put("etc/board.json", "");
		bad.knob("board");
		bad.boot();
		expect(bad.loaded()).toBe(false);
		expect(bad.driver()).toBe("stock");
	});
	test("one radio alone", () => {
		const r = new Router({ open_radios: "2g" });
		r.boot();
		expect(r.s.calls()).toContain("insmod cudy-wlan-setup units=2");
		expect(r.get("wireless.open2g.path")).toBe("platform/ubus/98000000.vpcie/bcmn1:3");
		expect(r.driver()).toBe("open");
	});
	test("a claim that cannot be met leaves this boot to the vendor driver", () => {
		const taken = new Router(), radios = new Router({ open_radios: "6g" });
		taken.reset();
		taken.s.dir(`sys/devices/platform/ubus/${NODES.wl1}/driver`);
		taken.sh(`. ${taken.s.at("etc/init.d/cudy-open-wifi")}; boot; wait`);
		radios.boot();
		for (const r of [taken, radios]) {
			expect(r.driver()).toBe("stock");
			expect(r.loaded()).toBe(false);
			expect(r.rebooted()).toBe(false);
			expect(r.s.text("tmp/cudy-open-wifi/boot.log")).toBeNull();
		}
	});
	test("netifd has no address to take the vendor driver's radio by", () => {
		const good = new Router({ open_radios: "2g" }), bad = new Router();
		good.boot();
		bad.knob("mac80211");
		bad.boot();
		for (const r of [good, bad]) {
			expect(r.get("wireless.open5g.macaddr")).toBeNull();
			expect(r.get("wireless.open2g.macaddr")).toBeNull();
		}
	});
});

describe("the watchdog's deadline", () => {
	test("armed when the driver loads, gone after the start", () => {
		const r = new Router();
		r.boot();
		expect(+r.s.text("wdt-at-load")!).toBe(340);
		expect(r.deadline()).toBe(0);
	});
	test("a trial boot's own is never passed, and is in force again", () => {
		const r = new Router();
		r.reset(true);
		r.s.put("proc/uptime", "700.00 0\n");
		r.sh(`. ${r.s.at("etc/init.d/cudy-open-wifi")}; boot; wait`);
		expect(+r.s.text("wdt-at-load")!).toBe(900);
		expect(r.deadline()).toBe(900);
	});
});

describe("back to the vendor driver", () => {
	for (const what of ["identity", "mac80211", "cudy-wlan-setup", "b43-next", "aps"]) {
		test(`${what} fails: a log on flash, a reboot, and never again by itself`, () => {
			const r = new Router();
			r.knob(what);
			r.boot();
			expect(r.driver()).toBe("stock");
			expect(r.rebooted()).toBe(true);
			expect(r.mark()).toBeNull();
			expect(r.s.text("overlay/owrt25/open-wifi-fail.log.gz")).not.toBeNull();
			r.boot();
			expect(r.loaded()).toBe(false);
		});
	}
	test("an access point lost in the first two minutes", () => {
		const r = new Router();
		r.reset();
		r.at(100, "rm $F/aps");
		r.sh(`. ${r.s.at("etc/init.d/cudy-open-wifi")}; boot; wait`);
		expect(r.driver()).toBe("stock");
		expect(r.rebooted()).toBe(true);
	});
	test("a reset before the start came to its end: at once", () => {
		const r = new Router();
		r.bootReset(100);
		expect(r.mark()).toBe("1 ID start");
		r.boot();
		expect(r.driver()).toBe("stock");
		expect(r.loaded()).toBe(false);
	});
	test("two resets in a row some minutes after it", () => {
		const r = new Router();
		r.bootReset(400);
		expect(r.mark()).toBe("1 ID up");
		r.bootReset(400);
		expect(r.driver()).toBe("open");
		expect(r.mark()).toBe("2 ID up");
		r.boot();
		expect(r.driver()).toBe("stock");
		expect(r.loaded()).toBe(false);
		expect(r.mark()).toBeNull();
	});
	test("a boot that lasts forgets the reset before it", () => {
		const r = new Router();
		r.bootReset(400);
		r.boot();
		expect(r.mark()).toBeNull();
		r.bootReset(400);
		expect(r.mark()).toBe("1 ID up");
	});
	test("resets with another firmware do not count", () => {
		const r = new Router();
		r.bootReset(400);
		r.bootReset(400);
		r.s.put("etc/cudy-release", "version=2\n");
		r.boot();
		expect(r.driver()).toBe("open");
		expect(r.loaded()).toBe(true);
	});
	for (const [when, seconds] of [["during the start", 100], ["some minutes after it", 400]] as const) {
		test(`a reboot by hand ${when} is no reset`, () => {
			const r = new Router();
			r.reset();
			r.at(seconds, `${ASH.join(" ")} $F/usr/sbin/cudy-wifi-boot shutdown; rm $F/aps`);
			r.sh(`. ${r.s.at("etc/init.d/cudy-open-wifi")}; boot; wait`);
			expect(r.mark()).toBeNull();
			expect(r.driver()).toBe("open");
			expect(r.rebooted()).toBe(false);
		});
	}
});

test("a report has the driver's state, but no names of networks and no whole addresses", () => {
	const r = new Router();
	r.boot();
	r.s.put("sys/kernel/debug/b67-phy0/phywatch", "temperature 61000\n");
	r.s.put("sys/kernel/debug/b67-phy0/stas", "slot 0: 1a:2b:3c:4d:5e:6f, AID 1\n");
	const { out } = r.sh(`${ASH.join(" ")} ${r.s.at("usr/sbin/cudy-open-wifi")} report`);
	for (const s of ["cudy,wr3600e-v1", "started", "temperature 61000", "slot 0: 1a:2b:3c:xx:xx:xx, AID 1", "== iw", "channel 36",
		"DHCPACK(br-lan) 192.168.10.5 02:00:00:xx:xx:xx\n"])
		expect(out).toContain(s);
	for (const s of ["4d:5e:6f", "My network", "Another one", "Marias", "Ivans"]) expect(out).not.toContain(s);
});

describe("receive steering", () => {
	const event = (r: Router, action: string, dev: string) =>
		r.sh(`ACTION=${action} INTERFACE=${dev}; . ${r.s.at("etc/hotplug.d/net/30-cudy-open-wifi")}`);
	const reloads = (r: Router) => r.s.calls().filter((c) => c === "packet_steering reload").length;
	test("set again when a radio's interface is made, for nothing else and not for the vendor driver", () => {
		const r = new Router();
		r.s.dir("sys/class/net/wl0/phy80211");
		r.s.dir("sys/class/net/eth0");
		event(r, "add", "wl0");
		expect(reloads(r)).toBe(0);
		r.s.dir("tmp/cudy-open-wifi");
		event(r, "add", "eth0");
		event(r, "remove", "wl0");
		expect(reloads(r)).toBe(0);
		event(r, "add", "wl0");
		expect(reloads(r)).toBe(1);
	});
});
