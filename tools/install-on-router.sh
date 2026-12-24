#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-only
#
# install-on-router.sh — write the OpenWrt 25.12 firmware into a slot of a
# Cudy WR3600 (R77), WR3600H (R69) or WR3600E (R82) (BCM6764). Runs ON THE
# ROUTER, on the STOCK firmware,
# over an SSH session you already have (root, port 2222 after the bootstrap).
#
#   scp -O -P 2222 -i KEY cudy-wr3600-sysupgrade-VERSION.tar install-on-router.sh root@192.168.10.1:/tmp/
#   ssh -p 2222 -i KEY root@192.168.10.1 'sh /tmp/install-on-router.sh /tmp/cudy-wr3600-sysupgrade-VERSION.tar'
#
# Options (environment variables):
#   SLOT=1|2        only accepted if it is the slot the stock firmware is NOT running from
#   COMMIT=no|yes   no (default): boot the slot once, as a trial, and keep it from
#                   there; yes: make it permanent at once, untested
#   REBOOT=yes|no   reboot at the end (default yes)
#
# Never touches loader, u-boot, bdinfo or the other slot.
set -e

fail() { echo "ERROR: $*. Nothing was written." >&2; exit 1; }
board=$(tr -d '\000' < /proc/device-tree/model 2>/dev/null | sed -n 's#.*BCM96764/\(R[0-9]*\).*#\1#p')
if [ "$board" = R77 ]; then
	for f in /proc/device-tree/*/sf2*/ports/port_sgmii1/status /proc/device-tree/sf2*/ports/port_sgmii1/status; do
		if [ -f "$f" ] && [ "$(tr -d '\000' < "$f")" = okay ]; then board=R69; fi
	done
fi
case "$board" in
R77 | R69 | R82) ;;
*) fail "unknown board '$(tr -d '\000' < /proc/device-tree/model 2>/dev/null)' (need a Cudy WR3600 R77, WR3600H R69 or WR3600E R82)" ;;
esac
bfile=bootfs-r${board#R}.itb

case $# in
1)
	TAR=$1
	[ -f "$TAR" ] || fail "no such file: $TAR"
	members=$(tar -tf "$TAR" 2>/dev/null) || fail "$TAR is not a tar archive"
	for m in $members; do
		case "$m" in
		bootfs-release.itb | bootfs-r77.itb | bootfs-r69.itb | bootfs-r82.itb | rootfs.sq | SHA256SUMS) ;;
		*) fail "unexpected file '$m' in $TAR (a sysupgrade tar holds bootfs-<board>.itb or bootfs-release.itb, rootfs.sq and SHA256SUMS)" ;;
		esac
	done
	echo "$members" | grep -qx "$bfile" || bfile=bootfs-release.itb
	echo "$members" | grep -qx "$bfile" || fail "$TAR has no bootfs for this board ($board)"
	X=/tmp/cudy-install-img.$$
	rm -rf "$X"
	mkdir -p "$X"
	trap 'rm -rf "$X"' EXIT
	tar -xf "$TAR" -C "$X" "$bfile" rootfs.sq || fail "$TAR has no rootfs.sq"
	if echo "$members" | grep -qx SHA256SUMS; then
		tar -xf "$TAR" -C "$X" SHA256SUMS || fail "cannot unpack $TAR"
		grep "  $bfile\$" "$X/SHA256SUMS" > "$X/sums" || fail "SHA256SUMS in $TAR does not list $bfile"
		grep '  rootfs\.sq$' "$X/SHA256SUMS" >> "$X/sums" || fail "SHA256SUMS in $TAR does not list rootfs.sq"
		(cd "$X" && sha256sum -c sums >/dev/null 2>&1) || fail "checksum mismatch inside $TAR"
		echo "==> unpacked $bfile and rootfs.sq from $TAR, SHA256SUMS verified"
	else
		echo "==> unpacked $bfile and rootfs.sq from $TAR (no SHA256SUMS in it)"
	fi
	BOOTFS=$X/$bfile ROOTFS=$X/rootfs.sq
	;;
2) BOOTFS=$1 ROOTFS=$2 ;;
*) fail "usage: install-on-router.sh <bootfs.itb> <rootfs.sq> | <sysupgrade.tar>" ;;
esac

# Which slot does the factory firmware run from?  Three independent sources
# must agree: the kernel command line (root=/dev/ubiblock0_4|6), both copies
# of the UBI metadata (COMMITTED=N) and bcm_bootstate's "Booted Partition".
# Only the OTHER slot is ever written; SLOT= may only confirm that choice.
for v in 1 2 3 4 5 6 7 8; do
	n=$(cat /sys/class/ubi/ubi0_$v/name 2>/dev/null || true)
	case "$v:$n" in
	1:metadata1|2:metadata2|3:bootfs1|4:rootfs1|5:bootfs2|6:rootfs2|7:uboot1|8:uboot2) ;;
	*) fail "unexpected UBI layout: ubi0_$v is '$n'" ;;
	esac
done
case "$(cat /proc/cmdline)" in
*root=/dev/ubiblock0_4*) RUNNING=1 ;;
*root=/dev/ubiblock0_6*) RUNNING=2 ;;
*) fail "cannot tell the running slot from /proc/cmdline" ;;
esac
meta() { head -c 1280 /dev/ubi0_$1 2>/dev/null | tr '\000' '\n' | sed -n 's/^.*COMMITTED=\([12]\).*$/\1/p' | head -n1; }
C1=$(meta 1); C2=$(meta 2)
CR=$(bcm_bootstate 2>&1 | sed -n 's/.*rd_metadata: committed \([12]\).*/\1/p' | head -n1)
[ -n "$C1$C2" ] || { C1=$CR; C2=$CR; }	# raw volume read not possible here: trust libbcm_flashutil
[ -n "$C1" ] && [ "$C1" = "$C2" ] || fail "metadata copies unreadable or different ($C1/$C2)"
[ -z "$CR" ] || [ "$CR" = "$C1" ] || fail "bcm_bootstate says committed $CR, metadata says $C1"
[ "$C1" = "$RUNNING" ] || fail "running slot $RUNNING but slot $C1 is committed (trial boot pending?); reboot into the committed slot first"
case "$(bcm_bootstate 2>/dev/null | sed -n 's/^ *Booted Partition: *//p')" in
First) [ "$RUNNING" = 1 ] || fail "bcm_bootstate says first partition, cmdline says slot $RUNNING" ;;
Second) [ "$RUNNING" = 2 ] || fail "bcm_bootstate says second partition, cmdline says slot $RUNNING" ;;
esac
TARGET=$((3 - RUNNING))
[ -z "$SLOT" ] || [ "$SLOT" = "$TARGET" ] || fail "SLOT=$SLOT refused: stock runs from slot $RUNNING, only slot $TARGET may be written"
SLOT=$TARGET
COMMIT=${COMMIT:-no}
REBOOT=${REBOOT:-yes}
case "$COMMIT" in yes | no) ;; *) fail "COMMIT must be yes or no" ;; esac
LEB=126976
BOOTFS_MAX=$((27 * LEB))

say() { echo "==> $*"; }
die() { echo "ERROR: $*" >&2; exit 1; }

case "$SLOT" in
1) BVOL=/dev/ubi0_3; RVOL=/dev/ubi0_4 ;;
2) BVOL=/dev/ubi0_5; RVOL=/dev/ubi0_6 ;;
*) die "SLOT must be 1 or 2" ;;
esac

# --- sanity -----------------------------------------------------------------
[ -f "$BOOTFS" ] || die "no such file: $BOOTFS"
[ -f "$ROOTFS" ] || die "no such file: $ROOTFS"
command -v ubiupdatevol >/dev/null || die "ubiupdatevol not found: run this on the STOCK firmware"
command -v bcm_bootstate >/dev/null || die "bcm_bootstate not found: run this on the STOCK firmware"
model=$(tr -d '\000' < /proc/device-tree/model 2>/dev/null || true)
[ -e "$BVOL" ] && [ -e "$RVOL" ] || die "UBI volumes $BVOL/$RVOL not present"
img=$(grep -ao 'Broadcom BCM96764/R[0-9]*' "$BOOTFS" | head -n1 | sed 's#.*/##')
[ "$board" = "$img" ] || die "this is a $board board but the bootfs is built for ${img:-no known board}"
guard() {	# last check before a write: only the target slot's two volumes
	[ "$SLOT" != "$RUNNING" ] || die "refusing to write the running slot $RUNNING"
	case "$SLOT:$1" in 1:/dev/ubi0_3|1:/dev/ubi0_4|2:/dev/ubi0_5|2:/dev/ubi0_6) ;; *) die "refusing to write $1 (not a volume of slot $SLOT)" ;; esac
}
for v in 3 4 5 6; do
	n=$(cat /sys/class/ubi/ubi0_$v/name 2>/dev/null || true)
	case "$v:$n" in 3:bootfs1|4:rootfs1|5:bootfs2|6:rootfs2) ;; *) die "unexpected UBI layout: ubi0_$v is '$n'" ;; esac
done

bsize=$(wc -c < "$BOOTFS")
rsize=$(wc -c < "$ROOTFS")
[ "$bsize" -le "$BOOTFS_MAX" ] || die "bootfs is $bsize bytes; over 27 LEB ($BOOTFS_MAX) it does not boot"
# The factory rootfs1 is 184 LEB and this rootfs is bigger, so a fresh router
# would refuse the write ("will not fit volume /dev/ubi0_4"). UBI can grow a
# volume in place and the stock firmware ships ubirsvol, so do it before
# anything is written: a router without free eraseblocks stays untouched.
grow_vol() {	# $1 = /dev/ubi0_N, $2 = bytes needed
	local v=${1##*_} need=$2 d leb ebs cap want add avail cap2

	d=/sys/class/ubi/ubi0_$v
	[ -d "$d" ] || die "no such UBI volume: $1"
	leb=$(cat "$d/usable_eb_size"); ebs=$(cat "$d/reserved_ebs")
	cap=$((leb * ebs))
	[ "$cap" -ge "$need" ] && return 0

	want=$(( (need + leb - 1) / leb ))
	add=$((want - ebs))
	avail=$(cat /sys/class/ubi/ubi0/avail_eraseblocks 2>/dev/null || echo 0)
	[ "$avail" -ge "$add" ] || die "$1 holds $cap bytes, the image needs $need, and UBI has only $avail free eraseblocks ($add more required). Nothing was written."
	command -v ubirsvol >/dev/null || die "$1 is too small and there is no ubirsvol on this firmware"
	say "growing $1: $cap -> $((want * leb)) bytes"
	ubirsvol /dev/ubi0 -n "$v" -S "$want" || die "ubirsvol failed on $1"
	cap2=$(( $(cat "$d/usable_eb_size") * $(cat "$d/reserved_ebs") ))
	[ "$cap2" -ge "$need" ] || die "$1 is still too small after the resize ($cap2)"
}
guard "$BVOL"; grow_vol "$BVOL" "$bsize"
guard "$RVOL"; grow_vol "$RVOL" "$rsize"
# the first boot makes the settings volume, 34 LEB at least (80_mount_root)
if ! grep -qx cudy66_data /sys/class/ubi/ubi0_*/name 2>/dev/null; then
	avail=$(cat /sys/class/ubi/ubi0/avail_eraseblocks 2>/dev/null || echo 0)
	[ "$avail" -ge 34 ] || die "UBI has only $avail free eraseblocks left and the settings volume needs 34: settings would live in RAM. Nothing was written."
fi

bsha=$(sha256sum "$BOOTFS" | cut -c1-64)
rsha=$(sha256sum "$ROOTFS" | cut -c1-64)
say "board: $model"
say "bootfs $bsize bytes sha256 $(echo "$bsha" | cut -c1-16)  -> $BVOL"
say "rootfs $rsize bytes sha256 $(echo "$rsha" | cut -c1-16)  -> $RVOL"
say "running slot $RUNNING, committed $C1, writing slot $SLOT"

# --- write --------------------------------------------------------------------
guard "$BVOL"; guard "$RVOL"
say "writing bootfs"
ubiupdatevol "$BVOL" "$BOOTFS"
say "writing rootfs (takes a minute)"
ubiupdatevol "$RVOL" "$ROOTFS"
sync

say "verifying readback"
[ "$(head -c "$bsize" "$BVOL" | sha256sum | cut -c1-64)" = "$bsha" ] || die "bootfs readback mismatch — boot slot NOT changed"
[ "$(head -c "$rsize" "$RVOL" | sha256sum | cut -c1-64)" = "$rsha" ] || die "rootfs readback mismatch — boot slot NOT changed"

# --- select the slot --------------------------------------------------------------
if [ "$COMMIT" = yes ]; then
	bcm_bootstate "+$SLOT"
	say "slot $SLOT committed"
else
	# One-time boot, done by the loader (Broadcom TPL): slot $RUNNING stays
	# COMMITTED and the boot reason gets ACTIVATE (1); on the next reset the TPL
	# boots the NON-committed slot once and clears ACTIVATE. Committing $SLOT
	# as well would invert it: slot $RUNNING once, then $SLOT for good.
	echo 1 > /proc/bootstate/reset_reason
	rr=$(cat /proc/bootstate/reset_reason 2>/dev/null || true)
	# ffffffff: this boot was no software reset, the driver does not read the
	# register back (the write still sets bit 0)
	[ "$rr" = ffffffff ] || [ "$(( 0x${rr:-0} & 0xf ))" = 1 ] ||
		die "boot reason reads '$rr' after writing ACTIVATE; not rebooting (slot $RUNNING stays the boot slot)"
	say "slot $SLOT will boot ONCE; every reset after that returns to slot $RUNNING (committed). To keep it: cudy-trial-keep --yes on the new firmware"
fi
say "metadata after: COMMITTED=$(meta 1)"

if [ "$REBOOT" = yes ]; then
	say "rebooting; the new firmware appears in ~2 minutes as Wi-Fi 'CudyWR3600' / 12345678, 192.168.10.1"
	[ "$COMMIT" = yes ] || say "it is a trial: 15 minutes after boot the router goes back to slot $RUNNING unless you keep it, in LuCI or with cudy-trial-keep --yes"
	sync
	(sleep 1; reboot) >/dev/null 2>&1 &
else
	say "not rebooting (REBOOT=no)"
fi
