# How it works, and why

What the firmware is made of, what each part is for, and why it is done this
way.

It stands on two community ports of the Cudy WR3600. On these pages "the 25.12
port" is
[gfreenan755/cudy-wr3600-openwrt25](https://github.com/gfreenan755/cudy-wr3600-openwrt25),
and "the 24.10 port" is
[nomorecoolnicknames/cudy-wr3600-openwrt](https://github.com/nomorecoolnicknames/cudy-wr3600-openwrt).
I added the WR3600E: its device tree, the WAN on the external switch, an
Ethernet DMA driver, trial boots, the installers and the build.

## In short

| part | what it does | why it is there |
|---|---|---|
| the board support, from the 25.12 port | starts Linux 6.12 on the chip | OpenWrt does not support the BCM6764 |
| `enet6764`, `serdes6764`, `extsw6764`, from the 24.10 port | start the Ethernet hardware and the switch behind it | the same |
| `cudy-eth` | moves the packets between memory and Ethernet | the driver before it looked for packets only every 10 ms and copied each one |
| `cudy-e-wan` | keeps the WAN jack apart from the LAN jacks | on the WR3600E all four jacks are on one switch |
| Broadcom's `wl.ko`, and the shim from the 25.12 port | Wi-Fi | it is what the releases have |
| my `b67`, and mac80211 of the same kernel | Wi-Fi, [if you switch to it](open-wifi.md) | it is open, and does more |
| `cudy-wifi-boot` | starts Wi-Fi last and looks after it | a Wi-Fi start that hangs must not cost you the router |
| `cudy-bootstate`, `cudy-trial-keep`, the banner in LuCI | trials | an update that goes wrong undoes itself |
| `update-from-release.sh`, `/lib/upgrade/platform.sh` | updates, over SSH and in LuCI | the new version goes into the slot that is not running |
| the volume `cudy66_data` | your settings | the factory firmware's own settings stay untouched |
| `cudy-button` | the reset button | this kernel has no driver for the chip's pins |

## One image, three boards

The WR3600, WR3600H and WR3600E have the same chip and different jacks. One root
filesystem serves all three. Each board has its own bootfs: the same kernel with
its own device tree. Everything is in one tar, and the installers pick the part
for the board they run on.

## Two slots, and the trial

The flash has two firmware slots, each with a bootfs and a root filesystem. The
boot loader keeps a note in flash which of the two is committed, and starts that
one.

A trial uses something the boot loader already has. A register of the chip keeps
its value over a restart. If it asks for it, the loader starts the other slot,
once, and clears the request. The next restart of any kind is back in the
committed slot. So the way back does not depend on the new firmware. If that
does not start at all, pulling the plug is enough.

"Keep" writes the note in flash. If you do not press it, the hardware watchdog
restarts the router 15 minutes after the boot, for the case that you cannot
reach it.

What you see of it is in [Using it](using.md#trials).

## Settings

The factory firmware keeps its settings in a flash volume named `rootfs_data`.
OpenWrt looks for a volume of just that name and would take it. So this image has
one of its own, `cudy66_data`, and the factory firmware finds its settings again
when you go back to it. Inside that volume 25.12 has its own directory next to
the settings of v0.1.x, for the same reason.

If that volume cannot be written, the router starts with your saved settings and
keeps changes in memory only. If it cannot be read at all, the router starts with
default settings. Either way it starts.

## The wired network

On the WR3600 the WAN jack is on the chip itself. On the WR3600E that part of
the chip is not connected, and all four jacks are on an external switch.
`cudy-e-wan` puts the WAN jack into VLAN 2 of that switch, which is `eth0` in
OpenWrt. LAN1-3 are `eth1`. The WR3600H has `cudy-h-wan` for its 2.5G WAN port.

The price is that the switch knows only these two VLANs, so a provider VLAN does
not get through.

These drivers also have a repository of their own, for other boards with this
chip: [bcm6764-ethernet](https://github.com/ellerotta/bcm6764-ethernet).

To go back to the old Ethernet driver, set `cudy_wifi.settings.cudy_eth=0`
(`wifi66.settings.sysport66=0` on v0.1.x) in the 24.10 firmware. 25.12 reads it
from there and has no setting of its own.

## Wi-Fi

The Wi-Fi driver is Broadcom's own, from the factory firmware. It is a finished
binary for Linux 4.19. The shim, a layer from the 25.12 port, gives it on Linux
6.12 the functions and structures that it expects from the old kernel.

Two oddities come from that driver. It takes only one network per band here. And
many changes need a restart, because stopping a network in it can hang the
router.

The start scripts are in `openwrt/package/cudy-wifi-boot` and
`openwrt/package/cudy-wifi-compat`. The MAC addresses come from `eth1`, the radio
calibration from the 24.10 port. A WR3600 with a valid `cudy_device` volume uses
its own.

The open driver is `openwrt/package/cudy-open-wifi`, which builds `b67` from my
[b43-next](https://github.com/ellerotta/b43-next/tree/bcm6764-openwrt). Its
firmware is cut from the same `wl.ko` during the build. See
[open-wifi.md](open-wifi.md).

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
