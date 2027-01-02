# Installing on a WR3600E

How to put OpenWrt 25.12.7-1 on a Cudy WR3600E, keep it, update it and go back.
Read [what does not work](docs/status.md#what-does-not-work) and
[before you install](README.md#before-you-install) first.

Every way in is a trial. The new firmware starts once. You keep it, or you
restart and have the old one back.

## What you need

- A Cudy WR3600E. In a shell on the router `cat /proc/device-tree/model` says
  `Broadcom BCM96764/R82`. The installers check this. They also accept a WR3600
  (R77) and a WR3600H (R69). The image for the WR3600 has started on one router
  so far, the one for the WR3600H on none.
- `cudy-wr3600-sysupgrade-25.12.7-1.tar` and `SHA256SUMS` from
  [Releases](https://github.com/ellerotta/cudy-wr3600e/releases). From v0.1.1
  you need `cudy-wr3600-bootfs-r82.itb` and `cudy-wr3600-rootfs.sq` instead of
  the tar.
- A computer with an SSH client, connected to a LAN port by cable.
- From the factory firmware also: its web admin password, [bun](https://bun.sh)
  and this repository at the same version:

      git clone --branch v25.12.7-1 https://github.com/ellerotta/cudy-wr3600e
      cd cudy-wr3600e

  Do not use the `cudy-install.ts` of v0.1.x: it installs without a trial
  unless you tell it otherwise.

Check the download, in the directory where it is:

    sha256sum -c --ignore-missing SHA256SUMS          # Linux
    shasum -a 256 -c --ignore-missing SHA256SUMS      # Mac

## From the factory firmware

I have not done this with 25.12 on my own router yet. Write down your settings
first: PPPoE login, Wi-Fi names and passwords.

Put the tar into the cloned directory. First a dry run:

    bun tools/cudy-install.ts --router 192.168.10.1 --password 'factory admin password' \
        --dry-run cudy-wr3600-sysupgrade-25.12.7-1.tar

It logs into the web page, turns on root SSH on port 2222 through the OpenVPN
page, checks the board and the flash and prints what it would write. Nothing is
flashed. If that looks right, install:

    bun tools/cudy-install.ts --router 192.168.10.1 --password 'factory admin password' \
        cudy-wr3600-sysupgrade-25.12.7-1.tar

It writes the slot the factory firmware does not run from, reads it back and
restarts into it once. The factory firmware stays the one that starts after
that. Go on with [First login](#first-login).

`--commit` makes the new firmware permanent before it has ever started. Do not
use it for a first install.

### Without bun

If you already have a root shell on the factory firmware, for example after
`bun tools/cudy-install.ts --ssh-only`, `install-on-router.sh` from the release
does the same on the router. The key is the one that `--ssh-only` made:

    scp -O -P 2222 -i ~/.cudy-install/id_ed25519 \
        cudy-wr3600-sysupgrade-25.12.7-1.tar install-on-router.sh root@192.168.10.1:/tmp/
    ssh -p 2222 -i ~/.cudy-install/id_ed25519 root@192.168.10.1 \
        'sh /tmp/install-on-router.sh /tmp/cudy-wr3600-sysupgrade-25.12.7-1.tar'

This is a trial too. `COMMIT=yes` in front of `sh` is the same as `--commit`.

## From v0.1.x (OpenWrt 24.10)

v0.1.1 cannot read the new tar, so give it the two files. From your computer:

    scp -O cudy-wr3600-bootfs-r82.itb cudy-wr3600-rootfs.sq root@192.168.10.1:/tmp/
    ssh root@192.168.10.1

Then on the router. Compare the checksums with `SHA256SUMS`, look at the plan,
install:

    sha256sum /tmp/cudy-wr3600-bootfs-r82.itb /tmp/cudy-wr3600-rootfs.sq
    COMMIT=no DRYRUN=1 sh /usr/bin/update-from-release.sh /tmp/cudy-wr3600-bootfs-r82.itb /tmp/cudy-wr3600-rootfs.sq
    COMMIT=no sh /usr/bin/update-from-release.sh /tmp/cudy-wr3600-bootfs-r82.itb /tmp/cudy-wr3600-rootfs.sq

**Do not leave out `COMMIT=no` here.** The script of v0.1.1 makes the new
firmware permanent without it. Only from 25.12.7-1 on is the trial the default.

- If it says that the other slot holds a foreign rootfs, that is the factory
  firmware. `FORCE=1` in front of the command overwrites it, and then there is
  no way back to it from the flash.
- The work runs in the background. The log is `/tmp/update-from-release.log`,
  and the router restarts when it is done.
- v0.1.0 knows no trial. Go back to the factory firmware from there and install
  as above.

Your main settings come along, but not all of them:
[From v0.1.x](docs/using.md#from-v01x). The v0.1.x settings stay as they are,
so after a restart you are back on v0.1.x as you left it.

## From the 24.10 port on a WR3600 or WR3600H

**Do not use `update-from-release.sh` of
[that port](https://github.com/nomorecoolnicknames/cudy-wr3600-openwrt) for
this.** It has no trial: it ignores `COMMIT=no` and makes the new firmware
permanent at once. The image for the WR3600 has started on one router so far,
the one for the WR3600H on none. If yours does not start, you need a serial
cable.

Write down your settings, then go back to the factory firmware, on the router:

    cudy-update to-stock

If it answers `not the factory firmware`, an update has overwritten that one.
Stay on the port then, and do not add the `--force` that it suggests. Otherwise
install as in [From the factory firmware](#from-the-factory-firmware). That is a
trial, so pulling the plug brings the factory firmware back.

## First login

My router is up about a minute after the restart, Wi-Fi last. Give the first boot
three minutes. The trial ends by itself 15 minutes after the start.

After an install from the factory firmware the router is at 192.168.10.1 on
LAN1-3. After v0.1.x it has your old address, passwords and Wi-Fi names, with the
exceptions in [From v0.1.x](docs/using.md#from-v01x).

1. Open https://192.168.10.1. The browser warns about the certificate, because
   the router made it itself. Log in as `root`. The password is empty on a
   fresh install.
2. **Set a root password**: System, Administration. Over SSH: `passwd`.
3. **Change the Wi-Fi name and password**: Network, Wi-Fi, "Edit" on each band,
   then "Save & Apply". Until then it is `CudyWR3600` / `12345678`, and anyone
   in range can log in to your router.
4. Set up the internet: Network, Interfaces, `wan`. PPPoE and DHCP are there.
   Provider VLANs do not work.
5. Try what you need: internet, every LAN port, both Wi-Fi bands.

If SSH refuses because the host key has changed, that is the new firmware's own
key: `ssh-keygen -R 192.168.10.1`.

To look at the state over SSH:

    cat /etc/cudy-release
    cudy-wifi-boot status
    dmesg | grep cudy-trial

The first command prints the version in its first line. The last one says
`one-time boot of slot` if this is a trial.

## Keep it, or don't

**Keep it**: press "Keep" in the banner on top of every LuCI page, or run
`cudy-trial-keep --yes`. From now on this firmware starts every time. The old
one stays in the other slot.

**Don't**: press "Go back" in the banner, restart, or pull the plug. The old
firmware is back in a minute or two.

After v0.1.x comes back, it can still read what happened on 25.12:
`/overlay/owrt25/boot.log` and `/overlay/owrt25/migrate.log`. To let 25.12 take
over your settings again on its next first boot, delete its own on v0.1.x with
`rm -rf /overlay/owrt25`.

## After keeping it

These need a restart, and a restart ends a trial. So do them now:

- **Country and channel width**: Network, Wi-Fi. A fresh install has the
  country set to Russia and 5 GHz on channel 36 at only 20 MHz. Choose your
  country, set 5 GHz to 80 MHz, press "Save" and restart the router.
- **Transmit power** and **IPv6**, if you want them:
  [Transmit power](docs/using.md#transmit-power) and
  [IPv6 on the LAN](docs/using.md#ipv6-on-the-lan).

## Updating from 25.12

LuCI: System, Backup / Flash Firmware, "Flash image...", choose the tar of the
new version, leave "Keep settings" on. Or from your computer, with the new
version in place of `VERSION`:

    scp -O cudy-wr3600-sysupgrade-VERSION.tar root@192.168.10.1:/tmp/
    ssh root@192.168.10.1 'sysupgrade /tmp/cudy-wr3600-sysupgrade-VERSION.tar'

The new version starts as a trial, as above.

- **The factory firmware in the other slot** stops the update, because it would
  be overwritten. If you no longer need it, tick "Force upgrade" in LuCI or use
  `sysupgrade -F`.
- During a trial you cannot update. Keep it or go back first.
- **Without "Keep settings"** (`sysupgrade -n`) all settings are erased, also
  those of the firmware you would go back to. After that the router is open
  again, so start at [First login](#first-login).
- `sysupgrade -T` with the tar only checks it and writes nothing.

By hand it is the same script as on v0.1.1, but it takes the tar and makes a
trial by default:

    sh /usr/bin/update-from-release.sh /tmp/cudy-wr3600-sysupgrade-VERSION.tar

`DRYRUN=1` in front only prints the plan. `FORCE=1` overwrites the factory
firmware. `COMMIT=yes` makes the new version permanent before it has started: if
it does not start, no restart brings the old one back.

## Going back

From a trial: restart.

After you kept it, to the factory firmware, from your computer:

    bun tools/cudy-install.ts --router 192.168.10.1 --to-stock --root-password 'your root password'

It checks that the other slot holds the factory firmware, makes that one
permanent and restarts. The factory firmware should answer at 192.168.10.1 after
about two minutes. I have not done this from 25.12 either. If your computer has
no `sshpass`, it asks for the password again.

If v0.1.x or an older 25.12 is in the other slot, add `--force` to go back to
that one.

If an update has overwritten the factory firmware, this way is gone. What is
left is Cudy's recovery, below.

What survives:

| | settings of 25.12 | settings of v0.1.x | factory firmware in the other slot |
|---|---|---|---|
| update | yes | yes | no, and it needs force |
| going back | yes | yes | yes |
| `sysupgrade -n` | no | no | no, and it needs force |
| reset | no | no | yes |

How to reset, also when you forgot the password: [Reset](docs/using.md#reset).

## If it does not start any more

1. Pull the plug and wait three minutes. If it was a trial, the old firmware is
   back.
2. If you had kept it, the boot loader starts the same firmware again. I know
   two ways out from the boot loader's code. **I have tried neither of them.**
   - A serial cable inside the router. Type `csp` to stop U-Boot, then
     `sdk metadata 1` or `sdk metadata 2` for the slot you want, then `reset`.
   - Cudy's recovery with the reset button. Your computer has the address
     192.168.1.88 and runs a TFTP server with a file `recovery.bin`, which must
     be Cudy's own signed firmware for the WR3600E.

## When an installer refuses

It stops before it writes any firmware. The common messages:

- `unknown board`: not one of the three boards.
- `... has no bootfs for this board`, `the bootfs is built for R77`: the image is
  for another board.
- `checksum mismatch inside ...tar`: the download is damaged. Get it again.
- `slot N is committed (a trial boot ...)` or `/tmp/cudy-trial exists`: this is a
  trial. Keep it or go back first.
- `slot N holds a foreign rootfs`: the factory firmware is in the other slot, see
  [Updating](#updating-from-2512).
- `the settings volume needs 34`: the flash has no room for the settings.
- `unexpected UBI layout`: I do not know this flash layout. Do not force it. Open
  an issue with the output of `ubinfo -a`.
