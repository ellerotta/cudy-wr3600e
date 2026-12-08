# OpenWrt 25.12 on the Cudy WR3600E

This is the WR3600E add-on for
[nomorecoolnicknames/cudy-wr3600-openwrt](https://github.com/nomorecoolnicknames/cudy-wr3600-openwrt),
the community port of Linux 6.6 and OpenWrt to the Cudy WR3600. That port
only knows the WR3600. We have a WR3600E, so we taught it the other board.

v0.1.0 was a repack of the port's v2026-11-24-pre release (OpenWrt 24.10.2,
Linux 6.6.93). From v0.2.0 on the images are a full build: OpenWrt 25.12.6
userspace from OpenWrt's own image builder, and the port's kernel, Ethernet
drivers and Wi-Fi shim rebuilt from the port's release sources as Linux
6.6.139 with a faster configuration. The Broadcom Wi-Fi blob is still the
stock one, untouched. Everything here is patches, files and a build script
on top of the port, not a fork.

v0.1.0 has been running on our own WR3600E V1.0 since 2026-12-08 as the main
home router: PPPoE WAN, both radios, LuCI and podkop. v0.2.0 is built and
checked, but at the time of writing it has not booted on hardware yet. One
unit is not a fleet, so read the warnings below before you flash anything.

## WR3600 vs WR3600E

Both use the Broadcom BCM6764 SoC and the same Wi-Fi driver blob. The
difference that matters is the wiring of the Ethernet ports, and the stock
firmware tells you which board you have in its device tree model string:
`Broadcom BCM96764/R77` on the WR3600, `Broadcom BCM96764/R82` on the
WR3600E.

On the WR3600 (R77) the WAN jack hangs off the SoC's own GPHY and the LAN
jacks sit on an external BCM53134 switch behind a 2.5G SerDes link. The port
splits those into eth0 (WAN) and eth1 (LAN).

On the WR3600E (R82) the SoC GPHY is not wired at all. All four jacks are on
the BCM53134: ports 0-2 are LAN1-3 and port 3 is WAN. Stock firmware says as
much in its log ("fixed wan set eth3"). Run the plain WR3600 image on an E and
the WAN port is dead, and the WAN and LAN jacks end up in the same switch.

What we changed, briefly:

- `dts/fdt_96764SV1-66-R82.dts` is the port's R77 tree with every R82
  difference from the stock tree copied over by node path: model string, SoC
  GPHY port disabled, WAN MAC = LAN MAC + 1 on switch port 3, and the stock
  reset button and LED pins (lan1-3, red internet).
- `r82wan.ko` programs the 53134 with 802.1Q: VLAN 1 for ports 0-2,
  VLAN 2 for port 3, both on the uplink to the SoC (VLAN 2 tagged). It
  checks the switch ID first (0x5075) and refuses anything else. The port's
  kernel has no DSA, but it has 8021q, so this was the cheapest way.
- `78_r82_wired` in preinit renames the unused GPHY netdev to `gphy0` and
  creates `eth0` as VLAN 2 on `eth1`. Every script in the port calls the WAN
  `eth0`, so PPPoE, provider VLANs, the nft rules and the LEDs work without
  touching them.
- A trial boot that actually falls back to stock (more on that below), and
  `cudy-trial-keep` to make it permanent.
- Three router-side fixes in `files/`, see "Changes to the port's scripts".

All rootfs additions do nothing on an R77 or R69 board, except the trial
boot handling, which is generic.

## What works

Tested on one WR3600E V1.0 that had stock 2.5.4b:

- WAN on the WAN jack, PPPoE included, with the factory WAN MAC.
- LAN1-3 and both radios (5 GHz at VHT80, 2.4 GHz).
- LuCI, podkop 0.7.24 with its DNS lists, static DHCP leases.
- The LAN and Wi-Fi LEDs follow their interfaces.
- Trial boot with `--no-commit`, then `cudy-trial-keep --yes`.

Known rough edges:

- The WAN link is a VLAN on the internal trunk, so its carrier is always up.
  The WAN LED only shows traffic, and netifd never sees the cable unplugged.
- For a few seconds at boot, before preinit runs, the switch still forwards
  between all four ports, the way the initramfs sets it up. Nothing on the
  router is listening yet, but your modem and your LAN do share a segment for
  that moment.
- A provider VLAN on top of the WAN (double tag) with full 1500-byte frames
  may exceed the 53134's default maximum frame size. Plain PPPoE is fine;
  we have not tried a tagged ISP.
- Everything else the port lists as a limitation applies here too.

## Warnings

Read all of this before installing.

**The first boot wipes your stock settings.** The port's
`/lib/preinit/80_mount_root` deletes the factory `rootfs_data` volume and
recreates it at 24 LEB, to make room for its own settings volume
(`cudy66_data`). Stock firmware still boots afterwards, but on factory
defaults: your stock admin password, PPPoE login and Wi-Fi setup are gone.
There is no undo for that part. Write your stock settings down first.

**Do not use the port's built-in updater on a WR3600E.** LuCI's "System ->
Firmware update (GitHub)" page and `cudy-update install` download the
upstream WR3600 (R77) sysupgrade image. It carries the R77 device tree, so
you lose the WAN port, and it writes the other slot, which is where your
stock firmware lives. There is no board check in it. Update by building
from this repo and installing again. `cudy-update to-stock` is fine, it only
switches slots.

**Slots and the way back.** The flash has two firmware slots, each a
bootfs + rootfs pair of UBI volumes: slot 1 is `bootfs1`/`rootfs1`
(`ubi0_3`/`ubi0_4`), slot 2 is `bootfs2`/`rootfs2` (`ubi0_5`/`ubi0_6`). The
metadata volumes say which one is committed. Stock writes the inactive slot
on every firmware update, so which slot stock runs from depends on your
unit's history. The installer detects it, writes only the other slot, and
refuses to run if the sources disagree. The loader, U-Boot, `bdinfo` (MACs
and calibration) and the running slot are never written.

After a permanent install the old stock firmware stays in the other slot,
on factory defaults (see above). To go back:

- from the port: `cudy-update to-stock`, or `bun cudy-install.ts --to-stock`
  from your computer. Both just commit the other slot and reboot;
- from a trial boot: any reboot or power cycle;
- if the port does not come up at all after a permanent install: the
  watchdog will not save you, it reboots into the committed slot, which is
  the port. You need the UART (U-Boot abort string `csp`, then
  `sdk metadata <stock slot>` and `reset`), or Cudy's reset-button TFTP
  recovery with a Cudy-signed WR3600E image named `recovery.bin` served to
  a PC at 192.168.1.88. We read that out of U-Boot but have not had to try
  it on our unit.

That last case is why the first install should always be a trial.

## Installing

The full walk-through is in [INSTALL.md](INSTALL.md). Short version, with
the router on stock firmware at 192.168.10.1 and the images from
`./build.sh`:

    bun tools/cudy-install.ts --router 192.168.10.1 --password 'stock admin pw' \
        --no-commit work/out/bootfs-wr3600e.itb work/out/rootfs-wr3600e.sq

The router reboots into the port once. If you like it, keep it from the
port's shell:

    cudy-trial-keep --yes

If you don't, reboot and you are back on stock.

## Building

On a Linux box with git, curl, make, a C compiler, bc, bison, flex, the
libelf and openssl headers, zstd, cpio, modinfo and [bun](https://bun.sh):

    ./build.sh

It runs seven steps, each of which you can run on its own:

1. `fetch`: the port's release images and source tarball, Linux 6.6.139,
   Bootlin's armv7-eabihf toolchain (stable-2021.11-1), the OpenWrt 25.12.6
   armsr/armv7 image builder, podkop 0.7.24, luci-theme-material3, and the
   sources of xz, squashfs-tools and dtc into `work/dl`. Every file is
   sha256-pinned.
2. `prepare`: clone the port at `5f6668f` and apply `patches/`; unpack the
   port's release source tarball; clone cudywrd at its pinned commit.
3. `tools`: build the host tools, unpack the toolchain and the image builder.
4. `kernel`: Linux 6.6.139 with the port's `bcm96764.patch` and
   `patches/kernel/`, configured from `kernel/wr3600e_defconfig` (a savedefconfig
   fragment, so the check does not depend on the build host). The
   layout probe (see "Kernel") runs first; then vmlinux and the in-tree
   modules.
5. `modules`: the port's Ethernet, LED, reboot and virtual-PCI drivers, the
   `h30_*` helpers, `bcm_shim` and `r82wan`, out of tree.
6. `rootfs`: OpenWrt 25.12.6 from the image builder with the packages in
   `rootfs/packages.txt`, then our modules, the blobs, the port's files and
   ours.
7. `images`: the initramfs, the kernel Image with it, the bootfs FIT (the
   port's release FIT as a template, with our kernel and the R82 device
   tree), the rootfs squashfs, and the installer files.

The result lands in `work/out`: `bootfs-wr3600e.itb`, `rootfs-wr3600e.sq`,
`install-on-router.sh`, `update-from-release.sh`, `busybox-initramfs`,
`packages.manifest` (the exact OpenWrt package versions) and `SHA256SUMS`.

The drivers and the shim come from the port's release source tarball, not
from its git tree: the release binaries were built from the tarball, and
the published tree is older in places (the enet driver, parts of the shim).
We checked the result: built from that tree as 6.6.93 with the release
config, all 48 in-tree modules of the release match ours function by
function, `cfg80211.ko` included.

Timestamps come from the commit time (`SOURCE_DATE_EPOCH`). The OpenWrt
packages are whatever the 25.12 feed serves on the day; `packages.manifest`
records them.

### Broadcom binaries

The repository contains none: no `wl.ko`, `hnd.ko`, `wlshared.ko` or
firmware. The Wi-Fi driver is Broadcom's proprietary 4.19 blob from Cudy's
stock firmware, which the port runs through its `bcm_shim` compatibility
layer. The port's published release `rootfs.sq` already contains it under
`/lib/modules/blobs/`. `build.sh fetch` downloads that rootfs from the
port's GitHub release, and the build copies the blobs out of it into the
new rootfs, untouched, together with the port's static tools (`insmodf`,
`ubiwrite`, `ubimkvol`, `wl66ctl`) and slot metadata files. The initramfs
keeps the port's static busybox from its release bootfs. The images in our
releases therefore do carry the blobs, exactly the files the port ships,
not modified in any way.

### The device tree

`dts/fdt_96764SV1-66-R82.dts` is the source of truth and the `.dtb` next to
it is what `dtc` makes of it; the build fails if they disagree. To
regenerate both from scratch you need the port's R77 tree and Cudy's
WR3600E firmware file (e.g. `WR3600E-R82-2.5.4b-20260113-174642-sysupgrade.bin`
from Cudy's site; the stock tree in it has no per-unit data, the MACs live
in `bdinfo`):

    bun tools/mk-r82-dtb.ts stock WR3600E-R82-2.5.4b-...-sysupgrade.bin stock-r82.dtb
    bun tools/mk-r82-dtb.ts gen work/port/kernel/port/fdt_96764SV1-66.dtb stock-r82.dtb \
        dts/fdt_96764SV1-66-R82.dtb dts/fdt_96764SV1-66-R82.dts

From those inputs the generator reproduces the shipped `.dtb` byte for byte.
One quirk survives from the first version of the generator: the memory
reservation `0..0x108000` is listed twice. It is harmless and it is what
runs on the hardware, so it stays until someone has a reason to touch it.

## Releases

`.github/workflows/build.yml` runs the checks (scrub check, `bun test
tools/`, the dts round trip, shellcheck) on every pull request. On a `v*`
tag, or when started by hand, it also runs `./build.sh` on a stock
`ubuntu-latest` runner, packs the result with `scripts/release.sh` and
signs it. Tags get a GitHub release; manual runs only leave a workflow
artifact. The same steps in a fresh Ubuntu 24.04 container, with nothing
cached, took a bit under four minutes on our build box, most of it apt and
downloads. Downloads and host tools are cached between runs.

To cut a release: add a `## vX.Y.Z` section to `CHANGELOG.md`, commit, tag
`vX.Y.Z` and push the tag. A tag without a changelog section, or without
the signing key, fails instead of publishing something half-done. Tags with
a `-` in them (`v0.2.0-rc1`) become prereleases.

A release has these files:

    bootfs-wr3600e.itb     kernel + initramfs + R82 device tree
    rootfs-wr3600e.sq      OpenWrt 25.12 rootfs with the port's drivers and our additions
    install-on-router.sh   the on-router installer (from stock firmware)
    update-from-release.sh the in-place updater (from a router that runs the port)
    busybox-initramfs      static busybox, the devmem update-from-release.sh needs for a trial
    manifest.json          what an updater reads first
    manifest.json.sig      usign signature of manifest.json
    SHA256SUMS             for people

`manifest.json` looks like this (sizes and hashes shortened):

    {
      "format": 1,
      "name": "cudy-wr3600e",
      "device": "Cudy WR3600E",
      "board": "R82",
      "dt_model": "Broadcom BCM96764/R82",
      "version": "0.1.0",
      "tag": "v0.1.0",
      "built": "2026-12-08T19:00:00Z",
      "min_cudywrd": "0.1.0",
      "base": {
        "repo": "https://github.com/nomorecoolnicknames/cudy-wr3600-openwrt",
        "commit": "5f6668f84f6ab0e57275cb6283a896a7880979fc",
        "release": "v2026-11-24-pre"
      },
      "source": { "repo": "https://github.com/ellerotta/cudy-wr3600e", "commit": "..." },
      "bootfs_max": 3428352,
      "files": [
        { "name": "bootfs-wr3600e.itb", "role": "bootfs", "size": 3418852, "sha256": "d999..." },
        { "name": "rootfs-wr3600e.sq", "role": "rootfs", "size": 24969216, "sha256": "..." },
        { "name": "install-on-router.sh", "role": "installer", "size": 8201, "sha256": "848d..." }
      ],
      "changelog": "First public build. ..."
    }

`version` is also what the image itself reports in `/etc/cudy-release`
(`version=0.1.0`); the release script refuses to pack an image built with a
different `VER`. `built` is the commit time, so rebuilding a tag gives the
same manifest. `format` changes only when an updater would have to read the
file differently, and `min_cudywrd` is the oldest updater that may install
the release.

The signature is OpenWrt's usign format, so the router can check it with
the `usign` it already has:

    usign -V -m manifest.json -p ota.pub -x manifest.json.sig

The public key is `keys/ota.pub`, fingerprint `8b32087e101bbdc0`. An
updater should take the key from its own install, not from the release it
is checking, verify the manifest before anything else, and then check each
download against the manifest's size and sha256. The secret key is not in
this repository; the workflow reads it from the `OTA_SIGNING_KEY` secret,
and `scripts/release.sh` checks that the signature it made verifies with
`keys/ota.pub` before anything is uploaded.

The kernel, the drivers and the shim are built from the upstream source
tarball attached to its v2026-11-24-pre release plus `patches/kernel/`.
The Wi-Fi blobs, the static tools and the initramfs busybox are the port's
release files, unmodified. The source for everything we added is this
repository at the tag. Every release says so in its notes.

## Kernel

### Why 6.6.139 and not the latest 6.6.y

The Broadcom blob was built against Linux 4.19. Through the shim it reads
a few native kernel structures at fixed offsets: the `struct device` inside
the radios' `pci_dev`, `struct wiphy` and `struct wireless_dev`. The shim
asserts those offsets at compile time instead of translating them.

Two 6.6.y stable releases move them. 6.6.140 appends a flags bitmap to
`struct device`, so every structure that embeds one grows and `wiphy`'s
later fields shift. 6.6.142 adds `driver_override` in front of
`struct device`'s mutex, which moves `coherent_dma_mask` from 368 to 376.
The shim does not build on either. 6.6.139 is the newest 6.6.y where all of
its layout checks pass, so that is where the images stay until the shim
learns the new layouts.

`kernel/layout-probe/` repeats those checks as a tiny module. The build
compiles it before anything else, so a kernel bump or config change that
moves one of the structures stops the build with the field named. We
checked each change below against it; turning off `SUSPEND` fails it
(`dev_pm_info` sits inside `struct device`), so that stays on.

### The configuration

`kernel/wr3600e_defconfig` is the port's release config, saved as a defconfig
fragment, with these
changes:

- `HZ=1000` instead of 100, see the next section;
- `PREEMPT_VOLUNTARY` instead of `PREEMPT_NONE`. Full preemption is out:
  the shim exports its own `preempt_schedule` and relies on `rcu_read_lock`
  being inline, which `PREEMPT` (and with it `PREEMPT_RCU`) would change;
- `HIGH_RES_TIMERS` and `NO_HZ_IDLE`;
- `NETFILTER_INGRESS`, `NF_FLOW_TABLE`, `NF_FLOW_TABLE_INET` and
  `NFT_FLOW_OFFLOAD`, for nft flow offload;
- no `VT`, `IO_URING` or `SWAP`, to make room in the bootfs.

Two patches go on top of the port's `bcm96764.patch`. The port's release
kernel also carries the files in its `kernel/port/66-patched/` (the load
address 0x108000 and the boot stage markers), which its two published
patches do not cover; `patches/kernel/0001` is those files as a diff. And
the shim calls `wiphy_apply_custom_regulatory_rtnl()`, which vanilla 6.6
does not have and the port's sources do not contain, though its release
`cfg80211.ko` exports it; `patches/kernel/0002` writes it again from that
binary.

### HZ=1000, and why it may matter

The port ran `HZ=100`. The blob was built for `HZ=1000`: `wl.ko` calls
`schedule_timeout_interruptible(4000)` with a literal 4000 in the code,
which is `msecs_to_jiffies(4000)` folded at compile time on a 1000 Hz
kernel, four seconds. On the port's 100 Hz kernel that same wait lasts 40
seconds, and every other timeout the blob computed from `HZ` at compile
time runs ten times too long. The conversions it calls at run time
(`__msecs_to_jiffies`, `jiffies_to_msecs`) were always right. If Wi-Fi
latency on v0.2.0 is lower than on v0.1.0, this is the first place to look.

## Packages, kernel modules and apk

OpenWrt 25.12 uses apk instead of opkg. OpenWrt's kmod packages are built
for its own 6.12 kernel and cannot load into ours, so the image has none.
Every module comes from our kernel build in `/lib/modules/6.6.139`, as on
the port before, and `cudywrd` loads what the board needs at boot. A small
local package, `cudy-kmods`, provides the kmod names that other packages
depend on (`rootfs/kmod-provides.txt` says which module stands in for
which). The kmods feed is removed from
`/etc/apk/repositories.d/distfeeds.list`, so `apk add kmod-something` that
is not covered fails with "no such package" instead of installing modules
that never load. A kernel feature we did not build needs a new image.

Everything else installs from OpenWrt's 25.12 feed as usual. podkop,
luci-app-podkop, luci-theme-material3 and cudywrd are in the image.

## Settings across the two slots

Both slots share one settings volume (`cudy66_data`), and during an update
they can run different OpenWrt series, 24.10 in one and 25.12 in the
other. A 25.12 root under a 24.10 upper directory would mix old packages,
old init scripts and the opkg database into the new system, and whatever
25.12 wrote would leak back into the fallback slot.

So from v0.2.0 on `/lib/preinit/80_mount_root` gives each series its own
upper directory: 25.12 uses `/overlay/upper-25.12`, 24.10 keeps
`/overlay/upper`. On the first 25.12 boot the new directory is seeded once
with settings copied from the old one and nothing else:

- `/etc/config` (network, wireless, dhcp with its static leases, system,
  podkop, sing-box, cudywrd, wifi66, luci, uhttpd, dropbear and the rest);
- `/etc/dropbear` (host keys, authorized_keys) and `/root/.ssh`;
- `/etc/sing-box`, `/etc/crontabs`, `/etc/sysupgrade.conf`,
  `/etc/luci-uploads`;
- the root password: the hash is put into 25.12's own `/etc/shadow`, not
  the old file, because 25.12 packages bring system users of their own.

Then 25.12's `uci-defaults` run over those settings, as after a normal
sysupgrade. The 24.10 directory is never touched, so booting the other slot
finds everything where it was. A factory reset (`firstboot`) empties only
the running series' directory.

## Changes to the port's scripts

- `cudywrd` ([ellerotta/cudywrd](https://github.com/ellerotta/cudywrd))
  brings the board up now: Wi-Fi driver, LAN bridge, firewall, LAN dnsmasq,
  the core and IRQ tuning, and the `cudy` command and LuCI page. The port's
  `wifi66` (with our LAN, DNS and static lease fixes, and module paths that
  follow the running kernel) is kept in `/etc/cudywrd/legacy/` as cudywrd's
  fallback and for `cudy rollback`.
- `/etc/init.d/dnsmasq` is cudywrd's shim: podkop and LuCI still run
  `/etc/init.d/dnsmasq restart`, and that restarts cudywrd's dnsmasq.
- `/lib/preinit/80_mount_root` and `/sbin/jffs2reset`: one upper directory
  per series, see above.
- `/lib/preinit/78_r82_wired` loads `r82wan.ko` for the running kernel.
- `update-from-release.sh` learned `COMMIT=no`: write the other slot and
  boot it once, from a router that already runs the port (patch 0003).

## Speed

Out of the box the port does all receive processing on CPU0. On our unit
5 GHz Wi-Fi sat at 60-70 Mbit/s, on a line that does 200. Moving the radio
interrupts and the 5 GHz driver threads to CPU1-3 and turning on RPS got
the same phone 160-180 Mbit/s. cudywrd does that now and keeps it in place
(`cudy tune`); it was the `netspread` script in v0.1.0.

v0.2.0 adds the kernel side: `HZ=1000` (see "Kernel"), high-resolution
timers, voluntary preemption, and nft flow offload in the kernel. The next
ceiling is the port's Ethernet driver, which keeps one TX buffer and copies
every frame through uncached memory. That is a driver rewrite.

## Python

There is none in this repo. The tools are bash, POSIX/ash shell on the
router, and TypeScript for bun:

- `tools/cudy-install.ts` replaces the port's `cudy-install.py` (same flags,
  plus `--dry-run`). Do not use the port's own `cudy-install.py` on a
  WR3600E: at `5f6668f` it has no R82 board check, its slot detection falls
  back to an unguarded `--slot`, and its `--no-commit` commits the new slot.
  `bun test tools/` runs its tests against a fake router.
- `tools/mk-r82-dtb.ts` generates the device tree.
- `tools/fit.ts` builds and checks the bootfs FIT from the release FIT.
- `tools/mk-manifest.ts` writes `manifest.json` for a release.

The upstream port still carries Python of its own, which we leave alone:
`tools/erom_decode.py`, `tools/modpvfix.py`, `tools/module_header_fix.py`,
`tools/modvermagic.py`, `tools/install/cudy-install.py`, and inline Python
in `tools/build_release.sh`. None of it runs in our build.

## Layout

    patches/       3 patches against the port at 5f6668f, applied in order
    patches/kernel kernel patches on top of the port's bcm96764.patch
    kernel/        the kernel config and the layout probe
    rootfs/        the package list and the kmod names cudy-kmods provides
    dts/           the R82 device tree, source and compiled
    files/         files that go into the rootfs as they are
    tools/         cudy-install.ts, mk-r82-dtb.ts, fit.ts, mk-manifest.ts (+ tests)
    build.sh       fetch, prepare, tools, kernel, modules, rootfs, images
    scripts/       release.sh (pack and sign), scrub-check.sh (run before every push)
    keys/          ota.pub, the release signing key
    .github/       the build and release workflow

## Credits and license

All the hard parts are nomorecoolnicknames' work: the 6.6 kernel bring-up,
the Ethernet drivers, the `bcm_shim` that makes a 4.19 Broadcom blob run on
6.6, the installer and the release images this build starts from. We added
one board. Go star
[their repo](https://github.com/nomorecoolnicknames/cudy-wr3600-openwrt).

GPL-2.0-only, like the port. See [LICENSE](LICENSE). The Broadcom Wi-Fi
binaries the images use are proprietary, are not part of this repository
and are not covered by that license.
