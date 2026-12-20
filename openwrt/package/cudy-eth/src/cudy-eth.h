/* SPDX-License-Identifier: GPL-2.0 */
#ifndef _SYSPORT66_H
#define _SYSPORT66_H

#include <linux/bits.h>

#define TOPCTRL_REV_CNTL		0x00
#define TOPCTRL_RX_FLUSH_CNTL		0x04
#define TOPCTRL_TX_FLUSH_CNTL		0x08
#define TOPCTRL_MISC_SWAP_CFG		0x20
#define  TOPCTRL_SWAP_CSB_MASK		GENMASK(13, 11)
#define TOPCTRL_SIB_RX_CTRL		0x40
#define TOPCTRL_SIB_TX_CTRL		0x44

#define RBUF_CONTROL			0x00
#define  RBUF_RSB_MODE_MASK		GENMASK(1, 0)
#define  RBUF_RSB_MODE_RSB32		2
#define  RBUF_4B_ALIGN			BIT(2)
#define  RBUF_BTAG_STRIP		BIT(3)
#define  RBUF_BAD_PKT_DISCARD		BIT(4)
#define  RBUF_CUTTHROUGH_EN		BIT(6)
#define RBUF_PKT_RDY_THRESH		0x04
#define RBUF_OVFL_DISCARD_CNT		0x0c
#define RBUF_ERR_PKT_CNT		0x10
#define RBUF_BP_COUNT			0x24

#define RDMA_DESC(i)			((i) * 8)
#define RDMA_CONTROL			0x1080
#define  RDMA_EN			BIT(0)
#define  RDMA_RING_CFG_MASK		GENMASK(2, 1)
#define  RDMA_RING_CFG_DDR		BIT(1)
#define RDMA_STATUS			0x1084
#define  RDMA_STATUS_DISABLED		BIT(0)
#define  RDMA_STATUS_DESC_RAM_BUSY	BIT(1)
#define RDMA_LOCRAM_RING(q)		(0x10b0 + (q) * 4)
#define  RDMA_RING_EN			BIT(17)
#define RDMA_PKTBUF_SIZE(q)		(0x10d0 + (q) * 4)
#define RDMA_PINDEX(q)			(0x10f0 + (q) * 4)
#define RDMA_CINDEX(q)			(0x1110 + (q) * 4)
#define RDMA_BUFDONE_INTR_CFG(q)	(0x1130 + (q) * 4)
#define  RDMA_BUFDONE_THRESH_MASK	GENMASK(15, 0)
#define  RDMA_BUFDONE_TIMEOUT_SHIFT	16
#define RDMA_DDR_RING_START(i)		(0x1170 + (i) * 4)
#define RDMA_DDR_RING_SIZE(q)		(0x11b0 + (q) * 4)
#define RDMA_DISCARD_CNT(q)		(0x1210 + (q) * 4)

#define TDMA_WRITE_PORT_LO(r)		((r) * 8 + 0)
#define TDMA_WRITE_PORT_HI(r)		((r) * 8 + 4)
#define TDMA_RING_CONTROL(r)		(0x200 + (r) * 4)
#define  TDMA_RING_EN			BIT(1)
#define TDMA_RING_COUNT(r)		(0x300 + (r) * 4)
#define TDMA_RING_MAX_THRESH(r)		(0x380 + (r) * 4)
#define TDMA_RING_INTR_CONTROL(r)	(0x400 + (r) * 4)
#define  TDMA_RING_INTR_TIMEOUT_SHIFT	16
#define TDMA_RING_PC_INDEX(r)		(0x480 + (r) * 4)
#define  TDMA_PC_CONS_SHIFT		16
#define TDMA_RING_MAPPING(r)		(0x500 + (r) * 4)
#define  TDMA_MAPPING_IGNORE_STATUS	BIT(6)
#define TDMA_DDR_RING_START(i)		(0x600 + (i) * 4)
#define TDMA_DDR_RING_SIZE(r)		(0x700 + (r) * 4)
#define TDMA_DDR_RING_CTRL(r)		(0x780 + (r) * 4)
#define TDMA_DDR_RING_PUSH_TIMER(r)	(0x800 + (r) * 4)
#define TDMA_CONTROL			0x904
#define  TDMA_EN			BIT(0)
#define  TDMA_TSB_EN			BIT(1)
#define  TDMA_RING_CFG			BIT(19)
#define  TDMA_ACB_EN			BIT(27)
#define  TDMA_CSB_WR_EN			BIT(28)
#define  TDMA_TPD_16B_EN		BIT(29)
#define TDMA_STATUS			0x908
#define  TDMA_STATUS_DISABLED		BIT(0)
#define  TDMA_STATUS_LL_RAM_INIT_BUSY	BIT(1)
#define TDMA_TIER1_ARB_CTRL(i)		(0x910 + (i) * 4)
#define TDMA_TIER1_ARB_QUEUE_EN(i)	(0x930 + (i) * 4)
#define TDMA_TIER2_ARB_CTRL		0x950
#define TDMA_FREE_LIST_COUNT		0x964
#define TDMA_CSB_INTR_CFG		0x968
#define TDMA_CSB_ADDR_LO		0x96c
#define TDMA_CSB_ADDR_HI		0x970

#define SP66_CSB_LEN			128
#define SP66_CSB_INTR_CFG_STOCK		1

#define TDMA_MAX_THRESH_SIZE_MASK	GENMASK(10, 0)
#define TDMA_MAX_THRESH_UPPER		0x00100000
#define TDMA_RING_INTR_CONTROL_BOOT	0x3

#define SP66_IRQ_WIN_OFF		0x8200
#define SP66_IRQ_WIN_LEN		0x400
#define SP66_NUM_INTRL2			6
#define SP66_INTRL2(i)			(((i) >> 1) * 0x40 + ((i) & 1) * 0x18)
#define INTRL2_CPU_STATUS		0x00
#define INTRL2_CPU_CLEAR		0x08
#define INTRL2_CPU_MASK_STATUS		0x0c
#define INTRL2_CPU_MASK_SET		0x10
#define INTRL2_CPU_MASK_CLEAR		0x14
#define SP66_INTC(k)			(0x200 + (k) * 0x40)
#define INTC_MAPPING_31_24		0x00
#define INTC_MAPPING_23_16		0x04
#define INTC_MAPPING_15_8		0x08
#define INTC_MAPPING_7_0		0x0c
#define INTC_PSB_EN			0x10
#define INTC_CSB_EN			0x14
#define INTC_RRING_CSB_INTR_SRC_EN	0x18
#define  INTC_SEL_MASK			0xf
#define  INTC_SEL_CSB_DONE		2
#define  INTC_SEL_RDMA_MBD		3
#define SP66_CSB_INTC			1
#define SP66_CSB_INTRL2			2
#define SP66_CSB_EN_STOCK		0x0fffffff
#define SP66_NUM_IRQ_LINES		6
#define SP66_DEADDEAD			0xdeaddead

static inline int sp66_intrl2_to_line(int intrl2)
{
	return (intrl2 >> 1) + ((intrl2 & 1) ? 3 : 0);
}

#define SP66_DESC_ADDR_HI_MASK		0xffu
#define SP66_DESC_LEN_SHIFT		18
#define SP66_DESC_LEN_MASK		0x3fffu
#define SP66_TXD_SOP_EOP		(3u << 16)
#define SP66_TXD_APPEND_CRC		BIT(11)

#define SP66_RX_LOCRAM_RING		32
#define SP66_RX_DDR_MIN			64
#define SP66_RX_DDR_MAX			1024
#define SP66_RSB_LEN			32
#define SP66_RSB_LEN_ADJ_STOCK		36
#define SP66_RSB_POISON			0xffffffffu
#define SP66_RX_BUF_LEN			2048
#define SP66_RX_BUF_LOG2		11
#define SP66_RX_QUEUE			0
#define SP66_TX_RING			0
#define SP66_TX_RING_MIN		16
#define SP66_TX_RING_MAX		512
#define SP66_MAX_FRAME			1536

#define SP66_TAG_LEN			4
#define SP66_TAG_EGRESS_OPCODE		0x20
#define SP66_TAG_OPCODE_SHIFT		5
#define SP66_TAG_SRC_PORT_MASK		0x1f
#define SP66_LAN_PORT			5
#define SP66_IMP_PORT			8

#define SF2_PORT_TRAFFIC_CTRL(i)	((i) * 8)
#define  PORT_CTRL_RXTX_DISABLE		0x03
#define  PORT_CTRL_STP_STATE_MASK	(7u << 5)
#define  PORT_CTRL_SWITCH_RESERVE	(7u << 2)
#define  PORT_CTRL_IMP_RX_ALL_EN	0x1c
#define SF2_WAN_PORT_SEL		0x00130
#define  SF2_EN_MAN_TO_WAN		BIT(9)
#define SF2_DIS_LEARN			0x001e0
#define SF2_BRCM_HDR_RX_DIS		0x01300
#define SF2_BRCM_HDR_TX_DIS		0x01310
#define  SF2_BRCM_HDR_PORTS_MASK	0x1ff
#define SF2_PORT_VLAN_CTRL(i)		(0x18800 + (i) * 16)
#define  SF2_PBVLAN_IMP			0x100
#define  SF2_PBVLAN_ALL			0x1ff
#define SF2_STS_OVERRIDE(n)		(0x72000 + (n) * 0x10)
#define  SF2_OVR_LINK			0x01
#define  SF2_OVR_FDX			0x02
#define  SF2_OVR_1000			0x08
#define  SF2_OVR_2500			0x0c
#define  SF2_OVR_PAUSE			0x30
#define  SF2_OVR_EN			0x40
#define SF2_NUM_PORTS			8
#define SF2_MIB(port, reg)		((((0x20 + (port)) << 8) | (reg)) << 3)
#define  SF2_MIB_TX_OCTETS		0x00
#define  SF2_MIB_RX_OCTETS		0x44
#define SF2_DIRECT_DATA_WR		0x08

#endif
