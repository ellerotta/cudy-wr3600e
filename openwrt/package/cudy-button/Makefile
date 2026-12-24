include $(TOPDIR)/rules.mk
include $(INCLUDE_DIR)/kernel.mk

PKG_NAME:=cudy-button
PKG_RELEASE:=1
PKG_LICENSE:=GPL-2.0-only
PKG_BUILD_DIR:=$(KERNEL_BUILD_DIR)/cudy-button

include $(INCLUDE_DIR)/package.mk

define KernelPackage/cudy-button
  SUBMENU:=Other modules
  TITLE:=BCM6764 reset button as OpenWrt button events
  DEPENDS:=@TARGET_bcm6764
  FILES:=$(PKG_BUILD_DIR)/cudy-button.ko
  AUTOLOAD:=$(call AutoLoad,30,cudy-button)
endef

define Build/Prepare
	$(INSTALL_DIR) $(PKG_BUILD_DIR)
	$(CP) ./src/. $(PKG_BUILD_DIR)/
endef

define Build/Compile
	$(KERNEL_MAKE) M=$(PKG_BUILD_DIR) modules
endef

$(eval $(call KernelPackage,cudy-button))
