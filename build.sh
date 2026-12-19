#!/bin/bash
# Build the Cudy WR3600 (R77), WR3600H (R69) and WR3600E (R82) images on top of
# the community port: one rootfs for all three, a bootfs per board.
#
#   ./build.sh            fetch + prepare + tools + images
#   ./build.sh fetch      download the port's release, kernel, toolchain and
#                         host tool sources into $WORK/dl (all sha256-pinned)
#   ./build.sh prepare    clone the port at the pinned commit into
#                         $WORK/port, apply patches/, copy dts/, tools/, files/
#   ./build.sh tools      build xz, squashfs-tools and dtc into $WORK/tools,
#                         unpack the toolchain, prepare the 6.6.93 kernel tree
#   ./build.sh images     run the port's tools/build_r82_from_release.sh
#
# Output: $WORK/out/{cudy-wr3600-bootfs-{r77,r69,r82}.itb,cudy-wr3600-rootfs.sq,cudy-install.ts,
# install-on-router.sh,SHA256SUMS}. Builds the same bytes twice in a row.
#
# Needs: bash, git, curl, make, a host C compiler, bun, sha256sum, GNU
# coreutils/sed (Linux). Nothing runs as root. WORK defaults to ./work.
set -euo pipefail

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
WORK=${WORK:-$HERE/work}
JOBS=${JOBS:-$(nproc 2>/dev/null || echo 4)}
DL=$WORK/dl T=$WORK/tools SRC=$WORK/src PORT=$WORK/port OUT=$WORK/out

PORT_URL=https://github.com/nomorecoolnicknames/cudy-wr3600-openwrt
PORT_COMMIT=5f6668f84f6ab0e57275cb6283a896a7880979fc
REL_URL=$PORT_URL/releases/download/v2026-11-24-pre
TC_NAME=armv7-eabihf--glibc--stable-2021.11-1
KVER=6.6.93

# file  sha256  url
SOURCES="
rel-bootfs-release.itb fd17fcd690e1aa6f141241667f252e87b4290a15a52077f719e1338a07ff5a35 $REL_URL/bootfs-release.itb
rel-rootfs.sq 29c0250ef1e740770560eaca922448488c097e48703257caa4071f87bd46e89f $REL_URL/rootfs.sq
linux-$KVER.tar.xz 0d79ff359635e9f009f1e330deed5f3aefd8c452b80660bffdc504b877797719 https://cdn.kernel.org/pub/linux/kernel/v6.x/linux-$KVER.tar.xz
$TC_NAME.tar.bz2 6d10f356811429f1bddc23a174932c35127ab6c6f3b738b768f0c29c3bf92f10 https://toolchains.bootlin.com/downloads/releases/toolchains/armv7-eabihf/tarballs/$TC_NAME.tar.bz2
xz-5.6.4.tar.gz 269e3f2e512cbd3314849982014dc199a7b2148cf5c91cedc6db629acdf5e09b https://github.com/tukaani-project/xz/releases/download/v5.6.4/xz-5.6.4.tar.gz
squashfs-tools-4.6.1.tar.gz 9c4974e07c61547dae14af4ed1f358b7d04618ae194e54d6be72ee126f0d2f53 https://github.com/plougher/squashfs-tools/archive/refs/tags/4.6.1.tar.gz
dtc-1.7.2.tar.gz f200e5ebd7afd20d4b3804a3085af0870fcf3c194f8d7f0f6985cf8bbb4ac0f4 https://cdn.kernel.org/pub/software/utils/dtc/dtc-1.7.2.tar.gz
"

say() { printf '\n### %s\n' "$*"; }
die() { printf 'build.sh: %s\n' "$*" >&2; exit 1; }

fetch() {
	say "fetch into $DL"
	mkdir -p "$DL"
	echo "$SOURCES" | while read -r f sum url; do
		[ -n "$f" ] || continue
		if ! echo "$sum  $DL/$f" | sha256sum -c --quiet 2>/dev/null; then
			curl -fL --retry 3 -o "$DL/$f.part" "$url"
			mv "$DL/$f.part" "$DL/$f"
			echo "$sum  $DL/$f" | sha256sum -c --quiet || die "$f: checksum mismatch"
		fi
		echo "ok  $f"
	done
}

prepare() {
	say "port at $PORT_COMMIT into $PORT"
	rm -rf "$PORT"
	git clone -q "${PORT_REPO:-$PORT_URL}" "$PORT"
	git -C "$PORT" -c advice.detachedHead=false checkout -q "$PORT_COMMIT"
	[ "$(git -C "$PORT" rev-parse HEAD)" = "$PORT_COMMIT" ] || die "port is not at $PORT_COMMIT"
	for p in "$HERE"/patches/*.patch; do
		git -C "$PORT" apply --whitespace=nowarn "$p" || die "$(basename "$p") does not apply"
		echo "applied  $(basename "$p")"
	done
	# single copies live here; the patched build script expects them in the tree
	install -m 0644 "$HERE"/dts/fdt_96764SV1-66-R82.dts "$HERE"/dts/fdt_96764SV1-66-R82.dtb "$PORT/kernel/port/"
	mkdir -p "$PORT/tools/r82"
	install -m 0755 "$HERE"/tools/mk-r82-dtb.ts "$HERE"/tools/r82-build.ts "$HERE"/tools/cudy-install.ts "$PORT/tools/r82/"
	mkdir -p "$PORT/kernel/rootfs-overlay-r82"
	cp -R "$HERE"/files/. "$PORT/kernel/rootfs-overlay-r82/"
	echo "port tree ready: $PORT"
}

tools() {
	say "host tools into $T"
	mkdir -p "$T" "$SRC"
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

	say "linux $KVER with the port's patches and release config"
	cd "$SRC"
	if [ ! -d "linux-$KVER" ]; then
		tar xJf "$DL/linux-$KVER.tar.xz"
		K=$PORT/kernel/port
		(cd "linux-$KVER" &&
			patch -p1 -s < "$K/bcm96764.patch" &&
			patch -p1 -s < "$K/coherency-outer-shareable.patch" &&
			cp "$K/bcm96764.c" arch/arm/mach-bcm/bcm96764.c &&
			cp "$K/bcm96764sv1-min.dts" arch/arm/boot/dts/broadcom/bcm96764sv1-min.dts &&
			cp "$K/bcm96764_min_defconfig" arch/arm/configs/bcm96764_min_defconfig)
	fi
	mkdir -p "$WORK/kbuild"
	cp "$PORT/kernel/port/config-$KVER-bcm96764-shim" "$WORK/kbuild/.config"
	make -s -C "linux-$KVER" ARCH=arm CROSS_COMPILE="$T/$TC_NAME/bin/arm-buildroot-linux-gnueabihf-" \
		O="$WORK/kbuild" olddefconfig
	make -s -C "linux-$KVER" ARCH=arm CROSS_COMPILE="$T/$TC_NAME/bin/arm-buildroot-linux-gnueabihf-" \
		O="$WORK/kbuild" -j"$JOBS" modules_prepare
}

images() {
	say "images into $OUT"
	command -v bun >/dev/null || die "bun not found (https://bun.sh); the ELF/FIT checks need it"
	[ -x "$PORT/tools/build_r82_from_release.sh" ] || die "run ./build.sh prepare first"
	REL_ITB=$DL/rel-bootfs-release.itb REL_SQ=$DL/rel-rootfs.sq \
	KSRC=$SRC/linux-$KVER KBUILD=$WORK/kbuild \
	TC=$T/$TC_NAME/bin/arm-buildroot-linux-gnueabihf- \
	DTC=$T/local/bin/dtc MKSQ=$T/local/bin/mksquashfs UNSQ=$T/local/bin/unsquashfs XZ=$T/local/bin/xz \
	OUT=$OUT W=$WORK/r82 JOBS=$JOBS \
		"$PORT/tools/build_r82_from_release.sh"
}

case "${1:-all}" in
fetch) fetch ;;
prepare) prepare ;;
tools) tools ;;
images) images ;;
all) fetch; prepare; tools; images ;;
*) sed -n '2,18p' "$0"; exit 2 ;;
esac
