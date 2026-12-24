include $(TOPDIR)/rules.mk
include $(INCLUDE_DIR)/kernel.mk

PKG_NAME:=cudy-mac80211
PKG_RELEASE:=1
PKG_LICENSE:=GPL-2.0-only
PKG_BUILD_DIR:=$(KERNEL_BUILD_DIR)/cudy-mac80211

include $(INCLUDE_DIR)/package.mk

# the kernel's own mac80211, next to the kernel's own cfg80211 of
# cudy-native-cfg80211: openwrt's backports would replace the cfg80211 that
# the vendor driver's shim is built for. cordic is only a build-time check of
# b43-next, cmac is for protected management frames
define KernelPackage/cudy-mac80211
  SUBMENU:=Wireless Drivers
  TITLE:=Native Linux mac80211 for the open BCM6764 driver
  DEPENDS:=@TARGET_bcm6764 +kmod-cudy-native-cfg80211 +kmod-crypto-cmac
  KCONFIG:=CONFIG_MAC80211=m CONFIG_CORDIC=m
  FILES:=$(LINUX_DIR)/net/mac80211/mac80211.ko
endef

define Build/Prepare
endef

define Build/Configure
endef

define Build/Compile
endef

$(eval $(call KernelPackage,cudy-mac80211))
