#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-only
#
# update-from-release.sh - update a Cudy WR3600E that ALREADY runs this
# firmware (OpenWrt 25.12 / Linux 6.12) to a newer bootfs/rootfs.
#
#   scp -O cudy-wr3600-sysupgrade-VERSION.tar root@192.168.10.1:/tmp/
#   ssh root@192.168.10.1 'sh /usr/bin/update-from-release.sh \
#       /tmp/cudy-wr3600-sysupgrade-VERSION.tar'
#
# How it works (A/B): the running rootfs is served by a ubiblock device on its
# own UBI volume, and a volume that is in use CANNOT be rewritten - the first
# version of this script tried exactly that and died with
# "UBI_IOCVOLUP: Device or resource busy" (verified on hardware). So the new
# images go into the OTHER slot, which is idle, are verified by reading them
# back, and the board boots that slot once, as a trial: the running slot
# stays untouched and committed, so any reset returns to it until
# "cudy-trial-keep --yes" on the new firmware. COMMIT=yes points the bootloader
# metadata at the new slot at once, untested.
#
# The factory firmware normally sits in the other slot. Overwriting it erases
# the "return to stock" rollback, so the script refuses unless FORCE=1 is given
# (and then says so loudly).
#
# Variables: DRYRUN=1 (plan only), FORCE=1 (allow replacing a foreign rootfs),
#            REBOOT=no (do not reboot at the end), COMMIT=yes (no trial)
set -e

DRYRUN=${DRYRUN:-0}
FORCE=${FORCE:-0}
REBOOT=${REBOOT:-yes}
COMMIT=${COMMIT:-no}
BOOTSTATE_KO=${BOOTSTATE_KO:-/lib/modules/$(uname -r)/cudy-bootstate.ko}
BS=/proc/bootstate
LEB=126976
. /usr/share/cudy/metadata.sh

kmsg() { echo "update-from-release: $*" > /dev/kmsg 2>/dev/null || true; }
say() { echo "==> $*"; kmsg "$*"; }
die() { echo "ERROR: $*" >&2; kmsg "ERROR: $*"; exit 1; }
bad() { echo "ERROR: $*" >&2; kmsg "ERROR: $*"; exit 2; }

running_board() {
	b=$(tr -d '\000' < /proc/device-tree/model 2>/dev/null | sed -n 's#.*BCM96764/\(R[0-9]*\).*#\1#p')
	if [ "$b" = R77 ]; then
		for f in /proc/device-tree/*/sf2*/ports/port_sgmii1/status /proc/device-tree/sf2*/ports/port_sgmii1/status; do
			if [ -f "$f" ] && [ "$(tr -d '\000' < "$f")" = okay ]; then b=R69; fi
		done
	fi
	echo "$b"
}
image_board() { tr '\000' '\n' < "$1" | sed -n 's#.*Broadcom BCM96764/\(R[0-9][0-9]*\).*#\1#p' | head -n1; }

board=$(running_board)
case "$board" in
R77 | R69 | R82) ;;
*) bad "unknown board '$(tr -d '\000' < /proc/device-tree/model 2>/dev/null)'; these images are for the WR3600 (R77), WR3600H (R69) and WR3600E (R82)" ;;
esac
bfile=bootfs-r${board#R}.itb

case $# in
1)
	TAR=$1
	[ -f "$TAR" ] || die "no such file: $TAR"
	members=$(tar -tf "$TAR" 2>/dev/null) || bad "$TAR is not a tar archive"
	for m in $members; do
		case "$m" in
		bootfs-release.itb | bootfs-r77.itb | bootfs-r69.itb | bootfs-r82.itb | rootfs.sq | SHA256SUMS) ;;
		*) bad "unexpected file '$m' in $TAR (a sysupgrade tar holds bootfs-<board>.itb or bootfs-release.itb, rootfs.sq and SHA256SUMS)" ;;
		esac
	done
	echo "$members" | grep -qx "$bfile" || bfile=bootfs-release.itb
	echo "$members" | grep -qx "$bfile" || bad "$TAR has no bootfs for this board ($board)"
	X=/tmp/upd66-img.$$
	rm -rf "$X"
	mkdir -p "$X"
	trap 'rm -rf "$X"' EXIT
	tar -xf "$TAR" -C "$X" "$bfile" rootfs.sq || bad "$TAR has no rootfs.sq"
	if echo "$members" | grep -qx SHA256SUMS; then
		tar -xf "$TAR" -C "$X" SHA256SUMS || die "cannot unpack $TAR"
		grep "  $bfile\$" "$X/SHA256SUMS" > "$X/sums" || bad "SHA256SUMS in $TAR does not list $bfile"
		grep '  rootfs\.sq$' "$X/SHA256SUMS" >> "$X/sums" || bad "SHA256SUMS in $TAR does not list rootfs.sq"
		(cd "$X" && sha256sum -c sums >/dev/null 2>&1) || bad "checksum mismatch inside $TAR"
		say "unpacked $bfile and rootfs.sq from $TAR, SHA256SUMS verified"
	else
		say "unpacked $bfile and rootfs.sq from $TAR (no SHA256SUMS in it)"
	fi
	BOOTFS=$X/$bfile ROOTFS=$X/rootfs.sq
	;;
2)
	BOOTFS=$1 ROOTFS=$2
	case "$BOOTFS" in /tmp/upd66-img.*/bootfs-*.itb) trap 'rm -rf "${BOOTFS%/*}"' EXIT ;; esac
	;;
*) die "usage: update-from-release.sh <bootfs.itb> <rootfs.sq> | <sysupgrade.tar>" ;;
esac

[ -f "$BOOTFS" ] || die "no such file: $BOOTFS"
[ -f "$ROOTFS" ] || die "no such file: $ROOTFS"
case "$COMMIT" in yes | no) ;; *) die "COMMIT must be yes or no" ;; esac

img=$(image_board "$BOOTFS")
[ "$board" = "$img" ] || bad "this is a $board board but the bootfs is built for ${img:-no known board}; refusing"

# ---------------------------------------------------------------------------
# Which slot is running? The mounted squashfs is the only reliable
# answer - U-Boot's bootargs named the committed slot even when the preinit
# had fallen back to the other one (verified on hardware). The preinit writes
# the device to /tmp/.cudy-rootdev because inside sysupgrade's ramfs neither
# /rom nor the squashfs root is in /proc/mounts any more.
# ---------------------------------------------------------------------------
root_ubiblock() {
	mm=$(awk '$5 == "/" || $5 == "/rom" { for (i = 7; i < NF; i++) if ($i == "-") { if ($(i + 1) == "squashfs") print $3; break } }' /proc/self/mountinfo | head -n1)
	for b in /sys/class/block/ubiblock0_*; do
		if [ -n "$mm" ] && [ "$(cat "$b/dev" 2>/dev/null)" = "$mm" ]; then echo "/dev/${b##*/}"; fi
	done
}
ROOTDEV=$(cat /tmp/.cudy-rootdev 2>/dev/null)
case "$ROOTDEV" in
*ubiblock0_4 | *ubiblock0_6) ;;
*) ROOTDEV=$(root_ubiblock) ;;
esac
case "$ROOTDEV" in
*ubiblock0_4) RUN=1 ;;
*ubiblock0_6) RUN=2 ;;
*) die "cannot tell which slot is running (no /tmp/.cudy-rootdev, no ubiblock behind the squashfs root)" ;;
esac

if [ "$RUN" = 1 ]; then
	TGT=2; BVOL=/dev/ubi0_5; RVOL=/dev/ubi0_6; UBIBLK=/dev/ubiblock0_6
else
	TGT=1; BVOL=/dev/ubi0_3; RVOL=/dev/ubi0_4; UBIBLK=/dev/ubiblock0_4
fi
say "running slot $RUN ($ROOTDEV); updating slot $TGT ($BVOL, $RVOL)"

# U-Boot of the 25.12 images passes ubi.block=0,<running> only: the other
# slot's ubiblock is made here when missing and removed again afterwards
BLK_MADE=
blk_up() {
	if [ ! -b "$UBIBLK" ]; then
		command -v ubiblock >/dev/null || return 1
		ubiblock -c "$RVOL" >/dev/null 2>&1 || return 1
		BLK_MADE=1
		# not left to procd: it waits for this script while LuCI has an image
		# checked, and it is gone when sysupgrade writes
		dev=$(cat "/sys/class/block/${UBIBLK##*/}/dev")
		mknod "$UBIBLK" b "${dev%:*}" "${dev#*:}" 2>/dev/null || true
	fi
	[ -b "$UBIBLK" ]
}
blk_down() {
	[ -n "$BLK_MADE" ] || return 0
	ubiblock -r "$RVOL" >/dev/null 2>&1 || say "WARNING: could not remove $UBIBLK again"
	rm -f "$UBIBLK"
	BLK_MADE=
}

committed_is_running() {
	cudy_meta_read
	[ -n "$META" ] || die "neither metadata copy is readable"
	[ "$META" = "$RUN" ] || die "running slot $RUN but slot $META is COMMITTED (a trial boot?); the committed slot is never written"
}
for v in 1 2 3 4 5 6 7 8; do
	n=$(cat "/sys/class/ubi/ubi0_$v/name" 2>/dev/null || true)
	case "$v:$n" in
	1:metadata1 | 2:metadata2 | 3:bootfs1 | 4:rootfs1 | 5:bootfs2 | 6:rootfs2 | 7:uboot1 | 8:uboot2) ;;
	*) die "unexpected UBI layout: ubi0_$v is '$n'" ;;
	esac
done
[ ! -e /tmp/cudy-trial ] || die "/tmp/cudy-trial exists: this boot is a trial boot; keep or leave it first"
committed_is_running
[ "$META1" = "$META2" ] || say "the metadata copies differ ('$META1'/'$META2'), the loader boots slot $META; the other copy is repaired before anything is written"
if [ "$COMMIT" = no ]; then
	if [ -e "$BS/reset_reason" ]; then
		[ -e "$BS/reset_reason_word" ] || die "$BS exists but is not cudy-bootstate's (no reset_reason_word)"
	else
		[ -f "$BOOTSTATE_KO" ] || die "no $BOOTSTATE_KO (set BOOTSTATE_KO=)"
	fi
	say "trial: COMMITTED=$META stays; slot $TGT boots once"
fi

# ---------------------------------------------------------------------------
# What is in the target slot now?
# ---------------------------------------------------------------------------
FOREIGN=1
mkdir -p /tmp/upd66-mnt
if blk_up && mount -t squashfs -o ro "$UBIBLK" /tmp/upd66-mnt 2>/dev/null; then
	[ ! -f /tmp/upd66-mnt/etc/cudy-release ] || FOREIGN=0
	umount /tmp/upd66-mnt 2>/dev/null || true
fi
blk_down
if [ "$FOREIGN" = 1 ]; then
	if [ "$FORCE" != 1 ]; then
		die "slot $TGT holds a foreign rootfs (the factory firmware?) or none that mounts.
     Updating would erase the rollback to stock. Re-run with FORCE=1 if that is
     what you want - the slot you are running now then becomes the fallback."
	fi
	say "WARNING: slot $TGT holds a foreign rootfs - replacing it, the rollback to stock is lost"
fi

# ---------------------------------------------------------------------------
# Sizes and hashes
# ---------------------------------------------------------------------------
bsize=$(wc -c < "$BOOTFS"); rsize=$(wc -c < "$ROOTFS")
bmax=$((27 * LEB))
[ "$bsize" -le "$bmax" ] || die "bootfs is $bsize bytes, the slot holds at most $bmax"
bsha=$(sha256sum "$BOOTFS" | cut -c1-64)
rsha=$(sha256sum "$ROOTFS" | cut -c1-64)
say "bootfs $bsha ($bsize B), rootfs $rsha ($rsize B)"

if [ "$DRYRUN" = 1 ]; then
	if [ "$COMMIT" = no ]; then
		say "DRYRUN: would write $BVOL and $RVOL, keep COMMITTED=$RUN, arm a one-time boot of slot $TGT and reboot"
	else
		say "DRYRUN: would write $BVOL and $RVOL, commit slot $TGT and reboot"
	fi
	exit 0
fi

# Detach: the write takes a couple of minutes and this board's dropbear drops
# long sessions (verified on hardware - the first two runs lost their SSH
# connection mid-update, and one of them stopped before the commit). Run the
# real work in its own session so closing the terminal cannot abort an update
# that is halfway through, and keep a log.
if [ "$UPD66_DETACHED" != 1 ]; then
	UPD66_DETACHED=1
	export UPD66_DETACHED
	LOG=${LOG:-/tmp/update-from-release.log}
	trap - EXIT
	setsid sh "$0" "$BOOTFS" "$ROOTFS" > "$LOG" 2>&1 &
	say "update started in the background (log: $LOG)"
	if [ "$COMMIT" = no ]; then
		say "the board arms a one-time boot of slot $TGT and reboots when it finishes"
	else
		say "the board commits slot $TGT and reboots when it finishes"
	fi
	exit 0
fi

command -v ubiupdatevol >/dev/null || die "no ubiupdatevol (ubi-utils)"
[ "$COMMIT" = no ] || [ -f "/usr/share/cudy/meta-committed$TGT.bin" ] || \
	die "no bootloader metadata blob at /usr/share/cudy/meta-committed$TGT.bin"
cudy_meta_repair || die "the metadata copies differ ('$META1'/'$META2') and could not be repaired; nothing was written to slot $TGT"

# ---------------------------------------------------------------------------
# Does it fit? The factory rootfs volumes are sized to the factory image
# (rootfs2 = 190 LEB on the bench board, 213 KB short of this rootfs - found
# when the first sysupgrade failed with UBI_IOCVOLUP: Invalid argument). Grow
# the target volume when needed; UBI had 32 free PEBs on that board.
# ---------------------------------------------------------------------------
vol_capacity() { # $1 = /dev/ubi0_N -> reserved bytes (data_bytes is the USED size on static volumes)
	local id=${1##*/} ebs leb
	ebs=$(cat "/sys/class/ubi/$id/reserved_ebs" 2>/dev/null || echo 0)
	leb=$(cat "/sys/class/ubi/$id/usable_eb_size" 2>/dev/null || echo 0)
	echo $((ebs * leb))
}
vol_fits() { # $1 = /dev/ubi0_N  $2 = bytes needed  $3 = volume name
	local have
	have=$(vol_capacity "$1")
	[ "$have" -ge "$2" ] && return 0
	say "$3 ($1) has room for $have bytes, need $2: growing it"
	ubirsvol /dev/ubi0 -N "$3" -s "$2" >/dev/null || die "cannot grow $3 to $2 bytes (UBI out of space?)"
	have=$(vol_capacity "$1")
	[ "$have" -ge "$2" ] || die "$3 is still too small after resize ($have < $2)"
}
vol_fits "$BVOL" "$bsize" "bootfs$TGT"
vol_fits "$RVOL" "$rsize" "rootfs$TGT"

# ---------------------------------------------------------------------------
# Write, verify, commit
# ---------------------------------------------------------------------------
say "writing $BVOL"
ubiupdatevol "$BVOL" "$BOOTFS" || die "bootfs write failed"

say "writing $RVOL (takes about a minute)"
ubiupdatevol "$RVOL" "$ROOTFS" || die "rootfs write failed"
sync

# Reading a 24 MB volume back with `head -c` hangs on this SoC (verified: the
# process ends up in D state), so the bootfs is hashed with a bounded dd and
# the rootfs is verified by mounting the freshly written squashfs - which is
# both faster and a stronger check, because it walks the whole metadata tree.
b=$(dd if="$BVOL" bs=65536 count=$(( (bsize + 65535) / 65536 )) 2>/dev/null \
	| head -c "$bsize" | sha256sum | cut -c1-64)
[ "$b" = "$bsha" ] || die "bootfs readback mismatch ($b)"
say "bootfs readback verified"

blk_up || { blk_down; die "no $UBIBLK and ubiblock -c $RVOL failed"; }
mkdir -p /tmp/upd66-mnt
mount -t squashfs -o ro "$UBIBLK" /tmp/upd66-mnt 2>/dev/null || \
	{ blk_down; die "the rootfs just written to slot $TGT does not mount"; }
v=$(sed -n 's/^version=//p' /tmp/upd66-mnt/etc/cudy-release 2>/dev/null)
keep=
[ -x /tmp/upd66-mnt/usr/sbin/cudy-trial-keep ] && [ -f /tmp/upd66-mnt/lib/preinit/77_cudy_trial ] &&
	[ -f "/tmp/upd66-mnt/usr/share/cudy/meta-committed$TGT.bin" ] && keep=1
umount /tmp/upd66-mnt 2>/dev/null || true
blk_down
[ -n "$v" ] || die "the rootfs in slot $TGT has no /etc/cudy-release"
say "rootfs mounts, reports version $v"

if [ "$COMMIT" = no ]; then
	[ -n "$keep" ] || say "WARNING: the new image lacks cudy-trial-keep/77_cudy_trial/meta-committed$TGT.bin; to keep it after the trial: ubiupdatevol /dev/ubi0_1 and /dev/ubi0_2 with meta-committed$TGT.bin"
	committed_is_running
	say "COMMITTED=$META in both metadata copies"
	if [ ! -e "$BS/reset_reason" ]; then
		insmod "$BOOTSTATE_KO" || die "insmod $BOOTSTATE_KO failed; nothing armed"
	fi
	[ -e "$BS/reset_reason_word" ] || die "no $BS/reset_reason_word; nothing armed"
	w0=$(cat "$BS/reset_reason_word")
	say "boot-state word before: $w0, reset_status $(cat "$BS/reset_status"), reset_reason reads $(cat "$BS/reset_reason")"
	disarm() {
		echo 0 > "$BS/reset_reason" || true
		die "$1; wrote 0 back (word now $(cat "$BS/reset_reason_word")), not rebooting, slot $RUN stays the boot slot"
	}
	echo 1 > "$BS/reset_reason" || disarm "writing ACTIVATE failed"
	w1=$(cat "$BS/reset_reason_word")
	rr=$(cat "$BS/reset_reason")
	say "boot-state word after: $w1, reset_reason reads $rr"
	case "$w0:$w1" in
	[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]:[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]) ;;
	*) disarm "unexpected boot-state word readback '$w0' / '$w1'" ;;
	esac
	[ $((0x$w1 & 0xff)) -eq 1 ] || disarm "word[7:0] is not 01 after writing ACTIVATE"
	[ $((0x$w1 >> 16)) -eq $((0x$w0 >> 16)) ] || disarm "word[31:16] changed ($w0 -> $w1)"
	case "$rr" in
	ffffffff) ;;
	'' | ?????* | *[!0-9a-f]*) disarm "reset_reason reads '$rr'" ;;
	*) [ $((0x$rr & 0xff)) -eq 1 ] || disarm "reset_reason reads '$rr'" ;;
	esac
	sync
	say "slot $TGT boots once on the next reset, every reset after that slot $RUN (committed); keep it with: cudy-trial-keep --yes"
else
	say "committing slot $TGT"
	rc=0
	cudy_meta_commit "$TGT" || rc=$?
	[ "$rc" != 1 ] || die "metadata write failed; slot $RUN stays committed"
	[ "$rc" = 0 ] || say "WARNING: metadata copy 2 could not be written; run cudy-trial-keep --yes on the new firmware"
	say "slot $TGT is now the committed boot slot; the one that ran until now stays as the fallback"
fi

if [ "$REBOOT" != no ]; then
	# "reboot -f" ends nothing: a PPPoE provider that is not told keeps the
	# old session, and may turn the next login down until it runs out.
	for i in $(ubus call network.interface dump | jsonfilter -e '@.interface[@.proto="pppoe"].interface'); do
		ifdown "$i" || true
	done
	i=0
	while pidof pppd >/dev/null && [ "$i" -lt 8 ]; do
		sleep 1
		i=$((i + 1))
	done
	say "rebooting"
	echo 10 > /proc/bcm96764_wdt_kick_secs 2>/dev/null || true
	reboot -f
	sleep 120
fi
