// SPDX-License-Identifier: GPL-2.0

#include <linux/bitfield.h>
#include <linux/bitops.h>
#include <linux/delay.h>
#include <linux/dma-mapping.h>
#include <linux/etherdevice.h>
#include <linux/ethtool.h>
#include <linux/hrtimer.h>
#include <linux/if_vlan.h>
#include <linux/interrupt.h>
#include <linux/io.h>
#include <linux/iopoll.h>
#include <linux/log2.h>
#include <linux/module.h>
#include <linux/mtd/mtd.h>
#include <linux/mutex.h>
#include <linux/netdevice.h>
#include <linux/of.h>
#include <linux/of_address.h>
#include <linux/of_irq.h>
#include <linux/platform_device.h>
#include <linux/skbuff.h>
#include <linux/spinlock.h>
#include <linux/u64_stats_sync.h>
#include <linux/version.h>
#include <linux/workqueue.h>
#if LINUX_VERSION_CODE >= KERNEL_VERSION(6, 12, 0)
#include <linux/unaligned.h>
#else
#include <asm/unaligned.h>
#endif

#include "cudy-eth.h"

#define DRV_NAME		"cudy-eth"

static int split = 1;
module_param(split, int, 0444);
MODULE_PARM_DESC(split, "1 = eth0 WAN role + eth1 LAN role, demuxed by Broadcom tag; 0 = one eth0");

static unsigned int wan_port;
module_param(wan_port, uint, 0444);
MODULE_PARM_DESC(wan_port, "SF2 port of the WAN role in split mode (0 = internal GPHY, 6 = serdes1)");

static unsigned int tx_ring = 128;
module_param(tx_ring, uint, 0444);
MODULE_PARM_DESC(tx_ring, "TX descriptors in flight (16..512, rounded up to a power of two)");

static unsigned int rx_offset;
module_param(rx_offset, uint, 0444);
MODULE_PARM_DESC(rx_offset, "bytes added to each RX DMA address (0..14; 2 aligns the IP header if the RDMA accepts it)");

static int rx_ddr;
module_param(rx_ddr, int, 0444);
MODULE_PARM_DESC(rx_ddr, "1 = RX descriptor ring in DDR + RSB32 (stock archer.ko layout, experimental); 0 = 32-entry on-chip ring");

static unsigned int rx_ddr_size = 1024;
module_param(rx_ddr_size, uint, 0444);
MODULE_PARM_DESC(rx_ddr_size, "rx_ddr=1: descriptors (64..1024, rounded up to a power of two)");

static int rx_len_adj = -1;
module_param(rx_len_adj, int, 0444);
MODULE_PARM_DESC(rx_len_adj, "frame length = hardware length - this (-1 = learn from IPv4 frames; 0 on-chip / 36 DDR until then)");

static int irq_mode = 1;
module_param(irq_mode, int, 0444);
MODULE_PARM_DESC(irq_mode, "0 = polling only; 1 = interrupts (discovered unless rx_intrl2/rx_bit are given)");

static int intc_rx_map = 1;
module_param(intc_rx_map, int, 0444);
MODULE_PARM_DESC(intc_rx_map, "1 = write INTC0 MAPPING_7_0[3:0] = 3 (RDMA buffer-done -> INTRL2 0 bit 0, as stock archer.ko); restored at close");

static int tx_csb;
module_param(tx_csb, int, 0444);
MODULE_PARM_DESC(tx_csb, "1 = TX completion status block in DDR + CSB-done interrupt (stock archer.ko: INTC1, INTRL2 2 bit 0, sysport-irq-1), experimental; 0 = consumer index register only");

static int irq_cpu;
module_param(irq_cpu, int, 0444);
MODULE_PARM_DESC(irq_cpu, "CPU the requested sysport-irq lines are pinned to, also published as affinity hint (-1 = leave to the system)");

static int rx_intrl2 = -1;
module_param(rx_intrl2, int, 0444);
MODULE_PARM_DESC(rx_intrl2, "INTRL2 instance 0..5 carrying RDMA buffer-done (-1 = discover)");

static int rx_bit = -1;
module_param(rx_bit, int, 0444);
MODULE_PARM_DESC(rx_bit, "bit 0..31 of rx_intrl2 (-1 = discover)");

static int rx_line = -1;
module_param(rx_line, int, 0444);
MODULE_PARM_DESC(rx_line, "sysport-irq-N line for the RX bit (-1 = derive from rx_intrl2, then try the others)");

/*
 * As in mainline's bcmsysport, the TX rings have the second INTRL2, a bit each.
 * The search never found another one, but in many boots it finds none, and then
 * a full ring waits for the timer.
 */
static int tx_intrl2 = 1;
module_param(tx_intrl2, int, 0444);
MODULE_PARM_DESC(tx_intrl2, "INTRL2 instance 0..5 carrying TDMA ring 0 done (-1 = discover)");

static int tx_bit;
module_param(tx_bit, int, 0444);
MODULE_PARM_DESC(tx_bit, "bit 0..31 of tx_intrl2 (-1 = discover)");

static int tx_line = -1;
module_param(tx_line, int, 0444);
MODULE_PARM_DESC(tx_line, "sysport-irq-N line for the TX bit (-1 = derive from tx_intrl2, then try the others)");

static unsigned int rx_irq_thresh = 1;
module_param(rx_irq_thresh, uint, 0444);
MODULE_PARM_DESC(rx_irq_thresh, "RDMA_BUFDONE_INTR_CFG packet threshold [15:0]");

static unsigned int rx_irq_timeout;
module_param(rx_irq_timeout, uint, 0444);
MODULE_PARM_DESC(rx_irq_timeout, "RDMA_BUFDONE_INTR_CFG timeout [31:16], hardware ticks");

static unsigned int tx_irq_thresh = 1;
module_param(tx_irq_thresh, uint, 0444);
MODULE_PARM_DESC(tx_irq_thresh, "TDMA ring 0 INTR_CONTROL threshold [10:0] (TX discovery, and permanently with tx_csb=1; stock 128)");

static unsigned int tx_irq_timeout;
module_param(tx_irq_timeout, uint, 0444);
MODULE_PARM_DESC(tx_irq_timeout, "TDMA ring 0 INTR_CONTROL timeout [31:16], 1 us ticks (stock 826)");

static unsigned int discover_ms = 60000;
module_param(discover_ms, uint, 0444);
MODULE_PARM_DESC(discover_ms, "give up interrupt discovery/verification after this long (per source)");

static unsigned int poll_us = 200;
module_param(poll_us, uint, 0644);
MODULE_PARM_DESC(poll_us, "polling mode: timer period in us (rounds up to a jiffy without high-res timers)");

static unsigned int poll_hold_us = 1000;
module_param(poll_hold_us, uint, 0644);
MODULE_PARM_DESC(poll_hold_us, "polling mode: keep NAPI busy-polling this long after the last packet");

static int flow_control = -1;
module_param(flow_control, int, 0444);
MODULE_PARM_DESC(flow_control, "pause bits of the forced SF2 ports: -1 = on towards the external switch, elsewhere what boot set, 0 = off, 1 = on");

static int serdes_port = 5;
module_param(serdes_port, int, 0444);
MODULE_PARM_DESC(serdes_port, "SF2 port forced to 2.5G link at open, as enet6764 does (-1 = none)");

#define SP66_MAX_NDEVS		2
#define SP66_HK_NS		(10 * NSEC_PER_MSEC)
#define SP66_WORK_TICK		msecs_to_jiffies(20)
#define SP66_DISC_WINDOW	msecs_to_jiffies(30)
#define SP66_DISC_MIN_EVENTS	2
#define SP66_DISC_ROUNDS	3
#define SP66_VERIFY_IRQS	4
#define SP66_STUCK_TICKS	3
#define SP66_CSB_MATCHES	8
#define SP66_CSB_SILENT		4096
#define SP66_RX_LATE_POLLS	4
#define SP66_RX_LOST_POLLS	64
#define SP66_RX_DIAG_FRAMES	4
#define SP66_UNKNOWN		255

enum sp66_role {
	SP66_ROLE_LAN,
	SP66_ROLE_WAN,
};

struct sp66;

struct sp66_ndev {
	struct sp66		*sp;
	struct net_device	*ndev;
	u16			dest_map;
	u8			role;
	u8			index;
	struct u64_stats_sync	rx_syncp;
	u64_stats_t		rx_packets;
	u64_stats_t		rx_bytes;
	struct u64_stats_sync	tx_syncp;
	u64_stats_t		tx_packets;
	u64_stats_t		tx_bytes;
};

enum sp66_csb_state {
	SP66_CSB_OFF,
	SP66_CSB_CHECK,
	SP66_CSB_ON,
	SP66_CSB_FAILED,
};

struct sp66_rx_slot {
	void			*buf;
	dma_addr_t		dma;
};

struct sp66_tx_slot {
	struct sk_buff		*skb;
	dma_addr_t		dma;
	unsigned int		len;
	bool			bql;
};

struct sp66_line {
	struct sp66		*sp;
	int			idx;
	int			irq;
	int			users;
	bool			hinted;
	unsigned long		count;
	unsigned long		spurious;
};

struct sp66_src {
	const char		*name;
	int			intrl2;
	int			bit;
	int			line_param;
	int			line;
	void __iomem		*regs;
	bool			active;
	unsigned long		irqs;
	u8			lines_tried;
	unsigned long		deadline;
	unsigned long		verify_mark;
	unsigned long		stuck_mark;
	int			stuck_ticks;
	int			fired_line;
	bool			disc_quiet;
};

struct sp66_disc {
	struct sp66_src		*src;
	bool			on;
	int			round;
	unsigned long		win_start;
	unsigned long		ev_mark;
	unsigned long		tx_mark;
	unsigned long		deadline;
	unsigned int		passes;
	u32			cand[SP66_NUM_INTRL2];
	u32			bg[SP66_NUM_INTRL2];
};

enum sp66_phase {
	SP66_PH_IDLE,
	SP66_PH_DISC_RX,
	SP66_PH_VERIFY_RX,
	SP66_PH_DISC_TX,
	SP66_PH_VERIFY_TX,
	SP66_PH_DONE,
};

struct sp66_xstats {
	unsigned long		rx_refill_fail;
	unsigned long		rx_bad_len;
	unsigned long		rx_ring_resync;
	unsigned long		rx_drop_down;
	unsigned long		rx_tag_other;
	unsigned long		tx_ring_full;
	unsigned long		tx_map_err;
	unsigned long		tx_idx_anomaly;
	unsigned long		tx_timeouts;
	unsigned long		tx_done_csb;
	unsigned long		tx_done_reg;
	unsigned long		rx_rsb_late;
	unsigned long		rx_slot_relearn;
	unsigned long		timer_napi_kicks;
};

struct sp66 {
	struct device		*dev;
	void __iomem		*rbuf;
	void __iomem		*rdma;
	void __iomem		*tdma;
	void __iomem		*topctrl;
	void __iomem		*irqwin;
	void __iomem		*sf2core;
	void __iomem		*sf2reg;

	bool			split;
	unsigned int		wan_port;

	struct net_device	*ndevs[SP66_MAX_NDEVS];
	int			n_ndevs;
	struct net_device	*wan_ndev;
	struct net_device	*lan_ndev;
	struct napi_struct	napi;
	bool			napi_added;

	struct mutex		lock;
	int			open_count;
	bool			running;
	struct hrtimer		timer;

	struct sp66_line	lines[SP66_NUM_IRQ_LINES];
	struct sp66_src		rx_src;
	struct sp66_src		tx_src;
	struct sp66_disc	disc;
	enum sp66_phase		phase;
	bool			irq_verified;
	bool			polling_fallback;
	bool			intc_written;
	u32			intc_saved;
	bool			intc1_written;
	u32			intc1_saved[6];
	struct delayed_work	irq_work;

	struct sp66_rx_slot	*rx;
	unsigned int		rx_size;
	bool			rx_ddr;
	bool			rx_desc_leaked;
	bool			rx_bufs_kept;
	enum dma_data_direction	rx_dir;
	__le32			*rx_desc;
	dma_addr_t		rx_desc_dma;
	bool			rx_slot_known;
	u16			rx_slot_off;
	unsigned int		rx_late_polls;
	unsigned int		rx_diag;
	unsigned int		rx_rsb;
	unsigned int		rx_len_adj;
	unsigned int		rx_adj_cand;
	unsigned int		rx_adj_votes;
	u16			rx_cons;
	unsigned int		rx_buf_off;
	unsigned int		rx_frag_size;
	u64			last_rx_ns;
	unsigned long		rx_total;

	spinlock_t		tx_lock;
	spinlock_t		irq_lock;
	struct sp66_tx_slot	*tx;
	unsigned int		tx_size;
	u32			tx_prod;
	u32			tx_cons;
	u16			tx_hw_cons;
	unsigned int		tx_idx_step;
	unsigned long		tx_done_total;
	__le16			*tx_csb;
	dma_addr_t		tx_csb_dma;
	bool			tx_csb_leaked;
	u8			tx_csb_state;
	u16			tx_csb_seen;
	unsigned int		tx_csb_matches;
	unsigned long		tx_csb_mark;
	u32			tdma_csb_saved[3];
	u32			hk_tx_cons;

	u32			open_mark[3];
	u32			sf2_saved_ctrl[SF2_NUM_PORTS];
	u32			sf2_saved_pbvlan[SF2_NUM_PORTS];

	struct sp66_xstats	xs;
};

static u32 sp66_sf2_rd(struct sp66 *sp, u32 off)
{
	return readl(sp->sf2core + off);
}

static void sp66_sf2_wr(struct sp66 *sp, u32 off, u32 val)
{
	writel(val, sp->sf2core + off);
}

static u32 sp66_sf2_port_ctrl(struct sp66 *sp, int port)
{
	return readl(sp->sf2core + SF2_PORT_TRAFFIC_CTRL(port)) & 0xff;
}

static void sp66_sf2_set_port_ctrl(struct sp66 *sp, int port, u32 val)
{
	unsigned long flags;

	local_irq_save(flags);
	writel(0, sp->sf2reg + SF2_DIRECT_DATA_WR);
	writel(val, sp->sf2core + SF2_PORT_TRAFFIC_CTRL(port));
	local_irq_restore(flags);
}

/*
 * The external switch takes 2.5G and sends 1G to a jack: without pause it drops
 * what a burst has more than its buffers hold, and TCP from Wi-Fi to the LAN
 * gets a tenth of what it has with it. extsw6764 sets it at the other end.
 */
static u32 sp66_sf2_force(struct sp66 *sp, int port, u32 speed)
{
	u32 pause, ov;

	if (flow_control >= 0)
		pause = flow_control ? SF2_OVR_PAUSE : 0;
	else if (port == serdes_port)
		pause = SF2_OVR_PAUSE;
	else
		pause = sp66_sf2_rd(sp, SF2_STS_OVERRIDE(port)) & SF2_OVR_PAUSE;
	ov = SF2_OVR_EN | speed | SF2_OVR_FDX | SF2_OVR_LINK | pause;
	sp66_sf2_wr(sp, SF2_STS_OVERRIDE(port), ov);
	return ov;
}

static void sp66_sf2_open(struct sp66 *sp)
{
	u32 ctrl, ov_serdes = 0, ov_p0 = 0;
	int i;

	for (i = 0; i < SF2_NUM_PORTS; i++) {
		sp->sf2_saved_ctrl[i] = sp66_sf2_port_ctrl(sp, i);
		sp->sf2_saved_pbvlan[i] =
			sp66_sf2_rd(sp, SF2_PORT_VLAN_CTRL(i)) & 0xffff;
	}

	if (sp->split) {
		u32 hdr_dis = SF2_BRCM_HDR_PORTS_MASK &
			      ~(BIT(sp->wan_port) | BIT(SP66_LAN_PORT) |
				BIT(SP66_IMP_PORT));

		sp66_sf2_wr(sp, SF2_WAN_PORT_SEL,
			    SF2_EN_MAN_TO_WAN | BIT(sp->wan_port));
		sp66_sf2_wr(sp, SF2_DIS_LEARN, BIT(sp->wan_port));
		sp66_sf2_wr(sp, SF2_BRCM_HDR_RX_DIS, hdr_dis);
		sp66_sf2_wr(sp, SF2_BRCM_HDR_TX_DIS, hdr_dis);
	}

	for (i = 0; i < SF2_NUM_PORTS; i++) {
		sp66_sf2_wr(sp, SF2_PORT_VLAN_CTRL(i), SF2_PBVLAN_IMP | BIT(i));
		ctrl = sp66_sf2_port_ctrl(sp, i) &
		       ~(PORT_CTRL_RXTX_DISABLE | PORT_CTRL_STP_STATE_MASK);
		sp66_sf2_set_port_ctrl(sp, i, ctrl);
	}

	ctrl = (sp66_sf2_port_ctrl(sp, SP66_IMP_PORT) &
		~(PORT_CTRL_RXTX_DISABLE | PORT_CTRL_STP_STATE_MASK)) |
	       PORT_CTRL_IMP_RX_ALL_EN;
	sp66_sf2_set_port_ctrl(sp, SP66_IMP_PORT, ctrl);
	sp66_sf2_wr(sp, SF2_PORT_VLAN_CTRL(SP66_IMP_PORT), SF2_PBVLAN_ALL);

	if (serdes_port >= 0 && serdes_port < SF2_NUM_PORTS) {
		ov_serdes = sp66_sf2_force(sp, serdes_port, SF2_OVR_2500);
		ov_p0 = sp66_sf2_force(sp, 0, SF2_OVR_1000);
		if (sp->wan_port != 0 && sp->wan_port != serdes_port)
			sp66_sf2_force(sp, sp->wan_port, SF2_OVR_2500);
	}

	dev_info(sp->dev,
		 "SF2 open: split %d wan P%u, pbvlan wan 0x%03x lan 0x%03x, override P%d 0x%02x P0 0x%02x\n",
		 sp->split, sp->wan_port,
		 sp66_sf2_rd(sp, SF2_PORT_VLAN_CTRL(sp->wan_port)) & 0xffff,
		 sp66_sf2_rd(sp, SF2_PORT_VLAN_CTRL(SP66_LAN_PORT)) & 0xffff,
		 serdes_port, ov_serdes, ov_p0);
}

static void sp66_sf2_close(struct sp66 *sp)
{
	u32 ctrl;
	int i;

	for (i = 0; i < SF2_NUM_PORTS; i++) {
		ctrl = (sp66_sf2_port_ctrl(sp, i) & PORT_CTRL_SWITCH_RESERVE) |
		       (sp->sf2_saved_ctrl[i] & ~PORT_CTRL_SWITCH_RESERVE);
		sp66_sf2_set_port_ctrl(sp, i, ctrl);
		sp66_sf2_wr(sp, SF2_PORT_VLAN_CTRL(i), sp->sf2_saved_pbvlan[i]);
	}
}

static u32 sp66_l2_rd(struct sp66 *sp, int i, u32 reg)
{
	return readl(sp->irqwin + SP66_INTRL2(i) + reg);
}

static void sp66_l2_wr(struct sp66 *sp, int i, u32 reg, u32 val)
{
	writel(val, sp->irqwin + SP66_INTRL2(i) + reg);
}

static u32 sp66_rx_irq_cfg(void)
{
	return (rx_irq_thresh & RDMA_BUFDONE_THRESH_MASK) |
	       (rx_irq_timeout << RDMA_BUFDONE_TIMEOUT_SHIFT);
}

static u32 sp66_tx_irq_cfg(void)
{
	return (tx_irq_thresh & TDMA_MAX_THRESH_SIZE_MASK) |
	       (tx_irq_timeout << TDMA_RING_INTR_TIMEOUT_SHIFT);
}

static u32 sp66_tx_intr_idle(struct sp66 *sp)
{
	return sp->tx_csb ? sp66_tx_irq_cfg() : TDMA_RING_INTR_CONTROL_BOOT;
}

static void sp66_src_arm(struct sp66 *sp, struct sp66_src *src, bool on)
{
	if (src == &sp->rx_src)
		writel(on ? sp66_rx_irq_cfg() : 0,
		       sp->rdma + RDMA_BUFDONE_INTR_CFG(SP66_RX_QUEUE));
	else
		writel(on ? sp66_tx_irq_cfg() : 0,
		       sp->tdma + TDMA_RING_INTR_CONTROL(SP66_TX_RING));
}

static u32 sp66_owned_bits(struct sp66 *sp, int i)
{
	u32 m = 0;

	if (sp->rx_src.active && sp->rx_src.intrl2 == i)
		m |= BIT(sp->rx_src.bit);
	if (sp->tx_src.active && sp->tx_src.intrl2 == i)
		m |= BIT(sp->tx_src.bit);
	return m;
}

static bool sp66_src_ack(struct sp66_src *src, int line)
{
	void __iomem *regs = smp_load_acquire(&src->regs);
	u32 bit;

	if (!regs)
		return false;
	bit = BIT(src->bit);
	if (!(readl(regs + INTRL2_CPU_STATUS) &
	      ~readl(regs + INTRL2_CPU_MASK_STATUS) & bit))
		return false;
	writel(bit, regs + INTRL2_CPU_MASK_SET);
	writel(bit, regs + INTRL2_CPU_CLEAR);
	if (!READ_ONCE(src->active))
		return true;
	if (READ_ONCE(src->line) == line)
		src->irqs++;
	else
		WRITE_ONCE(src->fired_line, line);
	return true;
}

static irqreturn_t sp66_isr(int irq, void *data)
{
	struct sp66_line *l = data;
	struct sp66 *sp = l->sp;
	bool hit;

	hit = sp66_src_ack(&sp->rx_src, l->idx);
	hit |= sp66_src_ack(&sp->tx_src, l->idx);
	if (!hit) {
		l->spurious++;
		return IRQ_NONE;
	}
	l->count++;
	napi_schedule(&sp->napi);
	return IRQ_HANDLED;
}

static void sp66_src_unmask(struct sp66 *sp, struct sp66_src *src)
{
	unsigned long flags;

	spin_lock_irqsave(&sp->irq_lock, flags);
	if (src->active)
		writel(BIT(src->bit), src->regs + INTRL2_CPU_MASK_CLEAR);
	spin_unlock_irqrestore(&sp->irq_lock, flags);
}

static void sp66_src_set_active(struct sp66 *sp, struct sp66_src *src,
				bool on)
{
	unsigned long flags;

	spin_lock_irqsave(&sp->irq_lock, flags);
	WRITE_ONCE(src->active, on);
	writel(BIT(src->bit), src->regs +
	       (on ? INTRL2_CPU_MASK_CLEAR : INTRL2_CPU_MASK_SET));
	spin_unlock_irqrestore(&sp->irq_lock, flags);
}

static void sp66_line_pin(struct sp66 *sp, struct sp66_line *l)
{
	if (irq_cpu < 0)
		return;
	if (irq_cpu >= nr_cpu_ids || !cpu_online(irq_cpu)) {
		dev_warn(sp->dev, "irq_cpu=%d is not an online CPU, sysport-irq-%d left unpinned\n",
			 irq_cpu, l->idx);
		return;
	}
	if (irq_set_affinity_and_hint(l->irq, cpumask_of(irq_cpu)))
		dev_warn(sp->dev, "sysport-irq-%d (irq %d): cannot pin to cpu%d\n",
			 l->idx, l->irq, irq_cpu);
	else
		l->hinted = true;
}

static int sp66_line_get(struct sp66 *sp, int idx)
{
	struct sp66_line *l = &sp->lines[idx];
	int ret;

	if (l->irq <= 0)
		return -ENXIO;
	if (l->users++)
		return 0;
	ret = request_irq(l->irq, sp66_isr, 0, DRV_NAME, l);
	if (ret) {
		l->users = 0;
		dev_warn(sp->dev, "sysport-irq-%d (irq %d): request_irq %d\n",
			 idx, l->irq, ret);
		return ret;
	}
	sp66_line_pin(sp, l);
	return 0;
}

static void sp66_line_put(struct sp66 *sp, int idx)
{
	struct sp66_line *l = &sp->lines[idx];

	if (--l->users)
		return;
	if (l->hinted)
		irq_update_affinity_hint(l->irq, NULL);
	l->hinted = false;
	free_irq(l->irq, l);
}

static void sp66_src_drop(struct sp66 *sp, struct sp66_src *src)
{
	if (src->line < 0)
		return;
	sp66_src_set_active(sp, src, false);
	sp66_line_put(sp, src->line);
	WRITE_ONCE(src->line, -1);
}

static struct sp66_src *sp66_other_src(struct sp66 *sp, struct sp66_src *src)
{
	return src == &sp->rx_src ? &sp->tx_src : &sp->rx_src;
}

static int sp66_src_install(struct sp66 *sp, struct sp66_src *src)
{
	struct sp66_src *other = sp66_other_src(sp, src);
	int i, line;

	for (;;) {
		line = -1;
		if (src->line_param >= 0) {
			if (!src->lines_tried)
				line = src->line_param;
		} else if (other->active && other->intrl2 == src->intrl2 &&
			   !(src->lines_tried & BIT(other->line))) {
			line = other->line;
		} else if (!(src->lines_tried &
			     BIT(sp66_intrl2_to_line(src->intrl2)))) {
			line = sp66_intrl2_to_line(src->intrl2);
		} else {
			for (i = 0; i < SP66_NUM_IRQ_LINES; i++)
				if (!(src->lines_tried & BIT(i))) {
					line = i;
					break;
				}
		}
		if (line < 0)
			return -ENODEV;
		src->lines_tried |= BIT(line);
		if (!sp66_line_get(sp, line))
			break;
	}

	src->verify_mark = src->irqs;
	src->stuck_ticks = 0;
	WRITE_ONCE(src->fired_line, -1);
	WRITE_ONCE(src->line, line);
	smp_store_release(&src->regs, sp->irqwin + SP66_INTRL2(src->intrl2));
	sp66_src_set_active(sp, src, true);
	dev_info(sp->dev, "%s interrupt: INTRL2 %d bit %d on sysport-irq-%d (irq %d), verifying\n",
		 src->name, src->intrl2, src->bit, line, sp->lines[line].irq);
	return 0;
}

static void sp66_src_adopt_line(struct sp66 *sp, struct sp66_src *src)
{
	int fired = READ_ONCE(src->fired_line), old = src->line;

	if (fired < 0 || fired == old)
		return;
	WRITE_ONCE(src->fired_line, -1);
	if (sp66_line_get(sp, fired))
		return;
	WRITE_ONCE(src->line, fired);
	src->lines_tried |= BIT(fired);
	src->verify_mark = src->irqs;
	src->stuck_ticks = 0;
	sp66_line_put(sp, old);
	dev_info(sp->dev, "%s interrupt: arrives on sysport-irq-%d, not %d: moved\n",
		 src->name, fired, old);
}

static int sp66_src_verify(struct sp66 *sp, struct sp66_src *src)
{
	u32 bit = BIT(src->bit);

	sp66_src_adopt_line(sp, src);
	if (src->irqs - src->verify_mark >= SP66_VERIFY_IRQS)
		return 1;
	if (time_after(jiffies, src->deadline))
		return -ETIMEDOUT;

	if (readl(src->regs + INTRL2_CPU_STATUS) &
	    ~readl(src->regs + INTRL2_CPU_MASK_STATUS) & bit) {
		if (!src->stuck_ticks++)
			src->stuck_mark = src->irqs;
		if (src->stuck_ticks >= SP66_STUCK_TICKS &&
		    src->irqs == src->stuck_mark) {
			dev_warn(sp->dev, "%s interrupt: bit pending but sysport-irq-%d silent, trying another line\n",
				 src->name, src->line);
			sp66_src_drop(sp, src);
			return sp66_src_install(sp, src);
		}
	} else {
		src->stuck_ticks = 0;
	}
	return 0;
}

static int sp66_src_start_verify(struct sp66 *sp, struct sp66_src *src)
{
	src->lines_tried = 0;
	src->deadline = jiffies + msecs_to_jiffies(discover_ms);
	sp66_src_arm(sp, src, true);
	return sp66_src_install(sp, src);
}

static unsigned long sp66_disc_events(struct sp66 *sp)
{
	if (sp->disc.src == &sp->rx_src)
		return READ_ONCE(sp->rx_total);
	return READ_ONCE(sp->tx_done_total);
}

static void sp66_disc_window(struct sp66 *sp, bool on)
{
	struct sp66_disc *d = &sp->disc;
	u32 st;
	int i;

	d->on = on;
	sp66_src_arm(sp, d->src, on);
	for (i = 0; i < SP66_NUM_INTRL2; i++) {
		st = sp66_l2_rd(sp, i, INTRL2_CPU_STATUS) & ~sp66_owned_bits(sp, i);
		if (st)
			sp66_l2_wr(sp, i, INTRL2_CPU_CLEAR, st);
	}
	d->ev_mark = sp66_disc_events(sp);
	d->tx_mark = READ_ONCE(sp->tx_done_total);
	d->win_start = jiffies;
}

static void sp66_disc_reset(struct sp66_disc *d)
{
	d->round = 0;
	memset(d->cand, 0xff, sizeof(d->cand));
	memset(d->bg, 0, sizeof(d->bg));
}

static void sp66_disc_begin(struct sp66 *sp, struct sp66_src *src)
{
	struct sp66_disc *d = &sp->disc;

	d->src = src;
	d->deadline = jiffies + msecs_to_jiffies(discover_ms);
	d->passes = 0;
	sp66_disc_reset(d);
	dev_info(sp->dev, "discovering the %s interrupt bit, needs %s traffic\n",
		 src->name, src->name);
	sp66_disc_window(sp, false);
}

static void sp66_disc_dump(struct sp66 *sp, const char *what)
{
	struct sp66_disc *d = &sp->disc;
	const u32 *c = d->cand, *b = d->bg;

	dev_info(sp->dev, "%s discovery, %s (%u passes): INTRL2 0..5 armed-always %08x %08x %08x %08x %08x %08x seen-disarmed %08x %08x %08x %08x %08x %08x\n",
		 d->src->name, what, d->passes,
		 c[0], c[1], c[2], c[3], c[4], c[5],
		 b[0], b[1], b[2], b[3], b[4], b[5]);
}

static bool sp66_disc_pick(struct sp66 *sp)
{
	struct sp66_disc *d = &sp->disc;
	struct sp66_src *src = d->src;
	int i, total = 0;
	u32 f;

	for (i = 0; i < SP66_NUM_INTRL2; i++) {
		f = d->cand[i] & ~d->bg[i];
		if (!f)
			continue;
		total += hweight32(f);
		if (src->intrl2 < 0) {
			src->intrl2 = i;
			src->bit = __ffs(f);
		}
	}
	if (!total)
		return false;
	if (total > 1) {
		dev_warn(sp->dev, "%s: %d candidate bits, using INTRL2 %d bit %d\n",
			 src->name, total, src->intrl2, src->bit);
		sp66_disc_dump(sp, "candidates");
	}
	dev_info(sp->dev, "%s done interrupt discovered: INTRL2 %d bit %d (pass %s_intrl2=%d %s_bit=%d to skip discovery)\n",
		 src->name, src->intrl2, src->bit, src->name, src->intrl2,
		 src->name, src->bit);
	return true;
}

static int sp66_disc_step(struct sp66 *sp)
{
	struct sp66_disc *d = &sp->disc;
	u32 st;
	int i;

	if (time_after(jiffies, d->deadline)) {
		sp66_disc_dump(sp, "gave up");
		return -ETIMEDOUT;
	}
	if (sp66_disc_events(sp) - d->ev_mark < SP66_DISC_MIN_EVENTS ||
	    time_before(jiffies, d->win_start + SP66_DISC_WINDOW))
		return 0;
	if (d->src == &sp->rx_src && !d->on &&
	    READ_ONCE(sp->tx_done_total) == d->tx_mark)
		return 0;

	for (i = 0; i < SP66_NUM_INTRL2; i++) {
		st = sp66_l2_rd(sp, i, INTRL2_CPU_STATUS) & ~sp66_owned_bits(sp, i);
		if (d->on)
			d->cand[i] &= st;
		else
			d->bg[i] |= st;
	}
	if (d->on && ++d->round == SP66_DISC_ROUNDS) {
		if (sp66_disc_pick(sp))
			return 1;
		d->passes++;
		if (!d->src->disc_quiet)
			sp66_disc_dump(sp, "no unique bit yet");
		sp66_disc_reset(d);
	}
	sp66_disc_window(sp, !d->on);
	return 0;
}

static void sp66_rx_path_mark(struct sp66 *sp, u32 *m)
{
	m[0] = readl(sp->rdma + RDMA_PINDEX(SP66_RX_QUEUE)) & 0xffff;
	m[1] = sp66_sf2_rd(sp, SF2_MIB(SP66_LAN_PORT, SF2_MIB_RX_OCTETS));
	m[2] = sp66_sf2_rd(sp, SF2_MIB(SP66_IMP_PORT, SF2_MIB_TX_OCTETS));
}

static void sp66_rx_path_report(struct sp66 *sp)
{
	u32 now[3], p5, imp;
	u16 pi;
	const char *where;

	sp66_rx_path_mark(sp, now);
	pi = now[0] - sp->open_mark[0];
	p5 = now[1] - sp->open_mark[1];
	imp = now[2] - sp->open_mark[2];
	if (pi)
		where = "frames do reach ring 0";
	else if (imp)
		where = "frames leave the switch to the IMP but never reach ring 0";
	else if (p5)
		where = "frames enter the switch on P5 but are not sent to the IMP";
	else
		where = "nothing arrives on P5: no LAN traffic, or the P5/serdes link is down";
	dev_err(sp->dev, "RX path since open: SF2 P5 rx octets +%u, SF2 IMP tx octets +%u, RDMA PINDEX +%u: %s\n",
		p5, imp, pi, where);
}

static void sp66_fallback(struct sp66 *sp, const char *why)
{
	sp66_src_drop(sp, &sp->tx_src);
	sp66_src_drop(sp, &sp->rx_src);
	sp66_src_arm(sp, &sp->rx_src, false);
	writel(sp66_tx_intr_idle(sp),
	       sp->tdma + TDMA_RING_INTR_CONTROL(SP66_TX_RING));
	WRITE_ONCE(sp->irq_verified, false);
	sp->polling_fallback = true;
	sp->phase = SP66_PH_DONE;
	dev_err(sp->dev, "POLLING FALLBACK (%s): RX is polled every %u us with a %u us busy hold, expect high CPU load and extra latency\n",
		why, poll_us, poll_hold_us);
	sp66_rx_path_report(sp);
}

static void sp66_tx_irq_unavailable(struct sp66 *sp, const char *why)
{
	sp66_src_drop(sp, &sp->tx_src);
	writel(sp66_tx_intr_idle(sp),
	       sp->tdma + TDMA_RING_INTR_CONTROL(SP66_TX_RING));
	sp->phase = SP66_PH_DONE;
	dev_info(sp->dev, "no TX completion interrupt (%s): TX is reclaimed from NAPI, xmit and the 10 ms timer\n",
		 why);
}

static void sp66_start_tx_irq(struct sp66 *sp)
{
	if (sp->tx_src.intrl2 < 0) {
		sp66_disc_begin(sp, &sp->tx_src);
		sp->phase = SP66_PH_DISC_TX;
	} else if (sp66_src_start_verify(sp, &sp->tx_src)) {
		sp66_tx_irq_unavailable(sp, "no line could be requested");
	} else {
		sp->phase = SP66_PH_VERIFY_TX;
	}
}

static void sp66_irq_work(struct work_struct *work)
{
	struct sp66 *sp = container_of(to_delayed_work(work), struct sp66,
				       irq_work);
	int r;

	if (!READ_ONCE(sp->running))
		return;

	switch (sp->phase) {
	case SP66_PH_DISC_RX:
		r = sp66_disc_step(sp);
		if (r < 0)
			sp66_fallback(sp, "no RX buffer-done bit found");
		else if (r > 0 && sp66_src_start_verify(sp, &sp->rx_src))
			sp66_fallback(sp, "no line could be requested");
		else if (r > 0)
			sp->phase = SP66_PH_VERIFY_RX;
		break;
	case SP66_PH_VERIFY_RX:
		r = sp66_src_verify(sp, &sp->rx_src);
		if (r < 0) {
			sp66_fallback(sp, "RX interrupt never arrived on any line");
		} else if (r > 0) {
			WRITE_ONCE(sp->irq_verified, true);
			dev_info(sp->dev, "RX interrupt verified on sysport-irq-%d (irq %d): interrupt mode\n",
				 sp->rx_src.line, sp->lines[sp->rx_src.line].irq);
			sp66_start_tx_irq(sp);
		}
		break;
	case SP66_PH_DISC_TX:
		r = sp66_disc_step(sp);
		if (r < 0)
			sp66_tx_irq_unavailable(sp, "no TX done bit found");
		else if (r > 0 && sp66_src_start_verify(sp, &sp->tx_src))
			sp66_tx_irq_unavailable(sp, "no line could be requested");
		else if (r > 0)
			sp->phase = SP66_PH_VERIFY_TX;
		break;
	case SP66_PH_VERIFY_TX:
		r = sp66_src_verify(sp, &sp->tx_src);
		if (r < 0) {
			sp66_tx_irq_unavailable(sp, "TX interrupt never arrived");
		} else if (r > 0) {
			sp->phase = SP66_PH_DONE;
			dev_info(sp->dev, "TX interrupt verified on sysport-irq-%d (irq %d)\n",
				 sp->tx_src.line, sp->lines[sp->tx_src.line].irq);
		}
		break;
	default:
		return;
	}
	if (sp->phase != SP66_PH_DONE)
		schedule_delayed_work(&sp->irq_work, SP66_WORK_TICK);
}

static void sp66_irq_dump(struct sp66 *sp)
{
	void __iomem *c;
	int i;

	for (i = 0; i < SP66_NUM_INTRL2; i++)
		dev_info(sp->dev, "INTRL2 %d: status %08x mask %08x\n", i,
			 sp66_l2_rd(sp, i, INTRL2_CPU_STATUS),
			 sp66_l2_rd(sp, i, INTRL2_CPU_MASK_STATUS));
	for (i = 0; i < 3; i++) {
		c = sp->irqwin + SP66_INTC(i);
		dev_info(sp->dev, "INTC %d: map %08x %08x %08x %08x psb %08x csb %08x rring_csb_src %08x\n",
			 i, readl(c + INTC_MAPPING_31_24),
			 readl(c + INTC_MAPPING_23_16),
			 readl(c + INTC_MAPPING_15_8),
			 readl(c + INTC_MAPPING_7_0), readl(c + INTC_PSB_EN),
			 readl(c + INTC_CSB_EN),
			 readl(c + INTC_RRING_CSB_INTR_SRC_EN));
	}
	c = sp->irqwin + SP66_INTC(0) + INTC_MAPPING_7_0;
	if ((readl(c) & INTC_SEL_MASK) == INTC_SEL_RDMA_MBD)
		dev_info(sp->dev, "INTC0 already routes RDMA buffer-done to INTRL2 0 bit 0 (stock layout)\n");
}

static const struct {
	u8	reg;
	u32	val;
} sp66_intc1_stock[] = {
	{ INTC_CSB_EN,			SP66_CSB_EN_STOCK },
	{ INTC_RRING_CSB_INTR_SRC_EN,	1 },
	{ INTC_MAPPING_7_0,		INTC_SEL_CSB_DONE },
	{ INTC_MAPPING_15_8,		0 },
	{ INTC_MAPPING_23_16,		0 },
	{ INTC_MAPPING_31_24,		0 },
};

static void sp66_intc1_csb_map(struct sp66 *sp)
{
	void __iomem *c = sp->irqwin + SP66_INTC(SP66_CSB_INTC);
	int i;

	BUILD_BUG_ON(ARRAY_SIZE(sp66_intc1_stock) != ARRAY_SIZE(sp->intc1_saved));
	for (i = 0; i < ARRAY_SIZE(sp66_intc1_stock); i++) {
		sp->intc1_saved[i] = readl(c + sp66_intc1_stock[i].reg);
		writel(sp66_intc1_stock[i].val, c + sp66_intc1_stock[i].reg);
	}
	sp->intc1_written = true;
	if (sp->tx_src.intrl2 < 0) {
		sp->tx_src.intrl2 = SP66_CSB_INTRL2;
		sp->tx_src.bit = 0;
	}
	dev_info(sp->dev, "tx_csb=1: INTC1 csb_en %08x rring_csb_src %08x map %08x %08x %08x %08x (stock), TX done = INTRL2 %d bit %d\n",
		 readl(c + INTC_CSB_EN), readl(c + INTC_RRING_CSB_INTR_SRC_EN),
		 readl(c + INTC_MAPPING_31_24), readl(c + INTC_MAPPING_23_16),
		 readl(c + INTC_MAPPING_15_8), readl(c + INTC_MAPPING_7_0),
		 sp->tx_src.intrl2, sp->tx_src.bit);
}

static void sp66_intc_restore(struct sp66 *sp)
{
	void __iomem *c = sp->irqwin + SP66_INTC(SP66_CSB_INTC);
	int i;

	if (sp->intc_written)
		writel(sp->intc_saved,
		       sp->irqwin + SP66_INTC(0) + INTC_MAPPING_7_0);
	sp->intc_written = false;
	if (sp->intc1_written)
		for (i = ARRAY_SIZE(sp66_intc1_stock) - 1; i >= 0; i--)
			writel(sp->intc1_saved[i], c + sp66_intc1_stock[i].reg);
	sp->intc1_written = false;
}

static void sp66_irq_start(struct sp66 *sp)
{
	int i;

	WRITE_ONCE(sp->irq_verified, false);
	sp->polling_fallback = false;
	sp->phase = SP66_PH_DONE;

	if (!irq_mode) {
		sp->polling_fallback = true;
		dev_info(sp->dev, "irq_mode=0: RX is polled\n");
		return;
	}
	if (!sp->irqwin) {
		sp66_fallback(sp, "sysport-blk interrupt window not mapped");
		return;
	}
	if (sp66_l2_rd(sp, 0, INTRL2_CPU_MASK_STATUS) == SP66_DEADDEAD) {
		sp66_fallback(sp, "INTRL2 reads 0xdeaddead");
		return;
	}

	sp66_irq_dump(sp);
	for (i = 0; i < SP66_NUM_INTRL2; i++)
		sp66_l2_wr(sp, i, INTRL2_CPU_MASK_SET, ~0u);

	if (intc_rx_map) {
		void __iomem *map = sp->irqwin + SP66_INTC(0) + INTC_MAPPING_7_0;

		sp->intc_saved = readl(map);
		sp->intc_written = true;
		writel((sp->intc_saved & ~INTC_SEL_MASK) | INTC_SEL_RDMA_MBD, map);
		if (sp->rx_src.intrl2 < 0) {
			sp->rx_src.intrl2 = 0;
			sp->rx_src.bit = 0;
		}
		dev_info(sp->dev, "intc_rx_map=1: INTC0 MAPPING_7_0 0x%08x -> 0x%08x\n",
			 sp->intc_saved, readl(map));
	}
	if (sp->tx_csb)
		sp66_intc1_csb_map(sp);

	for (i = 0; i < SP66_NUM_INTRL2; i++) {
		u32 st = sp66_l2_rd(sp, i, INTRL2_CPU_STATUS);

		if (!st)
			continue;
		sp66_l2_wr(sp, i, INTRL2_CPU_CLEAR, st);
		st = sp66_l2_rd(sp, i, INTRL2_CPU_STATUS);
		if (st)
			dev_info(sp->dev, "INTRL2 %d: %08x still set after CLEAR (level source)\n",
				 i, st);
	}

	if (sp->rx_src.intrl2 >= 0) {
		if (sp66_src_start_verify(sp, &sp->rx_src)) {
			sp66_fallback(sp, "no line could be requested");
			return;
		}
		sp->phase = SP66_PH_VERIFY_RX;
	} else {
		sp66_disc_begin(sp, &sp->rx_src);
		sp->phase = SP66_PH_DISC_RX;
	}
	schedule_delayed_work(&sp->irq_work, SP66_WORK_TICK);
}

static void sp66_rx_locram_set(struct sp66 *sp, unsigned int idx,
			       dma_addr_t dma)
{
	void __iomem *d = sp->rdma + RDMA_DESC(idx);

	writel_relaxed(lower_32_bits(dma), d);
	writel_relaxed(((u32)SP66_RX_BUF_LEN << SP66_DESC_LEN_SHIFT) |
		       (upper_32_bits(dma) & SP66_DESC_ADDR_HI_MASK), d + 4);
}

static void sp66_rx_desc_set(struct sp66 *sp, unsigned int idx, dma_addr_t dma)
{
	if (!sp->rx_ddr) {
		sp66_rx_locram_set(sp, idx, dma);
		return;
	}
	sp->rx_desc[2 * idx] = cpu_to_le32(lower_32_bits(dma));
	sp->rx_desc[2 * idx + 1] =
		cpu_to_le32(upper_32_bits(dma) & SP66_DESC_ADDR_HI_MASK);
}

static u32 *sp66_rx_rsb(struct sp66 *sp, struct sp66_rx_slot *s)
{
	return s->buf + sp->rx_buf_off;
}

static void sp66_rx_repoison(struct sp66 *sp, struct sp66_rx_slot *s)
{
	put_unaligned(SP66_RSB_POISON, sp66_rx_rsb(sp, s));
	dma_sync_single_for_device(sp->dev, s->dma, SP66_RSB_LEN, sp->rx_dir);
}

static bool sp66_rx_rsb_written(struct sp66 *sp, struct sp66_rx_slot *s)
{
	dma_sync_single_for_cpu(sp->dev, s->dma, SP66_RSB_LEN, sp->rx_dir);
	return get_unaligned(sp66_rx_rsb(sp, s)) != SP66_RSB_POISON;
}

static bool sp66_rx_rsb_peek(struct sp66 *sp, struct sp66_rx_slot *s)
{
	bool w = sp66_rx_rsb_written(sp, s);

	dma_sync_single_for_device(sp->dev, s->dma, SP66_RSB_LEN, sp->rx_dir);
	return w;
}

static int sp66_rx_buf_alloc(struct sp66 *sp, struct sp66_rx_slot *s,
			     bool in_napi)
{
	void *buf;
	dma_addr_t dma;

	buf = in_napi ? napi_alloc_frag(sp->rx_frag_size) :
			netdev_alloc_frag(sp->rx_frag_size);
	if (!buf)
		return -ENOMEM;
	if (sp->rx_ddr)
		put_unaligned(SP66_RSB_POISON, (u32 *)(buf + sp->rx_buf_off));
	dma = dma_map_single(sp->dev, buf + sp->rx_buf_off, SP66_RX_BUF_LEN,
			     sp->rx_dir);
	if (dma_mapping_error(sp->dev, dma)) {
		skb_free_frag(buf);
		return -ENOMEM;
	}
	s->buf = buf;
	s->dma = dma;
	return 0;
}

static void sp66_rx_ring_free(struct sp66 *sp)
{
	struct sp66_rx_slot *s;
	unsigned int i;

	for (i = 0; i < sp->rx_size; i++) {
		s = &sp->rx[i];
		if (!s->buf)
			continue;
		dma_unmap_single(sp->dev, s->dma, SP66_RX_BUF_LEN, sp->rx_dir);
		skb_free_frag(s->buf);
		s->buf = NULL;
	}
	sp->rx_bufs_kept = false;
}

static int sp66_rx_ring_alloc(struct sp66 *sp)
{
	unsigned int i;

	if (sp->rx_bufs_kept) {
		for (i = 0; i < sp->rx_size; i++) {
			dma_sync_single_for_cpu(sp->dev, sp->rx[i].dma,
						SP66_RSB_LEN, sp->rx_dir);
			sp66_rx_repoison(sp, &sp->rx[i]);
		}
		return 0;
	}
	for (i = 0; i < sp->rx_size; i++)
		if (sp66_rx_buf_alloc(sp, &sp->rx[i], false)) {
			sp66_rx_ring_free(sp);
			return -ENOMEM;
		}
	return 0;
}

static unsigned int sp66_rx_slot(struct sp66 *sp, u16 n)
{
	return (u16)(n + sp->rx_slot_off) & (sp->rx_size - 1);
}

static int sp66_rx_ddr_scan(struct sp66 *sp)
{
	unsigned int i, n = sp->rx_size;
	bool prev, cur;
	int found = -1;

	prev = sp66_rx_rsb_peek(sp, &sp->rx[n - 1]);
	for (i = 0; i < n; i++) {
		cur = sp66_rx_rsb_peek(sp, &sp->rx[i]);
		if (cur && !prev) {
			if (found >= 0)
				return -1;
			found = i;
		}
		prev = cur;
	}
	return found;
}

static int sp66_rx_ddr_ready(struct sp66 *sp, u16 n)
{
	struct sp66_rx_slot *s = &sp->rx[sp66_rx_slot(sp, n)];
	int found;
	u16 off;

	if (sp->rx_slot_known) {
		if (sp66_rx_rsb_written(sp, s)) {
			sp->rx_late_polls = 0;
			return 1;
		}
		dma_sync_single_for_device(sp->dev, s->dma, SP66_RSB_LEN,
					   sp->rx_dir);
		sp->xs.rx_rsb_late++;
		if (++sp->rx_late_polls < SP66_RX_LATE_POLLS)
			return 0;
	}

	found = sp66_rx_ddr_scan(sp);
	if (found >= 0) {
		off = (found - n) & (sp->rx_size - 1);
		if (!sp->rx_slot_known) {
			dev_info(sp->dev, "rx_ddr: frame 0x%04x is in slot %d: slot = (PINDEX count + %u) mod %u%s\n",
				 n, found, off, sp->rx_size,
				 off ? "" : " (as stock)");
		} else if (off != sp->rx_slot_off) {
			sp->xs.rx_slot_relearn++;
			dev_warn_ratelimited(sp->dev, "rx_ddr: frame 0x%04x found in slot %d, slot offset %u -> %u\n",
					     n, found, sp->rx_slot_off, off);
		}
		sp->rx_slot_off = off;
		sp->rx_slot_known = true;
		sp->rx_late_polls = 0;
		s = &sp->rx[found];
		if (sp66_rx_rsb_written(sp, s))
			return 1;
		dma_sync_single_for_device(sp->dev, s->dma, SP66_RSB_LEN,
					   sp->rx_dir);
		return 0;
	}
	if (!sp->rx_slot_known)
		sp->rx_late_polls++;
	if (sp->rx_late_polls < SP66_RX_LOST_POLLS)
		return 0;
	sp->rx_late_polls = 0;
	dev_err_ratelimited(sp->dev, "rx_ddr: PINDEX says frame 0x%04x is done but no slot has a written RSB (expected slot %u): dropped\n",
			    n, sp66_rx_slot(sp, n));
	return -1;
}

static void sp66_rx_len_calibrate(struct sp66 *sp, const u8 *frame,
				  unsigned int len, unsigned int hw_len)
{
	unsigned int off = 2 * ETH_ALEN + SP66_TAG_LEN, expect, adj;
	u16 proto;

	if (len < off + VLAN_HLEN + 2 + 4)
		return;
	proto = get_unaligned_be16(frame + off);
	if (proto == ETH_P_8021Q) {
		off += VLAN_HLEN;
		proto = get_unaligned_be16(frame + off);
	}
	if (proto != ETH_P_IP)
		return;
	expect = off + 2 + get_unaligned_be16(frame + off + 2 + 2);
	if (expect < ETH_ZLEN + SP66_TAG_LEN || expect > hw_len)
		return;
	adj = hw_len - expect;
	if (adj != sp->rx_adj_cand) {
		sp->rx_adj_cand = adj;
		sp->rx_adj_votes = 0;
	}
	if (++sp->rx_adj_votes < 8)
		return;
	if (adj < sp->rx_rsb || adj > sp->rx_rsb + ETH_FCS_LEN) {
		dev_warn_ratelimited(sp->dev, "RX length exceeds the IPv4 frame by %u, not using it\n",
				     adj);
		sp->rx_adj_votes = 0;
		return;
	}
	sp->rx_len_adj = adj;
	dev_info(sp->dev, "RX: frame length = hardware length - %u (learned, pass rx_len_adj=%u to fix it)\n",
		 adj, adj);
}

static void sp66_rx_deliver(struct sp66 *sp, void *buf, dma_addr_t dma,
			    unsigned int len, unsigned int hw_len)
{
	struct net_device *ndev = sp->lan_ndev;
	struct sp66_ndev *priv;
	struct sk_buff *skb;
	u8 *data = buf + sp->rx_buf_off + sp->rx_rsb;

	dma_sync_single_for_cpu(sp->dev, dma, sp->rx_rsb + len, sp->rx_dir);
	dma_unmap_single_attrs(sp->dev, dma, SP66_RX_BUF_LEN, sp->rx_dir,
			       DMA_ATTR_SKIP_CPU_SYNC);
	net_prefetch(data);

	if (unlikely(sp->rx_ddr && sp->rx_diag < SP66_RX_DIAG_FRAMES)) {
		sp->rx_diag++;
		dev_info(sp->dev, "rx_ddr: rsb %*phN, tag %4phN, length %u - %u\n",
			 SP66_RSB_LEN, data - SP66_RSB_LEN,
			 data + 2 * ETH_ALEN, hw_len, sp->rx_len_adj);
	}

	if (unlikely(rx_len_adj < 0 && sp->rx_adj_votes < 8))
		sp66_rx_len_calibrate(sp, data, len, hw_len);

	if (unlikely(data[2 * ETH_ALEN] >> SP66_TAG_OPCODE_SHIFT))
		sp->xs.rx_tag_other++;
	else if (sp->split && sp->wan_ndev &&
		 (data[2 * ETH_ALEN + 3] & SP66_TAG_SRC_PORT_MASK) == sp->wan_port)
		ndev = sp->wan_ndev;

	if (unlikely(!netif_running(ndev))) {
		sp->xs.rx_drop_down++;
		DEV_STATS_INC(ndev, rx_dropped);
		skb_free_frag(buf);
		return;
	}

	skb = napi_build_skb(buf, sp->rx_frag_size);
	if (unlikely(!skb)) {
		sp->xs.rx_refill_fail++;
		DEV_STATS_INC(ndev, rx_dropped);
		skb_free_frag(buf);
		return;
	}

	memmove(data + SP66_TAG_LEN, data, 2 * ETH_ALEN);
	skb_reserve(skb, sp->rx_buf_off + sp->rx_rsb + SP66_TAG_LEN);
	__skb_put(skb, len - SP66_TAG_LEN);
	skb->protocol = eth_type_trans(skb, ndev);

	priv = netdev_priv(ndev);
	u64_stats_update_begin(&priv->rx_syncp);
	u64_stats_inc(&priv->rx_packets);
	u64_stats_add(&priv->rx_bytes, len - SP66_TAG_LEN);
	u64_stats_update_end(&priv->rx_syncp);

	napi_gro_receive(&sp->napi, skb);
}

static unsigned int sp66_rx_len(struct sp66 *sp, unsigned int idx,
				struct sp66_rx_slot *s, unsigned int *hw_len)
{
	u32 w;

	if (sp->rx_ddr)
		w = get_unaligned_le32(sp66_rx_rsb(sp, s));
	else
		w = readl(sp->rdma + RDMA_DESC(idx) + 4);
	*hw_len = (w >> SP66_DESC_LEN_SHIFT) & SP66_DESC_LEN_MASK;
	return *hw_len > sp->rx_len_adj ? *hw_len - sp->rx_len_adj : 0;
}

static u16 sp66_rx_avail(struct sp66 *sp, u16 cons)
{
	return (u16)readl(sp->rdma + RDMA_PINDEX(SP66_RX_QUEUE)) - cons;
}

static void sp66_rx_resync(struct sp66 *sp, u16 cons)
{
	unsigned int i;

	sp->xs.rx_ring_resync++;
	for (i = 0; i < sp->rx_size; i++) {
		if (sp->rx_ddr) {
			dma_sync_single_for_cpu(sp->dev, sp->rx[i].dma,
						SP66_RSB_LEN, sp->rx_dir);
			sp66_rx_repoison(sp, &sp->rx[i]);
		}
		sp66_rx_desc_set(sp, i, sp->rx[i].dma);
	}
	sp->rx_slot_known = !sp->rx_ddr;
	sp->rx_late_polls = 0;
	writel(cons, sp->rdma + RDMA_CINDEX(SP66_RX_QUEUE));
	WRITE_ONCE(sp->rx_cons, cons);
}

static int sp66_rx(struct sp66 *sp, int budget)
{
	unsigned int idx, len, hw_len = 0;
	struct sp66_rx_slot *s, fresh;
	u16 cons = sp->rx_cons, bell = cons;
	int work = 0, ready;
	u16 avail;

	avail = sp66_rx_avail(sp, cons);
	if (unlikely(avail > sp->rx_size)) {
		sp66_rx_resync(sp, cons + avail);
		return 0;
	}

	while (avail && work < budget) {
		void *buf = NULL;
		dma_addr_t dma = 0;

		ready = sp->rx_ddr ? sp66_rx_ddr_ready(sp, cons) : 1;
		if (!ready)
			break;
		idx = sp66_rx_slot(sp, cons);
		s = &sp->rx[idx];
		len = ready > 0 ? sp66_rx_len(sp, idx, s, &hw_len) : 0;

		if (unlikely(len < ETH_HLEN + SP66_TAG_LEN ||
			     len > SP66_RX_BUF_LEN - sp->rx_rsb)) {
			sp->xs.rx_bad_len++;
			DEV_STATS_INC(sp->lan_ndev, rx_length_errors);
		} else if (unlikely(sp66_rx_buf_alloc(sp, &fresh, true))) {
			sp->xs.rx_refill_fail++;
			DEV_STATS_INC(sp->lan_ndev, rx_dropped);
		} else {
			buf = s->buf;
			dma = s->dma;
			*s = fresh;
		}
		if (!buf && sp->rx_ddr && ready > 0)
			sp66_rx_repoison(sp, s);

		sp66_rx_desc_set(sp, idx, s->dma);
		cons++;
		if (!sp->rx_ddr || (u16)(cons - bell) >= SP66_RX_LOCRAM_RING) {
			writel(cons, sp->rdma + RDMA_CINDEX(SP66_RX_QUEUE));
			bell = cons;
		}

		if (buf)
			sp66_rx_deliver(sp, buf, dma, len, hw_len);
		work++;
		if (!--avail) {
			avail = sp66_rx_avail(sp, cons);
			if (avail > sp->rx_size)
				avail = 0;
		}
	}

	if (cons != bell)
		writel(cons, sp->rdma + RDMA_CINDEX(SP66_RX_QUEUE));
	WRITE_ONCE(sp->rx_cons, cons);
	WRITE_ONCE(sp->rx_total, sp->rx_total + work);
	return work;
}

static unsigned int sp66_tx_free(struct sp66 *sp)
{
	return sp->tx_size - (sp->tx_prod - sp->tx_cons);
}

static u16 sp66_tx_pc_cons(struct sp66 *sp)
{
	return readl(sp->tdma + TDMA_RING_PC_INDEX(SP66_TX_RING)) >>
	       TDMA_PC_CONS_SHIFT;
}

static u16 sp66_tx_csb_cons(struct sp66 *sp)
{
	return le16_to_cpu(READ_ONCE(sp->tx_csb[SP66_TX_RING]));
}

static void sp66_tx_csb_fail(struct sp66 *sp, const char *why, u16 csb)
{
	sp->tx_csb_state = SP66_CSB_FAILED;
	dev_warn(sp->dev, "TX CSB %s (csb %04x, driver %04x, pc_index %08x, csb words %04x %04x %04x %04x): completions from PC_INDEX only\n",
		 why, csb, sp->tx_hw_cons,
		 readl(sp->tdma + TDMA_RING_PC_INDEX(SP66_TX_RING)),
		 le16_to_cpu(sp->tx_csb[0]), le16_to_cpu(sp->tx_csb[1]),
		 le16_to_cpu(sp->tx_csb[2]), le16_to_cpu(sp->tx_csb[3]));
}

static void sp66_tx_csb_check(struct sp66 *sp, u16 csb, u16 reg)
{
	unsigned int ring = sp->tx_size * sp->tx_idx_step;

	if (csb == sp->tx_csb_seen) {
		if (sp->tx_done_total - sp->tx_csb_mark > SP66_CSB_SILENT)
			sp66_tx_csb_fail(sp, "is not written by the hardware",
					 csb);
		return;
	}
	if (abs((s16)(reg - csb)) > ring) {
		sp66_tx_csb_fail(sp, "does not track the consumer index", csb);
		return;
	}
	sp->tx_csb_seen = csb;
	sp->tx_csb_mark = sp->tx_done_total;
	if (csb == reg && ++sp->tx_csb_matches >= SP66_CSB_MATCHES) {
		sp->tx_csb_state = SP66_CSB_ON;
		dev_info(sp->dev, "TX CSB verified (csb = pc_index consumer = %04x, %u times): completions read from the CSB\n",
			 csb, sp->tx_csb_matches);
	}
}

static unsigned int sp66_tx_completed(struct sp66 *sp, u32 inflight)
{
	unsigned int step = sp->tx_idx_step, n;
	u16 hw, csb = 0;

	if (sp->tx_csb_state == SP66_CSB_ON) {
		csb = sp66_tx_csb_cons(sp);
		n = (u16)(csb - sp->tx_hw_cons) / step;
		if (n && n <= inflight) {
			sp->tx_hw_cons += n * step;
			sp->xs.tx_done_csb += n;
			return n;
		}
		if (n && (s16)(csb - sp->tx_hw_cons) > 0)
			sp66_tx_csb_fail(sp, "ran ahead of the ring", csb);
	} else if (sp->tx_csb_state == SP66_CSB_CHECK) {
		csb = sp66_tx_csb_cons(sp);
		rmb();
	}

	hw = sp66_tx_pc_cons(sp);
	if (sp->tx_csb_state == SP66_CSB_CHECK)
		sp66_tx_csb_check(sp, csb, hw);
	n = (u16)(hw - sp->tx_hw_cons) / step;
	if (unlikely(n > inflight)) {
		sp->xs.tx_idx_anomaly++;
		n = inflight;
		sp->tx_hw_cons = hw;
	} else {
		sp->tx_hw_cons += n * step;
	}
	sp->xs.tx_done_reg += n;
	return n;
}

static void sp66_tx_reclaim(struct sp66 *sp, int budget)
{
	unsigned int pkts[SP66_MAX_NDEVS] = {}, bytes[SP66_MAX_NDEVS] = {};
	unsigned int bql_pkts[SP66_MAX_NDEVS] = {};
	unsigned int bql_bytes[SP66_MAX_NDEVS] = {};
	u32 inflight = sp->tx_prod - sp->tx_cons;
	struct sp66_tx_slot *s;
	struct sp66_ndev *p;
	unsigned int n, i;

	if (!inflight)
		return;

	n = sp66_tx_completed(sp, inflight);
	if (!n)
		return;

	for (i = 0; i < n; i++) {
		s = &sp->tx[sp->tx_cons++ & (sp->tx_size - 1)];
		p = netdev_priv(s->skb->dev);
		dma_unmap_single(sp->dev, s->dma, s->len, DMA_TO_DEVICE);
		pkts[p->index]++;
		bytes[p->index] += s->len - SP66_TAG_LEN;
		if (s->bql) {
			bql_pkts[p->index]++;
			bql_bytes[p->index] += s->len;
		}
		napi_consume_skb(s->skb, budget);
		s->skb = NULL;
	}
	WRITE_ONCE(sp->tx_done_total, sp->tx_done_total + n);

	for (i = 0; i < sp->n_ndevs; i++) {
		if (!pkts[i])
			continue;
		p = netdev_priv(sp->ndevs[i]);
		u64_stats_update_begin(&p->tx_syncp);
		u64_stats_add(&p->tx_packets, pkts[i]);
		u64_stats_add(&p->tx_bytes, bytes[i]);
		u64_stats_update_end(&p->tx_syncp);
		if (bql_pkts[i])
			netdev_tx_completed_queue(netdev_get_tx_queue(sp->ndevs[i], 0),
						  bql_pkts[i], bql_bytes[i]);
	}

	if (sp66_tx_free(sp) >= sp->tx_size / 4)
		for (i = 0; i < sp->n_ndevs; i++)
			if (netif_running(sp->ndevs[i]) &&
			    netif_queue_stopped(sp->ndevs[i]))
				netif_wake_queue(sp->ndevs[i]);
}

static void sp66_tx_push(struct sp66 *sp, dma_addr_t dma, unsigned int len)
{
	void __iomem *lo = sp->tdma + TDMA_WRITE_PORT_LO(SP66_TX_RING);
	void __iomem *hi = sp->tdma + TDMA_WRITE_PORT_HI(SP66_TX_RING);
	void __iomem *pc = sp->tdma + TDMA_RING_PC_INDEX(SP66_TX_RING);
	u32 w1 = ((u32)len << SP66_DESC_LEN_SHIFT) | SP66_TXD_SOP_EOP |
		 SP66_TXD_APPEND_CRC |
		 (upper_32_bits(dma) & SP66_DESC_ADDR_HI_MASK);
	u16 p0 = 0, step;

	if (unlikely(!sp->tx_idx_step))
		p0 = readl(pc);

	writel(lower_32_bits(dma), lo);
	writel_relaxed(w1, hi);
	writel_relaxed(0, lo);
	writel_relaxed(0, hi);

	if (unlikely(!sp->tx_idx_step)) {
		step = (u16)readl(pc) - p0;
		if (step != 1 && step != 2) {
			dev_warn(sp->dev, "TX producer index moved by %u per descriptor, assuming 1\n",
				 step);
			step = 1;
		} else {
			dev_info(sp->dev, "TX producer index advances by %u per descriptor\n",
				 step);
		}
		sp->tx_idx_step = step;
	}
}

static void sp66_tag_push(struct sk_buff *skb, u16 map)
{
	u8 *d = skb_push(skb, SP66_TAG_LEN);

	memmove(d, d + SP66_TAG_LEN, 2 * ETH_ALEN);
	d[2 * ETH_ALEN + 0] = SP66_TAG_EGRESS_OPCODE;
	d[2 * ETH_ALEN + 1] = 0;
	d[2 * ETH_ALEN + 2] = map >> 8;
	d[2 * ETH_ALEN + 3] = map & 0xff;
}

static void sp66_tag_pop(struct sk_buff *skb)
{
	memmove(skb->data + SP66_TAG_LEN, skb->data, 2 * ETH_ALEN);
	__skb_pull(skb, SP66_TAG_LEN);
}

static netdev_tx_t sp66_xmit(struct sk_buff *skb, struct net_device *ndev)
{
	struct sp66_ndev *priv = netdev_priv(ndev);
	struct sp66 *sp = priv->sp;
	struct sp66_tx_slot *s;
	unsigned int len, i;
	dma_addr_t dma;

	if (skb_put_padto(skb, ETH_ZLEN))
		goto dropped;
	if (unlikely(skb->len > SP66_MAX_FRAME ||
		     skb_cow_head(skb, SP66_TAG_LEN) || skb_linearize(skb)))
		goto drop;

	sp66_tag_push(skb, priv->dest_map);
	len = skb->len;
	dma = dma_map_single(sp->dev, skb->data, len, DMA_TO_DEVICE);
	if (unlikely(dma_mapping_error(sp->dev, dma))) {
		sp->xs.tx_map_err++;
		goto drop;
	}

	spin_lock(&sp->tx_lock);
	if (!sp66_tx_free(sp))
		sp66_tx_reclaim(sp, 0);
	if (unlikely(!sp66_tx_free(sp))) {
		netif_stop_queue(ndev);
		sp->xs.tx_ring_full++;
		spin_unlock(&sp->tx_lock);
		dma_unmap_single(sp->dev, dma, len, DMA_TO_DEVICE);
		sp66_tag_pop(skb);
		return NETDEV_TX_BUSY;
	}

	s = &sp->tx[sp->tx_prod & (sp->tx_size - 1)];
	s->skb = skb;
	s->dma = dma;
	s->len = len;
	s->bql = true;
	netdev_tx_sent_queue(netdev_get_tx_queue(ndev, 0), len);
	sp66_tx_push(sp, dma, len);
	sp->tx_prod++;

	if (sp->tx_prod - sp->tx_cons >= sp->tx_size / 2)
		sp66_tx_reclaim(sp, 0);
	if (!sp66_tx_free(sp))
		for (i = 0; i < sp->n_ndevs; i++)
			netif_stop_queue(sp->ndevs[i]);
	spin_unlock(&sp->tx_lock);
	return NETDEV_TX_OK;

drop:
	dev_kfree_skb_any(skb);
dropped:
	DEV_STATS_INC(ndev, tx_dropped);
	return NETDEV_TX_OK;
}

static void sp66_tx_free_all(struct sp66 *sp)
{
	struct sp66_tx_slot *s;

	spin_lock_bh(&sp->tx_lock);
	while (sp->tx_cons != sp->tx_prod) {
		s = &sp->tx[sp->tx_cons++ & (sp->tx_size - 1)];
		dma_unmap_single(sp->dev, s->dma, s->len, DMA_TO_DEVICE);
		DEV_STATS_INC(s->skb->dev, tx_dropped);
		dev_kfree_skb_any(s->skb);
		s->skb = NULL;
	}
	spin_unlock_bh(&sp->tx_lock);
}

static void sp66_tx_forget_bql(struct sp66 *sp, struct net_device *ndev)
{
	struct sp66_tx_slot *s;
	u32 i;

	spin_lock_bh(&sp->tx_lock);
	for (i = sp->tx_cons; i != sp->tx_prod; i++) {
		s = &sp->tx[i & (sp->tx_size - 1)];
		if (s->skb->dev == ndev)
			s->bql = false;
	}
	spin_unlock_bh(&sp->tx_lock);
}

static void sp66_tx_timeout(struct net_device *ndev, unsigned int txqueue)
{
	struct sp66_ndev *priv = netdev_priv(ndev);
	struct sp66 *sp = priv->sp;

	sp->xs.tx_timeouts++;
	netdev_warn(ndev, "TX timeout: %u in flight, hw pc 0x%08x, csb %04x (state %u)\n",
		    READ_ONCE(sp->tx_prod) - READ_ONCE(sp->tx_cons),
		    readl(sp->tdma + TDMA_RING_PC_INDEX(SP66_TX_RING)),
		    sp->tx_csb ? sp66_tx_csb_cons(sp) : 0,
		    READ_ONCE(sp->tx_csb_state));
	napi_schedule(&sp->napi);
}

static int sp66_poll(struct napi_struct *napi, int budget)
{
	struct sp66 *sp = container_of(napi, struct sp66, napi);
	u64 now;
	int work;

	if (READ_ONCE(sp->tx_prod) != READ_ONCE(sp->tx_cons)) {
		spin_lock(&sp->tx_lock);
		sp66_tx_reclaim(sp, budget);
		spin_unlock(&sp->tx_lock);
	}

	work = sp66_rx(sp, budget);
	if (work >= budget)
		return budget;

	if (smp_load_acquire(&sp->rx_src.active)) {
		if (napi_complete_done(napi, work)) {
			sp66_src_unmask(sp, &sp->rx_src);
			sp66_src_unmask(sp, &sp->tx_src);
		}
		return work;
	}

	now = ktime_get_ns();
	if (work)
		sp->last_rx_ns = now;
	else if (now - sp->last_rx_ns >
		 (u64)READ_ONCE(poll_hold_us) * NSEC_PER_USEC) {
		napi_complete_done(napi, 0);
		return 0;
	}
	return budget;
}

static enum hrtimer_restart sp66_timer_fn(struct hrtimer *t)
{
	struct sp66 *sp = container_of(t, struct sp66, timer);
	u64 period;

	if (!READ_ONCE(sp->running))
		return HRTIMER_NORESTART;

	if (!READ_ONCE(sp->irq_verified)) {
		napi_schedule(&sp->napi);
		period = (u64)max(READ_ONCE(poll_us), 20u) * NSEC_PER_USEC;
	} else {
		u32 cons = READ_ONCE(sp->tx_cons);
		bool tx_stale = READ_ONCE(sp->tx_prod) != cons &&
				(!READ_ONCE(sp->tx_src.active) ||
				 cons == sp->hk_tx_cons);

		sp->hk_tx_cons = cons;
		if ((tx_stale || sp66_rx_avail(sp, READ_ONCE(sp->rx_cons))) &&
		    napi_schedule_prep(&sp->napi)) {
			sp->xs.timer_napi_kicks++;
			__napi_schedule(&sp->napi);
		}
		period = SP66_HK_NS;
	}
	hrtimer_forward_now(t, ns_to_ktime(period));
	return HRTIMER_RESTART;
}

static void sp66_hw_init(struct sp66 *sp)
{
	u32 v;
	int i;

	v = readl(sp->rbuf + RBUF_CONTROL);
	v &= ~(RBUF_RSB_MODE_MASK | RBUF_4B_ALIGN | RBUF_BTAG_STRIP);
	if (sp->rx_ddr)
		v = (v & ~RBUF_CUTTHROUGH_EN) | RBUF_RSB_MODE_RSB32;
	v |= RBUF_BAD_PKT_DISCARD;
	writel(v, sp->rbuf + RBUF_CONTROL);
	writel(0x80, sp->rbuf + RBUF_PKT_RDY_THRESH);

	v = readl(sp->rdma + RDMA_CONTROL) & ~(RDMA_EN | RDMA_RING_CFG_MASK);
	if (sp->rx_ddr)
		v |= RDMA_RING_CFG_DDR;
	writel(v, sp->rdma + RDMA_CONTROL);
	writel(RDMA_RING_EN | SP66_RX_LOCRAM_RING,
	       sp->rdma + RDMA_LOCRAM_RING(SP66_RX_QUEUE));
	writel(SP66_RX_BUF_LOG2, sp->rdma + RDMA_PKTBUF_SIZE(SP66_RX_QUEUE));
	writel(sp->rx_ddr ? lower_32_bits(sp->rx_desc_dma) : 0,
	       sp->rdma + RDMA_DDR_RING_START(0));
	writel(sp->rx_ddr ? upper_32_bits(sp->rx_desc_dma) : 0,
	       sp->rdma + RDMA_DDR_RING_START(1));
	for (i = 0; i < sp->rx_size; i++)
		sp66_rx_desc_set(sp, i, sp->rx[i].dma);
	if (sp->rx_ddr)
		for (i = 0; i < SP66_RX_LOCRAM_RING; i++)
			sp66_rx_locram_set(sp, i, sp->rx[i].dma);
	writel(ilog2(sp->rx_size), sp->rdma + RDMA_DDR_RING_SIZE(SP66_RX_QUEUE));
	writel(0, sp->rdma + RDMA_BUFDONE_INTR_CFG(SP66_RX_QUEUE));
	sp->rx_cons = readl(sp->rdma + RDMA_PINDEX(SP66_RX_QUEUE));
	writel(sp->rx_cons, sp->rdma + RDMA_CINDEX(SP66_RX_QUEUE));
	sp->rx_slot_known = !sp->rx_ddr;
	sp->rx_slot_off = 0;
	sp->rx_late_polls = 0;

	writel(TDMA_RING_EN, sp->tdma + TDMA_RING_CONTROL(SP66_TX_RING));
	writel(0x0808, sp->tdma + TDMA_DDR_RING_CTRL(SP66_TX_RING));
	writel(0, sp->tdma + TDMA_RING_PC_INDEX(SP66_TX_RING));
	writel(0, sp->tdma + TDMA_DDR_RING_START(0));
	writel(0, sp->tdma + TDMA_DDR_RING_START(1));
	writel(TDMA_MAPPING_IGNORE_STATUS,
	       sp->tdma + TDMA_RING_MAPPING(SP66_TX_RING));
	writel(0x1, sp->tdma + TDMA_DDR_RING_PUSH_TIMER(SP66_TX_RING));
	writel(0, sp->tdma + TDMA_DDR_RING_SIZE(SP66_TX_RING));
	writel(sp66_tx_intr_idle(sp),
	       sp->tdma + TDMA_RING_INTR_CONTROL(SP66_TX_RING));
	writel(TDMA_MAX_THRESH_UPPER | sp->tx_size,
	       sp->tdma + TDMA_RING_MAX_THRESH(SP66_TX_RING));
	writel(0x1, sp->tdma + TDMA_TIER2_ARB_CTRL);
	for (i = 0; i < 4; i++)
		writel(0x1, sp->tdma + TDMA_TIER1_ARB_CTRL(i));
	writel(0x1, sp->tdma + TDMA_TIER1_ARB_QUEUE_EN(0));
	writel(0x0000ff00, sp->tdma + TDMA_TIER1_ARB_QUEUE_EN(1));
	writel(0x00ff0000, sp->tdma + TDMA_TIER1_ARB_QUEUE_EN(2));
	writel(0xff000000, sp->tdma + TDMA_TIER1_ARB_QUEUE_EN(3));
	v = readl(sp->tdma + TDMA_CONTROL);
	v &= ~(TDMA_TSB_EN | TDMA_RING_CFG | TDMA_ACB_EN | TDMA_CSB_WR_EN);
	if (sp->tx_csb) {
		memset(sp->tx_csb, 0, SP66_CSB_LEN);
		sp->tdma_csb_saved[0] = readl(sp->tdma + TDMA_CSB_INTR_CFG);
		sp->tdma_csb_saved[1] = readl(sp->tdma + TDMA_CSB_ADDR_LO);
		sp->tdma_csb_saved[2] = readl(sp->tdma + TDMA_CSB_ADDR_HI);
		writel(SP66_CSB_INTR_CFG_STOCK, sp->tdma + TDMA_CSB_INTR_CFG);
		writel(lower_32_bits(sp->tx_csb_dma),
		       sp->tdma + TDMA_CSB_ADDR_LO);
		writel(upper_32_bits(sp->tx_csb_dma),
		       sp->tdma + TDMA_CSB_ADDR_HI);
		v |= TDMA_CSB_WR_EN;
	}
	writel(v, sp->tdma + TDMA_CONTROL);

	sp->tx_prod = 0;
	sp->tx_cons = 0;
	sp->tx_idx_step = 0;
	sp->tx_done_total = 0;
	sp->tx_hw_cons = sp66_tx_pc_cons(sp);
	sp->tx_csb_state = sp->tx_csb ? SP66_CSB_CHECK : SP66_CSB_OFF;
	sp->tx_csb_seen = 0;
	sp->tx_csb_matches = 0;
	sp->tx_csb_mark = 0;
	if (sp->tx_csb)
		dev_info(sp->dev, "tx_csb=1: CSB at %pad, CSB_INTR_CFG %08x, INTR_CONTROL[0] %08x, MISC_SWAP_CFG %08x (CSB_SWAP %lu), pc_index %08x\n",
			 &sp->tx_csb_dma,
			 readl(sp->tdma + TDMA_CSB_INTR_CFG),
			 readl(sp->tdma + TDMA_RING_INTR_CONTROL(SP66_TX_RING)),
			 readl(sp->topctrl + TOPCTRL_MISC_SWAP_CFG),
			 FIELD_GET(TOPCTRL_SWAP_CSB_MASK,
				   readl(sp->topctrl + TOPCTRL_MISC_SWAP_CFG)),
			 readl(sp->tdma + TDMA_RING_PC_INDEX(SP66_TX_RING)));
}

static int sp66_dma_enable(struct sp66 *sp)
{
	u32 v;

	writel(readl(sp->rdma + RDMA_CONTROL) | RDMA_EN, sp->rdma + RDMA_CONTROL);
	if (readl_poll_timeout(sp->rdma + RDMA_STATUS, v,
			       !(v & (RDMA_STATUS_DISABLED | RDMA_STATUS_DESC_RAM_BUSY)),
			       10, 10000)) {
		dev_err(sp->dev, "RDMA not ready, status 0x%08x\n", v);
		return -ETIMEDOUT;
	}
	writel(readl(sp->tdma + TDMA_CONTROL) | TDMA_EN | TDMA_TPD_16B_EN,
	       sp->tdma + TDMA_CONTROL);
	if (readl_poll_timeout(sp->tdma + TDMA_STATUS, v,
			       !(v & (TDMA_STATUS_DISABLED | TDMA_STATUS_LL_RAM_INIT_BUSY)),
			       10, 10000)) {
		dev_err(sp->dev, "TDMA not ready, status 0x%08x\n", v);
		return -ETIMEDOUT;
	}
	return 0;
}

static bool sp66_dma_stop(struct sp66 *sp)
{
	bool rx_quiet, tx_quiet;
	u32 v;

	writel(readl(sp->rdma + RDMA_CONTROL) & ~RDMA_EN, sp->rdma + RDMA_CONTROL);
	writel(1, sp->topctrl + TOPCTRL_RX_FLUSH_CNTL);
	rx_quiet = !readl_poll_timeout(sp->rdma + RDMA_STATUS, v,
				       v & RDMA_STATUS_DISABLED, 10, 10000);

	writel(readl(sp->tdma + TDMA_CONTROL) & ~TDMA_EN, sp->tdma + TDMA_CONTROL);
	tx_quiet = !readl_poll_timeout(sp->tdma + TDMA_RING_PC_INDEX(SP66_TX_RING),
				       v, (v & 0xffff) == (v >> TDMA_PC_CONS_SHIFT),
				       1000, 200000);
	if (!tx_quiet)
		dev_warn(sp->dev, "TX ring did not drain, pc 0x%08x%s\n", v,
			 sp->tx_csb ? ": leaking the CSB" : "");
	writel(0, sp->tdma + TDMA_RING_PC_INDEX(SP66_TX_RING));
	if (sp->tx_csb) {
		writel(readl(sp->tdma + TDMA_CONTROL) & ~TDMA_CSB_WR_EN,
		       sp->tdma + TDMA_CONTROL);
		writel(sp->tdma_csb_saved[0], sp->tdma + TDMA_CSB_INTR_CFG);
		writel(sp->tdma_csb_saved[1], sp->tdma + TDMA_CSB_ADDR_LO);
		writel(sp->tdma_csb_saved[2], sp->tdma + TDMA_CSB_ADDR_HI);
		sp->tx_csb_leaked |= !tx_quiet;
	}

	writel(1, sp->topctrl + TOPCTRL_TX_FLUSH_CNTL);
	usleep_range(100, 200);
	writel(0, sp->topctrl + TOPCTRL_RX_FLUSH_CNTL);
	writel(0, sp->topctrl + TOPCTRL_TX_FLUSH_CNTL);

	if (!rx_quiet)
		dev_err(sp->dev, "RDMA did not report disabled (status 0x%08x): leaking the RX buffers%s\n",
			readl(sp->rdma + RDMA_STATUS),
			sp->rx_ddr ? " and the DDR ring, RX registers left as they are" : "");
	sp->rx_desc_leaked |= sp->rx_ddr && !rx_quiet;

	if (sp->rx_ddr && rx_quiet) {
		writel(readl(sp->rdma + RDMA_CONTROL) & ~RDMA_RING_CFG_MASK,
		       sp->rdma + RDMA_CONTROL);
		writel(readl(sp->rbuf + RBUF_CONTROL) & ~RBUF_RSB_MODE_MASK,
		       sp->rbuf + RBUF_CONTROL);
		writel(0, sp->rdma + RDMA_DDR_RING_START(0));
		writel(0, sp->rdma + RDMA_DDR_RING_START(1));
	}
	return rx_quiet;
}

static void sp66_hw_stop_and_free(struct sp66 *sp)
{
	if (!sp66_dma_stop(sp)) {
		memset(sp->rx, 0, sp->rx_size * sizeof(*sp->rx));
		sp->rx_bufs_kept = false;
	} else if (sp->rx_ddr) {
		sp->rx_bufs_kept = true;
	} else {
		sp66_rx_ring_free(sp);
	}
	sp66_tx_free_all(sp);
	sp66_sf2_close(sp);
}

static int sp66_hw_up(struct sp66 *sp)
{
	int ret;

	if (sp->rx_desc_leaked) {
		dev_err(sp->dev, "the RDMA did not stop at the last close and may still use the DDR ring: not reopening, reboot\n");
		return -EBUSY;
	}
	ret = sp66_rx_ring_alloc(sp);
	if (ret)
		return ret;

	sp66_sf2_open(sp);
	sp66_hw_init(sp);
	ret = sp66_dma_enable(sp);
	if (ret) {
		sp66_hw_stop_and_free(sp);
		return ret;
	}

	sp66_rx_path_mark(sp, sp->open_mark);
	sp->last_rx_ns = ktime_get_ns();
	napi_enable(&sp->napi);
	WRITE_ONCE(sp->running, true);
	hrtimer_start(&sp->timer, ns_to_ktime(SP66_HK_NS), HRTIMER_MODE_REL);
	sp66_irq_start(sp);
	dev_info(sp->dev, "datapath up: rx %s ring %u (cons %u), tx ring %u, sib rx/tx %x/%x\n",
		 sp->rx_ddr ? "DDR" : "on-chip", sp->rx_size, sp->rx_cons,
		 sp->tx_size, readl(sp->topctrl + TOPCTRL_SIB_RX_CTRL),
		 readl(sp->topctrl + TOPCTRL_SIB_TX_CTRL));
	return 0;
}

static void sp66_hw_down(struct sp66 *sp)
{
	WRITE_ONCE(sp->running, false);
	hrtimer_cancel(&sp->timer);
	cancel_delayed_work_sync(&sp->irq_work);
	napi_disable(&sp->napi);

	if (sp->irqwin) {
		sp66_src_drop(sp, &sp->tx_src);
		sp66_src_drop(sp, &sp->rx_src);
	}
	sp66_intc_restore(sp);
	writel(0, sp->rdma + RDMA_BUFDONE_INTR_CFG(SP66_RX_QUEUE));
	writel(TDMA_RING_INTR_CONTROL_BOOT,
	       sp->tdma + TDMA_RING_INTR_CONTROL(SP66_TX_RING));
	WRITE_ONCE(sp->irq_verified, false);
	sp->phase = SP66_PH_IDLE;

	sp66_hw_stop_and_free(sp);
}

static int sp66_open(struct net_device *ndev)
{
	struct sp66_ndev *priv = netdev_priv(ndev);
	struct sp66 *sp = priv->sp;
	int ret = 0;

	mutex_lock(&sp->lock);
	if (!sp->open_count)
		ret = sp66_hw_up(sp);
	if (!ret) {
		sp->open_count++;
		netdev_tx_reset_queue(netdev_get_tx_queue(ndev, 0));
		netif_carrier_on(ndev);
		netif_start_queue(ndev);
	}
	mutex_unlock(&sp->lock);
	return ret;
}

static int sp66_stop(struct net_device *ndev)
{
	struct sp66_ndev *priv = netdev_priv(ndev);
	struct sp66 *sp = priv->sp;

	mutex_lock(&sp->lock);
	netif_stop_queue(ndev);
	netif_carrier_off(ndev);
	if (!--sp->open_count)
		sp66_hw_down(sp);
	else
		sp66_tx_forget_bql(sp, ndev);
	netdev_tx_reset_queue(netdev_get_tx_queue(ndev, 0));
	mutex_unlock(&sp->lock);
	return 0;
}

static void sp66_get_stats64(struct net_device *ndev,
			     struct rtnl_link_stats64 *stats)
{
	struct sp66_ndev *p = netdev_priv(ndev);
	unsigned int start;

	netdev_stats_to_stats64(stats, &ndev->stats);
	do {
		start = u64_stats_fetch_begin(&p->rx_syncp);
		stats->rx_packets = u64_stats_read(&p->rx_packets);
		stats->rx_bytes = u64_stats_read(&p->rx_bytes);
	} while (u64_stats_fetch_retry(&p->rx_syncp, start));
	do {
		start = u64_stats_fetch_begin(&p->tx_syncp);
		stats->tx_packets = u64_stats_read(&p->tx_packets);
		stats->tx_bytes = u64_stats_read(&p->tx_bytes);
	} while (u64_stats_fetch_retry(&p->tx_syncp, start));
}

#ifdef CONFIG_NET_POLL_CONTROLLER
static void sp66_poll_controller(struct net_device *ndev)
{
	struct sp66_ndev *priv = netdev_priv(ndev);

	napi_schedule(&priv->sp->napi);
}
#endif

static const struct net_device_ops sp66_netdev_ops = {
	.ndo_open		= sp66_open,
	.ndo_stop		= sp66_stop,
	.ndo_start_xmit		= sp66_xmit,
	.ndo_tx_timeout		= sp66_tx_timeout,
	.ndo_get_stats64	= sp66_get_stats64,
	.ndo_set_mac_address	= eth_mac_addr,
	.ndo_validate_addr	= eth_validate_addr,
#ifdef CONFIG_NET_POLL_CONTROLLER
	.ndo_poll_controller	= sp66_poll_controller,
#endif
};

static const char sp66_gstrings[][ETH_GSTRING_LEN] = {
	"rx_packets", "rx_bytes", "tx_packets", "tx_bytes",
	"rx_refill_fail", "rx_bad_len", "rx_ring_resync", "rx_drop_down",
	"rx_tag_other", "rx_rsb_late", "rx_slot_relearn", "rx_slot_off",
	"tx_ring_full", "tx_map_err", "tx_idx_anomaly", "tx_timeouts",
	"tx_inflight", "tx_idx_step", "tx_csb", "tx_done_csb", "tx_done_reg",
	"timer_napi_kicks",
	"irq_rx", "irq_tx",
	"irq_line0", "irq_line1", "irq_line2", "irq_line3", "irq_line4",
	"irq_line5", "irq_spurious",
	"polling_fallback", "irq_verified",
	"rx_intrl2", "rx_bit", "rx_line", "tx_intrl2", "tx_bit", "tx_line",
	"hw_rdma_discard", "hw_rbuf_ovfl_discard", "hw_rbuf_err_pkt",
	"hw_rbuf_bp_count", "hw_tdma_free_list", "hw_tdma_ring_count",
	"sf2_p5_rx_octets", "sf2_p5_tx_octets",
	"sf2_imp_rx_octets", "sf2_imp_tx_octets",
};

static int sp66_get_sset_count(struct net_device *ndev, int sset)
{
	return sset == ETH_SS_STATS ? ARRAY_SIZE(sp66_gstrings) : -EOPNOTSUPP;
}

static void sp66_get_strings(struct net_device *ndev, u32 sset, u8 *data)
{
	if (sset == ETH_SS_STATS)
		memcpy(data, sp66_gstrings, sizeof(sp66_gstrings));
}

static u64 sp66_known(int v)
{
	return v < 0 ? SP66_UNKNOWN : v;
}

#define SP66_NDEV_STATS		4

static void sp66_global_stats(struct sp66 *sp, u64 *data)
{
	struct sp66_xstats *xs = &sp->xs;
	unsigned long spurious = 0;
	u64 *d = data + SP66_NDEV_STATS;
	unsigned int i;

	*d++ = xs->rx_refill_fail;
	*d++ = xs->rx_bad_len;
	*d++ = xs->rx_ring_resync;
	*d++ = xs->rx_drop_down;
	*d++ = xs->rx_tag_other;
	*d++ = xs->rx_rsb_late;
	*d++ = xs->rx_slot_relearn;
	*d++ = READ_ONCE(sp->rx_slot_known) ? READ_ONCE(sp->rx_slot_off) :
					      SP66_UNKNOWN;
	*d++ = xs->tx_ring_full;
	*d++ = xs->tx_map_err;
	*d++ = xs->tx_idx_anomaly;
	*d++ = xs->tx_timeouts;
	*d++ = READ_ONCE(sp->tx_prod) - READ_ONCE(sp->tx_cons);
	*d++ = sp->tx_idx_step;
	*d++ = READ_ONCE(sp->tx_csb_state);
	*d++ = xs->tx_done_csb;
	*d++ = xs->tx_done_reg;
	*d++ = xs->timer_napi_kicks;
	*d++ = sp->rx_src.irqs;
	*d++ = sp->tx_src.irqs;
	for (i = 0; i < SP66_NUM_IRQ_LINES; i++) {
		*d++ = sp->lines[i].count;
		spurious += sp->lines[i].spurious;
	}
	*d++ = spurious;
	*d++ = sp->polling_fallback;
	*d++ = READ_ONCE(sp->irq_verified);
	*d++ = sp66_known(sp->rx_src.intrl2);
	*d++ = sp66_known(sp->rx_src.bit);
	*d++ = sp66_known(sp->rx_src.line);
	*d++ = sp66_known(sp->tx_src.intrl2);
	*d++ = sp66_known(sp->tx_src.bit);
	*d++ = sp66_known(sp->tx_src.line);
	*d++ = readl(sp->rdma + RDMA_DISCARD_CNT(SP66_RX_QUEUE));
	*d++ = readl(sp->rbuf + RBUF_OVFL_DISCARD_CNT);
	*d++ = readl(sp->rbuf + RBUF_ERR_PKT_CNT);
	*d++ = readl(sp->rbuf + RBUF_BP_COUNT);
	*d++ = readl(sp->tdma + TDMA_FREE_LIST_COUNT);
	*d++ = readl(sp->tdma + TDMA_RING_COUNT(SP66_TX_RING));
	*d++ = sp66_sf2_rd(sp, SF2_MIB(SP66_LAN_PORT, SF2_MIB_RX_OCTETS));
	*d++ = sp66_sf2_rd(sp, SF2_MIB(SP66_LAN_PORT, SF2_MIB_TX_OCTETS));
	*d++ = sp66_sf2_rd(sp, SF2_MIB(SP66_IMP_PORT, SF2_MIB_RX_OCTETS));
	*d++ = sp66_sf2_rd(sp, SF2_MIB(SP66_IMP_PORT, SF2_MIB_TX_OCTETS));
	WARN_ON_ONCE(d - data != ARRAY_SIZE(sp66_gstrings));
}

static void sp66_get_ethtool_stats(struct net_device *ndev,
				   struct ethtool_stats *es, u64 *data)
{
	struct sp66_ndev *p = netdev_priv(ndev);
	unsigned int start;

	do {
		start = u64_stats_fetch_begin(&p->rx_syncp);
		data[0] = u64_stats_read(&p->rx_packets);
		data[1] = u64_stats_read(&p->rx_bytes);
	} while (u64_stats_fetch_retry(&p->rx_syncp, start));
	do {
		start = u64_stats_fetch_begin(&p->tx_syncp);
		data[2] = u64_stats_read(&p->tx_packets);
		data[3] = u64_stats_read(&p->tx_bytes);
	} while (u64_stats_fetch_retry(&p->tx_syncp, start));
	sp66_global_stats(p->sp, data);
}

static ssize_t sysport66_stats_show(struct device *dev,
				    struct device_attribute *attr, char *buf)
{
	struct sp66 *sp = dev_get_drvdata(dev);
	u64 v[ARRAY_SIZE(sp66_gstrings)];
	int i, n = 0;

	sp66_global_stats(sp, v);
	for (i = SP66_NDEV_STATS; i < ARRAY_SIZE(sp66_gstrings); i++)
		n += sysfs_emit_at(buf, n, "%s %llu\n", sp66_gstrings[i], v[i]);
	return n;
}
static DEVICE_ATTR_RO(sysport66_stats);

static struct attribute *sp66_attrs[] = {
	&dev_attr_sysport66_stats.attr,
	NULL
};
ATTRIBUTE_GROUPS(sp66);

static void sp66_get_drvinfo(struct net_device *ndev,
			     struct ethtool_drvinfo *info)
{
	struct sp66_ndev *p = netdev_priv(ndev);

	strscpy(info->driver, DRV_NAME, sizeof(info->driver));
	strscpy(info->bus_info, dev_name(p->sp->dev), sizeof(info->bus_info));
}

static void sp66_get_ringparam(struct net_device *ndev,
			       struct ethtool_ringparam *ring,
			       struct kernel_ethtool_ringparam *kring,
			       struct netlink_ext_ack *extack)
{
	struct sp66_ndev *p = netdev_priv(ndev);

	ring->rx_max_pending = p->sp->rx_size;
	ring->rx_pending = p->sp->rx_size;
	ring->tx_max_pending = SP66_TX_RING_MAX;
	ring->tx_pending = p->sp->tx_size;
}

static const struct ethtool_ops sp66_ethtool_ops = {
	.get_drvinfo		= sp66_get_drvinfo,
	.get_link		= ethtool_op_get_link,
	.get_ringparam		= sp66_get_ringparam,
	.get_strings		= sp66_get_strings,
	.get_sset_count		= sp66_get_sset_count,
	.get_ethtool_stats	= sp66_get_ethtool_stats,
};

static const u8 sp66_fallback_mac[ETH_ALEN] = { 0x02, 0x10, 0x18, 0x00, 0x00, 0x02 };

static int sp66_read_mac_from_mtd(u32 phandle, u32 off, u8 *mac)
{
	struct device_node *part;
	struct mtd_info *mtd;
	const char *label;
	size_t rd = 0;
	int i, ret = -ENOENT;

	part = of_find_node_by_phandle(phandle);
	if (!part)
		return -ENOENT;
	label = of_get_property(part, "label", NULL);

	for (i = 0; i < 16; i++) {
		mtd = get_mtd_device(NULL, i);
		if (IS_ERR(mtd))
			break;
		if (label && mtd->name && !strcmp(mtd->name, label)) {
			ret = mtd_read(mtd, off, ETH_ALEN, &rd, mac);
			put_mtd_device(mtd);
			ret = (ret || rd != ETH_ALEN ||
			       !is_valid_ether_addr(mac)) ? -EINVAL : 0;
			break;
		}
		put_mtd_device(mtd);
	}
	of_node_put(part);
	return ret;
}

static int sp66_factory_mac(bool with_increment, u8 *mac)
{
	struct device_node *ports, *port;
	const __be32 *prop;
	u8 buf[ETH_ALEN];
	int len, ret = -ENOENT;

	for_each_node_by_name(ports, "ports") {
		for_each_available_child_of_node(ports, port) {
			u32 inc = 0;

			prop = of_get_property(port, "mtd-mac-address", &len);
			if (!prop || len < 8)
				continue;
			of_property_read_u32(port, "mtd-mac-address-increment",
					     &inc);
			ret = sp66_read_mac_from_mtd(be32_to_cpup(prop),
						     be32_to_cpup(prop + 1), buf);
			if (ret)
				continue;
			of_node_put(port);
			of_node_put(ports);
			if (with_increment)
				buf[ETH_ALEN - 1] += inc;
			memcpy(mac, buf, ETH_ALEN);
			return 0;
		}
	}
	return ret;
}

static int sp66_register_netdev(struct sp66 *sp, enum sp66_role role,
				const u8 *fallback)
{
	const char *rname = role == SP66_ROLE_WAN ? "WAN" : "LAN";
	struct net_device *ndev;
	struct sp66_ndev *priv;
	u8 mac[ETH_ALEN];
	int ret;

	ndev = devm_alloc_etherdev(sp->dev, sizeof(*priv));
	if (!ndev)
		return -ENOMEM;
	SET_NETDEV_DEV(ndev, sp->dev);

	priv = netdev_priv(ndev);
	priv->sp = sp;
	priv->ndev = ndev;
	priv->role = role;
	priv->index = sp->n_ndevs;
	priv->dest_map = BIT(role == SP66_ROLE_WAN ? sp->wan_port : SP66_LAN_PORT);
	u64_stats_init(&priv->rx_syncp);
	u64_stats_init(&priv->tx_syncp);

	if (sp66_factory_mac(role == SP66_ROLE_WAN, mac)) {
		memcpy(mac, fallback, ETH_ALEN);
		dev_warn(sp->dev, "%s: factory MAC unavailable, using %pM\n",
			 rname, mac);
	}
	eth_hw_addr_set(ndev, mac);

	ndev->netdev_ops = &sp66_netdev_ops;
	ndev->ethtool_ops = &sp66_ethtool_ops;
	ndev->watchdog_timeo = 2 * HZ;
	ndev->needed_headroom = SP66_TAG_LEN;
	ndev->max_mtu = SP66_MAX_FRAME - ETH_HLEN - ETH_FCS_LEN;

	if (!sp->napi_added) {
		netif_napi_add(ndev, &sp->napi, sp66_poll);
		sp->napi_added = true;
	}

	ret = register_netdev(ndev);
	if (ret) {
		dev_err(sp->dev, "register_netdev (%s): %d\n", rname, ret);
		return ret;
	}
	netif_carrier_off(ndev);

	sp->ndevs[sp->n_ndevs++] = ndev;
	if (role == SP66_ROLE_WAN)
		sp->wan_ndev = ndev;
	else
		sp->lan_ndev = ndev;
	dev_info(sp->dev, "%s: role %s, MAC %pM, egress map 0x%04x\n",
		 ndev->name, rname, ndev->dev_addr, priv->dest_map);
	return 0;
}

static void sp66_unregister_netdevs(struct sp66 *sp)
{
	int i;

	for (i = sp->n_ndevs - 1; i >= 0; i--)
		unregister_netdev(sp->ndevs[i]);
	sp->n_ndevs = 0;
	if (sp->napi_added)
		netif_napi_del(&sp->napi);
	sp->napi_added = false;
}

static void __iomem *sp66_map_named(struct sp66 *sp, struct device_node *np,
				    const char *name)
{
	struct resource res;
	int idx;

	idx = of_property_match_string(np, "reg-names", name);
	if (idx < 0 || of_address_to_resource(np, idx, &res))
		return NULL;
	return devm_ioremap(sp->dev, res.start, resource_size(&res));
}

static int sp66_map_sf2(struct sp66 *sp)
{
	struct device_node *np;

	np = of_find_compatible_node(NULL, NULL, "brcm,bcmbca-sf2");
	if (!np)
		return -ENODEV;
	sp->sf2core = sp66_map_named(sp, np, "switchcore-base");
	sp->sf2reg = sp66_map_named(sp, np, "switchreg-base");
	of_node_put(np);
	return sp->sf2core && sp->sf2reg ? 0 : -ENXIO;
}

static void sp66_map_irq_blk(struct sp66 *sp)
{
	struct device_node *np;
	struct resource res;
	int i;

	np = of_find_compatible_node(NULL, NULL, "brcm,sysport-blk");
	if (!np) {
		dev_warn(sp->dev, "no brcm,sysport-blk node: polling only\n");
		return;
	}
	if (of_address_to_resource(np, 0, &res) ||
	    resource_size(&res) < SP66_IRQ_WIN_OFF + SP66_IRQ_WIN_LEN) {
		dev_warn(sp->dev, "sysport-blk window unusable: polling only\n");
		goto out;
	}
	sp->irqwin = devm_ioremap(sp->dev, res.start + SP66_IRQ_WIN_OFF,
				  SP66_IRQ_WIN_LEN);
	for (i = 0; i < SP66_NUM_IRQ_LINES; i++) {
		sp->lines[i].sp = sp;
		sp->lines[i].idx = i;
		sp->lines[i].irq = of_irq_get(np, i);
	}
	dev_info(sp->dev, "sysport-irq-0..5 = %d %d %d %d %d %d\n",
		 sp->lines[0].irq, sp->lines[1].irq, sp->lines[2].irq,
		 sp->lines[3].irq, sp->lines[4].irq, sp->lines[5].irq);
out:
	of_node_put(np);
}

static void sp66_rx_desc_release(void *data)
{
	struct sp66 *sp = data;

	if (sp->rx_desc_leaked)
		dev_err(sp->dev, "leaking the DDR RX descriptor ring\n");
	else
		dma_free_coherent(sp->dev, sp->rx_size * 8, sp->rx_desc,
				  sp->rx_desc_dma);
}

static void sp66_tx_csb_release(void *data)
{
	struct sp66 *sp = data;

	if (sp->tx_csb_leaked)
		dev_err(sp->dev, "leaking the TX CSB\n");
	else
		dma_free_coherent(sp->dev, SP66_CSB_LEN, sp->tx_csb,
				  sp->tx_csb_dma);
}

static void sp66_src_init(struct sp66_src *src, const char *name, int intrl2,
			  int bit, int line)
{
	src->name = name;
	src->intrl2 = -1;
	src->bit = -1;
	src->line = -1;
	src->fired_line = -1;
	src->line_param = line >= 0 && line < SP66_NUM_IRQ_LINES ? line : -1;
	if (intrl2 >= 0 && intrl2 < SP66_NUM_INTRL2 && bit >= 0 && bit < 32) {
		src->intrl2 = intrl2;
		src->bit = bit;
	}
}

static int sp66_probe(struct platform_device *pdev)
{
	struct device *dev = &pdev->dev;
	struct sp66 *sp;
	u8 mac[ETH_ALEN];
	int ret;

	if (wan_port >= SF2_NUM_PORTS || (split && wan_port == SP66_LAN_PORT)) {
		dev_err(dev, "invalid wan_port %u\n", wan_port);
		return -EINVAL;
	}
	if (rx_offset > 14) {
		dev_err(dev, "rx_offset %u out of range 0..14\n", rx_offset);
		return -EINVAL;
	}

	sp = devm_kzalloc(dev, sizeof(*sp), GFP_KERNEL);
	if (!sp)
		return -ENOMEM;
	sp->dev = dev;
	sp->split = !!split;
	sp->wan_port = wan_port;
	sp->tx_size = roundup_pow_of_two(clamp_t(unsigned int, tx_ring,
						 SP66_TX_RING_MIN,
						 SP66_TX_RING_MAX));
	sp->rx_ddr = !!rx_ddr;
	sp->rx_size = sp->rx_ddr ?
		roundup_pow_of_two(clamp_t(unsigned int, rx_ddr_size,
					   SP66_RX_DDR_MIN, SP66_RX_DDR_MAX)) :
		SP66_RX_LOCRAM_RING;
	sp->rx_rsb = sp->rx_ddr ? SP66_RSB_LEN : 0;
	sp->rx_dir = sp->rx_ddr ? DMA_BIDIRECTIONAL : DMA_FROM_DEVICE;
	if (rx_len_adj >= 0)
		sp->rx_len_adj = rx_len_adj;
	else
		sp->rx_len_adj = sp->rx_ddr ? SP66_RSB_LEN_ADJ_STOCK : 0;
	sp->rx_buf_off = NET_SKB_PAD + rx_offset;
	sp->rx_frag_size = SKB_DATA_ALIGN(sp->rx_buf_off + SP66_RX_BUF_LEN) +
			   SKB_DATA_ALIGN(sizeof(struct skb_shared_info));
	mutex_init(&sp->lock);
	spin_lock_init(&sp->tx_lock);
	spin_lock_init(&sp->irq_lock);
	hrtimer_init(&sp->timer, CLOCK_MONOTONIC, HRTIMER_MODE_REL);
	sp->timer.function = sp66_timer_fn;
	INIT_DELAYED_WORK(&sp->irq_work, sp66_irq_work);
	sp66_src_init(&sp->rx_src, "rx", rx_intrl2, rx_bit, rx_line);
	sp66_src_init(&sp->tx_src, "tx", tx_intrl2, tx_bit, tx_line);
	sp->tx_src.disc_quiet = true;

	sp->rbuf = devm_platform_ioremap_resource_byname(pdev, "systemport-rbuf-base");
	if (IS_ERR(sp->rbuf))
		return PTR_ERR(sp->rbuf);
	sp->rdma = devm_platform_ioremap_resource_byname(pdev, "systemport-rdma-base");
	if (IS_ERR(sp->rdma))
		return PTR_ERR(sp->rdma);
	sp->tdma = devm_platform_ioremap_resource_byname(pdev, "systemport-tdma-base");
	if (IS_ERR(sp->tdma))
		return PTR_ERR(sp->tdma);
	sp->topctrl = devm_platform_ioremap_resource_byname(pdev, "systemport-topctrl-base");
	if (IS_ERR(sp->topctrl))
		return PTR_ERR(sp->topctrl);

	ret = sp66_map_sf2(sp);
	if (ret) {
		dev_err(dev, "cannot map the SF2 switchcore/switchreg windows\n");
		return ret;
	}
	sp66_map_irq_blk(sp);

	ret = dma_set_mask_and_coherent(dev, DMA_BIT_MASK(32));
	if (ret)
		return ret;
	sp->tx = devm_kcalloc(dev, sp->tx_size, sizeof(*sp->tx), GFP_KERNEL);
	sp->rx = devm_kcalloc(dev, sp->rx_size, sizeof(*sp->rx), GFP_KERNEL);
	if (!sp->tx || !sp->rx)
		return -ENOMEM;
	if (sp->rx_ddr) {
		sp->rx_desc = dma_alloc_coherent(dev, sp->rx_size * 8,
						 &sp->rx_desc_dma, GFP_KERNEL);
		if (!sp->rx_desc)
			return -ENOMEM;
		ret = devm_add_action_or_reset(dev, sp66_rx_desc_release, sp);
		if (ret)
			return ret;
	}
	if (tx_csb) {
		sp->tx_csb = dma_alloc_coherent(dev, SP66_CSB_LEN,
						&sp->tx_csb_dma, GFP_KERNEL);
		if (!sp->tx_csb)
			return -ENOMEM;
		ret = devm_add_action_or_reset(dev, sp66_tx_csb_release, sp);
		if (ret)
			return ret;
	}

	platform_set_drvdata(pdev, sp);

	memcpy(mac, sp66_fallback_mac, ETH_ALEN);
	if (sp->split) {
		ret = sp66_register_netdev(sp, SP66_ROLE_WAN, mac);
		mac[ETH_ALEN - 1]++;
	}
	if (!ret)
		ret = sp66_register_netdev(sp, SP66_ROLE_LAN, mac);
	if (ret) {
		sp66_unregister_netdevs(sp);
		return ret;
	}

	dev_info(dev, "SYSTEMPORT rev 0x%x, split %d, wan_port %u, rx %s ring %u, tx ring %u%s, rx buf %u+%u, irq_mode %d, irq_cpu %d\n",
		 readl(sp->topctrl + TOPCTRL_REV_CNTL), sp->split, sp->wan_port,
		 sp->rx_ddr ? "DDR" : "on-chip", sp->rx_size, sp->tx_size,
		 sp->tx_csb ? " + CSB" : "", sp->rx_buf_off, SP66_RX_BUF_LEN,
		 irq_mode, irq_cpu);
	return 0;
}

static void sp66_remove(struct platform_device *pdev)
{
	struct sp66 *sp = platform_get_drvdata(pdev);

	sp66_unregister_netdevs(sp);
	if (sp->rx_bufs_kept)
		sp66_rx_ring_free(sp);
}

static const struct of_device_id sp66_of_match[] = {
	{ .compatible = "brcm,bcmbca-systemport-v2.0" },
	{ }
};

static struct platform_driver sp66_driver = {
	.probe		= sp66_probe,
	.remove_new	= sp66_remove,
	.driver		= {
		.name		= DRV_NAME,
		.of_match_table	= sp66_of_match,
		.dev_groups	= sp66_groups,
	},
};
module_platform_driver(sp66_driver);

MODULE_DESCRIPTION("BCM6764 SYSTEMPORT v2.1 Ethernet datapath (NAPI, zero-copy)");
MODULE_LICENSE("GPL");
