include $(TOPDIR)/rules.mk

ARCH:=arm
BOARD:=bcm6764
BOARDNAME:=Broadcom BCM6764 (Cudy WR3600, WR3600H, WR3600E)
SUBTARGETS:=generic
FEATURES:=fpu ramdisk nand
KERNEL_PATCHVER:=6.12
KERNELNAME:=Image dtbs

include $(INCLUDE_DIR)/target.mk

DEFAULT_PACKAGES += kmod-cudy-ethernet

$(eval $(call BuildTarget))
