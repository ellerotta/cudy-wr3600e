# Linux 6.6 / OpenWrt 24.10 on the Cudy WR3600, WR3600H and WR3600E

This is an add-on for
[nomorecoolnicknames/cudy-wr3600-openwrt](https://github.com/nomorecoolnicknames/cudy-wr3600-openwrt),
the community port of Linux 6.6.93 and OpenWrt 24.10.2 to the Cudy WR3600.
It started because we have a WR3600E, which the port did not know; it now
builds one image for all three boards of the family. Everything here is a
set of patches and a few files on top of the port at release
v2026-11-24-pre (commit `5f6668f`), not a fork.

| board | model in the device tree | tested by us |
|---|---|---|
| WR3600 | `Broadcom BCM96764/R77` | no |
| WR3600H | `Broadcom BCM96764/R69` | no |
| WR3600E | `Broadcom BCM96764/R82` | yes, one unit |

One rootfs serves all three; each board gets its own bootfs (the release
kernel with that board's device tree). It has been running on our own
WR3600E V1.0 since 2026-12-08 as the main home router: PPPoE WAN, both
radios and LuCI. **The WR3600 and WR3600H images are untested:** nobody has
run them on those boards yet. They use the port's own device trees and the
port's own WR3600H handling, but our Ethernet driver is new on both. One
unit is not a fleet, so read the warnings below before you flash anything.

## The three boards

All three use the Broadcom BCM6764 SoC and the same Wi-Fi driver blob. They
differ in how the Ethernet jacks are wired:

- WR3600 (R77): the WAN jack hangs off the SoC's own GPHY (switch port 0),
  the LAN jacks sit on an external BCM53134 switch behind a 2.5G SerDes
  link (port 5). The port splits those into eth0 (WAN) and eth1 (LAN).
- WR3600H (R69): like the WR3600, but the WAN is a 2.5G copper PHY behind
  the second SerDes (switch port 6, "port_sgmii1"). The port's initramfs
  sees that in the device tree and loads its Ethernet driver with
  `wan_port=6`; the rootfs loads the PHY driver (`cudy-h-wan.ko`) and, if
  the loader has not done it, uploads the PHY's firmware.
- WR3600E (R82): the SoC GPHY is not wired at all. All four jacks are on
  the BCM53134: ports 0-2 are LAN1-3 and port 3 is WAN. Stock firmware says
  as much in its log ("fixed wan set eth3"). Run the WR3600 image on an E
  and the WAN port is dead, and the WAN and LAN jacks end up in the same
  switch.

**How a board is recognised.** Stock firmware names the board in
`/proc/device-tree/model`. The port's WR3600H device tree keeps the R77
model, so the rule everywhere here is: the board is the `R..` in the model,
except that an R77 tree with `port_sgmii1` enabled
(`/proc/device-tree/*/sf2*/ports/port_sgmii1/status` reads `okay`) is the
WR3600H (R69). Our WR3600H bootfs carries the model `Broadcom BCM96764/R69`
(the only change to the port's tree), so after the first install the model
alone tells. Any other model is refused.

What we changed, briefly:

- A bootfs per board: `cudy-wr3600-bootfs-r77.itb` is the port's release
  bootfs as published, `-r69.itb` is the same kernel with the port's
  WR3600H tree (model set to R69), `-r82.itb` the same kernel with
  `dts/fdt_96764SV1-66-R82.dts`. That tree is the port's R77 tree with
  every R82 difference from the stock tree copied over by node path: model
  string, SoC GPHY port disabled, WAN MAC = LAN MAC + 1 on switch port 3,
  and the stock reset button and LED pins (lan1-3, red internet).
- WR3600E only: `cudy-e-wan.ko` programs the 53134 with 802.1Q: VLAN 1 for
  ports 0-2, VLAN 2 for port 3, both on the uplink to the SoC (VLAN 2
  tagged). It checks the switch ID first (0x5075) and refuses anything
  else. `78_cudy_e_wan` in preinit renames the unused GPHY netdev to
  `gphy0` and creates `eth0` as VLAN 2 on `eth1`. Every script in the port
  calls the WAN `eth0`, so PPPoE, provider VLANs, the nft rules and the LEDs
  work without touching them. The panel LEDs get their R82 layout from
  `95-cudy-r82-leds`.
- `cudy-eth.ko`, a new driver for the SoC's Ethernet DMA (SYSTEMPORT) that
  replaces that part of the port's `enet6764` on every board, see "Speed".
- A trial boot that actually falls back to stock (more on that below), and
  `cudy-trial-keep` to make it permanent. The same trial also works from the
  port itself: `cudy-bootstate.ko` gives the port kernel the stock
  `/proc/bootstate/reset_reason`, and `COMMIT=no update-from-release.sh`
  uses it.
- `cudy-wifi-shim.ko`, the port's Wi-Fi compatibility layer (`bcm_shim`),
  rebuilt from the port's own sources with one fix, for the oops in the
  Wi-Fi blob at every reboot. The port's other helper modules are rebuilt
  from its sources too, under readable names (see "Names").
- A one-file image, `cudy-wr3600-sysupgrade-X.Y.Z.tar`, with the rootfs and
  all three bootfs. Our installers take it and pick the bootfs of the board
  they run on; the image's own sysupgrade (LuCI's "Flash new firmware")
  checks the board, will not overwrite stock without "force", and installs
  as a trial boot.
- Fixes to the port's init scripts in `files/`, see "Changes to the port's
  scripts".

## What works

Tested on one WR3600E V1.0 that had stock 2.5.4b, with v0.1.1 (before the
WR3600/WR3600H support and the renames):

- WAN on the WAN jack, PPPoE included, with the factory WAN MAC.
- LAN1-3 and both radios (5 GHz at VHT80, 2.4 GHz).
- LuCI and static DHCP leases. podkop and luci-app-podkop are no longer in
  the image; sing-box still is.
- The LAN and Wi-Fi LEDs follow their interfaces.
- Trial boot with `--no-commit`, then `cudy-trial-keep --yes`; a trial
  started from the port with `COMMIT=no update-from-release.sh` and with
  `sysupgrade` of the one-file image.

Not tried on hardware yet: anything on a WR3600 or WR3600H, this build with
the new names on the WR3600E, and the multi-board tar.

Known rough edges:

- WR3600E: the WAN link is a VLAN on the internal trunk, so its carrier is
  always up. The WAN LED only shows traffic, and netifd never sees the cable
  unplugged.
- WR3600E: for a few seconds at boot, before preinit runs, the switch still
  forwards between all four ports, the way the initramfs sets it up.
  Nothing on the router is listening yet, but your modem and your LAN do
  share a segment for that moment.
- WR3600E: a provider VLAN on top of the WAN (double tag) with full
  1500-byte frames may exceed the 53134's default maximum frame size. Plain
  PPPoE is fine; we have not tried a tagged ISP.
- Everything else the port lists as a limitation applies here too.

## Warnings

Read all of this before installing.

**The first boot wipes your stock settings.** The port's
`/lib/preinit/80_mount_root` deletes the factory `rootfs_data` volume and
recreates it at 24 LEB, to make room for its own settings volume
(`cudy66_data`). Stock firmware still boots afterwards, but on factory
defaults: your stock admin password, PPPoE login and Wi-Fi setup are gone.
There is no undo for that part. Write your stock settings down first.

**Do not use the port's built-in updater.** LuCI's "System -> Firmware
update (GitHub)" page and `cudy-update install` download the upstream
WR3600 (R77) sysupgrade image. On a WR3600E or WR3600H that is the wrong
device tree, and it writes the other slot, which is where your stock
firmware lives. The port's sysupgrade has no board check. Our images with
the one-file support refuse another board's bootfs; older images of ours
flash it. Update with our own images, from stock or from the port (see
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
  recovery with a Cudy-signed image for your board named `recovery.bin`
  served to a PC at 192.168.1.88. We read that out of the WR3600E's U-Boot
  but have not had to try it on our unit.

That last case is why the first install should always be a trial.

## Installing

The full walk-through is in [INSTALL.md](INSTALL.md). Short version, with
the router on stock firmware at 192.168.10.1 and the one-file image from a
release:

    bun tools/cudy-install.ts --router 192.168.10.1 --password 'stock admin pw' \
        --no-commit cudy-wr3600-sysupgrade-X.Y.Z.tar

The installer finds the board and takes its bootfs out of the tar. The
images from `./build.sh` work too, as the bootfs for your board and the
rootfs:

    bun tools/cudy-install.ts --router 192.168.10.1 --password 'stock admin pw' \
        --no-commit work/out/cudy-wr3600-bootfs-r82.itb work/out/cudy-wr3600-rootfs.sq

The router reboots into the port once. If you like it, keep it from the
port's shell:

    cudy-trial-keep --yes

If you don't, reboot and you are back on stock. Later builds go in from the
port itself: LuCI's "Flash new firmware" or `sysupgrade` with the one-file
image, again as a trial. A router on v0.1.1 or older cannot read the new
tar yet; INSTALL.md says how to update it.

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
   patch 0003, grown since).

The result lands in `work/out`: `cudy-wr3600-bootfs-r77.itb`,
`cudy-wr3600-bootfs-r69.itb`, `cudy-wr3600-bootfs-r82.itb`,
`cudy-wr3600-rootfs.sq`, the two installers and `SHA256SUMS`. Timestamps
come from `SOURCE_DATE_EPOCH` and every tool version is pinned.

This is a repack, not a full source build. The release kernel, initramfs
and blobs are reused byte for byte; the script checks the release hashes
and that the FIT kernel image is unchanged in every bootfs. What is new:
the FIT's device tree for the WR3600H and the WR3600E, and these modules,
compiled against the release config with the release kernel's symbol CRCs
so that they load into the release kernel with plain insmod:

- ours: `cudy-eth.ko`, `cudy-e-wan.ko`, `cudy-bootstate.ko`;
- the port's, from its sources: `cudy-wifi-shim.ko` (from the `bsp-6.6/compat`
  sources of the port's v2026-11-24 source tarball, patch 0009, plus our fix,
  patch 0010), `cudy-wifi-bpm.ko`, `cudy-wifi-ubus.ko` and
  `cudy-wifi-irqgate.ko` (the tarball's `port66/shim66`, patch 0018),
  `cudy-vpcie.ko`, `cudy-reboot.ko` and `cudy-h-wan.ko`.

Built under their old names, the port's modules match the release binaries
section by section (code, data, relocations, imports); the shim differs
only in the CRCs of 20 of its exports, which no other module imports, and
in the fix. The build checks every module (vermagic, `struct module` size,
every import with a release CRC) and then checks that every module in the
image finds the CRCs it imports. The release copies under the old names are
removed, and the build refuses a rootfs in which a file still uses one of
the old names.

The fix in patch 0010: the shim no longer hands the blob's PCI shutdown hook
to the 6.6 driver core. That hook read its private data at a 4.19 offset,
got the rebooting task instead, and oopsed on every reboot ("Segmentation
fault" from `reboot`). The board still reset, because the port arms the
watchdog before the shutdown hooks run.

### Broadcom binaries

The repository contains none: no `wl.ko`, `hnd.ko`, `wlshared.ko` or
firmware. The Wi-Fi driver is Broadcom's proprietary 4.19 blob from Cudy's
stock firmware, which the port runs through its Wi-Fi compatibility
layer (`bcm_shim`, `cudy-wifi-shim.ko` here). The port's published release
`rootfs.sq` already contains it under
`/lib/modules/blobs/`. `build.sh fetch` downloads that rootfs from the
port's GitHub release, and the build unpacks it and repacks it with our
additions, blobs untouched. The images in our releases therefore do carry
the blobs, exactly the files the port ships, not modified in any way. The
same goes for `/lib/firmware/blackfin_b0_firmware.bin`, the WR3600H WAN
PHY firmware from Cudy's GPL release that the port's rootfs contains.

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

The WR3600 and WR3600H trees are the port's (`kernel/port/fdt_96764SV1-66.dtb`
and `fdt_96764SV1-66-R69.dtb` at `5f6668f`). The build sets the WR3600H
tree's model to `Broadcom BCM96764/R69` and fails if anything else in the
decompiled tree changed.

## Releases

`.github/workflows/build.yml` runs the checks (scrub check, `bun test
tools/`, the dts round trip, shellcheck) on every pull request. On a `v*`
tag, or when started by hand, it also runs `./build.sh` on a stock
`ubuntu-latest` runner, packs the result with `scripts/release.sh` and
signs it. Tags get a GitHub release; manual runs only leave a workflow
artifact. Downloads and host tools are cached between runs.

To cut a release: add a `## vX.Y.Z` section to `CHANGELOG.md`, commit, tag
`vX.Y.Z` and push the tag. A tag without a changelog section, or without
the signing key, fails instead of publishing something half-done. Tags with
a `-` in them (`v0.2.0-rc1`) become prereleases.

A release has these files:

    cudy-wr3600-bootfs-r77.itb   WR3600: kernel + initramfs + R77 device tree (the port's bootfs, unchanged)
    cudy-wr3600-bootfs-r69.itb   WR3600H: the same kernel + the port's R69 device tree (model R69)
    cudy-wr3600-bootfs-r82.itb   WR3600E: the same kernel + our R82 device tree
    cudy-wr3600-rootfs.sq        one rootfs for all three: the port's rootfs plus our additions
    install-on-router.sh         the on-router installer
    cudy-wr3600-sysupgrade-X.Y.Z.tar
                                 all of the above images in one file, for sysupgrade,
                                 LuCI and the installers
    manifest.json                what an updater reads first
    manifest.json.sig            usign signature of manifest.json
    SHA256SUMS                   for people

The tar is a flat ustar archive with `bootfs-r77.itb`, `bootfs-r69.itb`,
`bootfs-r82.itb`, `rootfs.sq` and a `SHA256SUMS` for those four, the same
bytes as the separate files. Every installer takes the bootfs of the board
it runs on and checks only what it installs. The port's single-board layout
(`bootfs-release.itb`, `rootfs.sq`, `SHA256SUMS`) is still read; its bootfs
then has to name the running board too, so the upstream WR3600 image is
refused on a WR3600E or WR3600H.

`manifest.json` looks like this (sizes and hashes shortened):

    {
      "format": 2,
      "name": "cudy-wr3600",
      "device": "Cudy WR3600, Cudy WR3600H, Cudy WR3600E",
      "boards": [
        { "board": "R77", "device": "Cudy WR3600", "dt_model": "Broadcom BCM96764/R77", "bootfs": "cudy-wr3600-bootfs-r77.itb" },
        { "board": "R69", "device": "Cudy WR3600H", "dt_model": "Broadcom BCM96764/R69", "bootfs": "cudy-wr3600-bootfs-r69.itb" },
        { "board": "R82", "device": "Cudy WR3600E", "dt_model": "Broadcom BCM96764/R82", "bootfs": "cudy-wr3600-bootfs-r82.itb" }
      ],
      "version": "0.2.0",
      "tag": "v0.2.0",
      "built": "2026-12-20T00:00:00Z",
      "min_cudywrd": "0.2.0",
      "base": {
        "repo": "https://github.com/nomorecoolnicknames/cudy-wr3600-openwrt",
        "commit": "5f6668f84f6ab0e57275cb6283a896a7880979fc",
        "release": "v2026-11-24-pre"
      },
      "source": { "repo": "https://github.com/ellerotta/cudy-wr3600e", "commit": "..." },
      "bootfs_max": 3428352,
      "files": [
        { "name": "cudy-wr3600-bootfs-r77.itb", "role": "bootfs", "board": "R77", "size": 3419420, "sha256": "fd17..." },
        { "name": "cudy-wr3600-bootfs-r69.itb", "role": "bootfs", "board": "R69", "size": 3418632, "sha256": "..." },
        { "name": "cudy-wr3600-bootfs-r82.itb", "role": "bootfs", "board": "R82", "size": 3418852, "sha256": "d999..." },
        { "name": "cudy-wr3600-rootfs.sq", "role": "rootfs", "size": ..., "sha256": "..." },
        { "name": "install-on-router.sh", "role": "installer", "size": ..., "sha256": "..." },
        { "name": "cudy-wr3600-sysupgrade-0.2.0.tar", "role": "sysupgrade", "size": ..., "sha256": "..." }
      ],
      "changelog": "..."
    }

`version` is also what the image itself reports in `/etc/cudy-release`
(`version=0.2.0`); the release script refuses to pack an image built with a
different `VER`. `built` is the commit time, so rebuilding a tag gives the
same manifest. `format` changes only when an updater would have to read the
file differently (2: one bootfs per board), and `min_cudywrd` is the oldest
cudywrd that may install the release (0.2.0 knows the new names).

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

The kernel, the initramfs and the Broadcom blobs inside the images are the
port's release files, unmodified. The port's Wi-Fi shim and helper modules
are rebuilt from the port's sources under the new names, the shim with our
fix. Their source is the upstream repository and the source tarball
attached to its v2026-11-24-pre release; the source for everything we added
or changed is this repository at the tag. Every release says so in its
notes.

## Names

The port names its parts after the chip and its own work directories
(`wifi66`, `bcm_shim`, `h30_irqgate`, ...). The image uses readable names
instead, for ours and the port's alike:

| before | now | what it is |
|---|---|---|
| `sysport66.ko` (`/sys/module/sysport66`) | `cudy-eth.ko` (`cudy_eth`) | Ethernet DMA driver |
| `bootstate66.ko` | `cudy-bootstate.ko` | `/proc/bootstate` for trial boots |
| `r82wan.ko` | `cudy-e-wan.ko` | WR3600E WAN VLAN on the 53134 |
| `bcm_shim.ko` | `cudy-wifi-shim.ko` | the 4.19 Wi-Fi blob's compatibility layer |
| `h30_bpm_live.ko`, `h30_ubus_all.ko`, `h30_irqgate.ko` | `cudy-wifi-bpm.ko`, `cudy-wifi-ubus.ko`, `cudy-wifi-irqgate.ko` | Wi-Fi helper modules |
| `vpcie66.ko` | `cudy-vpcie.ko` | the radios' PCIe host |
| `reboot6764.ko` | `cudy-reboot.ko` | watchdog reboot |
| `cascade6764.ko` | `cudy-h-wan.ko` | WR3600H 2.5G WAN PHY |
| `/lib/preinit/77_sysport66`, `78_r82_wired` | `77_cudy_eth`, `78_cudy_e_wan` | preinit hooks |
| `/etc/init.d/wifi66`, `netspread` | `/etc/init.d/cudy-wifi`, `cudy-netspread` | board bring-up, core spreading |
| uci `wifi66` (section `settings`), option `sysport66` | uci `cudy_wifi` (section `settings`), option `cudy_eth` | settings |
| `wl66ctl`, `wl66-chan`, `wl66-apsta`, `/usr/share/wl66/` | `cudy-wifi-ctl`, `cudy-wifi-chan`, `cudy-wifi-apsta`, `/usr/share/cudy-wifi/` | Wi-Fi tools |
| `/etc/wl66-try/` (`bcm_shim.args`) | `/etc/cudy-wifi-try/` (`cudy-wifi-shim.args`) | one-shot module trial |
| nft tables `ip nat66`, `inet fwd66` | `ip cudy_nat`, `inet cudy_fwd` | NAT and input filter |
| log prefixes `wifi66:`, `wl66`, `cudy66: sysport66:`, `cudy66: r82:`, `cudy66: trial:` | `cudy-wifi:`, `cudy-wifi`, `cudy-eth:`, `cudy-e-wan:`, `cudy-trial:` | |

Kept, and why:

- `enet6764`, `serdes6764`, `extsw6764`, `leds-bca-cled` (and the
  `sysport6764` driver inside `enet6764`): the release kernel's initramfs
  loads them, and the kernel is reused byte for byte.
- `wl.ko`, `hnd.ko`, `wlshared.ko`: Broadcom's blobs, their names are
  inside them.
- `/proc/bcm96764_wdt_kick_secs` and the `bcm96764:` and initramfs
  `cudy66:` log lines: they come from the release kernel.
- `/proc/bootstate/...`: the stock firmware's interface; the installers on
  stock and on older images use it.
- `insmodf`, `ubiwrite`, `ubimkvol`, `update-from-release.sh`,
  `cudy-trial-keep`, `cudy-update`, `cudy-lan-repair`, `/usr/share/cudy/`:
  readable already, and older images and cudywrd call them by path.
- the settings volume `cudy66_data`: renaming it would lose the settings of
  every installed router.
- the module parameters (`split`, `wan_port`, `release_hw`, `et0macaddr`,
  ...) and the strings inside the port's module sources (`bcm_shim: up`,
  `reboot6764: registered`): the sources are built as they are.

On the first boot `/etc/uci-defaults/90-cudy-rename` copies `/etc/config/wifi66`
to `/etc/config/cudy_wifi` (option `sysport66` becomes `cudy_eth`) and adds
`cudy-eth=<mask>` next to a `sysport66=<mask>` entry in `cudywrd.tune.irq`.
The old files stay, for an older image in the other slot. Until that has run,
`77_cudy_eth` falls back to `wifi66.settings.sysport66` on the settings
volume.

## Changes to the port's scripts

`files/` holds the scripts that go into the image as they are:

- `etc/init.d/cudy-wifi` is the port's `wifi66` release script with a few
  fixes. The LAN address is no longer hardcoded: `uci set
  cudy_wifi.settings.lan=192.168.1.1; uci commit cudy_wifi; reboot` moves
  the router, DHCP range, gateway, DNS and NAT rules to that /24 (default
  192.168.10.1). Static leases from LuCI work now. The LAN dnsmasq follows
  `noresolv`, `server` and `cachesize` in `dhcp.@dnsmasq[0]`, so a DNS
  forwarder such as sing-box can be put in front of it; before this those
  settings were silently ignored. `cudy-wifi dns_restart` restarts only
  dnsmasq. And two busybox gotchas: `sleep 0.1` is rejected, and `pgrep
  dnsmasq` also matched (and killed) the init script that called it. When
  [cudywrd](https://github.com/ellerotta/cudywrd) 0.2.0 or newer is
  installed and enabled, `cudy-wifi` leaves the bring-up to it;
  `CUDY_WIFI_FORCE=1 /etc/init.d/cudy-wifi start` runs it anyway.
- `etc/init.d/dnsmasq` replaces OpenWrt's dnsmasq init script with a shim.
  The port runs its own LAN dnsmasq from `cudy-wifi`, and OpenWrt's service
  is disabled, but LuCI still calls `/etc/init.d/dnsmasq restart`. The shim
  hands that to `cudy-wifi dns_restart`. The original script stays in the
  image as `/etc/dnsmasq.init.openwrt`.
- `etc/init.d/cudy-netspread`, see below.
- `etc/uci-defaults/90-cudy-rename`, see "Names".

The build also removes podkop and luci-app-podkop from the image, files
and opkg entries alike, together with the release crontab's `podkop sota_*`
lines. sing-box stays installed. And it replaces the release's
`/usr/bin/update-from-release.sh` with the patched one: its check for stock
firmware in the other slot never fired, so it overwrote stock without
`FORCE=1`. It now really needs `FORCE=1` for that, and it learned
`COMMIT=no` for trials. It and `install-on-router.sh` also take the
one-file tar in place of the two images and check the board.

The build replaces the release's `/lib/upgrade/platform.sh` too, the hook
behind `sysupgrade` and LuCI's "Flash new firmware". The port's version
installs any tar with the right file names, commits the new slot and
overwrites stock in the other slot. Ours runs `update-from-release.sh` as a
dry run on the uploaded tar during the image check, so it refuses whatever
that script refuses: a tar without a bootfs for this board, or a bootfs
built for another board, cannot be forced at all; stock in the other slot
or a pending trial needs `sysupgrade -F` (LuCI's "Force upgrade"). The
flash itself is `COMMIT=no update-from-release.sh`: the new slot boots
once, `cudy-trial-keep --yes` keeps it. Settings survive as before;
`sysupgrade -n` (LuCI without "Keep settings") wipes them, now only after
the new slot was written.

## Speed

The port's Ethernet driver has no receive interrupt: a timer polls the
receive ring, and on this kernel (100 Hz, no high-resolution timers) every
timer rounds up to 10 ms. It also copies every frame out of uncached memory
and keeps one transmit buffer in flight. Ping to the router took 3-4 ms and
TCP from the internet collapsed to a few tens of Mbit/s.

`cudy-eth.ko` replaces that part of `enet6764` (the PMC, switch and MDIO
parts stay): NAPI driven by the receive interrupt, zero-copy receive from
page fragments, a 128-entry transmit ring. Preinit (`77_cudy_eth`) moves
the Ethernet DMA block over to it on every board, with the port layout the
initramfs gave `enet6764` (`split`, `wan_port`: 0 on the WR3600, 6 on the
WR3600H), before the WR3600E's WAN VLAN is built, and goes back to the old
driver if it does not load or its netdev does not appear. Measured on our
WR3600E, same line, old driver -> new:

| | old | cudy-eth |
|---|---|---|
| ping wired PC -> router | 3.7 ms | 0.18 ms |
| router -> wired PC (HTTP) | ~380 Mbit/s | 614 Mbit/s |
| wired PC -> router (HTTP POST) | ~366 Mbit/s | 901 Mbit/s |
| WAN download, 4 streams | 30-59 Mbit/s | 121-207 Mbit/s |
| WAN download, 1 stream | ~22 Mbit/s | 150 Mbit/s |
| router -> laptop, 2.4 GHz | 106 Mbit/s | 133 Mbit/s |

The WAN numbers depend on the server; the CPUs were mostly idle. To go back
to the old driver:

    uci set cudy_wifi.settings.cudy_eth=0; uci commit cudy_wifi; reboot

Out of the box the port also does all receive processing on CPU0: the
Ethernet interrupt, the radios' interrupts and the 5 GHz driver threads all
fight over one core while the other three idle. On our unit 5 GHz Wi-Fi sat
at 60-70 Mbit/s, on a line that does 200.

`cudy-netspread` runs once at boot (S99) unless cudywrd is enabled, which
does the same tuning itself. It waits for the Wi-Fi driver and finds the
interrupts by name. With `cudy-eth` the Ethernet interrupt stays on CPU0,
the wl0 interrupt goes to CPU1, the 5 GHz driver threads to CPU2 and
everything 2.4 GHz to CPU3 (with the old driver Ethernet is on CPU1 and the
others move along). RPS for eth0, eth1, wl0, wl1, br-lan and pppoe-wan goes
to every CPU but the Ethernet one (pppoe-wan only if PPPoE is already up by
then; otherwise run `/etc/init.d/cudy-netspread start` again later). The
first version of it took the same phone in the same spot from 60-70 to
160-180 Mbit/s. It changes nothing persistent; `/etc/init.d/cudy-netspread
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

    patches/    20 patches against the port at 5f6668f, applied in order
    dts/        the R82 device tree, source and compiled
    files/      init scripts and the rename migration that go into the rootfs as they are
    tools/      cudy-install.ts, mk-r82-dtb.ts, r82-build.ts, mk-manifest.ts (+ tests)
    build.sh    fetch, prepare, tools, images
    scripts/    release.sh (pack and sign), scrub-check.sh (run before every push)
    keys/       ota.pub, the release signing key
    .github/    the build and release workflow

## Related

[ellerotta/cudywrd](https://github.com/ellerotta/cudywrd) is a companion
daemon for this router. Nothing here depends on it; when it is installed
(0.2.0 or newer for these images) it brings the board up instead of
`cudy-wifi`.

## Credits and license

All the hard parts are nomorecoolnicknames' work: the 6.6 kernel bring-up,
the Ethernet drivers, the `bcm_shim` that makes a 4.19 Broadcom blob run on
6.6, the installer and the release images this build starts from. We added
one board. Go star
[their repo](https://github.com/nomorecoolnicknames/cudy-wr3600-openwrt).

GPL-2.0-only, like the port. See [LICENSE](LICENSE). The Broadcom Wi-Fi
binaries the images use are proprietary, are not part of this repository
and are not covered by that license.
