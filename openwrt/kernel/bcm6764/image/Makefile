include $(TOPDIR)/rules.mk
include $(INCLUDE_DIR)/image.mk

ifeq ($(CONFIG_SQUASHFS_XZ),y)
  SQUASHFSCOMP := xz $(LZMA_XZ_OPTIONS)
endif

define Device/cudy_wr3600-v1
  DEVICE_VENDOR := Cudy
  DEVICE_MODEL := WR3600E
  DEVICE_VARIANT := V1/R82
  DEVICE_DTS := broadcom/bcm96764-cudy
  SUPPORTED_DEVICES := cudy,wr3600e-v1
  KERNEL_NAME := Image
  KERNEL := kernel-bin
  IMAGES := rootfs.squashfs
  IMAGE/rootfs.squashfs := append-rootfs
  DEVICE_PACKAGES := kmod-cudy-ethernet kmod-cudy-eth kmod-cudy-e-wan ip-tiny
endef
TARGET_DEVICES += cudy_wr3600-v1

$(eval $(call BuildImage))
