# Linux 6.6 / OpenWrt 24.10 on the Cudy WR3600E

This is the WR3600E add-on for
[nomorecoolnicknames/cudy-wr3600-openwrt](https://github.com/nomorecoolnicknames/cudy-wr3600-openwrt),
the community port of Linux 6.6.93 and OpenWrt 24.10.2 to the Cudy WR3600.
That port only knows the WR3600. We have a WR3600E, so we taught it the
other board. Everything here is a set of patches and a few files on top of
the port at release v2026-11-24-pre (commit `5f6668f`), not a fork.

It has been running on our own WR3600E V1.0 since 2026-12-08 as the main
home router: PPPoE WAN, both radios and LuCI. One unit is not a fleet, so
read the warnings below before you flash anything.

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
  `cudy-trial-keep` to make it permanent. The same trial also works from the
  port itself: `bootstate66.ko` gives the port kernel the stock
  `/proc/bootstate/reset_reason`, and `COMMIT=no update-from-release.sh`
  uses it.
- `sysport66.ko`, a new driver for the SoC's Ethernet DMA (SYSTEMPORT) that
  replaces that part of the port's `enet6764`, see "Speed".
- `bcm_shim.ko`, the port's Wi-Fi compatibility layer, rebuilt from the
  port's own sources with one fix, for the oops in the Wi-Fi blob at every
  reboot.
- A one-file image, `cudy-wr3600e-sysupgrade-X.Y.Z.tar`, in the port's
  sysupgrade format. Our installers take it instead of the two images, and
  the image's own sysupgrade (LuCI's "Flash new firmware") checks the board,
  will not overwrite stock without "force", and installs as a trial boot.
- Three router-side fixes in `files/`, see "Changes to the port's scripts".

All rootfs additions do nothing on an R77 or R69 board, except the trial
boot handling and the `bcm_shim` fix, which are generic.

## What works

Tested on one WR3600E V1.0 that had stock 2.5.4b:

- WAN on the WAN jack, PPPoE included, with the factory WAN MAC.
- LAN1-3 and both radios (5 GHz at VHT80, 2.4 GHz).
- LuCI and static DHCP leases. podkop and luci-app-podkop are no longer in
  the image; sing-box still is.
- The LAN and Wi-Fi LEDs follow their interfaces.
- Trial boot with `--no-commit`, then `cudy-trial-keep --yes`. A trial
  started from the port worked too, with a separate script that does what
  `COMMIT=no update-from-release.sh` does now; the script in the image is
  new and has not run on our unit yet. Neither has the sysupgrade / LuCI
  path for the one-file image.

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
stock firmware lives. The port's sysupgrade has no board check. Our images
with the one-file support refuse the R77 image; older images of ours flash
it. Update with our own images, from stock or from the port (see
INSTALL.md). `cudy-update to-stock` is fine, it only switches slots.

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
the router on stock firmware at 192.168.10.1 and the one-file image from a
release:

    bun tools/cudy-install.ts --router 192.168.10.1 --password 'stock admin pw' \
        --no-commit cudy-wr3600e-sysupgrade-X.Y.Z.tar

The two images from `./build.sh` work the same way:

    bun tools/cudy-install.ts --router 192.168.10.1 --password 'stock admin pw' \
        --no-commit work/out/bootfs-wr3600e.itb work/out/rootfs-wr3600e.sq

The router reboots into the port once. If you like it, keep it from the
port's shell:

    cudy-trial-keep --yes

If you don't, reboot and you are back on stock. Later builds go in from the
port itself: LuCI's "Flash new firmware" or `sysupgrade` with the one-file
image, again as a trial.

## Building

On a Linux box with git, curl, make, a C compiler and
[bun](https://bun.sh):

    ./build.sh

It runs four steps, each of which you can run on its own:

1. `fetch`: the port's release images, Linux 6.6.93, Bootlin's
   armv7-eabihf glibc toolchain (stable-2021.11-1) and the sources of xz,
   squashfs-tools and dtc into `work/dl`. Every file is sha256-pinned.
2. `prepare`: clone the port at `5f6668f`, apply `patches/` with
   `git apply`, and copy `dts/`, `tools/` and `files/` into the tree.
3. `tools`: build the host tools, unpack the toolchain and prepare the
   kernel tree with the port's patches and release config.
4. `images`: run the port's `tools/build_r82_from_release.sh` (added by
   patch 0003).

The result lands in `work/out`: `bootfs-wr3600e.itb`,
`rootfs-wr3600e.sq`, the two installers and `SHA256SUMS`. Timestamps come
from `SOURCE_DATE_EPOCH` and every tool version is pinned; the build that
produced the image on our router gave the same bytes twice in a row.

This is a repack, not a full source build. The release kernel, initramfs
and blobs are reused byte for byte; the script checks the release hashes
and that the FIT kernel image is unchanged. What is new: the FIT's device
tree is swapped for the R82 one, and `r82wan.ko`, `sysport66.ko`,
`bootstate66.ko` and `bcm_shim.ko` are compiled against the release config
with the release kernel's symbol CRCs, so they load into the release kernel
with plain insmod. The build checks every one of them against the release
modules (vermagic, `struct module` size, every import with a release CRC),
and after replacing `bcm_shim.ko` it checks again that every release module
still finds the CRCs it imports.

`bcm_shim.ko` is built from the `bsp-6.6/compat` sources of the port's
v2026-11-24 source tarball (patch 0009), which are newer than the copy at
`5f6668f` and are what the release module was built from: without our fix
the rebuilt module has the same code, data and relocations as the
release's. The only difference is the CRCs of 20 of its exports, which no
other module in the image imports. Patch 0010 is the fix: the shim no longer
hands the blob's PCI shutdown hook to the 6.6 driver core. That hook read
its private data at a 4.19 offset, got the rebooting task instead, and
oopsed on every reboot ("Segmentation fault" from `reboot`). The board still
reset, because the port arms the watchdog before the shutdown hooks run.

The port's own `tools/build_release.sh` also learns to build an R82 FIT,
but it needs the port author's private build trees, so we have not run it.

### Broadcom binaries

The repository contains none: no `wl.ko`, `hnd.ko`, `wlshared.ko` or
firmware. The Wi-Fi driver is Broadcom's proprietary 4.19 blob from Cudy's
stock firmware, which the port runs through its `bcm_shim` compatibility
layer. The port's published release `rootfs.sq` already contains it under
`/lib/modules/blobs/`. `build.sh fetch` downloads that rootfs from the
port's GitHub release, and the build unpacks it and repacks it with our
additions, blobs untouched. The images in our releases therefore do carry
the blobs, exactly the files the port ships, not modified in any way.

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

    bootfs-wr3600e.itb     kernel + initramfs (the port's, unchanged) + R82 device tree
    rootfs-wr3600e.sq      the port's rootfs plus our additions
    install-on-router.sh   the on-router installer
    cudy-wr3600e-sysupgrade-X.Y.Z.tar
                           the same bootfs and rootfs in one file, for sysupgrade,
                           LuCI and the installers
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
        { "name": "install-on-router.sh", "role": "installer", "size": 8201, "sha256": "848d..." },
        { "name": "cudy-wr3600e-sysupgrade-0.1.0.tar", "role": "sysupgrade", "size": 28344320, "sha256": "..." }
      ],
      "changelog": "First public build. ..."
    }

The tar has the layout of the port's own sysupgrade images
(`cudy-wr3600-sysupgrade-*.tar`): a flat ustar archive with
`bootfs-release.itb`, `rootfs.sq` and a `SHA256SUMS` for those two, in that
order. The members are `bootfs-wr3600e.itb` and `rootfs-wr3600e.sq` under
the port's names, byte for byte, so the port's sysupgrade and ours both
read it.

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

The kernel and the rest of the port's binaries inside the images are the
port's release files, unmodified, except `bcm_shim.ko`, which is rebuilt
from the port's source tarball with our patch. Their source is the upstream
repository and the source tarball attached to its v2026-11-24-pre release;
the source for everything we added or changed is this repository at the
tag. Every release says so in its notes.

## Changes to the port's scripts

`files/` holds three init scripts that go into the image as they are:

- `etc/init.d/wifi66` is the port's release script with a few fixes. The LAN
  address is no longer hardcoded: `uci set wifi66.settings.lan=192.168.1.1;
  uci commit wifi66; reboot` moves the router, DHCP range, gateway, DNS and
  NAT rules to that /24 (default 192.168.10.1). Static leases from LuCI work
  now. The LAN dnsmasq follows `noresolv`, `server` and `cachesize` in
  `dhcp.@dnsmasq[0]`, so a DNS forwarder such as sing-box can be put in
  front of it; before this those settings were silently ignored.
  `wifi66 dns_restart` restarts only dnsmasq. And two busybox gotchas:
  `sleep 0.1` is rejected, and `pgrep dnsmasq` also matched (and killed) the
  init script that called it.
- `etc/init.d/dnsmasq` replaces OpenWrt's dnsmasq init script with a shim.
  The port runs its own LAN dnsmasq from wifi66, and OpenWrt's service is
  disabled, but LuCI still calls `/etc/init.d/dnsmasq restart`. The shim
  hands that to `wifi66 dns_restart`. The original script stays in the
  image as `/etc/dnsmasq.init.openwrt`.
- `etc/init.d/netspread`, see below.

The build also removes podkop and luci-app-podkop from the image, files
and opkg entries alike, together with the release crontab's `podkop sota_*`
lines. sing-box stays installed. And it replaces the release's
`/usr/bin/update-from-release.sh` with the patched one: its check for stock
firmware in the other slot never fired, so it overwrote stock without
`FORCE=1`. It now really needs `FORCE=1` for that, and it learned
`COMMIT=no` for trials. It and `install-on-router.sh` also take the
one-file tar in place of the two images.

The build replaces the release's `/lib/upgrade/platform.sh` too, the hook
behind `sysupgrade` and LuCI's "Flash new firmware". The port's version
installs any tar with the right file names, commits the new slot and
overwrites stock in the other slot. Ours runs `update-from-release.sh` as a
dry run on the uploaded tar during the image check, so it refuses whatever
that script refuses: an R77 image on an R82 board cannot be forced at all,
stock in the other slot or a pending trial needs `sysupgrade -F` (LuCI's
"Force upgrade"). The flash itself is `COMMIT=no update-from-release.sh`:
the new slot boots once, `cudy-trial-keep --yes` keeps it. Settings survive
as before; `sysupgrade -n` (LuCI without "Keep settings") wipes them, now
only after the new slot was written.

## Speed

The port's Ethernet driver has no receive interrupt: a timer polls the
receive ring, and on this kernel (100 Hz, no high-resolution timers) every
timer rounds up to 10 ms. It also copies every frame out of uncached memory
and keeps one transmit buffer in flight. Ping to the router took 3-4 ms and
TCP from the internet collapsed to a few tens of Mbit/s.

`sysport66.ko` replaces that part of `enet6764` (the PMC, switch and MDIO
parts stay): NAPI driven by the receive interrupt, zero-copy receive from
page fragments, a 128-entry transmit ring. Preinit (`77_sysport66`) moves
the Ethernet DMA block over to it before the WAN VLAN is built, and goes
back to the old driver if it does not load or `eth1` does not appear.
Measured on our unit, same line, old driver -> sysport66:

| | old | sysport66 |
|---|---|---|
| ping wired PC -> router | 3.7 ms | 0.18 ms |
| router -> wired PC (HTTP) | ~380 Mbit/s | 614 Mbit/s |
| wired PC -> router (HTTP POST) | ~366 Mbit/s | 901 Mbit/s |
| WAN download, 4 streams | 30-59 Mbit/s | 121-207 Mbit/s |
| WAN download, 1 stream | ~22 Mbit/s | 150 Mbit/s |
| router -> laptop, 2.4 GHz | 106 Mbit/s | 133 Mbit/s |

The WAN numbers depend on the server; the CPUs were mostly idle. To go back
to the old driver:

    uci set wifi66.settings.sysport66=0; uci commit wifi66; reboot

Out of the box the port also does all receive processing on CPU0: the
Ethernet interrupt, the radios' interrupts and the 5 GHz driver threads all
fight over one core while the other three idle. On our unit 5 GHz Wi-Fi sat
at 60-70 Mbit/s, on a line that does 200.

`netspread` runs once at boot (S99). It waits for the Wi-Fi driver and
finds the interrupts by name. With sysport66 the Ethernet interrupt stays
on CPU0, the wl0 interrupt goes to CPU1, the 5 GHz driver threads to CPU2
and everything 2.4 GHz to CPU3 (with the old driver Ethernet is on CPU1 and
the others move along). RPS for eth0, eth1, wl0, wl1, br-lan and pppoe-wan
goes to every CPU but the Ethernet one (pppoe-wan only if PPPoE is already
up by then; otherwise run `/etc/init.d/netspread start` again later). The
first version of it took the same phone in the same spot from 60-70 to
160-180 Mbit/s. It changes nothing persistent; `/etc/init.d/netspread
disable` and a reboot undo it.

## Python

There is none in this repo. The tools are bash, POSIX/ash shell on the
router, and TypeScript for bun:

- `tools/cudy-install.ts` replaces the port's `cudy-install.py` (same flags,
  plus `--dry-run`). Do not use the port's own `cudy-install.py` on a
  WR3600E: at `5f6668f` it has no R82 board check, its slot detection falls
  back to an unguarded `--slot`, and its `--no-commit` commits the new slot.
  `bun test tools/` runs its tests against a fake router.
- `tools/mk-r82-dtb.ts` generates the device tree.
- `tools/r82-build.ts` does the ELF and FIT checks of the repack build.
- `tools/mk-manifest.ts` writes `manifest.json` for a release.

The upstream port still carries Python of its own, which we leave alone:
`tools/erom_decode.py`, `tools/modpvfix.py`, `tools/module_header_fix.py`,
`tools/modvermagic.py`, `tools/install/cudy-install.py`, and inline Python
in `tools/build_release.sh`. None of it runs in our build.

## Layout

    patches/    14 patches against the port at 5f6668f, applied in order
    dts/        the R82 device tree, source and compiled
    files/      init scripts that go into the rootfs as they are
    tools/      cudy-install.ts, mk-r82-dtb.ts, r82-build.ts, mk-manifest.ts (+ tests)
    build.sh    fetch, prepare, tools, images
    scripts/    release.sh (pack and sign), scrub-check.sh (run before every push)
    keys/       ota.pub, the release signing key
    .github/    the build and release workflow

## Related

[ellerotta/cudywrd](https://github.com/ellerotta/cudywrd) is a companion
daemon for this router that we are writing now. Nothing here depends on it.

## Credits and license

All the hard parts are nomorecoolnicknames' work: the 6.6 kernel bring-up,
the Ethernet drivers, the `bcm_shim` that makes a 4.19 Broadcom blob run on
6.6, the installer and the release images this build starts from. We added
one board. Go star
[their repo](https://github.com/nomorecoolnicknames/cudy-wr3600-openwrt).

GPL-2.0-only, like the port. See [LICENSE](LICENSE). The Broadcom Wi-Fi
binaries the images use are proprietary, are not part of this repository
and are not covered by that license.
