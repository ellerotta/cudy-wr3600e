# Installing on a WR3600E

How to put the OpenWrt 25.12 image on a Cudy WR3600E (board R82): from one
of our 24.10 images (v0.1.x), which is how our own unit got it, from an
OpenWrt 25.12 image of ours, or from stock. Every way is a trial first: the
new slot boots once, and you keep it or reboot back. Read the warnings in the
[README](README.md) first.

## What you need

- A Cudy WR3600E. `cat /proc/device-tree/model` says
  `Broadcom BCM96764/R82`, on stock and on our images. Every installer reads
  it and refuses any other board; there is no WR3600 (R77) or WR3600H (R69)
  image of this series.
- The firmware: `cudy-wr3600-sysupgrade-X.Y.Z.tar` from a release, or
  `cudy-wr3600-bootfs-r82.itb` and `cudy-wr3600-rootfs.sq` from a release or
  from `./build.sh` (in `work/out`).
- From stock: the stock web admin password, a computer with
  [bun](https://bun.sh) and the OpenSSH client, and `tools/cudy-install.ts`
  from this repository.

Check the images first:

    sha256sum -c --ignore-missing SHA256SUMS     # next to the release files
    cd work/out && sha256sum -c SHA256SUMS       # or the build output

The installers check the `SHA256SUMS` inside the tar again before they write
anything.

## From v0.1.x (OpenWrt 24.10)

v0.1.1 and older read only their own single-board tar, so give them the two
files. On the router (24.10), from your computer:

    scp -O cudy-wr3600-bootfs-r82.itb cudy-wr3600-rootfs.sq root@192.168.10.1:/tmp/
    ssh root@192.168.10.1
    cd /tmp && sha256sum cudy-wr3600-bootfs-r82.itb cudy-wr3600-rootfs.sq   # compare with SHA256SUMS
    COMMIT=no DRYRUN=1 sh /usr/bin/update-from-release.sh /tmp/cudy-wr3600-bootfs-r82.itb /tmp/cudy-wr3600-rootfs.sq
    COMMIT=no sh /usr/bin/update-from-release.sh /tmp/cudy-wr3600-bootfs-r82.itb /tmp/cudy-wr3600-rootfs.sq

The dry run prints the plan: `running slot N ...; updating slot M`, `trial:
COMMITTED=N in both copies stays; slot M boots once`. The real run checks
that the bootfs is an R82 one, writes the other slot, reads the bootfs back,
mounts the new rootfs (it reports `version X.Y.Z`), leaves the running slot
committed, arms a one-time boot of the new slot and reboots. It works in the
background; the log is `/tmp/update-from-release.log`. If it refuses with
`/tmp/cudy-trial exists`, you are on a trial boot yourself: reboot into the
committed slot first. If it says the other slot holds a foreign rootfs (stock
firmware), `FORCE=1` overwrites it, and with it the way back to stock.

What happens on the first 25.12 boot, and what of your 24.10 settings comes
along (WAN, LAN address, DHCP and static leases, firewall zones, Wi-Fi name,
key and channel, root password, SSH keys), is under "Settings" in the README.
The 24.10 settings themselves are not changed: reboot and you are back on
24.10 as you left it.

The first boot takes two to three minutes; Wi-Fi comes up last
(`cudy-wifi-boot status`). Then check, on the router:

    cat /etc/cudy-release                      # version, openwrt=25.12.6, kernel=6.12.123
    dmesg | grep -E 'cudy-trial|cudy-eth:|cudy-e-wan:'
    logread | grep cudy-2410-migrate           # what was migrated, also /overlay/owrt25/migrate.log
    ifstatus wan | grep '"up"'; iw dev

`cudy-trial: one-time boot of slot M` says this is the trial. Take your time:
nothing is permanent yet. Because it is a trial, the board resets itself 900 s
after boot unless you keep it (next section), or `touch /etc/cudy-keep` to
soak it without the deadline.

## Keep it, or don't

To keep 25.12, on the router:

    cudy-trial-keep --yes

That commits the running slot in both metadata copies and clears the
watchdog deadline. From now on 25.12 boots every time, and 24.10 stays in the
other slot as the fallback.

To drop it, reboot (or wait for the deadline). The committed slot comes back.
After a failed trial, 24.10 can read what happened:

    cat /overlay/owrt25/boot.log.1 /overlay/owrt25/boot.log
    cat /overlay/owrt25/migrate.log
    dmesg | grep 'marker channel up'           # reset_reason=...: the boot-state word of the failed boot

To run the 25.12 first boot again (migration included), on 24.10:
`rm -rf /overlay/owrt25`. That deletes every 25.12 setting and boot log.

## From OpenWrt 25.12

An OpenWrt 25.12 image of ours flashes the next build like any OpenWrt
router, as a trial: LuCI -> System -> Backup / Flash Firmware -> "Flash
image...", pick `cudy-wr3600-sysupgrade-X.Y.Z.tar`, leave "Keep settings" on.
Or on the router:

    sysupgrade /tmp/cudy-wr3600-sysupgrade-X.Y.Z.tar

The trial boot resets itself 900 s after boot (a watchdog deadline, as from
24.10) unless `/etc/cudy-keep` exists or `cudy-trial-keep --yes` commits the
slot; either clears the deadline.

`sysupgrade -T` only checks the image. The check refuses a tar without a
bootfs for this board outright, and it refuses to overwrite a foreign rootfs
(stock) in the other slot, or to start during a trial boot, unless forced
(`sysupgrade -F`, LuCI's "Force upgrade"). Without "Keep settings" (`sysupgrade -n`) the
settings volume is wiped after the write, the 24.10 settings on it included.

The updater can also be run by hand, with the tar or the two files:

    COMMIT=no sh /usr/bin/update-from-release.sh /tmp/cudy-wr3600-sysupgrade-X.Y.Z.tar

Without `COMMIT=no` it commits the new slot at once, with no trial.
`DRYRUN=1` only prints the plan.

The same tools take our 24.10 images back (their tars and the two files of
v0.1.1), so going back to 24.10 in the other slot works the same way.

## From stock (untested with this series)

    bun tools/cudy-install.ts --router 192.168.10.1 --password 'stock admin pw' \
        --dry-run cudy-wr3600-sysupgrade-X.Y.Z.tar
    bun tools/cudy-install.ts --router 192.168.10.1 --password 'stock admin pw' \
        --no-commit cudy-wr3600-sysupgrade-X.Y.Z.tar

The tar can be replaced by the two images, bootfs first. The installer logs
into the stock web UI, turns on root SSH on port 2222 (through the stock
OpenVPN page's config injection; nothing gets flashed), checks the board, the
UBI layout and the slots, copies the images, writes the slot stock does not
run from, reads it back, sets the boot reason to ACTIVATE and reboots. Stock
stays committed: any reset after the trial boot returns to it.

The first boot comes up with LAN 192.168.10.1 on LAN1-3, Wi-Fi `CudyWR3600` /
`12345678`, LuCI at https://192.168.10.1 and SSH on port 22. Like any fresh
OpenWrt, root has no password yet: set one first (LuCI, or `passwd`). Keep it
with `cudy-trial-keep --yes`.

If you already have a root shell on stock (port 2222 after `--ssh-only`),
`install-on-router.sh` from the release does the same on the router itself:

    scp -O -P 2222 -i KEY cudy-wr3600-sysupgrade-X.Y.Z.tar install-on-router.sh root@192.168.10.1:/tmp/
    ssh -p 2222 -i KEY root@192.168.10.1 \
        'COMMIT=no sh /tmp/install-on-router.sh /tmp/cudy-wr3600-sysupgrade-X.Y.Z.tar'

`COMMIT=no` is the trial, same as `--no-commit`. `SLOT=N` is accepted only if
it names the slot stock is not running from.

## Going back

From a trial: reboot. After keeping 25.12, from your computer:

    bun tools/cudy-install.ts --router 192.168.10.1 --to-stock --root-password 'your root pw'

It commits the other slot and reboots. It checks that the other slot holds
stock firmware; with 24.10 there instead, add `--force`.

If 25.12 does not boot at all after you kept it, see "Slots and the way back"
in the README: UART, or Cudy's TFTP recovery.

## When an installer refuses

It refuses rather than guesses. The common messages:

- `unknown board` / `unsupported board`: the model string is not
  `BCM96764/R82`.
- `... has no bootfs for this board (R82)`: a tar for other boards only.
- `this is a R82 board but the bootfs is built for R77`: another board's
  bootfs, e.g. the upstream WR3600 image.
- `checksum mismatch inside ...tar`: the download is damaged.
- `running slot N but slot M is COMMITTED (a trial boot?)` or
  `/tmp/cudy-trial exists`: reboot into the committed slot, or keep the trial
  first.
- `unexpected UBI layout`: this is not the flash layout we know. Do not force
  it; open an issue with the output of `ubinfo -a`.
- `slot N holds a foreign rootfs`: stock is in the other slot. `FORCE=1`
  (`sysupgrade -F`) overwrites it.
