# Changelog

Each release gets a `## vX.Y.Z` section; the release workflow copies it into
the GitHub release and into `manifest.json`. A tag without a section here
fails the build on purpose.

## Unreleased

OpenWrt 25.12.6 with Linux 6.12.123, for the WR3600E (R82) only. Built from
source in a podman container on top of the 25.12 port
(gfreenan755/cudy-wr3600-openwrt25) instead of repacking the 24.10 port's
release.

- Linux 6.12.123 (OpenWrt 25.12.6 ships 6.12.112): 42 of OpenWrt's 6.12
  patches dropped (already upstream, or conflicting and not built here),
  two refitted, and `struct pci_dev` kept at the 6.12.112 layout the Wi-Fi
  blobs read. The list is in README "Linux 6.12.123". 1000 Hz and
  high-resolution timers; the kernel takes its root from U-Boot.
- Our R82 device tree on 6.12 (five changes, README "The device tree"); the
  model stays `Broadcom BCM96764/R82`, so v0.1.1's updater accepts the
  bootfs.
- Wired: the 24.10 port's Ethernet drivers with the R82 arguments,
  `cudy-eth` (our Ethernet DMA driver, with the opt-in `tx_csb` and
  `irq_cpu` parameters) and `cudy-e-wan` (WAN on switch port 3) as OpenWrt
  kernel packages, loaded by the same preinit hooks.
- Wi-Fi: the 25.12 port's stack (shim, `cudy-wifi-boot`, LuCI page) with the
  R82's identity of the 24.10 image: base MAC from `eth1`, radios +2/+3, the
  factory NVRAM the 24.10 shim embedded. The Broadcom blobs come from the
  24.10 port's v2026-09-17 release and are adapted at build time. No
  cudywrd, no `cudy-wifi`, `cudy-netspread` or dnsmasq shim: those belong to
  the 24.10 images.
- `apk` instead of `opkg`, LuCI over HTTPS, firewall4, PPPoE, sing-box with
  tun/tproxy, ubi-utils (`ubiupdatevol`, `ubirsvol` replace the port's
  `ubiwrite`, `ubimkvol`).
- Settings live in `cudy66_data:/owrt25/` next to the 24.10 settings, which
  stay untouched. The first boot copies the root password and SSH keys and
  migrates WAN, LAN address, DHCP and static leases, firewall zones and the
  first access point per band from the 24.10 layer
  (`/overlay/owrt25/migrate.log`). Every boot leaves a boot log in
  `/overlay/owrt25/boot.log`, readable from 24.10.
- Trial boots: a trial resets itself into the committed slot 900 s after
  boot unless it is kept with `cudy-trial-keep --yes`, which now also
  clears that deadline. `touch /etc/cudy-keep` runs a trial without the
  deadline (and without committing it). Non-trial boots have no deadline.
  The hand-built trial image used `/etc/cudy-k612-keep` for this; it is
  ignored now and can be deleted.
- Installers: `cudy-install.ts`, `install-on-router.sh`,
  `update-from-release.sh` and sysupgrade accept only the R82 (model
  `Broadcom BCM96764/R82`); the release tar holds `bootfs-r82.itb`,
  `rootfs.sq` and `SHA256SUMS`. They still read our 24.10 tars, to go back.
  There is no WR3600 (R77) or WR3600H (R69) image of this series; the
  multi-board 24.10 work stays unreleased.
- `manifest.json` is format 3: one board, the pinned OpenWrt, Linux and port
  sources in `base`, no `min_cudywrd`.
- Reproducible build: the kernel version string is pinned to
  `cudy@wr3600e-build`.

Update from v0.1.1: it cannot read the new tar, so give its
`update-from-release.sh` the two files, as a trial:
`COMMIT=no sh /usr/bin/update-from-release.sh /tmp/cudy-wr3600-bootfs-r82.itb /tmp/cudy-wr3600-rootfs.sq`,
then `cudy-trial-keep --yes` on 25.12 to keep it (INSTALL.md).

## v0.1.1

- sysport66, a new driver for the SoC's Ethernet DMA, replaces that part of
  the port's enet6764: receive interrupt instead of a 10 ms poll, zero-copy
  receive, a real transmit ring. On our unit ping to the router went from
  3.7 to 0.18 ms, WAN downloads from 30-59 to 121-207 Mbit/s (4 streams)
  and from ~22 to 150 Mbit/s (1 stream), wired LAN to 614/901 Mbit/s.
  `uci set wifi66.settings.sysport66=0; uci commit wifi66; reboot` goes back
  to the old driver.
- netspread finds the interrupts by name and keeps the Ethernet interrupt
  and the radios on separate cores, with either driver.
- podkop and luci-app-podkop are no longer in the image. sing-box stays.
- bcm_shim.ko is now rebuilt from the port's v2026-11-24 sources, with a fix
  for the oops in the Wi-Fi blob's shutdown hook at every reboot (the
  "Segmentation fault" from `reboot`).
- `update-from-release.sh` really needs `FORCE=1` before it overwrites stock
  in the other slot; its check never fired before.
- Trial boots from the port: `COMMIT=no update-from-release.sh` installs
  the next build into the other slot and boots it once, like `--no-commit`
  from stock. `bootstate66.ko` provides the `/proc/bootstate/reset_reason`
  it needs.
- One-file image: every release also has `cudy-wr3600e-sysupgrade-X.Y.Z.tar`,
  the bootfs and rootfs in the port's sysupgrade format. `cudy-install.ts`,
  `install-on-router.sh` and `update-from-release.sh` take it instead of the
  two images and check the checksums inside it.
- The image's own `sysupgrade` (LuCI's "Flash new firmware") takes that tar:
  its check refuses a WR3600 (R77) image, and stock in the other slot or a
  pending trial unless forced (`sysupgrade -F`, "Force upgrade"). The flash
  is a trial boot of the other slot; `cudy-trial-keep --yes` keeps it.

## v0.1.0

First public build. Same base as the image that has been running on our
WR3600E since 2026-12-08: the port's v2026-11-24-pre release with the R82
device tree, WAN on switch port 3, and the trial boot fix.

New compared to that image:

- wifi66 takes the LAN address from `wifi66.settings.lan`, serves static
  leases and follows podkop's DNS settings; `/etc/init.d/dnsmasq` hands
  restarts to it.
- netspread spreads the network work over the four cores. On our unit that
  took 5 GHz from 60-70 to 160-180 Mbit/s.
- The dead `podkop sota_*` crontab lines are gone.
