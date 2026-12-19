# Changelog

Each release gets a `## vX.Y.Z` section; the release workflow copies it into
the GitHub release and into `manifest.json`. A tag without a section here
fails the build on purpose.

## Unreleased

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
