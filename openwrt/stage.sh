#!/bin/bash
# stage the WR3600 (R77), WR3600H (R69) and WR3600E (R82) image into /work/openwrt; run by ./build.sh prepare in the container
set -euo pipefail
S=/src/openwrt
O=/work/openwrt
TP=/work/owrt25
PT=/work/port
DL=/work/dl
T=$O/target/linux/bcm6764
P=$O/package/cudy-wr3600
L=/work/logs
die() { printf 'stage.sh: %s\n' "$*" >&2; exit 1; }

git -C "$O" reset -q --hard "$OPENWRT_COMMIT"
git -C "$O" clean -q -fd -- target package include scripts config toolchain tools
rm -rf "$T" "$P"
# the image takes the highest version it finds here, also one that another branch left
rm -f "$O"/bin/packages/*/base/*cudy-*.apk "$O"/bin/targets/*/*/packages/*cudy-*.apk
git -C "$TP" reset -q --hard "$TP_COMMIT"
git -C "$TP" clean -q -fdx
git -C "$PT" reset -q --hard "$PORT_COMMIT"
git -C "$PT" clean -q -fdx

touch -d "@$(git -C "$O" log -1 --format=%ct)" "$O/scripts/get_source_date_epoch.sh"
G=$O/target/linux/generic
sed -i -e "s/^LINUX_VERSION-6\.12 = .*/LINUX_VERSION-6.12 = .${KVER##*.}/" \
	-e "s/^LINUX_KERNEL_HASH-6\.12\.[0-9]* = .*/LINUX_KERNEL_HASH-$KVER = $KSHA/" "$G/kernel-6.12"
grep -qx "LINUX_KERNEL_HASH-$KVER = $KSHA" "$G/kernel-6.12" || die "kernel-6.12 not pinned"
cp "$DL/linux-$KVER.tar.xz" "$O/dl/"

for p in "$S"/patches/*.patch; do
	git -C "$TP" apply "$p" || die "$(basename "$p") does not apply to the 25.12 port"
done
K=$TP/kernel/independent
TO=$K/openwrt
mkdir -p "$T/files/arch/arm/mach-bcm" "$T/files/arch/arm/boot/dts/broadcom"
cp -R "$S/kernel/bcm6764/." "$T/"
cp "$K/0001-cudy-wr3600-board.patch" "$T/patches-6.12/100-cudy-wr3600-board.patch"
cp "$K/0004-bcm6764-outer-shareable.patch" "$T/patches-6.12/105-bcm6764-outer-shareable.patch"
cp "$TO"/wifi-patches-6.12/*.patch "$T/patches-6.12/"
cp "$TP/kernel/port/66-patched/arch/arm/mach-bcm/bcm96764.c" "$T/files/arch/arm/mach-bcm/"
patch -s --batch --no-backup-if-mismatch -d "$T/files" -p1 < "$K/0003-bcm6764-ccb-before-smp.patch"
cp /src/dts/fdt_96764SV1-612-R82.dts "$T/files/arch/arm/boot/dts/broadcom/bcm96764-cudy.dts"
cat "$S/kernel/config-$KVER" >> "$T/config-6.12"
case $HZ in
1000) ;;
100 | 250 | 300)
	sed -i -e '/^CONFIG_HZ=/d' -e '/^CONFIG_HZ_[0-9]*=y$/d' -e '/^# CONFIG_HZ_[0-9]* is not set$/d' "$T/config-6.12"
	printf 'CONFIG_HZ=%s\nCONFIG_HZ_%s=y\n' "$HZ" "$HZ" >> "$T/config-6.12"
	;;
*) die "HZ=$HZ: 100, 250, 300 or 1000" ;;
esac
if [ -n "${APK_KEY:-}" ]; then
	install -m 0600 "$APK_KEY" "$O/private-key.pem"
	openssl ec -in "$O/private-key.pem" -pubout -out "$O/public-key.pem" 2>/dev/null || die "APK_SIGNING_KEY_FILE is not an EC private key"
fi
cp -R "$S/files/." "$T/base-files/"
printf '%s\n' r82-cudy66-data > "$T/base-files/etc/cudy-storage-mode"
sed 's/^\tplatform_do_upgrade "\$IMAGE"$/\tplatform_do_upgrade "$IMAGE" || {\n\t\tv "Upgrade failed. Rebooting."\n\t\tsync\n\t\treboot -f\n\t\texit 1\n\t}/' \
	"$O/package/base-files/files/lib/upgrade/do_stage2" > "$T/base-files/lib/upgrade/do_stage2"
chmod 0755 "$T/base-files/lib/upgrade/do_stage2"
grep -q 'Upgrade failed. Rebooting.' "$T/base-files/lib/upgrade/do_stage2" || die "do_stage2: platform_do_upgrade call not found"
mkdir -p "$T/base-files/usr/share/cudy"
for s in 1 2; do
	r=$(mktemp)
	printf 'COMMITTED=%s\0VALID=1,2\0SEQ=1,2\0\0' "$s" > "$r"
	truncate -s 252 "$r"
	{ printf '\000\001\000\000\000\001\000\000'; gzip -c < "$r" | tail -c 8 | head -c 4; cat "$r"; } > "$T/base-files/usr/share/cudy/meta-committed$s.bin"
	truncate -s 1280 "$T/base-files/usr/share/cudy/meta-committed$s.bin"
	rm "$r"
done
(cd "$T/base-files/usr/share/cudy" && sha256sum -c --quiet) <<'EOF'
facfd60ab2462a07ee251a7f6b329a2a7bfb22d784e66909b3ff220d03e3168a  meta-committed1.bin
39fa3f193552e3c789a9cb08a178b9a66300cf9e7728daecad07b51f9fb64ff3  meta-committed2.bin
EOF

# downloads.openwrt.org has no bcm6764 target: apk update would fail on its feed
grep -q "echo '%U/targets/%S/packages/packages.adb'; " "$O/include/feeds.mk" || die "feeds.mk: target feed not found"
sed -i "/echo '%U\/targets\/%S\/packages\/packages.adb'; /d" "$O/include/feeds.mk"

F=$O/package/system/fstools
sed -i 's/^PKG_RELEASE:=1$/PKG_RELEASE:=2/' "$F/Makefile"
grep -qx 'PKG_RELEASE:=2' "$F/Makefile" || die "fstools: PKG_RELEASE:=1 not found"
mkdir -p "$F/patches"
cp "$S"/fstools/*.patch "$F/patches/"

H=$O/package/network/services/hostapd
sed -i 's/^PKG_RELEASE:=11$/PKG_RELEASE:=12/' "$H/Makefile"
grep -qx 'PKG_RELEASE:=12' "$H/Makefile" || die "hostapd: PKG_RELEASE:=11 not found"
cp "$S"/hostapd/*.patch "$H/patches/"

I=$O/package/network/utils/iwinfo
sed -i 's/^PKG_RELEASE:=1$/PKG_RELEASE:=2/' "$I/Makefile"
grep -qx 'PKG_RELEASE:=2' "$I/Makefile" || die "iwinfo: PKG_RELEASE:=1 not found"
cp "$S"/iwinfo/*.patch "$I/patches/"

mkdir -p "$P"
for d in cudy-ethernet cudy-radio-bus cudy-native-cfg80211 cudy-signed-regdb cudy-wifi-compat cudy-wifi-vendor \
	cudy-wifi-tools cudy-wifi-settings; do
	cp -R "$TO/package/$d" "$P/"
done
R=$P/cudy-radio-bus/src
mkdir -p "$R/enet66" "$R/vpcie66"
cp "$TP/port66/enet66/enet6764.h" "$R/enet66/"
cp "$TP"/port66/vpcie66/{vpcie66.c,vpcie66.h} "$TP"/port66/shim66/{h30_irqgate.c,h30_ubus_all.c} "$R/vpcie66/"
W=$P/cudy-wifi-compat/src
mkdir -p "$W/bsp-6.6" "$W/port66/enet66" "$W/probes"
cp -R "$TP/bsp-6.6/compat" "$W/bsp-6.6/"
cp -R "$TP/port66/vpcie66" "$TP/port66/shim66" "$W/port66/"
printf 'obj-m += h30_rx_snapshot.o h30_bpm_live.o\nccflags-y += -I$(src)/../../bsp-6.6/compat\n' > "$W/port66/shim66/Kbuild"
cp "$TP/port66/enet66/enet6764.h" "$W/port66/enet66/"
cp "$K/probes/wifi_layout.c" "$W/probes/"
printf 'obj-m += wifi_layout.o\n' > "$W/probes/Makefile"
printf '#define CUDY_RUNTIME_NVRAM 1\n' > "$W/bsp-6.6/compat/shim_nvram_seed.h"
printf '# Identity is provisioned on the target router.\n' > "$P/cudy-wifi-compat/files/cudy-wifi-board"
mkdir -p "$P/cudy-wifi-tools/src"
cp "$TP/tools/wl66ctl.c" "$P/cudy-wifi-tools/src/"
V=$P/cudy-wifi-vendor/src
mkdir -p "$V/reference"
cp "$TP"/tools/{prepare_vendor_wifi.py,check_vendor_wifi.py,modvermagic.py,module_header_fix.py} "$V/"
for m in wlshared hnd wl; do
	unsquashfs -cat "$DL/wifi-reference-rootfs.sq" "lib/modules/blobs/$m.ko" > "$V/reference/$m.ko"
done
(cd "$V/reference" && sha256sum -c --quiet) <<'EOF'
695dd825aa0ed22fa61430f75177e08bb737466e2da159dba702de0a7b971523  wlshared.ko
7e657377bf7bc9acbd509611dbf74b78dcb235169fc9d0bbb5484fdacb3288d6  hnd.ko
2f00b3a52787325d3c4148469871516e1f93b9fef74110d431257d1e2ff8f7b5  wl.ko
EOF
rm -f "$O"/tmp/.targetinfo "$O"/tmp/.config-target.in "$O"/tmp/.packageinfo "$O"/tmp/.config-package.in
cat > "$T/base-files/etc/cudy-release" <<EOF
version=$VER
openwrt=$OPENWRT_VERSION
kernel=$KVER
target=bcm6764/generic
boards=R77 R69 R82
wired=WR3600/R77: eth0 WAN (gphy, sf2 port 0), eth1 LAN; WR3600H/R69: eth0 WAN (2.5G cascade, sf2 port 6, cudy-h-wan), eth1 LAN; WR3600E/R82: eth0 = eth1 VLAN 2 (switch port 3), eth1 LAN1-3 (cudy-e-wan); all on cudy-eth
wifi=stock wl.ko (Broadcom 4.19 blob) via bcm_shim, kmod-cudy-wifi-vendor
source=https://github.com/ellerotta/cudy-wr3600e
EOF

git -C "$PT" apply "$S/port66-6.12.patch"
E=$P/cudy-ethernet/src
rm -f "$E"/*.c "$E"/*.h
cp "$PT"/port66/enet66/{enet6764.h,pmc6764.c,sf2_6764.c,sysport6764.c} "$E/"
cp "$PT"/port66/enet66b/{enet66b.h,serdes6764.c,extsw6764.c} "$E/"
{
	echo '#ifndef _MERLIN16_SHORTFIN_UCODE_H_'
	echo '#define _MERLIN16_SHORTFIN_UCODE_H_'
	sed -e 's/^#define MERLIN16_SHORTFIN_UCODE_IMAGE_\([A-Z]*\) *\([^ ]*\).*/#define MERLIN16_UCODE_\1 \2/' \
		-e 's/^unsigned char merlin16_shortfin_ucode_image\[MERLIN16_SHORTFIN_UCODE_IMAGE_SIZE\] = {$/static const u8 merlin16_shortfin_ucode[MERLIN16_UCODE_SIZE] = {/' \
		"$DL/merlin16_shortfin_ucode_image.h"
	echo '#endif'
} > "$E/merlin16_shortfin_ucode.h"
echo "e5e339f0239689570310949e3cb9bd0edf988e76dbc5b451cb220640eb7bb413  $E/merlin16_shortfin_ucode.h" | sha256sum -c --quiet
cp "$PT"/port66/leds66/leds-bca-cled.c "$E/"
cp -R "$S/package/." "$P/"
cp "$PT"/port66/cascade66/cascade6764.c "$P/cudy-h-wan/src/"
open_sel=()
rm -rf "$O/files"
if [ -n "${SING_BOX:-}" ]; then
	# over the feed's
	install -D -m 0755 "$SING_BOX" "$O/files/usr/bin/sing-box"
	echo "sing_box=not the feed's, sha256 $(sha256sum "$SING_BOX" | cut -d ' ' -f 1)" >> "$T/base-files/etc/cudy-release"
fi
if [ -n "${B43_COMMIT:-}" ]; then
	mkdir -p "$P/cudy-open-wifi/src/b43-next"
	git -C /work/b43-next archive "$B43_COMMIT" | tar -x -C "$P/cudy-open-wifi/src/b43-next"
	open_sel=(CONFIG_PACKAGE_kmod-cudy-mac80211=y CONFIG_PACKAGE_kmod-cudy-open-wifi=y)
	echo "open_wifi=b43-next $B43_COMMIT" >> "$T/base-files/etc/cudy-release"
else
	rm -rf "$P/cudy-mac80211" "$P/cudy-open-wifi"
fi
cp "$DL/blackfin_b0_firmware.bin" "$P/cudy-h-wan/files/"

seed=$(mktemp)
tar -xzOf "$DL/rel-src.tar.gz" cudy-wr3600-6.6-src-2026-11-24/bsp-6.6/compat/shim_nvram_seed.h > "$seed"
echo "ebd09c9d9a41532a1b17a1c96d2d59758299e88c5d4e2c283958febbb116299d  $seed" | sha256sum -c --quiet
n=$(sed -n 's/^#define SHIM_NVRAM_SEED_N \([0-9]*\)$/\1/p' "$seed")
sed -n 's/^\t{ "\([A-Za-z0-9_/.:-]*\)", "\(.*\)" },$/\1=\2/p' "$seed" | sed 's/\\"/"/g' > "$seed.txt"
[ "$(wc -l < "$seed.txt")" = "$n" ] || die "nvram seed: $(wc -l < "$seed.txt") records, the header says $n"
tr '\n' '\0' < "$seed.txt" > "$P/cudy-wifi-compat/files/r82-board.nvm"
echo "06228423b2cbfd08111e96313a6b69022521f335752e7724cfa7a059909369da  $P/cudy-wifi-compat/files/r82-board.nvm" | sha256sum -c --quiet
rm -f "$seed" "$seed.txt"
echo "r82-board.nvm: $n records"

sed -i -e "s/startswith(('6.6.144 ', '6.12.112 '))/startswith(('6.6.144 ', '6.12.112 ', '$KVER '))/" \
	-e "s/startswith('6.12.112 ')/startswith(('6.12.112 ', '$KVER '))/" \
	"$P/cudy-wifi-vendor/src/prepare_vendor_wifi.py" "$P/cudy-wifi-vendor/src/check_vendor_wifi.py"
grep -q "'$KVER '" "$P/cudy-wifi-vendor/src/prepare_vendor_wifi.py" || die "prepare_vendor_wifi.py vermagic gate not found"
grep -q "'$KVER '" "$P/cudy-wifi-vendor/src/check_vendor_wifi.py" || die "check_vendor_wifi.py vermagic gate not found"

cd "$O"
[ ! -d feeds/luci ] || git -C feeds/luci checkout -q .
for feed in packages luci; do
	./scripts/feeds update "$feed" >> "$L/feeds.log" 2>&1
done
./scripts/feeds install -p packages sing-box curl jq >> "$L/feeds.log" 2>&1
./scripts/feeds install -p luci luci luci-ssl >> "$L/feeds.log" 2>&1
for p in "$S"/luci/*.patch; do
	git -C feeds/luci apply "$p" || die "$(basename "$p") does not apply to luci"
done
sel=(CONFIG_TARGET_bcm6764=y CONFIG_TARGET_bcm6764_generic=y CONFIG_TARGET_bcm6764_generic_DEVICE_cudy_wr3600-v1=y
	CONFIG_IMAGEOPT=y CONFIG_VERSIONOPT=y CONFIG_VERSION_NUMBER="\"$OPENWRT_VERSION\"" CONFIG_VERSION_CODE="\"wr3600e-$VER\""
	CONFIG_VERSION_PRODUCT='"WR3600E V1"'
	CONFIG_TARGET_ROOTFS_SQUASHFS=y '# CONFIG_TARGET_ROOTFS_INITRAMFS is not set'
	CONFIG_PACKAGE_uhttpd=y CONFIG_PACKAGE_uhttpd-mod-ubus=y CONFIG_PACKAGE_rpcd-mod-file=y CONFIG_PACKAGE_ca-bundle=y
	CONFIG_KERNEL_BUILD_USER='"cudy"' CONFIG_KERNEL_BUILD_DOMAIN='"wr3600e-build"'
	CONFIG_USE_APK=y CONFIG_PACKAGE_ubi-utils=y CONFIG_PACKAGE_ethtool=y CONFIG_PACKAGE_curl=y
	CONFIG_PACKAGE_kmod-cudy-ethernet=y CONFIG_PACKAGE_kmod-cudy-eth=y CONFIG_PACKAGE_kmod-cudy-e-wan=y CONFIG_PACKAGE_kmod-cudy-h-wan=y CONFIG_PACKAGE_kmod-cudy-bootstate=y CONFIG_PACKAGE_kmod-cudy-button=y
	CONFIG_PACKAGE_ip-tiny=y CONFIG_PACKAGE_luci=y CONFIG_PACKAGE_luci-ssl=y
	CONFIG_PACKAGE_ppp=y CONFIG_PACKAGE_ppp-mod-pppoe=y CONFIG_PACKAGE_firewall4=y
	CONFIG_PACKAGE_sing-box=y CONFIG_PACKAGE_kmod-tun=y CONFIG_PACKAGE_kmod-nft-tproxy=y
	CONFIG_PACKAGE_kmod-nft-socket=y CONFIG_PACKAGE_kmod-nfnetlink-queue=y CONFIG_PACKAGE_kmod-nft-queue=y
	CONFIG_PACKAGE_kmod-cudy-radio-bus=y
	CONFIG_PACKAGE_kmod-cudy-native-cfg80211=y CONFIG_PACKAGE_kmod-cudy-wifi-compat=y
	CONFIG_PACKAGE_kmod-cudy-wifi-vendor=y CONFIG_PACKAGE_iw=y CONFIG_PACKAGE_cudy-wifi-boot=y
	CONFIG_PACKAGE_wpad-basic-mbedtls=y CONFIG_PACKAGE_wifi-scripts=y CONFIG_PACKAGE_cudy-wifi-settings=y
	"${open_sel[@]}")
printf '%s\n' "${sel[@]}" > .config
make defconfig > "$L/defconfig.log" 2>&1
for o in "${sel[@]}"; do
	case $o in '#'*) continue ;; esac
	grep -Fxq "$o" .config || die "missing selection after defconfig: $o"
done
! grep -q '^CONFIG_PACKAGE_cudywrd=' .config || die "cudywrd is selected; it is the 24.10 image's"
echo "staged: $T, $P, .config"
