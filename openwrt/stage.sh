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
git -C "$TP" reset -q --hard "$TP_COMMIT"
git -C "$TP" clean -q -fdx
git -C "$PT" reset -q --hard "$PORT_COMMIT"
git -C "$PT" clean -q -fdx

touch -d "@$(git -C "$O" log -1 --format=%ct)" "$O/scripts/get_source_date_epoch.sh"
G=$O/target/linux/generic
sed -i -e "s/^LINUX_VERSION-6\.12 = .*/LINUX_VERSION-6.12 = .${KVER##*.}/" \
	-e "s/^LINUX_KERNEL_HASH-6\.12\.[0-9]* = .*/LINUX_KERNEL_HASH-$KVER = $KSHA/" "$G/kernel-6.12"
grep -qx "LINUX_KERNEL_HASH-$KVER = $KSHA" "$G/kernel-6.12" || die "kernel-6.12 not pinned"
n=0
while read -r p _; do
	case $p in '' | '#'*) continue ;; esac
	rm "$O/target/linux/$p"
	n=$((n + 1))
done < "$S/kernel/drop-$KVER"
cp -R "$S/kernel/generic/." "$G/"
echo "linux $KVER: $n openwrt patches dropped, $(find "$S/kernel/generic" -name '*.patch' | wc -l) fitted"
cp "$DL/linux-$KVER.tar.xz" "$O/dl/"

for p in "$S"/patches/*.patch; do
	git -C "$TP" apply "$p" || die "$(basename "$p") does not apply to the 25.12 port"
done
mkdir -p "$TP/.work/wifi-reference"
for m in wlshared hnd wl; do
	unsquashfs -cat "$DL/wifi-reference-rootfs.sq" "lib/modules/blobs/$m.ko" > "$TP/.work/wifi-reference/$m.ko"
done
(cd "$TP/.work/wifi-reference" && sha256sum -c --quiet) <<'EOF'
695dd825aa0ed22fa61430f75177e08bb737466e2da159dba702de0a7b971523  wlshared.ko
7e657377bf7bc9acbd509611dbf74b78dcb235169fc9d0bbb5484fdacb3288d6  hnd.ko
2f00b3a52787325d3c4148469871516e1f93b9fef74110d431257d1e2ff8f7b5  wl.ko
EOF
OWRT_WORK=$O RAM_PROFILE=wifi RAM_STORAGE=read-only-ubi RAM_KERNEL_SERIES=6.12 RAM_WIFI_DRIVER=1 CUDY_INSTALLED=1 \
	bash "$TP/tools/stage_openwrt_target.sh" > "$L/stage-owrt25.log" 2>&1 || { tail -n 20 "$L/stage-owrt25.log"; die "the 25.12 port's staging failed"; }
rm -r "$T/config-6.6" "$T/patches-6.6" "$P/luci-app-zapret-manager"
rm "$T/base-files/etc/init.d/cudy-ssh-handoff" "$T/base-files/etc/uci-defaults/05-cudy-doh" "$T/base-files/etc/uci-defaults/zz-cudy-storage-ro"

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
cp "$S/kernel/bcm6764/patches-6.12/"*.patch "$T/patches-6.12/"
cp -R "$S/files/." "$T/base-files/"
printf '%s\n' r82-cudy66-data > "$T/base-files/etc/cudy-storage-mode"
cat > "$T/base-files/etc/cudy-release" <<EOF
version=$VER
openwrt=25.12.6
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
for feed in packages luci; do
	./scripts/feeds update "$feed" >> "$L/feeds.log" 2>&1
done
./scripts/feeds install -p packages sing-box curl jq >> "$L/feeds.log" 2>&1
./scripts/feeds install -p luci luci luci-ssl >> "$L/feeds.log" 2>&1
sed -e 's/^CONFIG_VERSION_NUMBER=.*/CONFIG_VERSION_NUMBER="25.12.6"/' \
	-e "s/^CONFIG_VERSION_CODE=.*/CONFIG_VERSION_CODE=\"wr3600e-$VER\"/" \
	-e 's/^CONFIG_VERSION_PRODUCT=.*/CONFIG_VERSION_PRODUCT="WR3600E V1"/' \
	-e '/^CONFIG_TARGET_ROOTFS_INITRAMFS=y$/d; /^# CONFIG_TARGET_ROOTFS_SQUASHFS is not set$/d' \
	-e '/^CONFIG_TARGET_PREINIT_/d' "$TP/kernel/independent/openwrt/ram.config" > .config
sel=(CONFIG_TARGET_ROOTFS_SQUASHFS=y '# CONFIG_TARGET_ROOTFS_INITRAMFS is not set'
	CONFIG_KERNEL_BUILD_USER='"cudy"' CONFIG_KERNEL_BUILD_DOMAIN='"wr3600e-build"'
	CONFIG_USE_APK=y CONFIG_PACKAGE_ubi-utils=y CONFIG_PACKAGE_ethtool=y CONFIG_PACKAGE_curl=y
	CONFIG_PACKAGE_kmod-cudy-ethernet=y CONFIG_PACKAGE_kmod-cudy-eth=y CONFIG_PACKAGE_kmod-cudy-e-wan=y CONFIG_PACKAGE_kmod-cudy-h-wan=y CONFIG_PACKAGE_kmod-cudy-bootstate=y
	CONFIG_PACKAGE_ip-tiny=y CONFIG_PACKAGE_luci=y CONFIG_PACKAGE_luci-ssl=y
	CONFIG_PACKAGE_ppp=y CONFIG_PACKAGE_ppp-mod-pppoe=y CONFIG_PACKAGE_firewall4=y
	CONFIG_PACKAGE_sing-box=y CONFIG_PACKAGE_kmod-tun=y CONFIG_PACKAGE_kmod-nft-tproxy=y
	CONFIG_PACKAGE_kmod-nft-socket=y CONFIG_PACKAGE_kmod-nfnetlink-queue=y CONFIG_PACKAGE_kmod-nft-queue=y
	CONFIG_PACKAGE_kmod-cudy-radio-bus=y
	CONFIG_PACKAGE_kmod-cudy-native-cfg80211=y CONFIG_PACKAGE_kmod-cudy-wifi-compat=y
	CONFIG_PACKAGE_kmod-cudy-wifi-vendor=y CONFIG_PACKAGE_iw=y CONFIG_PACKAGE_cudy-wifi-boot=y
	CONFIG_PACKAGE_wpad-basic-mbedtls=y CONFIG_PACKAGE_wifi-scripts=y CONFIG_PACKAGE_cudy-wifi-settings=y)
printf '%s\n' "${sel[@]}" >> .config
make defconfig > "$L/defconfig.log" 2>&1
for o in "${sel[@]}"; do
	case $o in '#'*) continue ;; esac
	grep -Fxq "$o" .config || die "missing selection after defconfig: $o"
done
! grep -q '^CONFIG_PACKAGE_cudywrd=' .config || die "cudywrd is selected; it is the 24.10 image's"
echo "staged: $T, $P, .config"
