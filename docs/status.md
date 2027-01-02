# What works, what does not, and how fast it is

Unless it says otherwise, all of this is from one router, my WR3600E V1.0.

## Boards

| board | model in the device tree | state |
|---|---|---|
| WR3600E | `Broadcom BCM96764/R82` | runs on one router, mine |
| WR3600 | `Broadcom BCM96764/R77` | has started on one router, see below |
| WR3600H | `Broadcom BCM96764/R69` | image built, has never run |

The installers take the image of the board they run on and refuse any other
board. They do not warn you that the image for the WR3600 has hardly been tested
and the one for the WR3600H not at all. If you try that one, you are the first.

On 28 December 2026 someone started 25.12.7-1 on a WR3600 and sent me the boot
log. Both radios and the LAN came up. With iperf3 and 10 streams, between a
phone on 5 GHz and a wired laptop, it did:

| channel | to the phone | from the phone |
|---|---|---|
| 149, 80 MHz | 510 Mbit/s | 307 Mbit/s |
| 36, 160 MHz | 385 Mbit/s | 341 Mbit/s |

I know nothing yet about its WAN jack, or how it does over days.

## What works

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

The longest run I logged on this series is eight hours, on 25 December 2026. My
router was under load all the time, 273 GB in all, with sing-box running. It did
not restart, and none of 37,200 pings over Wi-Fi was lost.

## What does not work

- **Provider VLANs and IPTV do not work on the WR3600E.** If your provider
  wants a VLAN tag on the WAN, you get no internet. A set-top box that needs
  its own VLAN or its own LAN port gets no TV. LuCI lets you create such a
  VLAN, but the switch drops its packets. Stay on the factory firmware then.
- **IPv6 is off on the LAN** after the first boot, see
  [IPv6 on the LAN](using.md#ipv6-on-the-lan). I have not tested IPv6.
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

I have also not installed this series from the factory firmware. My router came
from v0.1.1. This version of the installer has only run against a fake router.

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

The Ethernet driver is my `cudy-eth`. On OpenWrt 24.10 the driver of
[the port it stands on](how-it-works.md) looked for packets only every 10 ms and
copied each one. There mine took ping from 3.7 to 0.18 ms and downloads from
30-59 to 121-207 Mbit/s.
