#!/bin/bash
# Build OpenWrt 25.12.7 with Linux 6.12.123 for the Cudy WR3600 (board R77),
# WR3600H (R69) and WR3600E (R82) in a podman container: one rootfs, a bootfs
# per board.
#
#   ./build.sh            container + fetch + prepare + world + images
#   ./build.sh container  build the container image (debian, pinned digest)
#   ./build.sh fetch      clone OpenWrt, the 25.12 port and the 24.10 port at
#                         their pinned commits, download the kernel, the
#                         port's release files and broadcom's phy firmware
#                         from asuswrt-merlin.ng into $WORK/dl (sha256-pinned)
#   ./build.sh prepare    stage the bcm6764 target (openwrt/stage.sh),
#                         feeds, .config
#   ./build.sh world      make download + make
#   ./build.sh images     bootfs, rootfs and checksums into $WORK/out
#
# Output: $WORK/out/{cudy-wr3600-bootfs-{r77,r69,r82}.itb,cudy-wr3600-rootfs.sq,
# install-on-router.sh,cudy-install.ts,packages.manifest,cudy-release,SHA256SUMS}.
# scripts/release.sh packs them. Every step but "container" runs inside the
# container; the host needs bash, podman and about 25 GB in $WORK.
#
# Environment: WORK (./work), JOBS (nproc), VER (/etc/cudy-release version,
# default from scripts/release.sh version), PODMAN_STORAGE (podman --root and
# --runroot under this directory instead of the user default), HZ (kernel
# timer frequency: 100, 250, 300 or 1000, default 1000 as tested),
# OPEN_WIFI (1 adds the open wi-fi driver, off until cudy_wifi_boot.main.driver
# is "open"; not for a release yet: the driver has run on one router alone),
# B43_URL (its git repository, an url or a local directory),
# SING_BOX (a sing-box binary of your own in place of the feed's),
# APK_SIGNING_KEY_FILE (prime256v1 private key in PEM for OpenWrt's package
# signing; without it OpenWrt makes a new one per work tree, and its public
# half in /etc/apk/keys differs between work trees).
set -euo pipefail

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
WORK=${WORK:-$HERE/work}
JOBS=${JOBS:-$(nproc 2>/dev/null || echo 4)}
IMAGE=localhost/cudy-wr3600e-build
OPEN_WIFI=${OPEN_WIFI:-0}
B43_URL=${B43_URL:-https://github.com/ellerotta/b43-next}

OPENWRT_URL=https://github.com/openwrt/openwrt.git
OPENWRT_TAG=v25.12.7
OPENWRT_COMMIT=9b2171e9c4934faed2e074f9075c26686b55b505
KVER=6.12.123
KSHA=392e4f76ff9c70efabf4dc6d35ed340934b8b8c58e1c02fe8e19c53d842d37d5
TP_URL=https://github.com/gfreenan755/cudy-wr3600-openwrt25
TP_COMMIT=42abc5a85fceca3b9204e85600303cc2a1399a9d
PORT_URL=https://github.com/nomorecoolnicknames/cudy-wr3600-openwrt
PORT_COMMIT=2f7fd6034e1b3a12c17e00777c0793fa957fd953
B43_COMMIT=51b4f0e38a1a9bf22d9fcfe1cc04a7e8b2c0cb28
REL_URL=$PORT_URL/releases/download/v2026-11-24-pre
WIFI_REL_URL=$PORT_URL/releases/download/v2026-09-17
MERLIN_COMMIT=20f8e49dde8953d0de96bc0301fe5cded77f6624
MERLIN_RAW=https://raw.githubusercontent.com/RMerl/asuswrt-merlin.ng/$MERLIN_COMMIT/release/src-rt-5.04behnd.4916

# file  sha256  url
SOURCES="
linux-$KVER.tar.xz $KSHA https://cdn.kernel.org/pub/linux/kernel/v6.x/linux-$KVER.tar.xz
rel-src.tar.gz 2f17e4a92aa8bac28f6001ff1855b5873af1bd980ee18abbb344a5930ccb46a6 $REL_URL/cudy-wr3600-6.6-src-2026-11-24.tar.gz
wifi-reference-rootfs.sq 0684a90947493c7733cecfd3f4f394fbd1fc0b50a88a00a51c1ccda2fa75b534 $WIFI_REL_URL/rootfs.sq
blackfin_b0_firmware.bin c63351f36034ceeeb77ad25679039b25df4d2c476667c7ed8e381194a7996fce $MERLIN_RAW/bcmdrivers/opensource/phy/firmware/blackfin_b0_firmware.bin
merlin16_shortfin_ucode_image.h 9ad95303685ba2595e38d3d024d919bdbd2417f48d27da04af271ccbcf44452d $MERLIN_RAW/bcmdrivers/opensource/phy/Serdes146Class/merlin16_shortfin_ucode_image.h
"

say() { printf '\n### %s\n' "$*"; }
die() { printf 'build.sh: %s\n' "$*" >&2; exit 1; }

podman_() {
	local s=()
	if [ -n "${PODMAN_STORAGE:-}" ]; then
		mkdir -p "$PODMAN_STORAGE/tmp"
		s=(--root "$PODMAN_STORAGE/root" --runroot "$PODMAN_STORAGE/run")
		TMPDIR=$PODMAN_STORAGE/tmp podman "${s[@]}" "$@"
	else
		podman "${s[@]}" "$@"
	fi
}

container() {
	say "container image $IMAGE"
	podman_ build -q -t "$IMAGE" -f "$HERE/container/Containerfile" "$HERE/container"
}

# run one step in the container: the repo read-only at /src, $WORK at /work.
# the fixed hostname and user keep the kernel's version string the same on
# every build host
in_container() {
	mkdir -p "$WORK"
	[ -n "${VER:-}" ] || VER=$("$HERE/scripts/release.sh" version)
	local key=()
	if [ -n "${APK_SIGNING_KEY_FILE:-}" ]; then
		[ -f "$APK_SIGNING_KEY_FILE" ] || die "APK_SIGNING_KEY_FILE $APK_SIGNING_KEY_FILE does not exist"
		key=(-v "$(realpath "$APK_SIGNING_KEY_FILE"):/run/apk-signing-key.pem:ro,Z" -e APK_KEY=/run/apk-signing-key.pem)
	fi
	local b43=()
	if [ -d "$B43_URL" ]; then
		b43=(-v "$(realpath "$B43_URL"):/run/b43-next:ro,Z" -e B43_URL=/run/b43-next)
	else
		b43=(-e B43_URL="$B43_URL")
	fi
	local box=()
	if [ -n "${SING_BOX:-}" ]; then
		[ -f "$SING_BOX" ] || die "SING_BOX $SING_BOX does not exist"
		box=(-v "$(realpath "$SING_BOX"):/run/sing-box:ro,Z" -e SING_BOX=/run/sing-box)
	fi
	podman_ run --rm --userns=keep-id --user "$(id -u):$(id -g)" --hostname wr3600e-build \
		-v "$HERE:/src:ro,Z" -v "$WORK:/work:Z" -w /work "${key[@]}" "${b43[@]}" "${box[@]}" \
		-e HOME=/work/home -e JOBS="$JOBS" -e VER="$VER" -e HZ="${HZ:-1000}" -e OPEN_WIFI="$OPEN_WIFI" -e CUDY_BUILD_CONTAINER=1 \
		"$IMAGE" bash /src/build.sh "$@"
}

clone() { # dir url commit [tag]
	if [ ! -d "$1/.git" ]; then
		rm -rf "$1"
		if [ -n "${4:-}" ]; then
			git clone -q --depth 1 --branch "$4" "$2" "$1" 2>/dev/null
		else
			git clone -q "$2" "$1"
		fi
	fi
	git -C "$1" cat-file -e "$3" 2>/dev/null || git -C "$1" fetch -q --depth 1 "$2" "$3"
	git -C "$1" -c advice.detachedHead=false checkout -q "$3"
	[ "$(git -C "$1" rev-parse HEAD)" = "$3" ] || die "$1 is not at $3"
}

fetch() {
	say "fetch into /work"
	mkdir -p dl
	echo "$SOURCES" | while read -r f sum url; do
		[ -n "$f" ] || continue
		if ! echo "$sum  dl/$f" | sha256sum -c --status 2>/dev/null; then
			curl -fsSL --retry 3 -o "dl/$f.part" "$url"
			mv "dl/$f.part" "dl/$f"
			echo "$sum  dl/$f" | sha256sum -c --quiet || die "$f: checksum mismatch"
		fi
		echo "ok  $f"
	done
	clone openwrt "$OPENWRT_URL" "$OPENWRT_COMMIT" "$OPENWRT_TAG"
	mkdir -p dl/openwrt
	if [ ! -L openwrt/dl ]; then
		[ ! -d openwrt/dl ] || mv openwrt/dl/* dl/openwrt/ 2>/dev/null || true
		rm -rf openwrt/dl
		ln -s ../dl/openwrt openwrt/dl
	fi
	clone owrt25 "$TP_URL" "$TP_COMMIT"
	clone port "$PORT_URL" "$PORT_COMMIT"
	echo "ok  openwrt $OPENWRT_COMMIT, owrt25 $TP_COMMIT, port $PORT_COMMIT"
	if [ "$OPEN_WIFI" = 1 ]; then
		clone b43-next "$B43_URL" "$B43_COMMIT"
		echo "ok  b43-next $B43_COMMIT"
	fi
}

prepare() {
	local driver=
	[ "$OPEN_WIFI" != 1 ] || driver=$B43_COMMIT
	say "stage the R82 target into /work/openwrt"
	KVER=$KVER KSHA=$KSHA VER=$VER HZ=$HZ OPENWRT_VERSION=${OPENWRT_TAG#v} OPENWRT_COMMIT=$OPENWRT_COMMIT TP_COMMIT=$TP_COMMIT PORT_COMMIT=$PORT_COMMIT \
		B43_COMMIT="$driver" \
		bash /src/openwrt/stage.sh
}

world() {
	say "openwrt world ($JOBS jobs)"
	cd openwrt
	make -j"$JOBS" download > ../logs/download.log 2>&1 || { tail -n 30 ../logs/download.log; die "make download failed (logs/download.log)"; }
	local start=$SECONDS
	if ! make -j"$JOBS" > ../logs/world.log 2>&1; then
		make -j1 V=s > ../logs/world-v.log 2>&1 || { tail -n 60 ../logs/world-v.log; die "make failed (logs/world-v.log)"; }
	fi
	echo "world: $((SECONDS - start)) s"
}

images() {
	say "images into /work/out"
	local bin=openwrt/bin/targets/bcm6764/generic K I=/work/img max=$((27 * 126976)) bsz b ts
	K=$(echo openwrt/build_dir/target-*/linux-bcm6764_generic/linux-"$KVER")
	[ -f "$K/arch/arm/boot/Image" ] || die "no kernel Image in $K; run ./build.sh world"
	rm -rf "$I" out
	mkdir -p "$I" out
	# LZMA SDK 4.65 -d23; the FIT layout is in tools/fit.ts
	openwrt/staging_dir/host/bin/lzma e "$K/arch/arm/boot/Image" "$I/Image.lzma" -d23 > /dev/null
	ts=$(git -C openwrt log -1 --format=%ct)
	for b in R77 R69 R82; do
		"$K/scripts/dtc/dtc" -I dts -O dtb -q -o "$I/$b.dtb" "/src/dts/fdt_96764SV1-612-$b.dts"
		bun /src/tools/fit.ts its "$I/Image.lzma" "$I/$b.dtb" "$ts" "$I/$b.its"
		"$K/scripts/dtc/dtc" -I dts -O dtb -q -o "out/cudy-wr3600-bootfs-${b,,}.itb" "$I/$b.its"
		bun /src/tools/fit.ts verify "out/cudy-wr3600-bootfs-${b,,}.itb" "$I/Image.lzma" "$I/$b.dtb"
		bsz=$(stat -c%s "out/cudy-wr3600-bootfs-${b,,}.itb")
		[ "$bsz" -le "$max" ] || die "$b bootfs is $bsz bytes, over 27 LEB ($max)"
		echo "bootfs $b: $bsz bytes, $(( (bsz + 126975) / 126976 )) of 27 LEB"
	done
	grep -a -m1 -o 'Linux version [^#]*#0 SMP [A-Za-z0-9: ]*' "$K/arch/arm/boot/Image"
	cp "$bin/openwrt-${OPENWRT_TAG#v}-bcm6764-generic-cudy_wr3600-v1-squashfs-rootfs.squashfs" out/cudy-wr3600-rootfs.sq
	cp "$bin/openwrt-${OPENWRT_TAG#v}-bcm6764-generic-cudy_wr3600-v1.manifest" out/packages.manifest
	unsquashfs -cat out/cudy-wr3600-rootfs.sq etc/cudy-release > out/cudy-release
	[ "$(sed -n 's/^version=//p' out/cudy-release)" = "$VER" ] ||
		die "the rootfs is not version $VER: run ./build.sh prepare world again"
	install -m 0644 /src/tools/install-on-router.sh /src/tools/cudy-install.ts out/
	(cd out && sha256sum cudy-wr3600-bootfs-r77.itb cudy-wr3600-bootfs-r69.itb cudy-wr3600-bootfs-r82.itb \
		cudy-wr3600-rootfs.sq install-on-router.sh cudy-install.ts \
		packages.manifest cudy-release > SHA256SUMS && cat SHA256SUMS)
}

if [ "${CUDY_BUILD_CONTAINER:-}" = 1 ]; then
	cd /work
	mkdir -p logs home
	case "$1" in
	fetch | prepare | world | images) "$1" ;;
	*) die "unknown step $1" ;;
	esac
	exit 0
fi

case "${1:-all}" in
container) container ;;
fetch | prepare | world | images) in_container "$1" ;;
all)
	container
	for s in fetch prepare world images; do in_container "$s"; done
	;;
*) sed -n '2,23p' "$0"; exit 2 ;;
esac
