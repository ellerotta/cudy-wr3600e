#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-only
#
# Cudy WR3600 (BCM6764) platform hooks for sysupgrade / LuCI "Flash firmware".
#
# "Keep settings" is implicit here: configuration lives in the persistent
# overlay volume, which the upgrade leaves alone. sysupgrade -n (no backup
# archive, UPGRADE_BACKUP empty) wipes it, which is what a factory reset
# should do.

CUDY_VOL_NAME=cudy66_data
CUDY_FORCE_FILE=/tmp/cudy-sysupgrade.force

# sysupgrade's stage2 pivots into a ramfs and copies ONLY what is listed here
# (plus busybox and a fixed applet list, see /lib/upgrade/stage2). Without
# these the updater, ubi-utils and the slot metadata blobs are simply absent
# in stage2 - found while reviewing the first draft of this file.
# shellcheck disable=SC2034
RAMFS_COPY_BIN="/usr/sbin/ubiupdatevol /usr/sbin/ubirsvol /usr/sbin/ubiblock sha256sum head tr uname"
# shellcheck disable=SC2034
RAMFS_COPY_DATA="/usr/bin/update-from-release.sh /usr/share/cudy/metadata.sh /usr/share/cudy/meta-committed1.bin /usr/share/cudy/meta-committed2.bin "

cudy_vol_dev() {
	local v
	for v in /sys/class/ubi/ubi*_*; do
		[ -f "$v/name" ] || continue
		[ "$(cat "$v/name" 2>/dev/null)" = "$CUDY_VOL_NAME" ] || continue
		echo "/dev/$(basename "$v")"
		return 0
	done
	return 1
}

cudy_sysupgrade_opts() {
	local a
	CUDY_SU='' CUDY_SU_FORCE=0 CUDY_SU_TEST=0
	[ -r "/proc/$PPID/cmdline" ] || return 0
	while IFS= read -r a; do
		case "$a" in
		*/sysupgrade | sysupgrade) CUDY_SU=1 ;;
		-F | --force) [ -z "$CUDY_SU" ] || CUDY_SU_FORCE=1 ;;
		-T | --test) [ -z "$CUDY_SU" ] || CUDY_SU_TEST=1 ;;
		esac
	done <<EOT
$(tr '\000' '\n' < "/proc/$PPID/cmdline")
EOT
}

# sysupgrade's stage2 starts with kill_remaining (SIGTERM to everything).
# A hostapd whose AP is up then runs the blob's stop_ap, which hangs the SoC
# (bench 2026-09-09/12). Two guards, both from stage1 where the running system
# is still whole: (1) a watchdog deadline a few minutes ahead, so a hang
# resets the router into the slot it runs from instead of needing a power
# cycle; (2) hostapd is ended with SIGKILL first - the process dies without
# running its deinit path, the AP keeps beaconing without an authenticator
# until the reboot. Skipped for "sysupgrade --test" (TEST=1 in that shell).
cudy_prepare_for_stage2() {
	local now
	if [ ! -e /proc/bootstate/reset_reason ]; then
		set -- /lib/modules/*/cudy-bootstate.ko
		insmod "$1" 2>/dev/null || logger -t sysupgrade "cudy: insmod $1 failed, the upgrade will stop before it writes"
	fi
	now=$(cut -d. -f1 /proc/uptime)
	echo $((now + 420)) > /proc/bcm96764_wdt_kick_secs 2>/dev/null
	logger -t sysupgrade "cudy: watchdog deadline armed (+420 s), ending hostapd with SIGKILL before stage2"
	killall -9 hostapd 2>/dev/null
	return 0
}

platform_check_image() {
	local file="$1" rc

	[ "$#" -gt 1 ] && return 1
	[ -f "$file" ] || { echo "no such file: $file"; return 1; }

	cudy_sysupgrade_opts
	rc=0
	DRYRUN=1 COMMIT=no FORCE=$CUDY_SU_FORCE sh /usr/bin/update-from-release.sh "$file" || rc=$?
	if [ "$rc" = 2 ]; then
		notify_firmware_broken
		return 1
	fi
	[ "$rc" = 0 ] || [ "$CUDY_SU_FORCE" = 1 ] || return 1
	if [ "$CUDY_SU" = 1 ] && [ "$CUDY_SU_TEST" = 0 ]; then
		echo "$CUDY_SU_FORCE" > "$CUDY_FORCE_FILE"
		cudy_prepare_for_stage2
	fi
	[ "$rc" = 0 ]
}

platform_do_upgrade() {
	local file="$1" force dev i

	force=$(cat "$CUDY_FORCE_FILE" 2>/dev/null)
	rm -f "$CUDY_FORCE_FILE"
	[ "$force" = 1 ] || force=0

	UPD66_DETACHED=1 FORCE=$force COMMIT=no REBOOT=no sh /usr/bin/update-from-release.sh "$file" || {
		echo "the update stopped; rebooting into the running slot"
		return 1
	}

	# "Keep settings" reaches stage2 only as UPGRADE_BACKUP (the backup
	# archive procd was given); with sysupgrade -n it is empty and
	# SAVE_CONFIG is not exported at all (checked in 24.10.2 stage2/do_stage2).
	if [ -z "$UPGRADE_BACKUP" ]; then
		dev="$(cudy_vol_dev)" && {
			echo "wiping saved settings ($dev)"
			# stage2 has lazily unmounted /overlay; the volume stays busy
			# until the last reference to the old root is gone, which can
			# take a moment (the same window in which OpenWrt's NAND path
			# runs ubirmvol). Insist for a while, then say so and go on -
			# the settings are then simply kept, and "firstboot -y" clears
			# them from the running system.
			umount /overlay 2>/dev/null
			i=0
			until ubiupdatevol -t "$dev"; do
				i=$((i + 1))
				[ "$i" -lt 15 ] || {
					echo "WARNING: could not wipe $dev, settings are kept"
					break
				}
				sleep 1
			done
		}
	fi
	return 0
}

platform_copy_config() {
	# the persistent overlay already carries /etc across the upgrade
	return 0
}
