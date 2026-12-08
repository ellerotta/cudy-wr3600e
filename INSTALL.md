# Installing on a WR3600E

This is how we put the port on our WR3600E, written down so the next
person doesn't have to reconstruct it from shell history. Read the warnings
in the [README](README.md) first. The short version of them: the first boot
wipes your stock settings, and the port's own GitHub updater must never be
used on an E.

## What you need

- A Cudy WR3600E on stock firmware. Check the label on the bottom, or the
  model string: on stock, `cat /proc/device-tree/model` says
  `Broadcom BCM96764/R82`. On a WR3600 (R77) use the upstream port instead.
- The stock web admin password.
- A computer with [bun](https://bun.sh) and the OpenSSH client (`ssh`,
  `scp`, `ssh-keygen`). Linux and macOS work. Windows should work too, but
  the password prompt echoes there and we have not tried it.
- `bootfs-wr3600e.itb` and `rootfs-wr3600e.sq` from `./build.sh`
  (in `work/out`), and `tools/cudy-install.ts` from this repo.
- Your stock settings written down: PPPoE login, Wi-Fi names and keys,
  anything else you configured. You will be typing them in again.

Connect the computer to a LAN port or to the stock Wi-Fi. Stock answers at
192.168.10.1 by default; if you moved it, pass `--router`.

## 1. Check the images

    cd work/out && sha256sum -c SHA256SUMS

## 2. Optional: look before you leap

    bun tools/cudy-install.ts --router 192.168.10.1 --password 'stock admin pw' \
        --dry-run work/out/bootfs-wr3600e.itb work/out/rootfs-wr3600e.sq

This logs into the stock web UI, turns on root SSH on port 2222 (it uses
the stock OpenVPN page's config injection to install a fresh key and start
dropbear; nothing gets flashed), checks the board, the UBI layout and the
slots, and prints what it would write. Typical output on our unit:

    ==> stock runs from slot 2 (committed 2); installing into slot 1
    ==> board R82, bootfs for R82
    ==> /dev/ubi0_4 holds 23363584 bytes; it would be grown to ...
    ==> dry run: would write slot 1: /dev/ubi0_3 <- bootfs-wr3600e.itb ...

If you only want a root shell on stock, `--ssh-only` stops after the SSH
step and prints the `ssh` command line.

## 3. Trial install

    bun tools/cudy-install.ts --router 192.168.10.1 --password 'stock admin pw' \
        --no-commit work/out/bootfs-wr3600e.itb work/out/rootfs-wr3600e.sq

The installer copies both images to the router, grows `rootfs` of the
target slot if it is too small (stock's is 184 LEB, ours needs a bit more),
writes the slot, reads it back and compares checksums. Then, because of
`--no-commit`, it leaves stock committed and only sets the boot reason to
ACTIVATE, and reboots.

What happens next is the loader's business. ACTIVATE tells it to boot the
non-committed slot exactly once and clear the flag. So this boot runs the
port, and any reset after it, whether a reboot, a power cut, a panic or the
watchdog, goes back to stock. If the port hangs, pull the plug and you have
stock again.

The first boot takes about two minutes and wipes stock's `rootfs_data`
(see the README). Then:

- Wi-Fi `CudyWR3600`, password `12345678`;
- the router at 192.168.10.1 on LAN1-3 and Wi-Fi;
- LuCI at http://192.168.10.1, user `root`, password `12345678`;
- SSH on port 22 with the same password.

Change that password before you do anything else.

From a shell on the router you can check that this is the trial:

    dmesg | grep 'cudy66: trial'
    # cudy66: trial: one-time boot of slot 1 (boot reason 0x1de30134: ACTIVATE); ...

and that the WAN came up on the right port:

    dmesg | grep 'cudy66: r82'
    # cudy66: r82: WAN = switch port 3 as eth0 (eth1 VLAN 2, ...), LAN1-3 = eth1

Plug the WAN cable into the WAN jack and set up the WAN in LuCI (Network ->
Interfaces -> wan; PPPoE works). Try Wi-Fi, try the LAN ports, take your
time. Nothing is permanent yet.

## 4. Keep it, or don't

To keep the port, on the router:

    cudy-trial-keep --yes

That commits the running slot in both metadata copies. From now on the port
boots every time, and stock stays in the other slot as the fallback.

To drop it, just reboot. Stock comes back, on factory defaults.

## 5. After keeping it

- Set the LAN address if 192.168.10.1 doesn't suit you:

      uci set wifi66.settings.lan='192.168.1.1'; uci commit wifi66; reboot

  The router, the DHCP range (.100-.200), gateway, DNS and NAT all follow.
- Wi-Fi names and keys: LuCI -> Network -> Wireless. The port's Wi-Fi
  driver reboots the router for some changes, such as the channel width.
  That is expected.
- Do not touch System -> Firmware update (GitHub). It installs WR3600
  images. There is no in-place update for the E yet. The installer only
  talks to stock firmware, so updating means `cudy-update to-stock`, setting
  a stock admin password in the first-run wizard, and installing again.
  We have not done that round trip yet and don't know whether the port's
  settings survive it, so copy your configuration off first:
  `scp -O -r root@192.168.10.1:/etc/config .`

## Updating a router that already runs the port

From v0.1.0 (24.10) to v0.2.0 (25.12), or between any two builds, without
going back to stock. The router writes the slot it is not running from,
which on a first update is where stock lives: stock is gone after this, and
the way back to it is Cudy's TFTP recovery (see the README).

Copy the release files (or `work/out`) to the router and look first:

    scp -O bootfs-wr3600e.itb rootfs-wr3600e.sq update-from-release.sh busybox-initramfs \
        root@192.168.10.1:/tmp/
    ssh root@192.168.10.1 'chmod 0755 /tmp/busybox-initramfs && DRYRUN=1 FORCE=1 COMMIT=no \
        DEVMEM="/tmp/busybox-initramfs devmem" sh /tmp/update-from-release.sh \
        /tmp/bootfs-wr3600e.itb /tmp/rootfs-wr3600e.sq'

Then the trial, the same line without `DRYRUN=1`. `FORCE=1` is what allows
replacing stock, `COMMIT=no` leaves the running slot committed and sets the
loader's one-time boot flag (that is what the busybox is for: the port's
own busybox has no `devmem`). The update runs in the background, logs to
`/tmp/update-from-release.log` and reboots when it is done, a few minutes
later.

If the new build comes up, it says so (`cat /tmp/cudy-trial`), and
`cudy keep` (or `cudy-trial-keep --yes`) makes it permanent. Any reboot
before that returns to the old build. If the router comes back in the old
build right away, the reset did not honour the one-time flag; nothing else
has changed, and `/tmp/update-from-release.log` of the next run is the
place to look.

After keeping it, `cudy-update to-stock --force` switches back to the old
build in the other slot.

## Without the host installer

If you already have a root shell on stock (port 2222 after `--ssh-only`),
the port's `install-on-router.sh` (patched here, shipped in `work/out`)
does the same checks and writes on the router itself:

    scp -O -P 2222 -i KEY bootfs-wr3600e.itb rootfs-wr3600e.sq install-on-router.sh root@192.168.10.1:/tmp/
    ssh -p 2222 -i KEY root@192.168.10.1 \
        'COMMIT=no sh /tmp/install-on-router.sh /tmp/bootfs-wr3600e.itb /tmp/rootfs-wr3600e.sq'

`COMMIT=no` is the trial, same as `--no-commit`. `SLOT=N` is accepted only
if it names the slot stock is not running from.

## Going back to stock

From the port, either on the router:

    cudy-update to-stock

or from your computer:

    bun tools/cudy-install.ts --router 192.168.10.1 --to-stock --root-password 'your root pw'

Both check that the other slot really holds stock firmware (`--force` skips
that), commit it and reboot. Stock comes up at 192.168.10.1 on factory
defaults.

If the port does not boot at all after you kept it, see "Slots and the way
back" in the README: UART, or Cudy's TFTP recovery.

## When the installer refuses

It refuses rather than guesses. The messages say what didn't match and end
with "Nothing was written." The common ones:

- `the router runs slot N but slot M is committed`: a trial is pending, or
  someone edited the metadata. Reboot into the committed slot and run it
  again.
- `unexpected UBI layout`: this is not the flash layout we know. Don't force
  it; open an issue with the output of `ubinfo -a`.
- `board R82 but the bootfs is built for R77`: you passed the upstream
  WR3600 image.
- `cannot read the committed slot consistently`: the metadata copies
  disagree or are unreadable. Look at `bcm_bootstate` on stock.
