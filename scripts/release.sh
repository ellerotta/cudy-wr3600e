#!/bin/bash
# Turn the output of ./build.sh into release files with a signed manifest.
#
#   scripts/release.sh version [TAG]   print the version for TAG (v1.2.3 ->
#                                      1.2.3), or a dev version of HEAD
#   scripts/release.sh pack [TAG]      fill $WORK/release from $WORK/out
#
# pack writes bootfs-wr3600e.itb, rootfs-wr3600e.sq, install-on-router.sh,
# cudy-wr3600e-sysupgrade-VERSION.tar, manifest.json(.sig) and SHA256SUMS to
# $WORK/release, and the release notes to $WORK/release-notes.md.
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

# Oldest cudywrd that understands this manifest format and these images.
MIN_CUDYWRD=0.1.0
USIGN_REPO=https://github.com/openwrt/usign.git
USIGN_COMMIT=c4c72b1b07945ee192361dc751291a7c98d6adcd

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
WORK=${WORK:-$HERE/work}
OUT=$WORK/out REL=$WORK/release
OTA_PUBKEY=${OTA_PUBKEY:-$HERE/keys/ota.pub}

die() { printf 'release.sh: %s\n' "$*" >&2; exit 1; }

version() { # [tag]
	case "${1:-}" in
	"") echo "0.0.0-dev.$(git -C "$HERE" rev-parse --short=7 HEAD)" ;;
	v[0-9]*.[0-9]*.[0-9]*) echo "${1#v}" ;;
	*) die "tag '$1' is not vX.Y.Z[-pre]" ;;
	esac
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
	for f in bootfs-wr3600e.itb rootfs-wr3600e.sq install-on-router.sh; do
		[ -f "$OUT/$f" ] || die "$OUT/$f missing; run ./build.sh first"
	done
	inside=$("$WORK/tools/local/bin/unsquashfs" -cat "$OUT/rootfs-wr3600e.sq" etc/cudy-release | sed -n 's/^version=//p')
	[ "$inside" = "$ver" ] || die "the image says version '$inside', expected '$ver' (build with VER=$ver)"

	rm -rf "$REL"
	mkdir -p "$REL"
	cp "$OUT/bootfs-wr3600e.itb" "$OUT/rootfs-wr3600e.sq" "$OUT/install-on-router.sh" "$REL/"

	built=$(TZ=UTC0 git -C "$HERE" show -s --date=format-local:%Y-%m-%dT%H:%M:%SZ --format=%cd HEAD)
	sys=$WORK/sysupgrade tar=cudy-wr3600e-sysupgrade-$ver.tar
	rm -rf "$sys"
	mkdir -p "$sys"
	cp "$OUT/bootfs-wr3600e.itb" "$sys/bootfs-release.itb"
	cp "$OUT/rootfs-wr3600e.sq" "$sys/rootfs.sq"
	(cd "$sys" && sha256sum bootfs-release.itb rootfs.sq > SHA256SUMS)
	tar -C "$sys" --format=ustar --owner=0 --group=0 --numeric-owner --mode=0644 \
		--mtime="@$(git -C "$HERE" show -s --format=%ct HEAD)" \
		-cf "$REL/$tar" bootfs-release.itb rootfs.sq SHA256SUMS
	rm -rf "$sys"

	bun "$HERE/tools/mk-manifest.ts" "$REL" --version "$ver" ${tag:+--tag "$tag"} \
		--source-commit "$(git -C "$HERE" rev-parse HEAD)" \
		--built "$built" \
		--min-cudywrd "$MIN_CUDYWRD"
	if [ -n "${OTA_SIGNING_KEY_FILE:-}" ]; then
		usign -S -m "$REL/manifest.json" -s "$OTA_SIGNING_KEY_FILE" -x "$REL/manifest.json.sig"
		usign -V -q -m "$REL/manifest.json" -p "$OTA_PUBKEY" -x "$REL/manifest.json.sig" ||
			die "manifest.json.sig does not verify with $OTA_PUBKEY: wrong secret key?"
		echo "signed: key $(usign -F -p "$OTA_PUBKEY")"
	else
		echo "not signed (no OTA_SIGNING_KEY_FILE)"
	fi
	(cd "$REL" && sha256sum bootfs-wr3600e.itb rootfs-wr3600e.sq install-on-router.sh "$tar" manifest.json > SHA256SUMS)

	{
		bun -e "console.log((await Bun.file('$REL/manifest.json').json()).changelog)"
		cat <<EOF

---

Images for the Cudy WR3600E (board R82) only. \`$tar\` holds both images in
one file. From stock, install it with \`cudy-install.ts --no-commit\` from the
tagged source. A WR3600E that already runs one of our images with the
one-file support takes it through LuCI's "Flash new firmware" or
\`sysupgrade\`, as a one-time trial boot. See INSTALL.md. Do not use the
port's GitHub updater page or \`cudy-update install\` on a WR3600E.

\`manifest.json\` lists every file with size and sha256 and is signed with
usign (\`manifest.json.sig\`, key \`keys/ota.pub\`, fingerprint
$(usign -F -p "$OTA_PUBKEY")).

The kernel and initramfs in the bootfs, and the Wi-Fi shim and the
proprietary Broadcom Wi-Fi blobs (wl.ko, hnd.ko, wlshared.ko) in the rootfs,
are the upstream port's release files from
$(sed -n 's#^REL_URL=.*/download/##p' "$HERE/build.sh"), unmodified. Source
for the open parts: the upstream repository and the source tarball in that
release. Source for everything we added: this repository at the tag.
EOF
	} > "$WORK/release-notes.md"
	echo "release files in $REL:"
	ls -l "$REL"
}

case "${1:-}" in
version) version "${2:-}" ;;
pack) pack "${2:-}" ;;
*) sed -n '2,19p' "$0"; exit 2 ;;
esac
