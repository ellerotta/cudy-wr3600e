include $(TOPDIR)/rules.mk
include $(INCLUDE_DIR)/kernel.mk

PKG_NAME:=cudy-bootstate
PKG_RELEASE:=1
PKG_LICENSE:=GPL-2.0-only
PKG_BUILD_DIR:=$(KERNEL_BUILD_DIR)/cudy-bootstate

include $(INCLUDE_DIR)/package.mk

define KernelPackage/cudy-bootstate
  SUBMENU:=Other modules
  TITLE:=BCM6764 boot-state word as /proc/bootstate (trial boots)
  DEPENDS:=@TARGET_bcm6764
  FILES:=$(PKG_BUILD_DIR)/cudy-bootstate.ko
endef

define Build/Prepare
	$(INSTALL_DIR) $(PKG_BUILD_DIR)
	$(CP) ./src/. $(PKG_BUILD_DIR)/
endef

define Build/Compile
	$(KERNEL_MAKE) M=$(PKG_BUILD_DIR) modules
endef

$(eval $(call KernelPackage,cudy-bootstate))
