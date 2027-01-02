# OpenWrt on the Cudy WR3600E

This is the `open-wifi` branch. It has an open Wi-Fi driver next to Broadcom's,
for you to try: [docs/open-wifi.md](docs/open-wifi.md). Everything else is as in
the releases.

OpenWrt 25.12.7 with Linux 6.12 for the Cudy WR3600E, in place of the factory
firmware. The factory firmware stays in the router's second slot, so you can
try this one and go back.

## Why

OpenWrt does not support the chip in this router, the Broadcom BCM6764. Two
people have ported it to a sister model, the WR3600:
[gfreenan755](https://github.com/gfreenan755/cudy-wr3600-openwrt25) brought up
Linux 6.12 and the Wi-Fi,
[nomorecoolnicknames](https://github.com/nomorecoolnicknames/cudy-wr3600-openwrt)
wrote the Ethernet drivers.

The WR3600E has the same chip, but its jacks are wired differently. With an
image for the WR3600 its WAN jack is dead. I have a WR3600E, so I added it, and
then what I missed at home: updates that can be undone, a faster Ethernet
driver, and a build from source.

## What you get

**Works:** internet over PPPoE, LAN with DHCP, Wi-Fi 6 on both bands, LuCI, SSH,
the firewall, packages with `apk`. sing-box is in the image. Updates come from
the web page and start as a trial.

**Does not work:** provider VLANs and IPTV, Wi-Fi 7, a guest network, and kernel
modules from OpenWrt's feed, so no WireGuard and no SQM. IPv6 on the LAN is off
until you switch it on.

The longest run I logged is eight hours under load, 273 GB, without a restart.
The whole list, with speeds, is in [docs/status.md](docs/status.md).

## Before you install

- **Change two passwords first.** A fresh install has the Wi-Fi `CudyWR3600`
  with the password `12345678`, and `root` has no password. Anyone in range can
  take over the router until you change both.
- **If your provider needs a VLAN tag, stay on the factory firmware.**
- **I can only test on one router, my WR3600E.** The image for the WR3600 has
  started on one router of that model, the one for the WR3600H on none. My own
  came from v0.1.1, so I have not installed this series from the factory
  firmware yet.
- **Every install is a trial.** Any restart brings the old firmware back until
  you press "Keep". If a firmware you kept does not start any more, you need a
  serial cable.

Then go on with [INSTALL.md](INSTALL.md).

## Documentation

| I want to | read |
|---|---|
| install it, update it, go back | [INSTALL.md](INSTALL.md) |
| know what works, what does not, and how fast it is | [docs/status.md](docs/status.md) |
| use it: trials, settings, reset, Wi-Fi, IPv6 | [docs/using.md](docs/using.md) |
| try the open Wi-Fi driver | [docs/open-wifi.md](docs/open-wifi.md) |
| know what it is made of, and why | [docs/how-it-works.md](docs/how-it-works.md) |
| build it, change it, check a release | [docs/building.md](docs/building.md) |
| see what changed | [CHANGELOG.md](CHANGELOG.md) |

They describe 25.12.7-1 and later. v0.1.0 and v0.1.1 are an older series on
OpenWrt 24.10 with [a README of their own](https://github.com/ellerotta/cudy-wr3600e/tree/v0.1.1#readme).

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
