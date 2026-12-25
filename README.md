# OpenWrt 25.12 on the Cudy WR3600E

This is OpenWrt 25.12.7 with Linux 6.12.123 for the Cudy WR3600E, built from
source. It replaces the factory firmware. The factory firmware stays in the
router's second firmware slot, so you can try this one and go back.

I made it for my own router, a WR3600E V1.0. It stands on two community ports
of the Cudy WR3600:

- [gfreenan755/cudy-wr3600-openwrt25](https://github.com/gfreenan755/cudy-wr3600-openwrt25)
  ("the 25.12 port"): the board support for Linux 6.12 and the Wi-Fi stack
  that runs Broadcom's driver on it;
- [nomorecoolnicknames/cudy-wr3600-openwrt](https://github.com/nomorecoolnicknames/cudy-wr3600-openwrt)
  ("the 24.10 port"): the Ethernet drivers.

I added the WR3600E: its device tree, the WAN on the external switch, an
Ethernet DMA driver, trial boots, the installers and the build.

This page describes version 25.12.7-1. If
[Releases](https://github.com/ellerotta/cudy-wr3600e/releases) shows nothing
newer than v0.1.1, it is not out yet. v0.1.0 and v0.1.1 are an older series on
OpenWrt 24.10, and this page does not apply to them. How versions work is at
the top of the [CHANGELOG](CHANGELOG.md).

| board | model in the device tree | state |
|---|---|---|
| WR3600E | `Broadcom BCM96764/R82` | runs on one router, mine |
| WR3600 | `Broadcom BCM96764/R77` | image built, has never run |
| WR3600H | `Broadcom BCM96764/R69` | image built, has never run |

The installers take the image of the board they run on and refuse any other
board. They do not warn you that the WR3600 and WR3600H images are untested.
If you try one, you are the first.

## What works

On my WR3600E:

- Internet on the WAN jack over PPPoE, LAN on LAN1-3, DHCP with static leases.
- Wi-Fi 6 on both bands, one network per band.
- LuCI (OpenWrt's web page), SSH, the OpenWrt firewall, `apk` for packages.
  sing-box is in the image, without a configuration.
- Updates from the web page. A new version starts as a trial, and a banner in
  LuCI has the buttons "Keep" and "Go back".
- The reset button and LuCI's reset page.
- WAN and LAN stay apart while the router boots. Earlier versions joined them
  for a few seconds, and a computer could get an address from the provider. In
  three test boots mine no longer did. The price: the LAN ports have no link
  for the first seconds of a boot.

## What does not work

- **Provider VLANs and IPTV do not work on the WR3600E.** If your provider
  wants a VLAN tag on the WAN, you get no internet. A set-top box that needs
  its own VLAN or its own LAN port gets no TV. LuCI lets you create such a
  VLAN, but the switch drops its packets. Stay on the factory firmware then.
- **IPv6 is off on the LAN** after the first boot, see
  [below](#ipv6-on-the-lan). I have not tested IPv6.
- **No kernel modules from OpenWrt's package feed.** OpenWrt does not build
  for this chip, so a `kmod-...` that is not in the image cannot be installed.
  That rules out OpenWrt's WireGuard and SQM. Other packages install with `apk`.
- **No Wi-Fi 7**, no guest network, no channels that need radar detection.
  The Wi-Fi page cannot switch Wi-Fi off and does not offer WPA3.
- Channel, country, security mode and most width changes need a restart.
- Every WR3600E gets the same general radio calibration, not its own.
- The router does not notice when the WAN cable is unplugged. If you swap the
  modem on a DHCP line, restart the WAN interface in LuCI.
- The WPS button does nothing.

The longest run I logged on this series is eight hours, on 25 December 2026. My
router was under load all the time, 273 GB in all, with sing-box running. It did
not restart, and none of 37,200 pings over Wi-Fi was lost.

## Warnings

**A fresh install is open. Change two passwords first.** Wi-Fi starts as
`CudyWR3600` with the password `12345678`, and `root` has no password. Anyone
in range can take over the router until you change both.
[INSTALL.md](INSTALL.md#first-login) says where.

**I have not installed this series from the factory firmware.** My router came
from v0.1.1. This version of the installer has only run against a fake router.
Write down your factory settings first.

**Slots and the way back.** The flash has two firmware slots. One of them is
"committed": the boot loader starts that one, except once after a trial
install. The installers write only the slot that is not running. They never
touch the boot loader, the board data (MAC addresses) or the running slot.

- During a trial any restart or power cycle brings the old firmware back.
- After you keep the new firmware, the old one stays in the other slot until
  the next update overwrites it.
- If a firmware you kept does not start any more, a power cycle does not help.
  You need a serial cable or Cudy's recovery, which I have never tried. See
  [INSTALL.md](INSTALL.md#if-it-does-not-start-any-more).

That last case is why every install is a trial. `--commit` and `COMMIT=yes`
skip the trial. Do not use them for an image that has not run on your router.

## Installing

The steps are in [INSTALL.md](INSTALL.md). In short:

- from the factory firmware, from your computer:

      bun tools/cudy-install.ts --router 192.168.10.1 --password 'factory admin password' \
          cudy-wr3600-sysupgrade-25.12.7-1.tar

- from v0.1.1, with the two image files, on the router:

      COMMIT=no sh /usr/bin/update-from-release.sh /tmp/cudy-wr3600-bootfs-r82.itb /tmp/cudy-wr3600-rootfs.sq

- from 25.12.7-1 to a later version: LuCI, System, Backup / Flash Firmware,
  "Flash image...".

Each of them starts the new firmware once. Press "Keep" in LuCI, or restart to
go back.

## Trial boots

A trial leaves the old slot committed and starts the new one once.

- LuCI shows a banner on every page, with the minutes left and the buttons
  "Keep" and "Go back". `cudy-trial-keep --yes` over SSH does the same as
  "Keep".
- If you do nothing, the router goes back by itself 15 minutes after boot. So
  a new firmware you cannot reach does not lock you out.
- To test longer without keeping it, switch the 15 minutes off for this one
  version:

      sed -n 's/^version=//p' /etc/cudy-release > /etc/cudy-keep
      /etc/init.d/cudy-platform start

  Any restart still goes back to the old firmware.

## Settings

Settings are on their own flash volume, `cudy66_data`. The installers refuse
if there is no room for it. The factory firmware's settings are on another
volume, which is not touched.

**Both 25.12 slots share the settings.** What you change during a trial is
still changed after you go back.

**After an update** the settings and the packages you added stay. A package of
the image that you upgraded by hand gives way to the one in the new image, so
an old copy cannot hide a newer fix. If you go back, your copy comes back too.
The list is in `/overlay/owrt25/shadowed.log`.

**If the volume is full**, the router deletes its boot logs first. If that is
not enough, it starts with your saved settings and LuCI says that new ones
cannot be saved. Remove packages or files and restart.

**From v0.1.x** the first boot takes over the WAN with its PPPoE login, the LAN
address, the DHCP range and static leases, the root password and SSH keys, and
the first network of each Wi-Fi band. Check these afterwards:

- Your own firewall rules and port forwards are not taken over. Neither are
  packages, cron jobs and SSH server settings.
- A Wi-Fi band you had switched off is on again. A network with OWE becomes
  open. One that cannot be taken over becomes `CudyWR3600` / `12345678`.
- If you never changed the root password of v0.1.x, it is now empty.

The v0.1.x settings themselves stay as they were, for going back. What was
taken over is in `/overlay/owrt25/migrate.log`, without passwords.

**Boot logs**: `/overlay/owrt25/boot.log` is this boot, `boot.log.1` the one
before. Look through them before you post them: they contain addresses and
device names.

### Reset

- LuCI: System, Backup / Flash Firmware, "Perform reset".
- Button: hold it for at least 5 seconds while the router runs, then let go. A
  press under one second restarts the router. Anything between does nothing.
- SSH: `firstboot -y && reboot`.

A reset erases all settings of both 25.12 slots, and those of v0.1.x too. The
firmware stays. Afterwards the router is as open as a fresh install, so change
both passwords again.

### Transmit power

Both bands send at 20 dBm, which is 100 mW, from each of the two antennas. If
your country allows less, or you want a smaller range: LuCI, Network, Wi-Fi,
"Edit" on a band, Advanced Settings, "Transmit power", then "Save & Apply".

### IPv6 on the LAN

The first boot switches it off. To switch it on:

    uci set dhcp.lan.ra='server'
    uci set dhcp.lan.dhcpv6='server'
    uci commit dhcp
    /etc/init.d/odhcpd restart

After an update from v0.1.x a DHCP line also needs a new interface `wan6`
(protocol DHCPv6 client, device `eth0`, firewall zone `wan`).

## Wi-Fi start

Wi-Fi comes up last. `cudy-wifi-boot status` says how far it is, and the log is
`/tmp/cudy-wifi-boot/boot.log`.

- Each band starts on its own. If one fails, the other still works.
- A failed start leaves the wired network alone.
- If the start hangs, the router restarts. After two such restarts in a row
  Wi-Fi stays off until you change the Wi-Fi settings or run
  `/etc/init.d/cudy-wifi-boot start`.
- Once a minute the router checks both networks and brings back one that is
  gone.

## Speed

I measured these on 20 December 2026 with earlier 25.12.6 builds, not with
25.12.7-1:

| test | result |
|---|---|
| internet download, wired, PPPoE, 4 streams | 200-208 Mbit/s, the limit of my line, at 1-16 % CPU |
| ping from a wired computer to the router | 0.13-0.24 ms |
| 5 GHz, wired computer to one laptop, 4 streams | 333 and 431 Mbit/s |
| 5 GHz, wired computer to one laptop, 8 streams | 426 and 395 Mbit/s |
| 5 GHz, one laptop to a wired computer, 4 streams | 256 and 200 Mbit/s |

OpenWrt's flow offloading is off, and I have not measured with it on. I have
not measured routing above the speed of my line, so I cannot promise a gigabit.

With 25.12.7 I measured on 24 December 2026. The Wi-Fi numbers are for one stream
between the router itself and a computer next to it, at 5 GHz and 80 MHz. The
router has to make and take that data itself, so do not compare them with the
table:

| test | result |
|---|---|
| internet download, on the router, PPPoE, 3 streams | 217 Mbit/s |
| internet back after I cut the PPPoE line in a full download, 8 times | 9 to 10 s |
| 5 GHz, router to computer | 147-151 Mbit/s |
| 5 GHz, computer to router | 286-332 Mbit/s |

The Ethernet driver is my `cudy-eth`. On OpenWrt 24.10 the 24.10 port's driver
looked for packets only every 10 ms and copied each one. There mine took ping
from 3.7 to 0.18 ms and downloads from 30-59 to 121-207 Mbit/s.

---

The rest of this page is for people who build or change the firmware.

## Linux 6.12.123

OpenWrt 25.12.7 ships 6.12.122. The build pins 6.12.123 and applies OpenWrt's
own patches unmodified. The Wi-Fi modules are fixed binaries that expect exact
kernel structures, so the kernel version cannot be changed freely.

On top come, from the 25.12 port, the board support (`100`), the memory
attributes (`105`) and two patches for the Wi-Fi modules (`110`, `111`). Mine
are in `openwrt/kernel/bcm6764/patches-6.12/`:

- `115`: the SPI flash controller works without an interrupt;
- `117`: the temperature sensor;
- `200`: keeps `struct pci_dev` as it was in 6.12.112, because the Wi-Fi
  modules read it at fixed offsets.

## The device tree

`dts/fdt_96764SV1-612-R82.dts` is the WR3600E tree. It comes from
`dts/fdt_96764SV1-66-R82.dts` of the 24.10 images; the comment at its top
lists the changes. `tools/mk-r82-dtb.ts` derived that one from the factory
tree. The R77 and R69 trees are the 24.10 port's with the same changes. The
model string stays as in the factory firmware, because every installer reads
it.

## What the image is

One root filesystem serves all three boards. Each board has its own bootfs:
the same kernel with its own device tree.

- Wired: the 24.10 port's `enet6764`, `serdes6764` and `extsw6764`. `cudy-eth`
  takes over the Ethernet DMA. On the WR3600E all four jacks are on one switch;
  `cudy-e-wan` puts the WAN jack into VLAN 2, which is `eth0`. LAN1-3 are
  `eth1`. The WR3600H has `cudy-h-wan` for its 2.5G WAN port. These drivers also
  have a repository of their own, for other boards with this chip:
  [bcm6764-ethernet](https://github.com/ellerotta/bcm6764-ethernet).
- Wi-Fi: Broadcom's driver from the factory firmware, adapted at build time,
  on the 25.12 port's shim. The start scripts are in
  `openwrt/package/cudy-wifi-boot` and `openwrt/package/cudy-wifi-compat`. The
  MAC addresses come from `eth1`, the radio calibration from the 24.10 port. A
  WR3600 with a valid `cudy_device` volume uses its own. An open driver for both
  radios is in the works in my
  [b43-next branch](https://github.com/ellerotta/b43-next/tree/bcm6764). It is not
  in this image.
- Buttons, trials and updates: `cudy-button`, `cudy-bootstate`,
  `cudy-trial-keep`, `update-from-release.sh`, `/lib/upgrade/platform.sh`.

To go back to the old Ethernet driver, set `cudy_wifi.settings.cudy_eth=0`
(`wifi66.settings.sysport66=0` on v0.1.x) in the 24.10 firmware. 25.12 reads it
from there and has no setting of its own.

## Building

On a Linux machine with bash, git, [podman](https://podman.io) and about 25 GB
free:

    ./build.sh

It runs five steps, and each also runs on its own:

1. `container`: a Debian 12 image with the build tools.
2. `fetch`: OpenWrt, both ports, the kernel and Broadcom's PHY firmware. Every
   source is pinned in `build.sh` by commit or sha256.
3. `prepare`: `openwrt/stage.sh` puts the target, packages, files and `.config`
   into the OpenWrt tree.
4. `world`: `make download` and `make`.
5. `images`: the three bootfs and the rootfs, into `work/out`.

Everything after `container` runs in the container as your user. Options, as
environment variables:

- `WORK=` the work directory, `JOBS=` the number of jobs, `PODMAN_STORAGE=`
  another place for podman's storage;
- `HZ=` the kernel's timer frequency: 100, 250, 300 or 1000. I tested 1000, the
  default;
- `APK_SIGNING_KEY_FILE=` a fixed package signing key (prime256v1, PEM).
  Without it every work tree makes its own.

`make` took 32 minutes on a 12-thread desktop with 10 jobs. The whole run took
about an hour and a half on GitHub's runner. Both were 25.12.6 builds.

The loader starts a bootfs of at most 3428352 bytes; the build checks that.
`tools/fit.ts` writes the bootfs layout and verifies it.

I compared two builds of one 25.12.6 commit. The bootfs was the same. The rootfs
differed in the package database, because LuCI's packages record their build
time, and in the signing key when none is passed.

### Broadcom binaries

The repository contains none. `build.sh fetch` downloads them: the Wi-Fi driver
(`wl.ko`, `hnd.ko`, `wlshared.ko`) from the 24.10 port's `v2026-09-17` release,
the PHY firmware from
[asuswrt-merlin.ng](https://github.com/RMerl/asuswrt-merlin.ng). The images in
a release therefore contain Broadcom's proprietary files.

## Releases

`.github/workflows/build.yml` runs the checks on every pull request. On a `v*`
tag, or when started by hand, it also builds the image, packs it with
`scripts/release.sh` and signs it. Only a tag makes a GitHub release.

To cut a release: add a `## v25.12.7-N` section to `CHANGELOG.md`, commit, tag
`v25.12.7-N` and push the tag. The first part must be the OpenWrt release in
`build.sh`. A tag without a changelog section or without the signing key fails.
A build without a tag is called `25.12.7-dev.<commit>`.

A release has these files:

    cudy-wr3600-sysupgrade-25.12.7-1.tar  everything in one file, for all three boards
    cudy-wr3600-bootfs-r77.itb            kernel and device tree, WR3600
    cudy-wr3600-bootfs-r69.itb            kernel and device tree, WR3600H
    cudy-wr3600-bootfs-r82.itb            kernel and device tree, WR3600E
    cudy-wr3600-rootfs.sq                 the root filesystem
    install-on-router.sh                  the installer that runs on the factory firmware
    manifest.json, manifest.json.sig      list of the files with sizes and sha256, signed
    SHA256SUMS                            checksums

`manifest.json` also has the version, the boards, the pinned sources in `base`,
the commit in `source` and the changelog section. `format` is 3. The version is
the same as in `/etc/cudy-release` on the router.

The signature is in OpenWrt's usign format, by the key
[keys/ota.pub](keys/ota.pub), fingerprint `8b32087e101bbdc0`:

    usign -V -m manifest.json -p keys/ota.pub -x manifest.json.sig

**The router does not check this signature.** The installers only check the
checksums inside the tar, which catches a damaged download but not a forged
one. If you want to be sure, verify the manifest and compare the tar's sha256
with it.

## Python

There is none in this repository. The tools are bash, shell on the router, and
TypeScript for [bun](https://bun.sh). `bun test tools/` runs the tests. The
25.12 port prepares the Wi-Fi driver with its own Python scripts, in the
container.

## Layout

    build.sh            container, fetch, prepare, world, images
    container/          the build container
    openwrt/stage.sh    puts everything below into the OpenWrt tree
    openwrt/kernel/     the bcm6764 target, kernel configuration and my kernel patches
    openwrt/patches/    my patches to the 25.12 port
    openwrt/package/    Ethernet, WAN, button, boot state and Wi-Fi start packages
    openwrt/files/      files for the image: boot hooks, trial, update, migration, LuCI banner
    openwrt/fstools/    patches that make the reset work on this flash layout
    openwrt/luci/       the note about the trial on LuCI's flash page
    openwrt/port66-6.12.patch
                        changes to the 24.10 port's wired drivers
    dts/                the device trees
    tools/              installers, bootfs and manifest tools, tests
    scripts/            release.sh (pack and sign), scrub-check.sh (run before every push)
    keys/               ota.pub, the release signing key
    .github/            the build and release workflow

## Credits and license

The 6.12 bring-up and the Wi-Fi shim are gfreenan755's work in
[cudy-wr3600-openwrt25](https://github.com/gfreenan755/cudy-wr3600-openwrt25).
It builds on nomorecoolnicknames'
[cudy-wr3600-openwrt](https://github.com/nomorecoolnicknames/cudy-wr3600-openwrt):
the 6.6 bring-up, the Ethernet drivers and the original shim. I added one
board. Go star both.

GPL-2.0-only, like both ports. See [LICENSE](LICENSE). The Broadcom binaries in
the images are proprietary, are not part of this repository and are not covered
by that license.
