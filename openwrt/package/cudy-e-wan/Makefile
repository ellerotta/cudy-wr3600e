include $(TOPDIR)/rules.mk
include $(INCLUDE_DIR)/kernel.mk

PKG_NAME:=cudy-e-wan
PKG_RELEASE:=1
PKG_LICENSE:=GPL-2.0-only
PKG_BUILD_DIR:=$(KERNEL_BUILD_DIR)/cudy-e-wan

include $(INCLUDE_DIR)/package.mk

define KernelPackage/cudy-e-wan
  SUBMENU:=Network Devices
  TITLE:=WR3600E (R82) WAN on BCM53134 port 3 via 802.1Q
  DEPENDS:=@TARGET_bcm6764 +kmod-cudy-ethernet
  FILES:=$(PKG_BUILD_DIR)/cudy-e-wan.ko
endef

# loaded by its preinit hook, which also creates eth0 = eth1 VLAN 2
define KernelPackage/cudy-e-wan/install
	$(INSTALL_DIR) $(1)/lib/preinit
	$(INSTALL_DATA) ./files/78_cudy_e_wan $(1)/lib/preinit/
endef

define Build/Prepare
	$(INSTALL_DIR) $(PKG_BUILD_DIR)
	$(CP) ./src/. $(PKG_BUILD_DIR)/
endef

define Build/Compile
	$(KERNEL_MAKE) M=$(PKG_BUILD_DIR) \
		KBUILD_EXTRA_SYMBOLS="$(KERNEL_BUILD_DIR)/symvers/cudy-ethernet.symvers" modules
endef

$(eval $(call KernelPackage,cudy-e-wan))
