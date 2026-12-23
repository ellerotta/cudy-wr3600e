// SPDX-License-Identifier: GPL-2.0
/*
 * cudy-wlan-setup - power and bus set-up of the two WLAN blocks of the BCM6764
 *
 * what a driver that binds to the device tree's vpcie nodes finds undone:
 *
 * the ubus ports of the masters: accesses coherent with the cpus' caches, by
 * the port's cache configuration. reset and vendor values as h30_ubus_all has
 * them for the vendor driver; they stay until the soc's reset.
 *
 * power: zone 0 of pmb devices 9 (5 GHz) and 10 (2.4 GHz) on bus 1. enet6764
 * owns the pmb and exports the sequence. a power domain provider would be the
 * usual way, but it needs CONFIG_PM, which changes struct device under the
 * vendor modules in the same image. the power stays on when the module goes.
 */
#include <linux/bits.h>
#include <linux/io.h>
#include <linux/module.h>

#define DRV "cudy-wlan-setup"

#define UBUS_CTL		0x0
#define UBUS_CTL_RESET		0x04
#define UBUS_CTL_COHERENT	0x24
#define UBUS_CACHE		0x4

extern int pmc6764_wlan_power_up(int unit);

static unsigned int units = 3;
module_param(units, uint, 0444);
MODULE_PARM_DESC(units, "WLANs to power up, a mask: 1 for 5 GHz, 2 for 2.4 GHz (3)");

static bool ubus = true;
module_param(ubus, bool, 0444);
MODULE_PARM_DESC(ubus, "Make the ubus ports coherent (1)");

/* wifi0, wifi1, mlo0, mlo1, biu, per, snp */
static const phys_addr_t ports[] __initconst = {
	0x83060a00, 0x83068a00, 0x83070a00, 0x83078a00,
	0x83020a00, 0x83010a00, 0x83050a00,
};

static int __init ubus_port_coherent(phys_addr_t port)
{
	void __iomem *io = ioremap(port, 8);
	u32 ctl, cache;

	if (!io)
		return -ENOMEM;

	ctl = readl(io + UBUS_CTL);
	cache = readl(io + UBUS_CACHE);
	if (ctl == UBUS_CTL_RESET && !cache) {
		writel(1, io + UBUS_CACHE);
		writel(UBUS_CTL_COHERENT, io + UBUS_CTL);
		ctl = readl(io + UBUS_CTL);
		cache = readl(io + UBUS_CACHE);
	}
	iounmap(io);

	if (ctl != UBUS_CTL_COHERENT || cache != 1) {
		pr_err(DRV ": ubus port %pa: control 0x%08x, cache 0x%08x\n",
		       &port, ctl, cache);
		return -EIO;
	}
	return 0;
}

static int __init cudy_wlan_setup_init(void)
{
	int i, ret;

	if (!units || units > 3)
		return -EINVAL;

	for (i = 0; ubus && i < ARRAY_SIZE(ports); i++) {
		ret = ubus_port_coherent(ports[i]);
		if (ret)
			return ret;
	}

	for (i = 0; i < 2; i++) {
		if (!(units & BIT(i)))
			continue;
		ret = pmc6764_wlan_power_up(i);
		if (ret) {
			pr_err(DRV ": wlan %d did not power up: %d\n", i, ret);
			return ret;
		}
	}
	pr_info(DRV ": powered, mask %u, ubus ports %s\n", units,
		ubus ? "coherent" : "as they were");
	return 0;
}

static void __exit cudy_wlan_setup_exit(void)
{
}

module_init(cudy_wlan_setup_init);
module_exit(cudy_wlan_setup_exit);
MODULE_DESCRIPTION("BCM6764 WLAN power and ubus set-up");
MODULE_LICENSE("GPL");
