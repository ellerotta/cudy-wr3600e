// SPDX-License-Identifier: GPL-2.0
/*
 * cudy-e-wan - WAN/LAN separation on the external BCM53134 for the Cudy WR3600E
 * (board BCM96764/R82).
 *
 * On the WR3600 (R77) the WAN jack is the SoC's internal GPHY (SF2 port 0) and
 * enet6764 split=1 turns it into its own netdev (eth0). The WR3600E has no
 * such jack: its SoC GPHY port is disabled in the stock device tree and all
 * four jacks sit on the external BCM53134 behind the 2.5G SerDes (SF2 port 5,
 * eth1). The stock firmware uses switch port 3 as WAN ("wan-detect: fixed wan
 * set eth3", network.wan.ifname='eth3').
 *
 * This module programs the 53134 so that the CPU can tell the two apart with
 * plain 802.1Q, which this kernel has (CONFIG_VLAN_8021Q=y; no DSA):
 *
 *   VLAN 1 (LAN): ports 0..2 untagged + port 8 (uplink to the SoC) untagged
 *   VLAN 2 (WAN): port 3 untagged     + port 8 tagged
 *   PVID: ports 0..2 and 8 = 1, port 3 = 2
 *   port-based VLAN masks as a second fence: LAN ports {0,1,2,8}, WAN {3,8}
 *
 * so LAN frames reach eth1 exactly as before (untagged, eth1 stays in br-lan)
 * and WAN frames arrive on eth1 tagged with VID 2, which the 8021q layer hands
 * to the VLAN device on eth1 before the bridge sees them. The SF2 runs with
 * 802.1Q off (sf2_6764.c clears VLAN_CTRL0..5), so it passes the tag through.
 *
 * Register layout: the BCM53125-family layout that mainline b53 uses for the
 * BCM53134 (chip id 0x5075; drivers/net/dsa/b53/b53_regs.h, b53_common.c
 * b53_enable_vlan()/b53_set_vlan_entry()). Register access goes through the
 * 53134 pseudo-PHY on the SF2 MDIO master, exactly like extsw6764.c, using the
 * sf2_mdio_read()/sf2_mdio_write() exported by enet6764.ko.
 *
 * The module is loaded once, early in preinit, after extsw6764 has brought the
 * switch up. extsw6764 keeps the WAN jack's PHY powered down until this module
 * has the WAN in its own VLAN and calls extsw6764_wan_up(). Beyond that it only
 * writes switch registers; it exports nothing and keeps no state, so unloading
 * it changes nothing.
 */
#include <linux/module.h>
#include <linux/kernel.h>
#include <linux/delay.h>
#include <linux/mutex.h>

#define DRV "cudy-e-wan"

extern int sf2_mdio_read(int phy_addr, int reg);
extern int sf2_mdio_write(int phy_addr, int reg, u16 val);
extern void extsw6764_wan_up(void);

/* pseudo-PHY (bcm_ethsw_ext.c, same as extsw6764.c) */
#define PSEUDO_PHY_ADDR		0x1e
#define REG_PSEUDO_MII_16	0x10
#define REG_PSEUDO_MII_17	0x11
#define REG_PSEUDO_MII_24	0x18
#define REG_PSEUDO_MII_25	0x19
#define PPM16_PAGE_SHIFT	8
#define PPM16_MDIO_ENABLE	0x01
#define PPM17_REG_SHIFT		8
#define PPM17_OP_WRITE		0x01
#define PPM17_OP_READ		0x02
#define PPM17_OP_MASK		0x03

/* b53_regs.h */
#define B53_CTRL_PAGE		0x00
#define  B53_FAST_AGE_CTRL	0x88
#define   FAST_AGE_STATIC	BIT(0)
#define   FAST_AGE_DYNAMIC	BIT(1)
#define   FAST_AGE_DONE		BIT(7)
#define B53_MGMT_PAGE		0x02
#define  B53_DEVICE_ID		0x30
#define B53_ARLIO_PAGE		0x05
#define  B53_VT_ACCESS		0x80
#define  B53_VT_INDEX		0x81
#define  B53_VT_ENTRY		0x83
#define   VTA_CMD_WRITE		0
#define   VTA_CMD_READ		1
#define   VTA_START_CMD		BIT(7)
#define   VTE_MEMBERS		0x1ff
#define   VTE_UNTAG_S		9
#define B53_PVLAN_PAGE		0x31
#define  B53_PVLAN_PORT_MASK(i)	((i) * 2)
#define B53_VLAN_PAGE		0x34
#define  B53_VLAN_CTRL0		0x00
#define   VC0_VID_HASH_VID	BIT(5)
#define   VC0_VID_CHK_EN	BIT(6)
#define   VC0_VLAN_EN		BIT(7)
#define  B53_VLAN_CTRL1		0x01
#define   VC1_RX_MCST_FWD_EN	BIT(2)
#define   VC1_RX_MCST_UNTAG_EN	BIT(3)
#define  B53_VLAN_CTRL4		0x05
#define   VC4_ING_VID_CHECK_S	6
#define   VC4_ING_VID_CHECK_MASK (0x3 << VC4_ING_VID_CHECK_S)
#define   VC4_ING_VID_VIO_DROP	1
#define  B53_VLAN_CTRL5		0x06
#define   VC5_VID_FFF_EN	BIT(2)
#define   VC5_DROP_VTABLE_MISS	BIT(3)
#define  B53_VLAN_PORT_DEF_TAG(i) (0x10 + 2 * (i))

#define BCM53134_DEVICE_ID	0x5075
#define IMP_PORT		8

static int wan_port = 3;
module_param(wan_port, int, 0444);
MODULE_PARM_DESC(wan_port, "53134 port wired to the WAN jack (R82: 3)");
static unsigned int lan_mask = 0x7;
module_param(lan_mask, uint, 0444);
MODULE_PARM_DESC(lan_mask, "53134 ports wired to the LAN jacks (R82: 0x7 = ports 0..2)");
static int lan_vid = 1;
module_param(lan_vid, int, 0444);
static int wan_vid = 2;
module_param(wan_vid, int, 0444);
MODULE_PARM_DESC(wan_vid, "802.1Q VID of the WAN on the SoC uplink (eth1.<vid>)");
static bool force_id;
module_param(force_id, bool, 0444);
MODULE_PARM_DESC(force_id, "program the switch even if its id is not 0x5075");
static unsigned int switch_id;
module_param(switch_id, uint, 0444);
MODULE_PARM_DESC(switch_id, "external switch id read at load time (read-only)");

static int sw_wait_op(void)
{
	int i, v;

	for (i = 0; i < 20; i++) {
		v = sf2_mdio_read(PSEUDO_PHY_ADDR, REG_PSEUDO_MII_17);
		if (v < 0)
			return v;
		if (!(v & PPM17_OP_MASK))
			return 0;
		udelay(10);
	}
	return -ETIMEDOUT;
}

static int sw_page(int page)
{
	return sf2_mdio_write(PSEUDO_PHY_ADDR, REG_PSEUDO_MII_16,
			      (u16)((page << PPM16_PAGE_SHIFT) | PPM16_MDIO_ENABLE));
}

static int sw_rreg(int page, int reg, int len, u32 *out)
{
	int ret, v;
	u32 data;

	ret = sw_page(page);
	if (!ret)
		ret = sf2_mdio_write(PSEUDO_PHY_ADDR, REG_PSEUDO_MII_17,
				     (u16)((reg << PPM17_REG_SHIFT) | PPM17_OP_READ));
	if (!ret)
		ret = sw_wait_op();
	if (ret)
		return ret;
	v = sf2_mdio_read(PSEUDO_PHY_ADDR, REG_PSEUDO_MII_24);
	if (v < 0)
		return v;
	data = (u16)v;
	if (len == 1)
		data &= 0xff;
	if (len == 4) {
		v = sf2_mdio_read(PSEUDO_PHY_ADDR, REG_PSEUDO_MII_25);
		if (v < 0)
			return v;
		data |= (u32)(u16)v << 16;
	}
	*out = data;
	return 0;
}

static int sw_wreg(int page, int reg, u32 data, int len)
{
	int ret;

	ret = sw_page(page);
	if (!ret)
		ret = sf2_mdio_write(PSEUDO_PHY_ADDR, REG_PSEUDO_MII_24,
				     (u16)(len == 1 ? (data & 0xff) : data));
	if (!ret && len == 4)
		ret = sf2_mdio_write(PSEUDO_PHY_ADDR, REG_PSEUDO_MII_25,
				     (u16)(data >> 16));
	if (!ret)
		ret = sf2_mdio_write(PSEUDO_PHY_ADDR, REG_PSEUDO_MII_17,
				     (u16)((reg << PPM17_REG_SHIFT) | PPM17_OP_WRITE));
	if (!ret)
		ret = sw_wait_op();
	return ret;
}

static int vt_op(u8 op)
{
	u32 v;
	int i, ret;

	ret = sw_wreg(B53_ARLIO_PAGE, B53_VT_ACCESS, VTA_START_CMD | op, 1);
	if (ret)
		return ret;
	for (i = 0; i < 10; i++) {
		ret = sw_rreg(B53_ARLIO_PAGE, B53_VT_ACCESS, 1, &v);
		if (ret)
			return ret;
		if (!(v & VTA_START_CMD))
			return 0;
		usleep_range(100, 200);
	}
	return -ETIMEDOUT;
}

static int vlan_set(u16 vid, u32 members, u32 untag)
{
	u32 back;
	int ret;

	ret = sw_wreg(B53_ARLIO_PAGE, B53_VT_INDEX, vid, 2);
	if (!ret)
		ret = sw_wreg(B53_ARLIO_PAGE, B53_VT_ENTRY,
			      (untag << VTE_UNTAG_S) | members, 4);
	if (!ret)
		ret = vt_op(VTA_CMD_WRITE);
	/* read it back: a silent mismatch here would mean the register map is
	 * not what it is taken for, and enabling 802.1Q would cut the LAN */
	if (!ret)
		ret = sw_wreg(B53_ARLIO_PAGE, B53_VT_INDEX, vid, 2);
	if (!ret)
		ret = vt_op(VTA_CMD_READ);
	if (!ret)
		ret = sw_rreg(B53_ARLIO_PAGE, B53_VT_ENTRY, 4, &back);
	if (ret)
		return ret;
	back &= (VTE_MEMBERS << VTE_UNTAG_S) | VTE_MEMBERS;
	if (back != ((untag << VTE_UNTAG_S) | members)) {
		pr_err(DRV ": VLAN %u readback 0x%05x, wrote 0x%05x\n", vid, back,
		       (untag << VTE_UNTAG_S) | members);
		return -EIO;
	}
	return 0;
}

static int fast_age(void)
{
	u32 v;
	int i, ret;

	ret = sw_wreg(B53_CTRL_PAGE, B53_FAST_AGE_CTRL,
		      FAST_AGE_DONE | FAST_AGE_DYNAMIC | FAST_AGE_STATIC, 1);
	for (i = 0; !ret && i < 10; i++) {
		ret = sw_rreg(B53_CTRL_PAGE, B53_FAST_AGE_CTRL, 1, &v);
		if (!ret && !(v & FAST_AGE_DONE))
			break;
		usleep_range(1000, 2000);
	}
	if (!ret)
		ret = sw_wreg(B53_CTRL_PAGE, B53_FAST_AGE_CTRL, 0, 1);
	return ret;
}

static int __init cudy_e_wan_init(void)
{
	u32 wan = BIT(wan_port), imp = BIT(IMP_PORT), v, vc0, vc1, vc4, vc5;
	int i, ret;

	if (wan_port < 0 || wan_port > 7 || (lan_mask & ~0xffu) || (lan_mask & wan) ||
	    !lan_mask || lan_vid < 1 || wan_vid < 1 || lan_vid > 4094 ||
	    wan_vid > 4094 || lan_vid == wan_vid)
		return -EINVAL;

	ret = sw_rreg(B53_MGMT_PAGE, B53_DEVICE_ID, 4, &switch_id);
	if (ret) {
		pr_err(DRV ": cannot read the external switch id (%d); enet6764 not up?\n", ret);
		return ret;
	}
	pr_info(DRV ": external switch id 0x%08x\n", switch_id);
	if ((switch_id & 0xffff) != BCM53134_DEVICE_ID && !force_id) {
		pr_err(DRV ": not a BCM53134 (0x%x); refusing to program it\n", switch_id);
		return -ENODEV;
	}

	/* 1. port-based fence first: from here on the WAN jack can no longer
	 *    reach the LAN jacks, whatever happens below */
	for (i = 0; i < 8; i++) {
		if (lan_mask & BIT(i))
			ret = sw_wreg(B53_PVLAN_PAGE, B53_PVLAN_PORT_MASK(i), lan_mask | imp, 2);
		else if (i == wan_port)
			ret = sw_wreg(B53_PVLAN_PAGE, B53_PVLAN_PORT_MASK(i), wan | imp, 2);
		else
			continue;
		if (ret)
			goto fail;
	}

	/* 2. VLAN table + default VIDs, while 802.1Q is still off */
	ret = vlan_set(lan_vid, lan_mask | imp, lan_mask | imp);
	if (!ret)
		ret = vlan_set(wan_vid, wan | imp, wan);
	if (ret)
		goto fail;
	for (i = 0; i <= IMP_PORT; i++) {
		if (!(lan_mask & BIT(i)) && i != wan_port && i != IMP_PORT)
			continue;
		ret = sw_wreg(B53_VLAN_PAGE, B53_VLAN_PORT_DEF_TAG(i),
			      i == wan_port ? wan_vid : lan_vid, 2);
		if (ret)
			goto fail;
	}

	/* 3. turn 802.1Q on with ingress filtering (b53_enable_vlan) */
	ret = sw_rreg(B53_VLAN_PAGE, B53_VLAN_CTRL0, 1, &vc0);
	if (!ret)
		ret = sw_rreg(B53_VLAN_PAGE, B53_VLAN_CTRL1, 1, &vc1);
	if (!ret)
		ret = sw_rreg(B53_VLAN_PAGE, B53_VLAN_CTRL4, 1, &vc4);
	if (!ret)
		ret = sw_rreg(B53_VLAN_PAGE, B53_VLAN_CTRL5, 1, &vc5);
	if (ret)
		goto fail;
	vc0 |= VC0_VLAN_EN | VC0_VID_CHK_EN | VC0_VID_HASH_VID;
	vc1 |= VC1_RX_MCST_UNTAG_EN | VC1_RX_MCST_FWD_EN;
	vc4 = (vc4 & ~VC4_ING_VID_CHECK_MASK) | (VC4_ING_VID_VIO_DROP << VC4_ING_VID_CHECK_S);
	vc5 = (vc5 | VC5_DROP_VTABLE_MISS) & ~VC5_VID_FFF_EN;
	ret = sw_wreg(B53_VLAN_PAGE, B53_VLAN_CTRL1, vc1, 1);
	if (!ret)
		ret = sw_wreg(B53_VLAN_PAGE, B53_VLAN_CTRL4, vc4, 1);
	if (!ret)
		ret = sw_wreg(B53_VLAN_PAGE, B53_VLAN_CTRL5, vc5, 1);
	if (!ret)
		ret = sw_wreg(B53_VLAN_PAGE, B53_VLAN_CTRL0, vc0, 1);
	if (!ret)
		ret = sw_rreg(B53_VLAN_PAGE, B53_VLAN_CTRL0, 1, &v);
	if (ret)
		goto fail;
	if (!(v & VC0_VLAN_EN)) {
		pr_err(DRV ": 802.1Q enable did not stick (ctrl0 0x%02x)\n", v);
		ret = -EIO;
		goto fail;
	}

	/* 4. forget addresses learned before the VLANs existed */
	ret = fast_age();
	if (ret)
		pr_warn(DRV ": fast age failed (%d), entries age out by themselves\n", ret);

	pr_info(DRV ": WAN = switch port %d (VID %d tagged on the uplink), LAN = mask 0x%x (VID %d untagged)\n",
		wan_port, wan_vid, lan_mask, lan_vid);
	extsw6764_wan_up();
	return 0;

fail:
	/* extsw6764's port-based fence stays and the WAN PHY stays down: WAN and
	 * LAN remain separated, the WAN simply has no link. */
	pr_err(DRV ": programming failed (%d); WAN jack isolated, no WAN\n", ret);
	return ret;
}

static void __exit cudy_e_wan_exit(void)
{
}

module_init(cudy_e_wan_init);
module_exit(cudy_e_wan_exit);
MODULE_DESCRIPTION("Cudy WR3600E (R82): WAN on BCM53134 port 3 via 802.1Q");
MODULE_LICENSE("GPL");
MODULE_SOFTDEP("pre: enet6764 extsw6764");
