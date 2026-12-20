# OpenWrt 25.12 / Linux 6.12 on the Cudy WR3600E

OpenWrt 25.12.6 with Linux 6.12.123 for the Cudy WR3600E (board
`BCM96764/R82`), built from source in a container. It stands on two
community ports of the Cudy WR3600 (R77):

- [gfreenan755/cudy-wr3600-openwrt25](https://github.com/gfreenan755/cudy-wr3600-openwrt25)
  ("the 25.12 port", commit `42abc5a`): the bcm6764 OpenWrt target for 6.12,
  its kernel patches, the Wi-Fi stack that runs Broadcom's 4.19 blob on 6.12,
  and the packages around it;
- [nomorecoolnicknames/cudy-wr3600-openwrt](https://github.com/nomorecoolnicknames/cudy-wr3600-openwrt)
  ("the 24.10 port", commit `5f6668f`): the Ethernet drivers, the release
  FIT the bootfs is modelled on, and the release whose rootfs holds the Wi-Fi
  blobs.

What this repository adds is the WR3600E: its device tree, the WAN on the
external switch, our Ethernet DMA driver, the Wi-Fi identity of the R82, a
first-boot migration from our 24.10 images, trial boots with a watchdog
safety net, the installers, and the build that puts it all together. Up to
v0.1.x this repository built Linux 6.6 / OpenWrt 24.10 images as a repack of
the 24.10 port's release; that series stays on the `v0.1.x` tags.

| board | model in the device tree | this series |
|---|---|---|
| WR3600E | `Broadcom BCM96764/R82` | yes, tested on one unit |
| WR3600 | `Broadcom BCM96764/R77` | image built, untested |
| WR3600H | `Broadcom BCM96764/R69` | image built, untested |

One rootfs serves all three boards; each has its own bootfs (same kernel,
its own device tree). The WR3600 and WR3600H images of this series have
never run on those boards. The rootfs tells the boards apart by the device
tree model (an R77 tree with `port_sgmii1` enabled is a WR3600H, as the 24.10
port's R69 tree says R77): `cudy-e-wan` only runs on the R82; on the R69 a
preinit hook (`76_cudy_h_wan`) reloads the Ethernet modules with the
WR3600H wiring (`wan_port=6`, serdes `cores=0x3`, as the 24.10 port's
initramfs did) and loads `cudy-h-wan.ko` (the 24.10 port's cascade PHY
driver) with the blackfin PHY firmware; `cudy-eth` takes the WAN port from
`enet6764` (R77 0, R69 6, R82 0). Every installer takes the bootfs of the
board it runs on and refuses any other board.

## What works

A build of this tree (see "Reproducing the tested build" for how it relates
to the bytes in a release) runs on our WR3600E V1.0 as a trial boot next to
v0.1.1: LAN on LAN1-3, PPPoE on the WAN jack, DHCP with the static leases
from 24.10, both radios with clients, the new Ethernet driver; WAN downloads
at 200-208 Mbit/s (the line's cap) with 1-16 % CPU, ping wired PC -> router
0.2 ms. The soak is still running. 5 GHz Wi-Fi, wired PC to one client,
Mbit/s, two runs each, before -> after the wl worker CPUs left out of receive
steering and the guard-only packet check: download 4 streams 322/239 ->
333/431, 8 streams 305/329 -> 426/395, upload 4 streams 215/223 -> 256/200.

Not tried on hardware yet: an install from stock with this series, keeping a
trial (`cudy-trial-keep --yes`), sysupgrade from 25.12 to the next 25.12
build, LuCI's Wi-Fi page saving settings.

Known rough edges:

- The WAN link is a VLAN on the internal trunk, so its carrier is always up:
  netifd never sees the cable unplugged.
- For a few seconds at boot, before preinit, the switch forwards between all
  four ports.
- Wi-Fi is the 25.12 port's stack: one SSID per radio, no DFS channels, and
  the settings are applied when `cudy-wifi-boot` brings the radios up at
  boot.
- The fitted kernel patch set is for this target only (see "Linux
  6.12.123"); it is not a general OpenWrt refresh.

## Warnings

**From stock this series is untested.** The first boot on a unit that never
ran one of our images creates the settings volume `cudy66_data` (4 MiB) next
to stock's own `rootfs_data`, which our scripts do not touch. If UBI has no
room for it, the settings stay in RAM (`cudy66: no usable cudy66_data volume`
in `dmesg`). Write your stock settings down first anyway; the 24.10 port's
first boot did wipe them.

**Slots and the way back.** The flash has two firmware slots, each a
bootfs + rootfs pair of UBI volumes: slot 1 is `bootfs1`/`rootfs1`
(`ubi0_3`/`ubi0_4`), slot 2 is `bootfs2`/`rootfs2` (`ubi0_5`/`ubi0_6`). The
metadata volumes say which one is committed; the loader boots that one,
except once after a trial install. The installers write only the slot that
is not running and never touch the loader, U-Boot, `bdinfo` (MACs and
calibration) or the running slot.

- During a trial any reset or power cycle returns to the committed slot.
- If a trial boot is up but unreachable, it resets itself after 900 s
  (see "Trial boots").
- After a permanent install the other slot stays as the fallback:
  `bun tools/cudy-install.ts --to-stock` switches to it.
- If a kept install does not come up at all, the watchdog does not help: it
  reboots into the committed slot. You then need the UART (U-Boot abort
  string `csp`, `sdk metadata <other slot>`, `reset`) or Cudy's
  reset-button TFTP recovery.

That last case is why every first install is a trial.

## Installing

The walk-through is in [INSTALL.md](INSTALL.md). Short version:

- from stock, with the router at 192.168.10.1:

      bun tools/cudy-install.ts --router 192.168.10.1 --password 'stock admin pw' \
          --no-commit cudy-wr3600-sysupgrade-X.Y.Z.tar

- from v0.1.1 (OpenWrt 24.10), with the two files, on the router:

      COMMIT=no sh /usr/bin/update-from-release.sh /tmp/cudy-wr3600-bootfs-r82.itb /tmp/cudy-wr3600-rootfs.sq

- from an OpenWrt 25.12 image of ours: LuCI's "Flash new firmware" or
  `sysupgrade` with the tar.

Every one of them is a trial: the new slot boots once. Keep it with
`cudy-trial-keep --yes` on the router, or reboot to go back.

## Settings: the 24.10 overlay and `owrt25`

Both series keep their settings on the same UBI volume, `cudy66_data`. The
24.10 images use its `upper/` and `work/`; the 25.12 image mounts
`cudy66_data:/owrt25/upper` (and `owrt25/work`) as its overlay instead
(`/lib/preinit/80_mount_root`) and never writes the 24.10 directories. Both
images can sit in the two slots and each keeps its own settings; they share
the volume's free space. On 25.12 the 24.10 layer is visible, read only by
convention, at `/overlay/upper`.

The first boot of 25.12 (no `owrt25/` yet) takes over from the 24.10 layer:

- copied: `/etc/shadow` (root password) and `/etc/dropbear/authorized_keys`;
- translated by `/usr/libexec/cudy-2410-migrate` (from
  `/etc/uci-defaults/99-cudy-ram`): the WAN (every option of the 24.10
  `wan`, PPPoE login included, on `eth0`), the LAN address (24.10
  `wifi66.settings.lan` or `cudy_wifi.settings.lan`; LAN is always `br-lan`
  on `eth1`), the DHCP pool and every static lease, the firewall zones, and
  per band the first access point of `/etc/config/wireless` (SSID, key or
  SAE password, hidden, isolate, country, channel and width as far as the
  regulatory table allows) into `cudy_wifi_boot`;
- without a 24.10 layer: LAN 192.168.10.1, Wi-Fi `CudyWR3600` / `12345678`.

What was migrated is in `/overlay/owrt25/migrate.log` (no secrets in it).
Nothing else moves: packages, sing-box configuration, cron jobs and
anything outside network, dhcp, firewall and wireless start fresh. To run the
migration again, boot 24.10 and `rm -rf /overlay/owrt25` (that deletes the
25.12 settings and boot logs).

Every 25.12 boot also leaves `ip -br addr`, `ifstatus`, the Wi-Fi bring-up
log, `dmesg` and `logread` at +60, +120 and +300 s in
`/overlay/owrt25/boot.log` (the previous boot in `boot.log.1`), readable from
24.10 after a failed trial.

## Trial boots

A trial install leaves the old slot committed and arms a one-time boot of
the new one (`ACTIVATE` in the boot-state word, through
`cudy-bootstate.ko`). On that boot `/lib/preinit/77_cudy_trial` sees that the
running slot is not the committed one, logs `cudy-trial: one-time boot of
slot N` and writes `/tmp/cudy-trial`. Then:

- `cudy-platform` (S09) sets the kernel's watchdog kick deadline to 900 s
  after boot, and `cudy-wifi-boot` keeps it at no less than 600 s past the
  end of its Wi-Fi bring-up. An image that is up but unreachable therefore
  resets into the committed slot on its own.
- `cudy-trial-keep --yes` commits the running slot (both metadata copies)
  and clears the deadline.
- `touch /etc/cudy-keep` lets a trial run without the deadline and without
  committing it (a long soak: any reset still returns to the committed slot).
  The file lives in the 25.12 overlay and applies to every later trial too
  until it is removed.

A boot that is not a trial clears the deadline at S09.

## Linux 6.12.123

OpenWrt 25.12.6 ships 6.12.112. The build pins 6.12.123 (sha256
`392e4f76...37d5`) in `target/linux/generic/kernel-6.12` and fits OpenWrt's
generic patch set to it, for this target only:

| patches | what | why |
|---|---|---|
| 435 of OpenWrt's generic and the target's | applied as they are (15 with fuzz) | |
| `452-partitions-efi-apply-Linux-code-style` | refitted (`openwrt/kernel/generic/`) | 6.12.123 added a `starting_lba > ending_lba` check to `is_pte_valid`; kept as context |
| `710-bridge-add-knob-for-filtering-rx-tx-BPDU-pack` | refitted | 6.12.123 made the `BR_*` port flags an enum and added `BR_NEIGH_FORWARD_GRAT`; `BR_BPDU_FILTER` goes after it, the uapi number is unchanged |
| 14 backports (pppoe rwlock, PM wakeirq, mt76 wed, r8169, realtek PHY, qmi_wwan) | dropped | already in 6.12.123 (they reverse-apply) |
| `791-tg3-Fix-DMA-allocations-on-57766-devices` | dropped | fixed differently in 6.12.123; `TIGON3` is off |
| 16 b53 DSA ARL patches | dropped | conflict with 6.12.123; `NET_DSA` is off |
| 8 realtek PHY patches | dropped | conflict; `REALTEK_PHY` is off |
| `736-03`, `736-04` mtk_eth_soc, `750` pcs-mtk-lynxi | dropped | conflict; not built for this target |
| `200-bcm6764-pci_dev-keep-the-6.12.112-offsets` | added (`openwrt/kernel/bcm6764/`) | 6.12.123 put `fw_sec_busnr` in front of `vendor` in `struct pci_dev`; the patched Wi-Fi blobs read `vendor`..`class` at fixed offsets, so the field moves into the hole after `hdr_type` (measured with pahole: the rest of the struct is unchanged) |

The full list with one reason per patch is `openwrt/kernel/drop-6.12.123`. A
dropped patch is never one that the kernel of this image compiles. The
kernel asks 12 new questions on 6.12.123; `openwrt/kernel/config-6.12.123`
answers them with the kernel defaults.

From the 25.12 port, as published: the board support (`100`), the
outer-shareable page tables (`105`), the legacy `netdev_queue` layout and
cfg80211 regulatory export the Wi-Fi blob needs (`110`, `111`), the hsspi
probe without an interrupt (`115`), the thermal driver (`117`) and a host
build fix (`120`), plus the machine file with the kick-deadline watchdog.

## The device tree

`dts/fdt_96764SV1-612-R82.dts` is `dts/fdt_96764SV1-66-R82.dts`, the R82
tree of the 24.10 images, with five changes: board compatible
`cudy,wr3600e-v1` first, boot arguments for a kernel that takes its root
from U-Boot (`console=ttyAMA0,115200 earlycon coherent_pool=4M rootwait
panic=5`), the hsspi node also compatible `brcm,bcm6764-hsspi` (without it
the 6.12 driver wants an interrupt this tree does not have and there is no
flash), fixed partitions `loader`/`bdinfo`/`image` on the SPI NAND (the stock
`mtdparts`), and the thermal node also compatible `brcm,bcm6764-thermal`.
The model stays `Broadcom BCM96764/R82`, which every installer reads. How
the 6.6 tree was derived from the stock R82 tree is in `tools/mk-r82-dtb.ts`.

`dts/fdt_96764SV1-612-R77.dts` and `-R69.dts` are the 24.10 port's own
`fdt_96764SV1-66.dtb` and `fdt_96764SV1-66-R69.dtb` with the same five
changes (compatible `cudy,wr3600-v1` and `cudy,wr3600h-v1`); the R69 one
also gets the model `Broadcom BCM96764/R69`. They are not the 25.12 port's
R77 tree: that tree is written for the 25.12 port's own Ethernet drivers,
and this image runs the 24.10 port's (no `mtd-mac-address`, no external
switch node, another systemport node name), as the 24.10 images do on the
same boards.

## What the image is

- the 25.12 port's bcm6764 target and packages, staged by its own
  `tools/stage_openwrt_target.sh` (installed profile, Wi-Fi driver), then
  `openwrt/stage.sh` turns it into the WR3600E;
- wired: the 24.10 port's `enet6764`, `serdes6764`, `extsw6764` and
  `leds-bca-cled` (with the R82 arguments `split=1 tag_fmt=1`) in the 25.12
  port's `kmod-cudy-ethernet`; `cudy-eth.ko` takes the Ethernet DMA over at
  preinit (`77_cudy_eth`), `cudy-e-wan.ko` puts the WAN on switch port 3 as
  `eth0` = `eth1` VLAN 2 (`78_cudy_e_wan`);
- Wi-Fi: the 25.12 port's shim, radio bus, native cfg80211, `cudy-wifi-boot`
  and LuCI page, with the Broadcom blobs prepared at build time (below). The
  R82 has none of the R77 installer's volumes (`owrt_data`,
  `cudy_device`), so its identity is what the 24.10 image used: base MAC from
  `eth1`, radios +2 and +3, and the factory NVRAM the 24.10 shim embeds,
  installed as `/usr/share/cudy-wifi/r82-board.nvm` (storage mode
  `r82-cudy66-data`). The WR3600 and WR3600H get the same, except a WR3600
  with a valid `cudy_device` volume from the 25.12 port's installer, whose
  MACs and calibration are used then;
- `cudy-bootstate.ko`, `77_cudy_trial`, `cudy-trial-keep`,
  `update-from-release.sh` and `/lib/upgrade/platform.sh` for trial boots
  and updates; `cudy-platform` for the trial deadline and the boot log;
- LuCI with HTTPS, firewall4, PPPoE, sing-box with tun/tproxy, ubi-utils,
  curl, `apk` as the package manager.

No cudywrd: it belongs to the 24.10 images, and the build refuses a
configuration that selects it.

## Building

On a Linux machine with bash, git, [podman](https://podman.io) and about
25 GB free:

    ./build.sh

It runs five steps, each of which you can run on its own:

1. `container`: a Debian 12 image (pinned by digest) with OpenWrt's build
   prerequisites and bun, from `container/Containerfile`.
2. `fetch`: OpenWrt at `v25.12.6` (`64900e7`), the 25.12 port at `42abc5a`,
   the 24.10 port at `5f6668f`, and, sha256-pinned in `build.sh`: Linux
   6.12.123, the 24.10 port's release FIT (`v2026-11-24-pre`) and source
   tarball, and its `v2026-09-17` release rootfs (the Wi-Fi reference).
3. `prepare`: `openwrt/stage.sh`: the kernel pin and patch fit, our patches
   to the 25.12 port (`openwrt/patches/`), the 25.12 port's staging, the
   WR3600E device tree, packages and files, the NVRAM file, the feeds
   (pinned by OpenWrt's `feeds.conf.default`) and `.config`.
4. `world`: `make download` and `make` (the toolchain too).
5. `images`: the bootfs and the rootfs into `work/out`.

Everything after `container` runs inside the container, as your user, with
the repository read-only at `/src` and `work/` at `/work`. `WORK=` moves the
work directory, `JOBS=` sets the parallelism, `PODMAN_STORAGE=` puts
podman's storage somewhere else, `HZ=` picks the kernel's timer frequency
(100, 250, 300 or 1000; 1000 is what was tested), and
`APK_SIGNING_KEY_FILE=` hands OpenWrt a fixed package signing key (a
prime256v1 private key in PEM; without it OpenWrt makes a new one in every
work tree and installs its public half as `/etc/apk/keys/public-key.pem`).
On a 12-thread desktop with 10 jobs, `make`
from an empty tree (host tools, toolchain, kernel, every package) took 32 min;
a 4-core GitHub runner should need about 2-3 h of its 6 h limit (an estimate,
not measured yet).

`work/out` then holds `cudy-wr3600-bootfs-r82.itb`, `cudy-wr3600-rootfs.sq`,
`install-on-router.sh`, `cudy-install.ts`, `packages.manifest` (OpenWrt's
package list), `cudy-release` and `SHA256SUMS`.

**The bootfs** is built like the 24.10 port's release bootfs, which the
loader is known to boot: the kernel `Image` OpenWrt built, compressed with
LZMA SDK 4.65 `-d23` (OpenWrt's host `lzma`), and our device tree, put into
the release FIT in place of its kernel and tree (`tools/fit.ts its`);
`tools/fit.ts verify` checks that nothing else in the FIT changed. OpenWrt's
own `*-kernel.itb` is not used. The loader boots at most 27 LEB (3428352
bytes); the bootfs is about 3.28 MB, 26 LEB.

**The rootfs** is OpenWrt's squashfs as it is.

**Reproducibility**: the kernel's version string, which normally carries the
build user and host, is pinned to `cudy@wr3600e-build`
(`CONFIG_KERNEL_BUILD_USER`, `CONFIG_KERNEL_BUILD_DOMAIN`; the container's
hostname is fixed as well), and the bootfs only depends on the kernel and the
device tree. The rootfs is not yet byte-reproducible between two checkouts:
OpenWrt signs its packages with a key it generates per build tree
(`/etc/apk/keys/public-key.pem` and the apk database change with it), and
packages outside OpenWrt's git tree (ours, the feeds) take their timestamp
from the mtime of `scripts/get_source_date_epoch.sh`, which `stage.sh` now
pins to the OpenWrt commit time. Measured with the same `APK_SIGNING_KEY_FILE`
on two fresh checkouts of one commit: identical bootfs, identical files in
the rootfs, and a different apk database (`/lib/apk/db/installed`,
`scripts.tar.gz`), because the LuCI feed's packages record their build time as
file times. Without the key the public key differs too. The workflow reads
such a key from the `APK_SIGNING_KEY` secret when it is set.

### Kernel config questions

Open, not changed yet: the 25.12 port's kernel runs at `HZ=1000` with
`HIGH_RES_TIMERS=y` and `STACKPROTECTOR` (regular) on, where the 24.10 release
kernel ran at 100 Hz without high-resolution timers. sing-box's tproxy path is
CPU-bound on this SoC and costs about 18 % more CPU per Mbit/s on 6.12 than
on 6.6; which of the three (or something else) accounts for that is not
measured. `HZ=` makes the first one a build-time choice.

### Broadcom binaries

The repository contains none. The Wi-Fi driver is Broadcom's proprietary 4.19
blob (`wl.ko`, `hnd.ko`, `wlshared.ko`) from Cudy's stock firmware. `build.sh
fetch` downloads the 24.10 port's `v2026-09-17` release rootfs, `stage.sh`
takes the three modules out of it and checks their sha256 against the 25.12
port's pins, and the 25.12 port's `prepare_vendor_wifi.py` adapts them to this
kernel during the build (guarded ABI instructions, import redirects) and
`check_vendor_wifi.py` checks every import. The images in a release therefore
carry the adapted blobs.

## Reproducing the tested build

The image that runs on our router was built by hand from the same inputs
before this repository built it. The bootfs
`ae913c1b71c2dc90b969964caf4aac5ad29eb9fc37c5d24babaf57d328e28a3e` and
rootfs `e73332a71b012285ab03cc003ad452c6cc6aa2ade9cc68fcf30599fb4c8789f4`
differ from a build of this tree only where this tree changed on purpose:

- the kernel: the version string (the hand build's user at a container id, is
  now `cudy@wr3600e-build`, both 18 bytes, two copies) and the two GNU
  build-id notes that hash it; the other 12,090,486 bytes of the
  decompressed `Image` are identical, and the device tree is the same;
- the rootfs, built from the first commit of this series: the same files and
  modes; different contents only in `/etc/cudy-release`, `/etc/banner`,
  `/etc/openwrt_release`, `/etc/openwrt_version`, `/usr/lib/os-release`
  (version), `/etc/apk/keys/public-key.pem` and the apk database (per-tree
  signing key and package timestamps), and `/usr/bin/sing-box` (79 bytes: its
  Go and GNU build ids; the hand build ran in `/w`, this one in `/work`);
- later commits add the trial and update tools, tie the trial deadline to
  `/tmp/cudy-trial` and `/etc/cudy-keep` instead of `/etc/cudy-k612-keep`,
  and use `ubimkvol` with ubi-utils syntax in `80_mount_root`.

## Releases

`.github/workflows/build.yml` runs the checks (scrub check, `bun test
tools/`, the device trees, shellcheck) on every pull request. On a `v*` tag,
or when started by hand, it also runs `./build.sh` on a stock
`ubuntu-latest` runner (podman is preinstalled; the job frees about 20 GB of
preinstalled toolchains first), packs the result with `scripts/release.sh`
and signs it. Tags get a GitHub release; manual runs only leave a workflow
artifact. The source downloads (`work/dl`, about 1 GB, OpenWrt's included) are
cached between runs; the build itself starts clean every time.

To cut a release: add a `## vX.Y.Z` section to `CHANGELOG.md`, commit, tag
`vX.Y.Z` and push the tag. A tag without a changelog section, or without
the signing key, fails instead of publishing something half-done. Tags with
a `-` in them (`v0.2.0-rc1`) become prereleases.

A release has these files:

    cudy-wr3600-bootfs-r77.itb   kernel + R77 device tree (WR3600)
    cudy-wr3600-bootfs-r69.itb   kernel + R69 device tree (WR3600H)
    cudy-wr3600-bootfs-r82.itb   kernel + R82 device tree (WR3600E)
    cudy-wr3600-rootfs.sq        the OpenWrt 25.12 rootfs
    install-on-router.sh         the on-router installer (from stock)
    cudy-wr3600-sysupgrade-X.Y.Z.tar
                                 bootfs-r77/r69/r82.itb, rootfs.sq and
                                 SHA256SUMS, for
                                 sysupgrade, LuCI and the installers
    manifest.json                what an updater reads first
    manifest.json.sig            usign signature of manifest.json
    SHA256SUMS                   for people

The installers take the bootfs of the board they run on out of the tar and
refuse a tar without one. They also still read our 24.10 tars (`bootfs-r77/r69/r82.itb`, and
the single-board `bootfs-release.itb` of v0.1.1), so going back works the
same way.

`manifest.json` (format 3: three boards, the pinned sources in `base`):

    {
      "format": 3,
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
      "base": {
        "openwrt": { "version": "25.12.6", "repo": "https://github.com/openwrt/openwrt.git", "commit": "64900e75..." },
        "linux": "6.12.123",
        "port25": { "repo": "https://github.com/gfreenan755/cudy-wr3600-openwrt25", "commit": "42abc5a8..." },
        "port": { "repo": "https://github.com/nomorecoolnicknames/cudy-wr3600-openwrt", "commit": "5f6668f8...",
                  "release": "v2026-11-24-pre", "wifi_release": "v2026-09-17" }
      },
      "source": { "repo": "https://github.com/ellerotta/cudy-wr3600e", "commit": "..." },
      "bootfs_max": 3428352,
      "files": [
        { "name": "cudy-wr3600-bootfs-r77.itb", "role": "bootfs", "board": "R77", "size": ..., "sha256": "..." },
        { "name": "cudy-wr3600-bootfs-r69.itb", "role": "bootfs", "board": "R69", "size": ..., "sha256": "..." },
        { "name": "cudy-wr3600-bootfs-r82.itb", "role": "bootfs", "board": "R82", "size": ..., "sha256": "..." },
        { "name": "cudy-wr3600-rootfs.sq", "role": "rootfs", "size": ..., "sha256": "..." },
        { "name": "install-on-router.sh", "role": "installer", "size": ..., "sha256": "..." },
        { "name": "cudy-wr3600-sysupgrade-0.2.0.tar", "role": "sysupgrade", "size": ..., "sha256": "..." }
      ],
      "changelog": "..."
    }

`version` is also what the image reports in `/etc/cudy-release`
(`version=0.2.0`, next to `openwrt=25.12.6` and `kernel=6.12.123`); the
release script refuses to pack an image built with a different `VER`.
`built` is the commit time, so rebuilding a tag gives the same manifest.
Format 2 (the 24.10 releases) had a bootfs per board for three boards and
`min_cudywrd`; format 3 drops `min_cudywrd`, as the 25.12 image has no
cudywrd.

The signature is OpenWrt's usign format:

    usign -V -m manifest.json -p ota.pub -x manifest.json.sig

The public key is `keys/ota.pub`, fingerprint `8b32087e101bbdc0`. An
updater should take the key from its own install, verify the manifest before
anything else, and then check each download against the manifest's size and
sha256. The secret key is not in this repository; the workflow reads it from
the `OTA_SIGNING_KEY` secret, and `scripts/release.sh` checks that the
signature verifies with `keys/ota.pub` before anything is uploaded.

## Speed

The 24.10 port's Ethernet driver polls its receive ring from a timer and
copies every frame; ping to the router took 3-4 ms and WAN TCP collapsed to a
few tens of Mbit/s. `cudy-eth.ko` replaces that part of `enet6764` (PMC,
switch and MDIO stay): NAPI on the receive interrupt, zero-copy receive, a
128-entry transmit ring. On 24.10 it took ping from 3.7 to 0.18 ms and WAN
downloads from 30-59 to 121-207 Mbit/s. On 25.12 (1000 Hz, high-resolution
timers) the trial measured 200-208 Mbit/s, the line's cap, at 1-16 % CPU,
and 0.2 ms ping. `77_cudy_eth` reads its off switch from the 24.10 layer of
`cudy66_data` (`cudy_wifi.settings.cudy_eth=0`, or `wifi66.settings.sysport66=0`
on v0.1.x), so it is set from 24.10; the 25.12 image has no setting of its
own for it yet.

## Python

There is none in this repository. The tools are bash, POSIX/ash shell on the
router, and TypeScript for bun:

- `tools/cudy-install.ts` installs from stock (and replaces the 24.10 port's
  `cudy-install.py`); `bun test tools/` runs its tests against a fake router.
- `tools/fit.ts` builds and checks the bootfs FIT.
- `tools/mk-manifest.ts` writes `manifest.json` for a release.
- `tools/mk-r82-dtb.ts` derived the R82 device tree from the stock one.

The 25.12 port's build uses Python of its own (its staging scripts and the
Wi-Fi blob preparation); the build runs it in the container as published,
except for one change made with `sed`: its vermagic checks also accept
6.12.123.

## Layout

    build.sh            container, fetch, prepare, world, images
    container/          the build container
    openwrt/stage.sh    turns the 25.12 port's target into the WR3600E image
    openwrt/kernel/     Linux 6.12.123: dropped patches, refitted patches, pci_dev patch, config answers
    openwrt/patches/    our patches to the 25.12 port (device, 6.12.123 gates, R82 Wi-Fi)
    openwrt/package/    cudy-eth, cudy-e-wan, cudy-bootstate
    openwrt/files/      files for the image: preinit hooks, trial and update tools, migration, cudy-platform
    openwrt/port66-6.12.patch
                        the 24.10 port's wired driver headers for 6.12
    dts/                the R82 device trees (6.12, and the 6.6 tree it comes from)
    tools/              cudy-install.ts, install-on-router.sh, fit.ts, mk-manifest.ts, mk-r82-dtb.ts (+ tests)
    scripts/            release.sh (pack and sign), scrub-check.sh (run before every push)
    keys/               ota.pub, the release signing key
    .github/            the build and release workflow

## Credits and license

The 6.12 bring-up, the OpenWrt 25.12 target, the Wi-Fi shim that runs a 4.19
Broadcom blob on 6.12 and the Wi-Fi tooling are gfreenan755's work in
[cudy-wr3600-openwrt25](https://github.com/gfreenan755/cudy-wr3600-openwrt25),
which builds on nomorecoolnicknames'
[cudy-wr3600-openwrt](https://github.com/nomorecoolnicknames/cudy-wr3600-openwrt):
the 6.6 bring-up, the Ethernet drivers, the original shim and the release
images. We added one board. Go star both.

GPL-2.0-only, like both ports. See [LICENSE](LICENSE). The Broadcom Wi-Fi
binaries the images use are proprietary, are not part of this repository
and are not covered by that license.
