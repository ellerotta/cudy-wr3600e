# Changelog

From 25.12.7-1 on, a version is the OpenWrt release and my build number on it:
25.12.7-1 is my first build on OpenWrt 25.12.7, 25.12.7-2 would be the second.
0.1.0 and 0.1.1 came before. They were built on OpenWrt 24.10.

Each release gets a `## vVERSION` section. The release workflow copies it into
the GitHub release and into `manifest.json`. A tag without a section here fails
the build on purpose.

## Unreleased

- Wi-Fi to a wired computer is faster. The router has two switches, and the one
  with the LAN and WAN ports now tells the other to wait instead of dropping what
  it cannot take. One TCP stream from a MacBook on 5 GHz to a PC on a gigabit port
  had 195 Mbit/s before and 319 now, the averages of eight runs each.
- The driver of the wired ports always uses its transmit interrupt. In many boots
  it did not find it and looked every 10 ms instead.
- When a CPU hangs, the router restarts by itself after about a minute. Before,
  it could stay dead until someone pulled the plug.

## v25.12.7-1

The first release on OpenWrt 25.12, with Linux 6.12.123. The image is now built
from source. I run it on a WR3600E. Since this release the image for the
WR3600 has started on one router of that model, the one for the WR3600H on none.

Coming from v0.1.1, read "From v0.1.x" in INSTALL.md first. v0.1.1 cannot read
the new tar, and without `COMMIT=no` it installs without a trial.

Security

- OpenWrt 25.12.7 closes a hole in the web server: anyone who could reach the
  router's web page could run commands as root without a password
  (GHSA-788h-w5m4-j5xv). v0.1.0 and v0.1.1 have that hole.
- WAN and LAN are no longer joined for a few seconds while the router boots.
  The LAN ports get their link a few seconds later for that.

Updates

- Every installation and update is a trial. The new version starts once, and
  the router goes back at the next restart or 15 minutes after boot unless you
  keep it. To skip the trial you now have to ask for it, with `--commit` or
  `COMMIT=yes`. `--no-commit` is gone.
- LuCI shows a banner during a trial, with the time left and the buttons "Keep"
  and "Go back".
- The update script logs out of PPPoE before it restarts the router.
- A package of the image that you upgraded by hand gives way to the one in a
  newer image. Packages you added stay.

Settings and reset

- The first boot takes over the main settings of v0.1.x: internet, LAN address,
  DHCP and static leases, Wi-Fi, root password, SSH keys. The old ones stay for
  going back. docs/using.md lists what is not taken over.
- The reset button works, and so does "Perform reset" in LuCI. Both erase the
  settings of v0.1.x too.
- A full settings volume no longer looks like a factory reset. The router starts
  with your settings, and LuCI says that new ones cannot be saved.

Wi-Fi

- New Wi-Fi software with its own page in LuCI: Network, Wi-Fi.
- If one band does not start, the other still does, and the wired network stays
  up.
- After two restarts in a row caused by the Wi-Fi start, Wi-Fi stays off until
  you change its settings.
- The router checks both networks once a minute and brings back one that is
  gone.
- Both bands send at 20 dBm (100 mW) unless you set a lower power.

Other changes

- `apk` replaces `opkg`. LuCI also answers on HTTPS.
- The factory firmware's own settings are no longer erased at the first boot.

Know before you install

- A fresh install has the Wi-Fi `CudyWR3600` with the password `12345678` and no
  root password. Change both first.
- Provider VLANs and IPTV do not work on the WR3600E.
- IPv6 is off on the LAN after the first boot.
- Kernel modules cannot be installed from OpenWrt's package feed.

## v0.1.1

- sysport66, a new driver for the SoC's Ethernet DMA, replaces that part of
  the port's enet6764: receive interrupt instead of a 10 ms poll, zero-copy
  receive, a real transmit ring. On my router ping to it went from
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

First public build. Same base as the image that has been running on my
WR3600E since 2026-12-08: the port's v2026-11-24-pre release with the R82
device tree, WAN on switch port 3, and the trial boot fix.

New compared to that image:

- wifi66 takes the LAN address from `wifi66.settings.lan`, serves static
  leases and follows podkop's DNS settings; `/etc/init.d/dnsmasq` hands
  restarts to it.
- netspread spreads the network work over the four cores. On my router that
  took 5 GHz from 60-70 to 160-180 Mbit/s.
- The dead `podkop sota_*` crontab lines are gone.
