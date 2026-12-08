// SPDX-License-Identifier: GPL-2.0-only
/*
 * Layout probe for the Wi-Fi shim.
 *
 * The Broadcom blob was built against Linux 4.19 and reads a few native
 * kernel structures at fixed offsets: struct device inside the radio's
 * pci_dev, struct wiphy and struct wireless_dev. bcm_shim (bsp-6.6/compat in
 * the port) asserts those offsets instead of translating them. This file
 * repeats the asserts for exactly those structures, so that a kernel bump or
 * a config change that moves one of them fails at the start of the build,
 * with the field named, instead of somewhere in the middle of the shim.
 *
 * Two 6.6.y stable releases move them: 6.6.140 appends a flags bitmap to
 * struct device (struct wiphy embeds one, so its later fields shift) and
 * 6.6.142 adds driver_override in front of struct device's mutex. That is
 * why the images stay on 6.6.139 until the shim learns the new layouts.
 *
 * The values are copied from the port's bsp-6.6/compat sources.
 */
#include <linux/module.h>
#include <linux/build_bug.h>
#include <linux/device.h>
#include <linux/pci.h>
#include <linux/mm_types.h>
#include <net/cfg80211.h>

static_assert(offsetof(struct device, coherent_dma_mask) == 368);
static_assert(offsetof(struct pci_dev, dev) == 120);
static_assert(offsetof(struct wiphy, bands) == 236);
static_assert(offsetof(struct wiphy, cipher_suites) == 116);
static_assert(offsetof(struct wiphy, dev) == 272);
static_assert(offsetof(struct wiphy, ext_features) == 68);
static_assert(offsetof(struct wiphy, features) == 64);
static_assert(offsetof(struct wiphy, flags) == 56);
static_assert(offsetof(struct wiphy, fw_version) == 149);
static_assert(offsetof(struct wiphy, hw_version) == 184);
static_assert(offsetof(struct wiphy, iface_combinations) == 40);
static_assert(offsetof(struct wiphy, interface_modes) == 52);
static_assert(offsetof(struct wiphy, max_scan_ie_len) == 96);
static_assert(offsetof(struct wiphy, max_scan_ssids) == 92);
static_assert(offsetof(struct wiphy, mgmt_stypes) == 36);
static_assert(offsetof(struct wiphy, n_addresses) == 50);
static_assert(offsetof(struct wiphy, n_cipher_suites) == 112);
static_assert(offsetof(struct wiphy, n_iface_combinations) == 44);
static_assert(offsetof(struct wiphy, n_vendor_commands) == 784);
static_assert(offsetof(struct wiphy, perm_addr) == 20);
static_assert(offsetof(struct wiphy, priv) == 896);
static_assert(offsetof(struct wiphy, privid) == 232);
static_assert(offsetof(struct wiphy, registered) == 744);
static_assert(offsetof(struct wiphy, regulatory_flags) == 60);
static_assert(offsetof(struct wiphy, vendor_commands) == 776);
static_assert(offsetof(struct wireless_dev, address) == 60);
static_assert(offsetof(struct wireless_dev, iftype) == 4);
static_assert(offsetof(struct wireless_dev, list) == 8);
static_assert(offsetof(struct wireless_dev, mtx) == 36);
static_assert(offsetof(struct wireless_dev, netdev) == 16);
static_assert(offsetof(struct wireless_dev, wiphy) == 0);
static_assert(sizeof(struct page) == 32);
static_assert(sizeof(struct wiphy) == 896);
static_assert(sizeof(struct wireless_dev) == 896);

MODULE_LICENSE("GPL");
MODULE_DESCRIPTION("compile-time check of the native layouts the Wi-Fi blob relies on");
