include $(TOPDIR)/rules.mk
include $(INCLUDE_DIR)/kernel.mk

PKG_NAME:=cudy-eth
PKG_RELEASE:=1
PKG_LICENSE:=GPL-2.0-only
PKG_BUILD_DIR:=$(KERNEL_BUILD_DIR)/cudy-eth

include $(INCLUDE_DIR)/package.mk

define KernelPackage/cudy-eth
  SUBMENU:=Network Devices
  TITLE:=BCM6764 SYSTEMPORT datapath (interrupt-driven, zero-copy) for the WR3600E
  DEPENDS:=@TARGET_bcm6764 +kmod-cudy-ethernet
  FILES:=$(PKG_BUILD_DIR)/cudy-eth.ko
endef

# loaded by its preinit hook after enet6764, which it takes the datapath from
define KernelPackage/cudy-eth/install
	$(INSTALL_DIR) $(1)/lib/preinit
	$(INSTALL_DATA) ./files/77_cudy_eth $(1)/lib/preinit/
endef

define Build/Prepare
	$(INSTALL_DIR) $(PKG_BUILD_DIR)
	$(CP) ./src/. $(PKG_BUILD_DIR)/
endef

define Build/Compile
	$(KERNEL_MAKE) M=$(PKG_BUILD_DIR) \
		KBUILD_EXTRA_SYMBOLS="$(KERNEL_BUILD_DIR)/symvers/cudy-ethernet.symvers" modules
endef

$(eval $(call KernelPackage,cudy-eth))
