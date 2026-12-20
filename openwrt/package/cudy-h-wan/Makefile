include $(TOPDIR)/rules.mk
include $(INCLUDE_DIR)/kernel.mk

PKG_NAME:=cudy-h-wan
PKG_RELEASE:=1
PKG_LICENSE:=GPL-2.0-only
PKG_BUILD_DIR:=$(KERNEL_BUILD_DIR)/cudy-h-wan

include $(INCLUDE_DIR)/package.mk

define KernelPackage/cudy-h-wan
  SUBMENU:=Network Devices
  TITLE:=WR3600H (R69) 2.5G WAN cascade PHY on SF2 port 6
  DEPENDS:=@TARGET_bcm6764 +kmod-cudy-ethernet
  FILES:=$(PKG_BUILD_DIR)/cudy-h-wan.ko
endef

define KernelPackage/cudy-h-wan/install
	$(INSTALL_DIR) $(1)/lib/preinit $(1)/lib/firmware
	$(INSTALL_DATA) ./files/76_cudy_h_wan $(1)/lib/preinit/
	$(INSTALL_DATA) ./files/blackfin_b0_firmware.bin $(1)/lib/firmware/
endef

define Build/Prepare
	$(INSTALL_DIR) $(PKG_BUILD_DIR)
	$(CP) ./src/. $(PKG_BUILD_DIR)/
endef

define Build/Compile
	$(KERNEL_MAKE) M=$(PKG_BUILD_DIR) \
		KBUILD_EXTRA_SYMBOLS="$(KERNEL_BUILD_DIR)/symvers/cudy-ethernet.symvers" modules
endef

$(eval $(call KernelPackage,cudy-h-wan))
