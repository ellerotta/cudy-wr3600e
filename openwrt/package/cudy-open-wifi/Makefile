include $(TOPDIR)/rules.mk
include $(INCLUDE_DIR)/kernel.mk

PKG_NAME:=cudy-open-wifi
PKG_RELEASE:=1
PKG_LICENSE:=GPL-2.0-only
PKG_BUILD_DIR:=$(KERNEL_BUILD_DIR)/cudy-open-wifi

include $(INCLUDE_DIR)/package.mk

# the vendor modules' pinned input, staged for cudy-wifi-vendor
WL_KO:=$(CURDIR)/../cudy-wifi-vendor/src/reference/wl.ko
FW_DIR:=$(PKG_BUILD_DIR)/firmware

define KernelPackage/cudy-open-wifi
  SUBMENU:=Wireless Drivers
  TITLE:=Open mac80211 driver of the BCM6764 radios (b43-next)
  DEPENDS:=@TARGET_bcm6764 +kmod-cudy-mac80211 +kmod-cudy-ethernet +kmod-cudy-wifi-compat +cudy-wifi-boot +wifi-scripts +jsonfilter \
	+@DRIVER_11BE_SUPPORT
  FILES:=$(PKG_BUILD_DIR)/b43-next/b43-next.ko $(PKG_BUILD_DIR)/setup/cudy-wlan-setup.ko
endef

define Build/Prepare
	$(INSTALL_DIR) $(PKG_BUILD_DIR)
	$(CP) ./src/. $(PKG_BUILD_DIR)/
endef

define Build/Compile
	$(KERNEL_MAKE) M=$(PKG_BUILD_DIR)/b43-next B43_NEXT_PHYS=ax modules
	$(KERNEL_MAKE) M=$(PKG_BUILD_DIR)/setup \
		KBUILD_EXTRA_SYMBOLS="$(KERNEL_BUILD_DIR)/symvers/cudy-ethernet.symvers" modules
	rm -rf $(FW_DIR)
	python3 $(PKG_BUILD_DIR)/b43-next/scripts/b67-fwcutter.py $(WL_KO) $(FW_DIR)
	(cd $(FW_DIR) && sha256sum -c $(CURDIR)/files/firmware.SHA256SUMS)
endef

# no AUTOLOAD: both drivers match the same device tree nodes, the init script
# loads this one when cudy_wifi_boot.main.driver is "open"
define KernelPackage/cudy-open-wifi/install
	$(INSTALL_DIR) $(1)/lib/firmware/b67 $(1)/etc/init.d $(1)/etc/hotplug.d/net $(1)/usr/sbin $(1)/usr/libexec
	$(INSTALL_DATA) $(FW_DIR)/*.fw $(1)/lib/firmware/b67/
	$(INSTALL_BIN) ./files/cudy-open-wifi.init $(1)/etc/init.d/cudy-open-wifi
	$(INSTALL_DATA) ./files/cudy-open-wifi.hotplug $(1)/etc/hotplug.d/net/30-cudy-open-wifi
	$(INSTALL_BIN) ./files/cudy-open-wifi $(1)/usr/sbin/
	$(INSTALL_BIN) ./files/cudy-open-wifi-config $(1)/usr/libexec/
endef

$(eval $(call KernelPackage,cudy-open-wifi))
