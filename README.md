# Linux 6.6 / OpenWrt 24.10 on the Cudy WR3600E

This is the WR3600E add-on for
[nomorecoolnicknames/cudy-wr3600-openwrt](https://github.com/nomorecoolnicknames/cudy-wr3600-openwrt),
the community port of Linux 6.6.93 and OpenWrt 24.10.2 to the Cudy WR3600.
That port only knows the WR3600. We have a WR3600E, so we taught it the
other board. Everything here is a set of patches and a few files on top of
the port at release v2026-11-24-pre (commit `5f6668f`), not a fork.

It has been running on our own WR3600E V1.0 since 2026-12-08 as the main
home router: PPPoE WAN, both radios, LuCI and podkop. One unit is not a
fleet, so read the warnings below before you flash anything.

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

This is a repack, not a full source build. The release kernel, initramfs,
Wi-Fi shim and blobs are reused byte for byte; the script checks the
release hashes and that the FIT kernel image is unchanged. Only two things
are new: the FIT's device tree is swapped for the R82 one, and `r82wan.ko`
is compiled against the release config with the release kernel's symbol
CRCs, so it loads into the release kernel with plain insmod. The port's own
`tools/build_release.sh` also learns to build an R82 FIT, but it needs the
port author's private build trees, so we have not run it.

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

The kernel and the rest of the port's binaries inside the images are the
port's release files, unmodified. Their source is the upstream repository
and the source tarball attached to its v2026-11-24-pre release; the source
for everything we added is this repository at the tag. Every release says
so in its notes.

## Changes to the port's scripts

`files/` holds three init scripts that go into the image as they are:

- `etc/init.d/wifi66` is the port's release script with a few fixes. The LAN
  address is no longer hardcoded: `uci set wifi66.settings.lan=192.168.1.1;
  uci commit wifi66; reboot` moves the router, DHCP range, gateway, DNS and
  NAT rules to that /24 (default 192.168.10.1). Static leases from LuCI work
  now. The LAN dnsmasq follows podkop's settings (`noresolv`, `server`,
  `cachesize` in `dhcp.@dnsmasq[0]`), so podkop's domain lists reach
  sing-box; before this they silently didn't. `wifi66 dns_restart`
  restarts only dnsmasq. And two busybox gotchas: `sleep 0.1` is rejected,
  and `pgrep dnsmasq` also matched (and killed) the init script that called
  it.
- `etc/init.d/dnsmasq` replaces OpenWrt's dnsmasq init script with a shim.
  The port runs its own LAN dnsmasq from wifi66, and OpenWrt's service is
  disabled, but podkop and LuCI still call `/etc/init.d/dnsmasq restart`.
  The shim hands that to `wifi66 dns_restart`. The original script stays in
  the image as `/etc/dnsmasq.init.openwrt`.
- `etc/init.d/netspread`, see below.

The build also drops the release crontab's `podkop sota_*` lines. Those
commands no longer exist in podkop.

## Speed

Out of the box the port does all receive processing on CPU0. The Ethernet
interrupt, the radios' interrupts and the 5 GHz driver threads all fight
over one core while the other three idle. On our unit 5 GHz Wi-Fi sat at
60-70 Mbit/s, on a line that does 200.

`netspread` runs once at boot (S99). It waits for the Wi-Fi driver, moves
the 5 GHz driver threads to CPU2, spreads the radio interrupts over CPU1-3
and turns on RPS on CPU1-3 for eth0, eth1, wl0, wl1, br-lan and pppoe-wan
(if PPPoE is already up by then; otherwise run `/etc/init.d/netspread start`
again later). The same phone in the same spot then got 160-180 Mbit/s. It
changes nothing persistent; `/etc/init.d/netspread disable` and a reboot
undo it.

The next ceiling is the port's Ethernet driver, which keeps one TX buffer
and copies every frame through uncached memory. The port's author measured
about 310-330 Mbit/s over PPPoE. Fixing that is a driver rewrite, not a
script.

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

    patches/    4 patches against the port at 5f6668f, applied in order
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
