# The open Wi-Fi driver

- [What it adds](#what-it-adds), and [what it does not do](#what-it-does-not-do)
- [Install the image](#install-the-image), [turn it on](#turn-it-on),
  [go back](#go-back)
- [If something goes wrong](#if-something-goes-wrong)
- [Tell me how it went](#tell-me-how-it-went)

An image built from this branch has two Wi-Fi drivers: Broadcom's, which the
releases have, and an open one that I wrote. Its source is in my
[b43-next](https://github.com/ellerotta/b43-next/tree/bcm6764-openwrt), a
fork of [aleferri/b43-next](https://github.com/aleferri/b43-next). One of the two
runs at a time. After an install that is Broadcom's, until you switch.

My own WR3600E has used the open driver every day since 24 December 2026. It is
still a test version, and mine is the only router that it has run on.

## What it adds

- Several networks on each band, for example one for guests. Broadcom's driver
  takes only one here.
- 160 MHz at 5 GHz, on channels 36 to 48, in the countries that allow it there
  without radar detection. Russia does.
- The rates of Wi-Fi 7. Multi-link is not there. Wi-Fi 7 asks for WPA3: on a
  network with WPA2 alone my phone joins with Wi-Fi 6. "WPA2-PSK/WPA3-SAE Mixed
  Mode" is enough for it.
- The settings on OpenWrt's own page: LuCI, Network, Wireless. A change needs no
  restart of the router.

## What it does not do

- Radar detection. So there are no channels from 52 to 144, only the 52 to 64
  that 160 MHz from channel 36 takes along.
- Mesh.
- The WR3600H. There Broadcom's driver stays.

When the radio has become 25 degrees warmer or colder, the driver measures it
again. The network on it stops for that, for less than a tenth of a second at
5 GHz and for about a fifth at 2.4 GHz.

What it can do in detail, with the speeds that I measured, is in
[the driver's own page](https://github.com/ellerotta/b43-next/blob/bcm6764-openwrt/docs/bcm6764.md).

## Install the image

As every version, with [INSTALL.md](../INSTALL.md), but with the tar of the test
version from [Releases](https://github.com/ellerotta/cudy-wr3600e/releases). If you
come from the factory firmware, clone this branch:

    git clone --branch open-wifi https://github.com/ellerotta/cudy-wr3600e

It starts on trial, and any restart brings the old firmware back until you keep
it. So keep it before you turn the driver on, that needs a restart.

## Turn it on

    uci set cudy_wifi_boot.main.driver=open
    uci commit cudy_wifi_boot
    reboot

About a minute after the start your networks are back, with the names and
passwords they had. `cudy-open-wifi status` says `started` two minutes later.

It begins with Wi-Fi 6, with 80 MHz at most at 5 GHz and with 20 MHz at 2.4 GHz.
Wi-Fi 7 ("BE") and 160 MHz are in LuCI: Network, Wireless, "Edit" on a band,
"Operating frequency". Look at the country there too, under "Advanced Settings".
The channels, the widths and the transmit power go by it.

## Go back

    uci set cudy_wifi_boot.main.driver=stock
    uci commit cudy_wifi_boot
    reboot

The settings of the open driver are kept for the next time. Broadcom's driver
has its own, those from before.

## If something goes wrong

The router goes back to Broadcom's driver by itself when

- the open one does not load, or a network is not up within three minutes,
- the router restarts before the networks have been up for two minutes,
- it restarts twice in a row within ten minutes of the start.

You can use the last one yourself if you do not reach the router any more: pull
the plug, put it back, wait a minute, and do that once more. The next start is
with Broadcom's driver.

## Tell me how it went

Above all if you have another router than mine, a WR3600 with board R77 for
example. In both cases, whether it works or not:

    cudy-open-wifi report > /tmp/report.txt

Then [open an issue](https://github.com/ellerotta/cudy-wr3600e/issues) with that
file. It has the state of the driver and the logs. The names and passwords of
your networks and the names that your devices gave to the router's DHCP server
are not in it, and of each device's address only the half that names its maker.
The logs are the whole ones, so look through them before you send them.
