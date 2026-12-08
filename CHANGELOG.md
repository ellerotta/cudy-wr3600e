# Changelog

Each release gets a `## vX.Y.Z` section; the release workflow copies it into
the GitHub release and into `manifest.json`. A tag without a section here
fails the build on purpose.

## Unreleased

## v0.2.0

OpenWrt 25.12.6 on Linux 6.6.139, built from source instead of repacking
the port's release.

- Userspace from OpenWrt's 25.12.6 image builder: apk instead of opkg,
  current LuCI, ucode and hostapd. podkop 0.7.24, luci-theme-material3 and
  cudywrd are in the image.
- The kernel, Ethernet drivers and Wi-Fi shim are rebuilt from the port's
  release sources as 6.6.139, the newest 6.6.y whose struct layouts the
  stock Wi-Fi blob still matches.
- HZ=1000 (the blob was built for it; at 100 its compiled-in timeouts ran
  ten times too long), high-resolution timers, voluntary preemption, nft
  flow offload in the kernel.
- cudywrd replaces wifi66 and netspread; wifi66 stays as its fallback.
- OpenWrt's kmod packages are not installable (they are built for 6.12);
  `cudy-kmods` stands in for the ones the image needs.
- Each OpenWrt series gets its own settings directory on the shared
  volume; the first 25.12 boot copies the settings over from 24.10 and
  leaves the 24.10 ones alone.
- `update-from-release.sh COMMIT=no` boots a new slot once from a router
  that already runs the port.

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
