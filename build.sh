#!/bin/bash
# Build the Cudy WR3600E (BCM96764/R82) images: OpenWrt 25.12 userspace on
# the community port's Linux 6.6 kernel, with the port's Wi-Fi shim and the
# stock Broadcom Wi-Fi blobs.
#
#   ./build.sh           everything below, in this order
#   ./build.sh fetch     downloads into $WORK/dl, every file sha256-pinned
#   ./build.sh prepare   the port at its pinned commit plus patches/, the
#                        port's release sources, cudywrd at its pinned commit
#   ./build.sh tools     host tools, the cross toolchain, the image builder
#   ./build.sh kernel    Linux $KVER with the port's patches and
#                        kernel/wr3600e_defconfig: layout probe, vmlinux,
#                        in-tree modules
#   ./build.sh modules   the port's drivers and the Wi-Fi shim, out of tree
#   ./build.sh rootfs    OpenWrt $OWRT from the image builder, plus our
#                        modules, the blobs, the port's files and ours
#   ./build.sh images    initramfs, the kernel Image with it, the bootfs FIT,
#                        the rootfs squashfs and the installer files
#
# Output: $WORK/out/{bootfs-wr3600e.itb,rootfs-wr3600e.sq,install-on-router.sh,
# update-from-release.sh,busybox-initramfs,packages.manifest,SHA256SUMS}.
#
# Needs: bash, git, curl, make, patch, pkg-config, a host C compiler, bc,
# bison, flex, libelf
# and openssl headers, zstd, cpio, modinfo, bun, GNU coreutils/sed/tar
# (Linux). Nothing runs as root. WORK defaults to ./work.
set -euo pipefail

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
WORK=${WORK:-$HERE/work}
JOBS=${JOBS:-$(nproc 2>/dev/null || echo 4)}
DL=$WORK/dl T=$WORK/tools SRC=$WORK/src PORT=$WORK/port OUT=$WORK/out
IB=$WORK/imagebuilder KB=$WORK/kbuild MODS=$WORK/modules ROOT=$WORK/rootfs

PORT_URL=https://github.com/nomorecoolnicknames/cudy-wr3600-openwrt
PORT_COMMIT=5f6668f84f6ab0e57275cb6283a896a7880979fc
REL_URL=$PORT_URL/releases/download/v2026-11-24-pre
REL_SRC=cudy-wr3600-6.6-src-2026-11-24
CUDYWRD_URL=https://github.com/ellerotta/cudywrd
CUDYWRD_COMMIT=71f29ad64a1a64d116db98ec32561beab2981e0a
TC_NAME=armv7-eabihf--glibc--stable-2021.11-1
# The newest 6.6.y the Wi-Fi shim fits: 6.6.140 and 6.6.142 change struct
# device, which the blob reads at fixed offsets (kernel/layout-probe).
KVER=6.6.139
OWRT=25.12.6
OWRT_URL=https://downloads.openwrt.org/releases/$OWRT/targets/armsr/armv7
IB_NAME=openwrt-imagebuilder-$OWRT-armsr-armv7.Linux-x86_64
PODKOP_URL=https://github.com/itdoginfo/podkop/releases/download/0.7.24
M3_URL=https://github.com/michioxd/luci-theme-material3/releases/download/0.1
BOOTFS_MAX=$((27 * 126976))

# file  sha256  url
SOURCES="
rel-bootfs-release.itb fd17fcd690e1aa6f141241667f252e87b4290a15a52077f719e1338a07ff5a35 $REL_URL/bootfs-release.itb
rel-rootfs.sq 29c0250ef1e740770560eaca922448488c097e48703257caa4071f87bd46e89f $REL_URL/rootfs.sq
$REL_SRC.tar.gz 2f17e4a92aa8bac28f6001ff1855b5873af1bd980ee18abbb344a5930ccb46a6 $REL_URL/$REL_SRC.tar.gz
linux-$KVER.tar.xz a7cd71371dae38ac94c6c332fe16391b83fe173158020e2ea1b37277f8f3d740 https://cdn.kernel.org/pub/linux/kernel/v6.x/linux-$KVER.tar.xz
$TC_NAME.tar.bz2 6d10f356811429f1bddc23a174932c35127ab6c6f3b738b768f0c29c3bf92f10 https://toolchains.bootlin.com/downloads/releases/toolchains/armv7-eabihf/tarballs/$TC_NAME.tar.bz2
$IB_NAME.tar.zst 6109c6719b04a62dfc244e0a9754ed7e06dfb7d45f9dad8bdd40d57d08527ee2 $OWRT_URL/$IB_NAME.tar.zst
podkop-0.7.24-r1.apk a444a784a7dc22b2ba17336b773f75b27861daf3fb358fea21b31935a975318e $PODKOP_URL/podkop-0.7.24-r1.apk
luci-app-podkop-0.7.24-r1.apk 96d662b2f19e514e3486e9cddf545af1ce104d518884e3c61e8f4030c6f52746 $PODKOP_URL/luci-app-podkop-0.7.24-r1.apk
luci-theme-material3-0.1-r20260703.apk 364a86701a59cef85c363c82b3feed81c205aed0b47426b4e980c98cd6918b8f $M3_URL/luci-theme-material3-0.1-r20260703.apk
xz-5.6.4.tar.gz 269e3f2e512cbd3314849982014dc199a7b2148cf5c91cedc6db629acdf5e09b https://github.com/tukaani-project/xz/releases/download/v5.6.4/xz-5.6.4.tar.gz
squashfs-tools-4.6.1.tar.gz 9c4974e07c61547dae14af4ed1f358b7d04618ae194e54d6be72ee126f0d2f53 https://github.com/plougher/squashfs-tools/archive/refs/tags/4.6.1.tar.gz
dtc-1.7.2.tar.gz f200e5ebd7afd20d4b3804a3085af0870fcf3c194f8d7f0f6985cf8bbb4ac0f4 https://cdn.kernel.org/pub/software/utils/dtc/dtc-1.7.2.tar.gz
"

# Everything with a timestamp inside gets the commit time, so two builds of
# one commit give the same bytes.
export SOURCE_DATE_EPOCH=${SOURCE_DATE_EPOCH:-$(git -C "$HERE" log -1 --format=%ct 2>/dev/null || date +%s)}
KBUILD_BUILD_TIMESTAMP="$(date -u -d "@$SOURCE_DATE_EPOCH" '+%Y-%m-%d %H:%M:%S')"
export KBUILD_BUILD_TIMESTAMP
export KBUILD_BUILD_USER=release KBUILD_BUILD_HOST=cudy-wr3600
VER=${VER:-0.0.0-dev}
CROSS=$T/$TC_NAME/bin/arm-buildroot-linux-gnueabihf-
KMAKE=(make -s -C "$SRC/linux-$KVER" O="$KB" ARCH=arm CROSS_COMPILE="$CROSS")
APK=$IB/staging_dir/host/bin/apk

say() { printf '\n### %s\n' "$*"; }
die() { printf 'build.sh: %s\n' "$*" >&2; exit 1; }

fetch() {
	say "fetch into $DL"
	mkdir -p "$DL"
	echo "$SOURCES" | while read -r f sum url; do
		[ -n "$f" ] || continue
		if ! echo "$sum  $DL/$f" | sha256sum -c --quiet 2>/dev/null; then
			# slow mirrors drop http/2 streams halfway; resume the part instead of starting over
			n=0
			until curl -fL --http1.1 --retry 5 --retry-all-errors --retry-delay 5 -C - -o "$DL/$f.part" "$url"; do
				n=$((n + 1)); [ "$n" -lt 4 ] || die "$f: download failed"
				sleep 10
			done
			mv "$DL/$f.part" "$DL/$f"
			echo "$sum  $DL/$f" | sha256sum -c --quiet || die "$f: checksum mismatch"
		fi
		echo "ok  $f"
	done
}

clone() { # url commit dir [local repo]
	rm -rf "$3"
	git clone -q "${4:-$1}" "$3"
	git -C "$3" -c advice.detachedHead=false checkout -q "$2"
	[ "$(git -C "$3" rev-parse HEAD)" = "$2" ] || die "$3 is not at $2"
}

prepare() {
	say "port at $PORT_COMMIT into $PORT"
	clone "$PORT_URL" "$PORT_COMMIT" "$PORT" "${PORT_REPO:-}"
	for p in "$HERE"/patches/*.patch; do
		git -C "$PORT" apply --whitespace=nowarn "$p" || die "$(basename "$p") does not apply"
		echo "applied  $(basename "$p")"
	done

	# The release binaries were built from the release source tarball, which
	# is newer than the published tree in places (enet, the shim): the
	# drivers and the shim come from there.
	say "port release sources into $SRC/rel"
	rm -rf "$SRC/rel"
	mkdir -p "$SRC/rel"
	tar -xzf "$DL/$REL_SRC.tar.gz" -C "$SRC/rel" --strip-components=1

	say "cudywrd at $CUDYWRD_COMMIT"
	clone "$CUDYWRD_URL" "$CUDYWRD_COMMIT" "$SRC/cudywrd" "${CUDYWRD_REPO:-}"
}

tools() {
	say "host tools into $T"
	mkdir -p "$T"
	cd "$T"
	[ -d "$TC_NAME" ] || tar xjf "$DL/$TC_NAME.tar.bz2"
	[ -d xz-5.6.4 ] || tar xzf "$DL/xz-5.6.4.tar.gz"
	[ -x local/bin/xz ] || (cd xz-5.6.4 && ./configure -q --prefix="$T/local" --disable-shared --disable-doc --disable-nls >/dev/null &&
		make -s -j"$JOBS" && make -s install)
	[ -d squashfs-tools-4.6.1 ] || tar xzf "$DL/squashfs-tools-4.6.1.tar.gz"
	[ -x local/bin/mksquashfs ] || (cd squashfs-tools-4.6.1/squashfs-tools &&
		make -s -j"$JOBS" XZ_SUPPORT=1 LZO_SUPPORT=0 LZ4_SUPPORT=0 ZSTD_SUPPORT=0 GZIP_SUPPORT=1 \
			EXTRA_CFLAGS="-I$T/local/include" EXTRA_LDFLAGS="-L$T/local/lib" >/dev/null &&
		make -s INSTALL_PREFIX="$T/local" install >/dev/null)
	[ -d dtc-1.7.2 ] || tar xzf "$DL/dtc-1.7.2.tar.gz"
	[ -x local/bin/dtc ] || (cd dtc-1.7.2 && make -s -j"$JOBS" NO_PYTHON=1 NO_YAML=1 \
		EXTRA_CFLAGS=-Wno-error=discarded-qualifiers dtc >/dev/null && install -D -m 0755 dtc "$T/local/bin/dtc")

	say "image builder $OWRT into $IB"
	if [ ! -x "$APK" ]; then
		rm -rf "$IB"
		mkdir -p "$IB"
		tar --zstd -xf "$DL/$IB_NAME.tar.zst" -C "$IB" --strip-components=1
	fi
}

kernel() {
	local K=$SRC/linux-$KVER P=$SRC/rel/kernel/port
	say "linux $KVER"
	if [ ! -f "$K/.cudy-patched" ]; then
		rm -rf "$K"
		tar -xJf "$DL/linux-$KVER.tar.xz" -C "$SRC"
		patch -d "$K" -p1 -s < "$P/bcm96764.patch"
		for p in "$HERE"/patches/kernel/*.patch; do
			patch -d "$K" -p1 -s < "$p" || die "$(basename "$p") does not apply to $KVER"
		done
		cp "$P/bcm96764sv1-min.dts" "$K/arch/arm/boot/dts/broadcom/"
		cp "$P/bcm96764_min_defconfig" "$K/arch/arm/configs/"
		touch "$K/.cudy-patched"
	fi
	# kernel/wr3600e_defconfig holds only the choices that differ from the
	# defaults (make savedefconfig). Symbols that describe the build host or
	# the compiler (CC_VERSION_TEXT, PAHOLE_VERSION, ...) are not in it, so
	# the check below is the same on every machine.
	mkdir -p "$KB"
	cp "$HERE/kernel/wr3600e_defconfig" "$KB/.config"
	"${KMAKE[@]}" olddefconfig
	"${KMAKE[@]}" savedefconfig
	if ! cmp -s "$HERE/kernel/wr3600e_defconfig" "$KB/defconfig"; then
		diff -u "$HERE/kernel/wr3600e_defconfig" "$KB/defconfig" || true
		die "the kernel config came out different from kernel/wr3600e_defconfig (diff above)"
	fi
	local cc
	cc=$(sed -n 's/^CONFIG_CC_VERSION_TEXT=//p' "$KB/.config")
	echo "compiler: $cc"
	case "$cc" in
	*"toolchains.bootlin.com-2021.11-1) 10.3.0"*) ;;
	*) die "not the pinned Bootlin toolchain: $cc" ;;
	esac
	"${KMAKE[@]}" -j"$JOBS" modules_prepare

	say "layout probe"
	rm -rf "$WORK/layout-probe"
	cp -r "$HERE/kernel/layout-probe" "$WORK/layout-probe"
	"${KMAKE[@]}" M="$WORK/layout-probe" layout-probe.o ||
		die "the native structures the Wi-Fi blob reads have moved (see kernel/layout-probe/layout-probe.c)"
	echo "struct device, wiphy and wireless_dev are where the blob expects them"

	say "vmlinux and in-tree modules"
	"${KMAKE[@]}" -j"$JOBS" vmlinux modules
}

modules() {
	say "out-of-tree modules into $MODS"
	rm -rf "$MODS"
	mkdir -p "$MODS"
	cp -r "$SRC/rel/port66" "$SRC/rel/bsp-6.6" "$MODS/"
	cp -r "$PORT/port66/r82wan" "$MODS/port66/"
	mod() { # dir [extra symbol files]
		echo "--- $1"
		"${KMAKE[@]}" M="$MODS/$1" KBUILD_EXTRA_SYMBOLS="${2:-}" -j"$JOBS" modules
	}
	mod port66/enet66
	mod port66/enet66b "$MODS/port66/enet66/Module.symvers"
	mod port66/vpcie66 "$MODS/port66/enet66/Module.symvers"
	mod port66/leds66
	mod bsp-6.6/compat
	mod port66/shim66 "$MODS/bsp-6.6/compat/Module.symvers $MODS/port66/enet66/Module.symvers"
	mod port66/reboot66
	mod port66/r82wan "$MODS/port66/enet66/Module.symvers"
	find "$MODS" -name '*.ko' -exec "${CROSS}strip" --strip-debug {} +
}

# modules the rootfs carries, by build path
our_modules() {
	local m
	for m in enet66/enet6764 enet66b/serdes6764 enet66b/extsw6764 leds66/leds-bca-cled \
	         vpcie66/vpcie66 shim66/h30_bpm_live shim66/h30_ubus_all shim66/h30_irqgate \
	         reboot66/reboot6764 r82wan/r82wan; do
		echo "$MODS/port66/$m.ko"
	done
	echo "$MODS/bsp-6.6/compat/bcm_shim.ko"
	ls "$KB"/net/netfilter/*.ko "$KB"/net/ipv4/netfilter/*.ko "$KB"/net/ipv6/netfilter/*.ko
	for m in net/wireless/cfg80211 net/llc/llc net/802/stp net/802/p8022 net/802/psnap \
	         net/bridge/bridge drivers/net/tun net/sched/sch_cake net/sched/sch_fq_codel \
	         net/sched/sch_htb net/ipv4/tcp_bbr net/ipv6/ipv6 drivers/net/slip/slhc \
	         drivers/net/ppp/ppp_generic drivers/net/ppp/pppox drivers/net/ppp/pppoe; do
		echo "$KB/$m.ko"
	done
}

provider_apk() { # out
	local d=$WORK/provider provides=
	rm -rf "$d"
	mkdir -p "$d/usr/share/doc/cudy-kmods"
	sed -n '/^[^#]/p' "$HERE/rootfs/kmod-provides.txt" | awk '{print $1}' > "$d/usr/share/doc/cudy-kmods/provides"
	provides=$(sed "s/\$/=$KVER-r1/" "$d/usr/share/doc/cudy-kmods/provides" | xargs)
	find "$d" -exec touch -h -d "@$SOURCE_DATE_EPOCH" {} +
	local as_root=
	if [ "$(id -u)" != 0 ]; then
		if unshare -r true 2>/dev/null; then as_root="unshare -r"; else as_root=fakeroot; fi
	fi
	$as_root "$APK" mkpkg --xattrs=no \
		--info "name:cudy-kmods" --info "version:$KVER-r1" --info "arch:noarch" \
		--info "description:Kernel modules of the WR3600E image (Linux $KVER, in /lib/modules/$KVER), standing in for the kmod packages" \
		--info "license:GPL-2.0-only" --info "origin:cudy-wr3600e" \
		--info "url:https://github.com/ellerotta/cudy-wr3600e" \
		--info "provides:$provides" \
		--files "$d" --output "$1"
}

rootfs() {
	say "local packages for the image builder"
	rm -rf "$IB/packages"
	mkdir -p "$IB/packages"
	cp "$DL"/podkop-0.7.24-r1.apk "$DL"/luci-app-podkop-0.7.24-r1.apk \
		"$DL"/luci-theme-material3-0.1-r20260703.apk "$IB/packages/"
	(cd "$SRC/cudywrd" && APK=$APK scripts/build-apk.sh "$IB/packages")
	provider_apk "$IB/packages/cudy-kmods-$KVER-r1.apk"
	# no SBOM of the image builder's own images: we only take its rootfs
	# tarball, and the SBOM script wants Perl modules that are not always there
	sed -i 's/^CONFIG_JSON_CYCLONEDX_SBOM=y/# CONFIG_JSON_CYCLONEDX_SBOM is not set/' "$IB/.config"
	# OpenWrt's kmod packages are built for another kernel and never load into
	# this one: no kmods feed in the build, and none on the router either
	sed -i '/\/kmods\//d' "$IB/repositories"

	say "OpenWrt $OWRT rootfs"
	# Off, as on the port: no firewall4 (cudywrd keeps its own nft tables),
	# packet_steering would fight cudywrd's RPS settings, the LAN dnsmasq is
	# cudywrd's, podkop starts sing-box itself, and the netifd wireless script
	# runs one hostapd per radio rather than the wpad service.
	rm -rf "$WORK/ib-out"
	# Skip the image builder's host prerequisite check: it asks for Perl
	# modules that an image build never uses (Fedora splits them out of perl),
	# and this image builder ignores FORCE=1.
	touch "$IB/staging_dir/host/.prereq-build"
	make -C "$IB" image PACKAGES="$(sed -n '/^[^#]/p' "$HERE/rootfs/packages.txt" | xargs)" \
		DISABLED_SERVICES="firewall packet_steering dnsmasq sing-box wpad" BIN_DIR="$WORK/ib-out"
	local tgz
	tgz=$(ls "$WORK"/ib-out/*-rootfs.tar.gz | head -n1)
	[ -f "$tgz" ] || die "the image builder made no rootfs tarball"
	make -s -C "$IB" manifest PACKAGES="$(sed -n '/^[^#]/p' "$HERE/rootfs/packages.txt" | xargs)" \
		> "$WORK/packages.manifest"
	rm -rf "$ROOT"
	mkdir -p "$ROOT"
	tar -xzf "$tgz" -C "$ROOT" --no-same-owner

	say "kernel modules"
	rm -rf "$ROOT"/lib/modules/*
	local KM=$ROOT/lib/modules/$KVER f dep miss=0
	mkdir -p "$KM" "$ROOT/lib/modules/blobs"
	while read -r f; do
		[ -f "$f" ] || die "missing module $f"
		install -m 0644 "$f" "$KM/"
	done < <(our_modules)
	for f in "$KM"/*.ko; do
		for dep in $(modinfo -F depends "$f" | tr ',' ' '); do
			[ -f "$KM/$dep.ko" ] || { echo "MISSING dependency: $(basename "$f") needs $dep"; miss=1; }
		done
	done
	[ "$miss" = 0 ] || die "the rootfs lacks module dependencies"

	say "from the port's release rootfs: Wi-Fi blobs, static tools, slot metadata"
	rm -rf "$WORK/rel-rootfs"
	"$T/local/bin/unsquashfs" -q -no-xattrs -d "$WORK/rel-rootfs" "$DL/rel-rootfs.sq" \
		lib/modules/blobs usr/bin/insmodf usr/bin/ubiwrite usr/bin/ubimkvol usr/bin/wl66ctl \
		usr/share/cudy >/dev/null
	cp -a "$WORK/rel-rootfs/lib/modules/blobs/." "$ROOT/lib/modules/blobs/"
	cp -a "$WORK"/rel-rootfs/usr/bin/{insmodf,ubiwrite,ubimkvol,wl66ctl} "$ROOT/usr/bin/"
	mkdir -p "$ROOT/usr/share/cudy"
	cp -a "$WORK"/rel-rootfs/usr/share/cudy/meta-committed{1,2}.bin "$ROOT/usr/share/cudy/"

	say "the port's files, the R82 additions, ours"
	cp -a "$SRC/rel/kernel/rootfs-overlay-release/." "$ROOT/"
	local O=$PORT/kernel/rootfs-overlay-release
	install -m 0755 "$O/lib/preinit/77_cudy_trial" "$O/lib/preinit/78_r82_wired" "$ROOT/lib/preinit/"
	install -m 0755 "$O/etc/uci-defaults/95-cudy-r82-leds" "$ROOT/etc/uci-defaults/"
	install -m 0755 "$O/usr/sbin/cudy-trial-keep" "$ROOT/usr/sbin/"
	install -m 0755 "$PORT/tools/install/update-from-release.sh" "$ROOT/usr/bin/"
	cp -a "$HERE/files/." "$ROOT/"
	# cudywrd brings the board up now; wifi66 stays as its fallback in
	# /etc/cudywrd/legacy, and the LAN dnsmasq is cudywrd's
	rm -f "$ROOT/etc/init.d/wifi66" "$ROOT"/etc/rc.d/[SK]*wifi66
	install -m 0755 "$ROOT/usr/libexec/cudywrd/dnsmasq-shim" "$ROOT/etc/init.d/dnsmasq"
	sed -i '/\/kmods\//d' "$ROOT/etc/apk/repositories.d/distfeeds.list"
	[ -L "$ROOT/etc/rc.d/S18cudywrd" ] || die "cudywrd is not enabled in the image"

	cat > "$ROOT/etc/cudy-release" <<-EOF
	version=$VER
	source=https://github.com/ellerotta/cudy-wr3600e
	kernel=$KVER
	openwrt=$OWRT
	target=armsr/armv7
	board=WR3600E (BCM96764/R82)
	wired=eth0 WAN = switch port 3 (eth1 VLAN 2), eth1 LAN1-3
	wifi=stock wl.ko (Broadcom 4.19 blob) via bcm_shim
	built=$(date -u -d "@$SOURCE_DATE_EPOCH" '+%Y-%m-%dT%H:%M:%SZ')
	EOF

	say "sanity"
	for f in lib/modules/blobs/wl.ko lib/modules/blobs/hnd.ko lib/modules/blobs/wlshared.ko \
	         usr/bin/insmodf usr/bin/wl66ctl usr/sbin/cudywrd lib/netifd/wireless/mac80211.sh \
	         etc/cudywrd/legacy/wifi66 usr/share/cudy/meta-committed2.bin; do
		[ -e "$ROOT/$f" ] || die "rootfs lacks $f"
	done
	# every module cudywrd's bring-up loads (and wifi66 as its fallback)
	for f in $(sed -n "/^const NET_MODULES/,/^];/p" "$ROOT/usr/share/ucode/cudywrd/boot.uc" | grep -o "'[a-z0-9_-]*'" | tr -d "'") \
	         reboot6764 enet6764 serdes6764 extsw6764 leds-bca-cled cfg80211 h30_ubus_all vpcie66 \
	         h30_irqgate bcm_shim h30_bpm_live r82wan; do
		[ -f "$KM/$f.ko" ] || die "rootfs lacks $f.ko, which cudywrd loads"
	done
	# cudy-kmods may only claim what is really there
	while read -r name mods; do
		case "$name" in ''|'#'*) continue ;; esac
		case "$mods" in '('*) continue ;; esac
		for f in $mods; do
			[ -f "$KM/$f.ko" ] || die "kmod-provides.txt: $name names $f.ko, which is not in the image"
		done
	done < "$HERE/rootfs/kmod-provides.txt"
	echo "rootfs: $(du -sh "$ROOT" | cut -f1) unpacked, $(ls "$KM" | wc -l) modules"
}

images() {
	local W=$WORK/img INITRD=$WORK/initramfs
	rm -rf "$W"
	mkdir -p "$W" "$OUT"

	say "initramfs"
	# the release initramfs' static busybox, unchanged
	bun "$HERE/tools/fit.ts" kernel "$DL/rel-bootfs-release.itb" "$W/rel-Image.lzma"
	"$IB/staging_dir/host/bin/lzma" d "$W/rel-Image.lzma" "$W/rel-Image" >/dev/null
	local off
	# tail and xz stop early by design here, so no pipefail in these pipes
	off=$(set +o pipefail; LC_ALL=C grep -obUaP '\xfd7zXZ\x00' "$W/rel-Image" | cut -d: -f1 | while read -r o; do
		# xz complains about the bytes after the stream: ignore its status;
		# and no grep -q, which would stop reading and fail the pipe
		if tail -c +$((o + 1)) "$W/rel-Image" | { "$T/local/bin/xz" -dc 2>/dev/null || true; } |
		   cpio -it --quiet 2>/dev/null | grep -x bin/busybox >/dev/null; then
			echo "$o"; break
		fi
	done)
	[ -n "$off" ] || die "no initramfs in the release kernel"
	rm -rf "$INITRD"
	mkdir -p "$INITRD"/{bin,dev,proc,sys,etc,sbin,tmp}
	(set +o pipefail; tail -c +$((off + 1)) "$W/rel-Image" | { "$T/local/bin/xz" -dc 2>/dev/null || true; } |
		(cd "$W" && cpio -idm --quiet bin/busybox 2>/dev/null))
	[ -x "$W/bin/busybox" ] || die "could not unpack busybox from the release initramfs"
	install -m 0755 "$W/bin/busybox" "$INITRD/bin/busybox"
	install -m 0755 "$W/bin/busybox" "$OUT/busybox-initramfs"
	for a in sh init echo uname cat dmesg mount ls ps free insmod; do
		ln -sf busybox "$INITRD/bin/$a"
	done
	local I=$SRC/rel/kernel/initramfs-release
	install -m 0755 "$I/init" "$INITRD/init"
	cp "$I/modules.order" "$I"/*.args "$INITRD/"
	while read -r m; do
		[ -n "$m" ] || continue
		cp "$(find "$MODS" -name "$m" | head -n1)" "$INITRD/$m"
	done < "$INITRD/modules.order"
	find "$INITRD" -exec touch -h -d "@$SOURCE_DATE_EPOCH" {} +

	say "kernel Image with the initramfs"
	"$SRC/linux-$KVER/scripts/config" --file "$KB/.config" \
		--set-str INITRAMFS_SOURCE "$INITRD $SRC/rel/kernel/initramfs.list" -e INITRAMFS_COMPRESSION_XZ
	"${KMAKE[@]}" olddefconfig
	"${KMAKE[@]}" -j"$JOBS" Image
	cpio -it --quiet < "$KB/usr/initramfs_data.cpio" > "$W/initramfs.list"
	for f in init modules.order bin/busybox enet6764.ko serdes6764.ko extsw6764.ko \
	         leds-bca-cled.ko dev/console dev/null proc sys; do
		grep -qx "$f" "$W/initramfs.list" || die "initramfs lacks $f"
	done

	say "bootfs-wr3600e.itb"
	"$IB/staging_dir/host/bin/lzma" e "$KB/arch/arm/boot/Image" "$W/Image.lzma" -d23 >/dev/null
	local DTC=$T/local/bin/dtc
	"$DTC" -I dts -O dtb -q -o "$W/r82.dtb" "$HERE/dts/fdt_96764SV1-66-R82.dts"
	cmp -s "$W/r82.dtb" "$HERE/dts/fdt_96764SV1-66-R82.dtb" || die "R82 .dts and .dtb differ"
	"$DTC" -I dtb -O dts -q "$DL/rel-bootfs-release.itb" > "$W/rel.its"
	bun "$HERE/tools/fit.ts" its "$W/rel.its" "$W/Image.lzma" "$W/r82.dtb" "$W/new.its"
	"$DTC" -I dts -O dtb -q -o "$OUT/bootfs-wr3600e.itb" "$W/new.its"
	bun "$HERE/tools/fit.ts" verify "$DL/rel-bootfs-release.itb" "$OUT/bootfs-wr3600e.itb" "$W/Image.lzma" "$W/r82.dtb"
	local bsz
	bsz=$(stat -c%s "$OUT/bootfs-wr3600e.itb")
	echo "bootfs-wr3600e.itb: $bsz bytes ($(( (bsz + 126975) / 126976 )) LEB, limit $BOOTFS_MAX)"
	[ "$bsz" -le "$BOOTFS_MAX" ] || die "bootfs exceeds 27 LEB"

	say "rootfs-wr3600e.sq"
	# timestamps: mksquashfs takes them from SOURCE_DATE_EPOCH
	rm -f "$OUT/rootfs-wr3600e.sq"
	"$T/local/bin/mksquashfs" "$ROOT" "$OUT/rootfs-wr3600e.sq" -comp xz -b 262144 \
		-all-root -no-xattrs -noappend -quiet -no-progress
	echo "rootfs-wr3600e.sq: $(stat -c%s "$OUT/rootfs-wr3600e.sq") bytes"

	install -m 0755 "$PORT/tools/install/install-on-router.sh" "$PORT/tools/install/update-from-release.sh" "$OUT/"
	cp "$WORK/packages.manifest" "$OUT/"
	(cd "$OUT" && sha256sum bootfs-wr3600e.itb rootfs-wr3600e.sq install-on-router.sh \
		update-from-release.sh busybox-initramfs packages.manifest > SHA256SUMS)
	cat "$OUT/SHA256SUMS"
}

case "${1:-all}" in
fetch) fetch ;;
prepare) prepare ;;
tools) tools ;;
kernel) kernel ;;
modules) modules ;;
rootfs) rootfs ;;
images) images ;;
all) fetch; prepare; tools; kernel; modules; rootfs; images ;;
*) sed -n '2,24p' "$0"; exit 2 ;;
esac
