# Using it

- [Trials](#trials), and [the way back](#slots-and-the-way-back)
- [Settings](#settings): [updates](#after-an-update),
  [a full volume](#if-the-volume-is-full), [coming from v0.1.x](#from-v01x),
  [boot logs](#boot-logs)
- [Reset](#reset)
- [Wi-Fi](#wi-fi): [transmit power](#transmit-power),
  [when it does not start](#when-it-does-not-start)
- [IPv6 on the LAN](#ipv6-on-the-lan)

How to install, update and go back is in [INSTALL.md](../INSTALL.md).

## Trials

Every install and every update is a trial. It leaves the old slot committed and
starts the new one once.

- LuCI shows a banner on every page, with the minutes left and the buttons
  "Keep" and "Go back". `cudy-trial-keep --yes` over SSH does the same as
  "Keep".
- If you do nothing, the router goes back by itself 15 minutes after boot. So
  a new firmware you cannot reach does not lock you out.
- To test longer without keeping it, switch the 15 minutes off for this one
  version:

      sed -n 's/^version=//p' /etc/cudy-release > /etc/cudy-keep
      /etc/init.d/cudy-platform start

  Any restart still goes back to the old firmware.

### Slots and the way back

The flash has two firmware slots. One of them is "committed": the boot loader
starts that one, except once after a trial install. The installers write only
the slot that is not running. They never touch the boot loader, the board data
(MAC addresses) or the running slot.

- During a trial any restart or power cycle brings the old firmware back.
- After you keep the new firmware, the old one stays in the other slot until
  the next update overwrites it.
- If a firmware you kept does not start any more, a power cycle does not help.
  You need a serial cable or Cudy's recovery, which I have never tried. See
  [INSTALL.md](../INSTALL.md#if-it-does-not-start-any-more).

That last case is why every install is a trial. `--commit` and `COMMIT=yes`
skip the trial. Do not use them for an image that has not run on your router.

## Settings

Settings are on their own flash volume, `cudy66_data`. The installers refuse
if there is no room for it. The factory firmware's settings are on another
volume, which is not touched.

**Both 25.12 slots share the settings.** What you change during a trial is
still changed after you go back.

### After an update

The settings and the packages you added stay. A package of the image that you
upgraded by hand gives way to the one in the new image, so an old copy cannot
hide a newer fix. If you go back, your copy comes back too. The list is in
`/overlay/owrt25/shadowed.log`.

### If the volume is full

The router deletes its boot logs first. If that is not enough, it starts with
your saved settings and LuCI says that new ones cannot be saved. Remove packages
or files and restart.

### From v0.1.x

The first boot takes over the WAN with its PPPoE login, the LAN address, the DHCP
range and static leases, the root password and SSH keys, and the first network
of each Wi-Fi band. Check these afterwards:

- Your own firewall rules and port forwards are not taken over. Neither are
  packages, cron jobs and SSH server settings.
- A Wi-Fi band you had switched off is on again. A network with OWE becomes
  open. One that cannot be taken over becomes `CudyWR3600` / `12345678`.
- If you never changed the root password of v0.1.x, it is now empty.

The v0.1.x settings themselves stay as they were, for going back. What was
taken over is in `/overlay/owrt25/migrate.log`, without passwords.

### Boot logs

`/overlay/owrt25/boot.log` is this boot, `boot.log.1` the one before. Look
through them before you post them: they contain addresses and device names.

## Reset

- LuCI: System, Backup / Flash Firmware, "Perform reset".
- Button: hold it for at least 5 seconds while the router runs, then let go. A
  press under one second restarts the router. Anything between does nothing.
- SSH: `firstboot -y && reboot`.

A reset erases all settings of both 25.12 slots, and those of v0.1.x too. The
firmware stays. Afterwards the router is as open as a fresh install, so change
both passwords again.

## Wi-Fi

The settings are in LuCI under Network, Wi-Fi.

### Transmit power

Both bands send at 20 dBm, which is 100 mW, from each of the two antennas. If
your country allows less, or you want a smaller range: LuCI, Network, Wi-Fi,
"Edit" on a band, Advanced Settings, "Transmit power", then "Save & Apply".

### When it does not start

Wi-Fi comes up last. `cudy-wifi-boot status` says how far it is, and the log is
`/tmp/cudy-wifi-boot/boot.log`.

- Each band starts on its own. If one fails, the other still works.
- A failed start leaves the wired network alone.
- If the start hangs, the router restarts. After two such restarts in a row
  Wi-Fi stays off until you change the Wi-Fi settings or run
  `/etc/init.d/cudy-wifi-boot start`.
- Once a minute the router checks both networks and brings back one that is
  gone.

## IPv6 on the LAN

The first boot switches it off. To switch it on:

    uci set dhcp.lan.ra='server'
    uci set dhcp.lan.dhcpv6='server'
    uci commit dhcp
    /etc/init.d/odhcpd restart

After an update from v0.1.x a DHCP line also needs a new interface `wan6`
(protocol DHCPv6 client, device `eth0`, firewall zone `wan`).
