# Changelog

Each release gets a `## vX.Y.Z` section; the release workflow copies it into
the GitHub release and into `manifest.json`. A tag without a section here
fails the build on purpose.

## Unreleased

- One image for the whole family: the WR3600 (R77) and the WR3600H (R69)
  next to the WR3600E (R82). One rootfs, and a bootfs per board:
  `cudy-wr3600-bootfs-r77.itb` (the port's release bootfs), `-r69.itb` (the
  port's WR3600H device tree, its model now `BCM96764/R69`) and `-r82.itb`.
  The WR3600 and WR3600H images are untested.
- `cudy-wr3600-sysupgrade-X.Y.Z.tar` holds all three bootfs and the rootfs.
  `cudy-install.ts`, `install-on-router.sh`, `update-from-release.sh` and
  sysupgrade take the bootfs of the board they run on, and refuse an
  unknown board, a tar without a bootfs for it, and a bootfs whose device
  tree names another board (on every board now, not only the WR3600E). The
  board is the device tree model; an R77 tree with `port_sgmii1` enabled
  is the WR3600H. Two files (bootfs, rootfs) still work. v0.1.1 cannot read
  the new tar: update it once with the two files, see INSTALL.md.
- The new Ethernet driver is on by default on every board, with the port
  layout `enet6764` was loaded with (WAN on switch port 0 on the WR3600,
  6 on the WR3600H). Neither it nor the WR3600E WAN module is force-loaded
  any more when a plain insmod refuses it.
- The port's Wi-Fi helper, PCIe, reboot and WR3600H PHY modules are rebuilt
  from the port's sources, like the Wi-Fi shim already was.
- Readable names for our parts and the port's: `sysport66` is `cudy-eth`,
  `bootstate66` `cudy-bootstate`, `r82wan` `cudy-e-wan`, `bcm_shim`
  `cudy-wifi-shim`, `h30_*` `cudy-wifi-bpm/-ubus/-irqgate`, `vpcie66`
  `cudy-vpcie`, `reboot6764` `cudy-reboot`, `cascade6764` `cudy-h-wan`; the
  `wifi66` init script and uci config are `cudy-wifi` / `cudy_wifi`,
  `netspread` is `cudy-netspread`, `wl66ctl`/`wl66-chan`/`wl66-apsta` are
  `cudy-wifi-ctl/-chan/-apsta`. The full list, and what keeps its name and
  why, is under "Names" in the README. The first boot copies
  `/etc/config/wifi66` to `/etc/config/cudy_wifi` (`sysport66` becomes
  `cudy_eth`). The Ethernet off switch is now
  `uci set cudy_wifi.settings.cudy_eth=0; uci commit cudy_wifi; reboot`.
- `cudy-wifi` and `cudy-netspread` leave the board to cudywrd when cudywrd
  0.2.0 or newer is installed and enabled; releases now ask for cudywrd
  0.2.0 (`min_cudywrd`), and `manifest.json` is format 2, one bootfs per
  board.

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
