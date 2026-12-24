#!/bin/bash
# Turn the output of ./build.sh into release files with a signed manifest.
#
#   scripts/release.sh version [TAG]   print the version for TAG (v25.12.7-1
#                                      -> 25.12.7-1: the OpenWrt release of
#                                      build.sh and our build number on it),
#                                      or a dev version of HEAD
#   scripts/release.sh pack [TAG]      fill $WORK/release from $WORK/out
#
# pack writes cudy-wr3600-bootfs-{r77,r69,r82}.itb, cudy-wr3600-rootfs.sq,
# install-on-router.sh, cudy-wr3600-sysupgrade-VERSION.tar, manifest.json(.sig)
# and SHA256SUMS to $WORK/release, and the release notes to
# $WORK/release-notes.md.
#
# The image has to be built with VER set to the same version (build.sh passes
# it through to /etc/cudy-release); pack checks that.
#
# Environment:
#   OTA_SIGNING_KEY_FILE  usign secret key. Required for a TAG; without it a
#                         dev build is left unsigned.
#   OTA_PUBKEY            key the signature must verify with (keys/ota.pub)
#   WORK                  as for build.sh (./work)
set -euo pipefail

USIGN_REPO=https://github.com/openwrt/usign.git
USIGN_COMMIT=c4c72b1b07945ee192361dc751291a7c98d6adcd

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
WORK=${WORK:-$HERE/work}
OUT=$WORK/out REL=$WORK/release
OTA_PUBKEY=${OTA_PUBKEY:-$HERE/keys/ota.pub}

IMAGES="cudy-wr3600-bootfs-r77.itb cudy-wr3600-bootfs-r69.itb cudy-wr3600-bootfs-r82.itb cudy-wr3600-rootfs.sq"

die() { printf 'release.sh: %s\n' "$*" >&2; exit 1; }

version() { # [tag]
	local base
	base=$(sed -n 's/^OPENWRT_TAG=v//p' "$HERE/build.sh")
	if [ -z "${1:-}" ]; then
		echo "$base-dev.$(git -C "$HERE" rev-parse --short=7 HEAD)"
	elif [[ $1 == "v$base-"* && ${1#"v$base-"} =~ ^[1-9][0-9]*$ ]]; then
		echo "${1#v}"
	else
		die "tag '$1' is not v$base-N (the OpenWrt release of build.sh and our build number)"
	fi
}

usign() {
	local bin=$WORK/tools/usign-$USIGN_COMMIT/usign src=$WORK/src/usign
	if [ ! -x "$bin" ]; then
		rm -rf "$src"
		git clone -q "$USIGN_REPO" "$src"
		git -C "$src" -c advice.detachedHead=false checkout -q "$USIGN_COMMIT"
		mkdir -p "${bin%/*}"
		(cd "$src" && cc -O2 -Wall -std=gnu99 -o "$bin" ed25519.c edsign.c f25519.c fprime.c sha512.c main.c base64.c)
	fi
	"$bin" "$@"
}

pack() { # [tag]
	local tag=${1:-} ver f inside built sys tar
	ver=$(version "$tag")
	[ -z "$tag" ] || [ -n "${OTA_SIGNING_KEY_FILE:-}" ] || die "a tagged release must be signed: set OTA_SIGNING_KEY_FILE"
	for f in $IMAGES install-on-router.sh cudy-release SHA256SUMS; do
		[ -f "$OUT/$f" ] || die "$OUT/$f missing; run ./build.sh first"
	done
	(cd "$OUT" && sha256sum -c --quiet SHA256SUMS) || die "$OUT does not match its SHA256SUMS"
	[ -z "$tag" ] || ! grep -q '^open_wifi=' "$OUT/cudy-release" || die "the image has the open wi-fi driver (OPEN_WIFI=1), which is not for a release"
	inside=$(sed -n 's/^version=//p' "$OUT/cudy-release")
	[ "$inside" = "$ver" ] || die "the image says version '$inside', expected '$ver' (build with VER=$ver)"

	rm -rf "$REL"
	mkdir -p "$REL"
	for f in $IMAGES install-on-router.sh; do cp "$OUT/$f" "$REL/"; done

	built=$(TZ=UTC0 git -C "$HERE" show -s --date=format-local:%Y-%m-%dT%H:%M:%SZ --format=%cd HEAD)
	sys=$WORK/sysupgrade tar=cudy-wr3600-sysupgrade-$ver.tar
	rm -rf "$sys"
	mkdir -p "$sys"
	for b in r77 r69 r82; do cp "$OUT/cudy-wr3600-bootfs-$b.itb" "$sys/bootfs-$b.itb"; done
	cp "$OUT/cudy-wr3600-rootfs.sq" "$sys/rootfs.sq"
	(cd "$sys" && sha256sum bootfs-r77.itb bootfs-r69.itb bootfs-r82.itb rootfs.sq > SHA256SUMS)
	tar -C "$sys" --format=ustar --owner=0 --group=0 --numeric-owner --mode=0644 \
		--mtime="@$(git -C "$HERE" show -s --format=%ct HEAD)" \
		-cf "$REL/$tar" bootfs-r77.itb bootfs-r69.itb bootfs-r82.itb rootfs.sq SHA256SUMS
	rm -rf "$sys"

	bun "$HERE/tools/mk-manifest.ts" "$REL" --version "$ver" ${tag:+--tag "$tag"} \
		--source-commit "$(git -C "$HERE" rev-parse HEAD)" \
		--built "$built"
	if [ -n "${OTA_SIGNING_KEY_FILE:-}" ]; then
		usign -S -m "$REL/manifest.json" -s "$OTA_SIGNING_KEY_FILE" -x "$REL/manifest.json.sig"
		usign -V -q -m "$REL/manifest.json" -p "$OTA_PUBKEY" -x "$REL/manifest.json.sig" ||
			die "manifest.json.sig does not verify with $OTA_PUBKEY: wrong secret key?"
		echo "signed: key $(usign -F -p "$OTA_PUBKEY")"
	else
		echo "not signed (no OTA_SIGNING_KEY_FILE)"
	fi
	(cd "$REL" && sha256sum $IMAGES install-on-router.sh "$tar" manifest.json > SHA256SUMS)

	{
		bun -e "console.log((await Bun.file('$REL/manifest.json').json()).changelog)"
		cat <<EOF

---

OpenWrt $(sed -n 's/^OPENWRT_TAG=v//p' "$HERE/build.sh") with Linux $(sed -n 's/^KVER=//p' "$HERE/build.sh") for the Cudy WR3600 (board R77), WR3600H (R69) and WR3600E (R82): one
rootfs for all three and a bootfs per board (\`cudy-wr3600-bootfs-r77.itb\`,
\`-r69.itb\`, \`-r82.itb\`), all in \`$tar\`. Every installer takes the
bootfs of the board it runs on and refuses another board's. The WR3600 and
WR3600H images are untested on this series. From stock, install with
\`cudy-install.ts\` from the tagged source. A router on an
OpenWrt 25.12 image of ours takes the tar through LuCI's "Flash new
firmware" or \`sysupgrade\`. Both are a one-time trial boot until you keep it. From the 24.10 images
(v0.1.x) use the two files with \`COMMIT=no update-from-release.sh\`, see
INSTALL.md.

\`manifest.json\` lists every file with size and sha256 and is signed with
usign (\`manifest.json.sig\`, key \`keys/ota.pub\`, fingerprint
$(usign -F -p "$OTA_PUBKEY")).

Everything is built from source by OpenWrt's build system, except the
proprietary Broadcom Wi-Fi blobs (wl.ko, hnd.ko, wlshared.ko) and the WR3600H's
blackfin PHY firmware. The blobs come from the rootfs of the 24.10 port's release
$(sed -n 's#^WIFI_REL_URL=.*/download/##p' "$HERE/build.sh") and are adapted to this kernel at build time by the
25.12 port's prepare_vendor_wifi.py (pinned input and ABI checks). The
firmware and the R82 serdes microcode are Broadcom's, unchanged, from
asuswrt-merlin.ng (https://github.com/RMerl/asuswrt-merlin.ng, commit
$(sed -n 's/^MERLIN_COMMIT=//p' "$HERE/build.sh"), bcmdrivers/opensource/phy). Sources:
OpenWrt $(sed -n 's/^OPENWRT_TAG=//p' "$HERE/build.sh"), the 25.12 port
($(sed -n 's/^TP_URL=//p' "$HERE/build.sh")), the 24.10 port and its release source
tarball, and this repository at the tag for everything we added.
EOF
	} > "$WORK/release-notes.md"
	echo "release files in $REL:"
	ls -l "$REL"
}

case "${1:-}" in
version) version "${2:-}" ;;
pack) pack "${2:-}" ;;
*) sed -n '2,21p' "$0"; exit 2 ;;
esac
