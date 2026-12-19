# Installing on a WR3600, WR3600H or WR3600E

This is how we put the port on our WR3600E, written down so the next
person doesn't have to reconstruct it from shell history. The same steps
apply to the WR3600 and the WR3600H, but nobody has run our images on
those two yet: start with a trial there and keep a way back (UART) at hand.
Read the warnings in the [README](README.md) first. The short version of
them: the first boot wipes your stock settings, and the port's own GitHub
updater must not be used.

## What you need

- A Cudy WR3600, WR3600H or WR3600E on stock firmware. Check the label on
  the bottom, or the model string: on stock, `cat /proc/device-tree/model`
  says `Broadcom BCM96764/R77` (WR3600), `R69` (WR3600H) or `R82`
  (WR3600E). The installer reads it, and takes an R77 tree with
  `port_sgmii1` enabled for the WR3600H (see "The three boards" in the
  README). Any other board is refused.
- The stock web admin password.
- A computer with [bun](https://bun.sh) and the OpenSSH client (`ssh`,
  `scp`, `ssh-keygen`). Linux and macOS work. Windows should work too, but
  the password prompt echoes there and we have not tried it.
- The firmware: `cudy-wr3600-sysupgrade-X.Y.Z.tar` from a release, or the
  bootfs for your board (`cudy-wr3600-bootfs-r77.itb`, `-r69.itb` or
  `-r82.itb`) and `cudy-wr3600-rootfs.sq` from a release or from
  `./build.sh` (in `work/out`). The tar holds all three bootfs, the rootfs
  and their checksums; the installer picks the bootfs of the board it
  finds. And `tools/cudy-install.ts` from this repo.
- Your stock settings written down: PPPoE login, Wi-Fi names and keys,
  anything else you configured. You will be typing them in again.

Connect the computer to a LAN port or to the stock Wi-Fi. Stock answers at
192.168.10.1 by default; if you moved it, pass `--router`.

## 1. Check the images

    sha256sum -c --ignore-missing SHA256SUMS     # next to the release files
    cd work/out && sha256sum -c SHA256SUMS       # or the build output

The installers check the `SHA256SUMS` inside the tar again before they
write anything.

## 2. Optional: look before you leap

    bun tools/cudy-install.ts --router 192.168.10.1 --password 'stock admin pw' \
        --dry-run cudy-wr3600-sysupgrade-X.Y.Z.tar

Everywhere in this file the tar can be replaced by the two images, in this
order: the bootfs for your board and the rootfs, e.g.
`work/out/cudy-wr3600-bootfs-r82.itb work/out/cudy-wr3600-rootfs.sq`.

This logs into the stock web UI, turns on root SSH on port 2222 (it uses
the stock OpenVPN page's config injection to install a fresh key and start
dropbear; nothing gets flashed), checks the board, the UBI layout and the
slots, and prints what it would write. Typical output on our unit:

    ==> stock runs from slot 2 (committed 2); installing into slot 1
    ==> board R82, bootfs for R82
    ==> /dev/ubi0_4 holds 23363584 bytes; it would be grown to ...
    ==> dry run: would write slot 1: /dev/ubi0_3 <- bootfs-r82.itb ...

If you only want a root shell on stock, `--ssh-only` stops after the SSH
step and prints the `ssh` command line.

## 3. Trial install

    bun tools/cudy-install.ts --router 192.168.10.1 --password 'stock admin pw' \
        --no-commit cudy-wr3600-sysupgrade-X.Y.Z.tar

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

    dmesg | grep 'cudy-trial'
    # cudy-trial: one-time boot of slot 1 (boot reason 0x1de30134: ACTIVATE); ...

that the new Ethernet driver took over:

    dmesg | grep 'cudy-eth:'
    # cudy-eth: datapath on cudy-eth (split 1, wan port 0; off switch: cudy_wifi.settings.cudy_eth=0)

(wan port 6 on a WR3600H; on a WR3600E the WAN port then becomes a VLAN:)

    dmesg | grep 'cudy-e-wan:'
    # cudy-e-wan: WAN = switch port 3 as eth0 (eth1 VLAN 2, ...), LAN1-3 = eth1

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

      uci set cudy_wifi.settings.lan='192.168.1.1'; uci commit cudy_wifi; reboot

  The router, the DHCP range (.100-.200), gateway, DNS and NAT all follow.
- Wi-Fi names and keys: LuCI -> Network -> Wireless. The port's Wi-Fi
  driver reboots the router for some changes, such as the channel width.
  That is expected.
- Do not touch System -> Firmware update (GitHub). It installs the
  port's WR3600 images. To update, flash a new build from the port itself (next
  section), or go back to stock with `cudy-update to-stock`, set a stock
  admin password in the first-run wizard and install again. We have not
  done that stock round trip yet and don't know whether the port's settings
  survive it, so copy your configuration off first:
  `scp -O -r root@192.168.10.1:/etc/config .`

## Updating from the port

An image with the one-file support flashes the next build like any OpenWrt
router, with the same trial as from stock: LuCI -> System -> Backup / Flash
Firmware -> "Flash image...", pick `cudy-wr3600-sysupgrade-X.Y.Z.tar`,
leave "Keep settings" on. Or on the router:

    scp -O cudy-wr3600-sysupgrade-X.Y.Z.tar root@192.168.10.1:/tmp/
    ssh root@192.168.10.1 'sysupgrade /tmp/cudy-wr3600-sysupgrade-X.Y.Z.tar'

`sysupgrade -T` only checks the image. The check refuses a tar without a
bootfs for this board, or a bootfs built for another board, outright, and it refuses to overwrite stock in the other slot or to start
during a trial boot unless you force it (`sysupgrade -F`, LuCI's "Force
upgrade"). The router writes the other slot and boots it once; keep it with
`cudy-trial-keep --yes`, or reboot to go back. Without "Keep settings"
(`sysupgrade -n`) the settings are wiped after the write.

An image built from the trial-boot version on can also run the updater by
hand, with the tar or the two images:

    scp -O cudy-wr3600-sysupgrade-X.Y.Z.tar root@192.168.10.1:/tmp/
    ssh root@192.168.10.1 \
        'COMMIT=no sh /usr/bin/update-from-release.sh /tmp/cudy-wr3600-sysupgrade-X.Y.Z.tar'

    scp -O cudy-wr3600-bootfs-r82.itb cudy-wr3600-rootfs.sq root@192.168.10.1:/tmp/
    ssh root@192.168.10.1 \
        'COMMIT=no sh /usr/bin/update-from-release.sh /tmp/cudy-wr3600-bootfs-r82.itb /tmp/cudy-wr3600-rootfs.sq'

**From v0.1.1 or older.** Those images know only the single-board tar
(`bootfs-release.itb`, `rootfs.sq`, `SHA256SUMS`): their `sysupgrade`,
LuCI page and `update-from-release.sh` refuse the new tar as "not for this
router". Update such a router once with the two files, the WR3600E's
bootfs and the rootfs, as in the second example above; v0.1.1's
`update-from-release.sh` checks that the bootfs is an R82 one. After that
the router takes the tar. If cudywrd is installed, update it to 0.2.0
first: 0.1.x does not know the new module names (the image then brings the
board up itself and says so in `logread`, but 0.1.x starts a second
dnsmasq next to it).

It writes the slot the router is not running from, checks the readback and
that the new rootfs mounts, leaves the running slot committed and arms a
one-time boot of the new one through `cudy-bootstate.ko`. The router reboots
into the new build once; keep it with `cudy-trial-keep --yes`, or reboot to
go back to the build you ran before. The work runs in the background, the
log is `/tmp/update-from-release.log` and every step also goes to `dmesg`.
It does not touch the settings volume.

After a first install the other slot is where stock lives, and writing it
erases stock, and with it the way back through `cudy-update to-stock`. So
the script refuses when the other slot holds anything but a build of this
port, unless you add `FORCE=1`. Once two builds of the port sit in the two
slots, that question does not come up again.
Without `COMMIT=no` the script commits the new slot for good, with no
trial. `DRYRUN=1` only prints the plan.

An image older than v0.1.1 has no `bootstate66.ko` (now `cudy-bootstate.ko`) and its
`update-from-release.sh` skips the check for stock in the other slot, so
update such a router through stock as above.

## Without the host installer

If you already have a root shell on stock (port 2222 after `--ssh-only`),
the port's `install-on-router.sh` (patched here, shipped in `work/out` and
in every release) does the same checks and writes on the router itself:

    scp -O -P 2222 -i KEY cudy-wr3600-sysupgrade-X.Y.Z.tar install-on-router.sh root@192.168.10.1:/tmp/
    ssh -p 2222 -i KEY root@192.168.10.1 \
        'COMMIT=no sh /tmp/install-on-router.sh /tmp/cudy-wr3600-sysupgrade-X.Y.Z.tar'

or with the two images:

    scp -O -P 2222 -i KEY cudy-wr3600-bootfs-r82.itb cudy-wr3600-rootfs.sq install-on-router.sh root@192.168.10.1:/tmp/
    ssh -p 2222 -i KEY root@192.168.10.1 \
        'COMMIT=no sh /tmp/install-on-router.sh /tmp/cudy-wr3600-bootfs-r82.itb /tmp/cudy-wr3600-rootfs.sq'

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
- `board R82 but the bootfs is built for R77`: you passed another board's
  bootfs, e.g. the upstream WR3600 image on a WR3600E.
- `unknown board`: the model string names none of R77, R69 and R82.
- `the sysupgrade tar has no bootfs for this board`: a tar for other
  boards only.
- `checksum mismatch inside ...tar`: the download is damaged; fetch it
  again.
- `cannot read the committed slot consistently`: the metadata copies
  disagree or are unreadable. Look at `bcm_bootstate` on stock.
