// SPDX-License-Identifier: GPL-2.0
#define pr_fmt(fmt) "cudy-bootstate: " fmt

#include <linux/io.h>
#include <linux/kernel.h>
#include <linux/module.h>
#include <linux/mutex.h>
#include <linux/proc_fs.h>
#include <linux/seq_file.h>
#include <linux/string.h>
#include <linux/uaccess.h>

#define RESET_REASON_PHYS 0xff802628u
#define RESET_STATUS_PHYS 0xff85a01cu

#define SW_RESET_STATUS 0x20000000u
#define RESET_STATUS_MASK 0xf0000000u
#define RESET_REASON_FULL_MASK 0xffffu
#define BOOT_PHASE_LINUX_RUN 0x30u
#define BOOT_REASON_WATCHDOG 0x04u
#define WRITE_TRIES 255

static void __iomem *rr_reg;
static void __iomem *rs_reg;
static struct proc_dir_entry *bs_dir;
static DEFINE_MUTEX(bs_lock);

static u32 bs_reset_status(void)
{
	return readl(rs_reg) & RESET_STATUS_MASK;
}

static u32 bs_get_reason(void)
{
	if (!(readl(rs_reg) & SW_RESET_STATUS))
		return 0xffffffffu;
	return readl(rr_reg) & RESET_REASON_FULL_MASK;
}

static void bs_set_reason(u32 value)
{
	u32 old, v, cur = 0;
	int i;

	old = readl(rr_reg);
	v = (old & ~RESET_REASON_FULL_MASK) | (value & RESET_REASON_FULL_MASK);
	for (i = 0; i < WRITE_TRIES; i++) {
		dsb(sy);
		writel(v, rr_reg);
		dsb(sy);
		cur = readl(rr_reg);
		if (cur == v)
			break;
	}
	pr_info("reset_reason word %08x -> %08x (wanted %08x, %d tries)\n",
		old, cur, v, i < WRITE_TRIES ? i + 1 : WRITE_TRIES);
}

static int reason_show(struct seq_file *m, void *v)
{
	seq_printf(m, "%x", bs_get_reason());
	return 0;
}

static int reason_open(struct inode *inode, struct file *file)
{
	return single_open(file, reason_show, NULL);
}

static ssize_t reason_write(struct file *file, const char __user *buf,
			    size_t count, loff_t *pos)
{
	char in[33];
	u32 val;

	if (count > 32)
		return -EFAULT;
	memset(in, 0, sizeof(in));
	if (copy_from_user(in, buf, count))
		return -EFAULT;

	mutex_lock(&bs_lock);
	if (count >= strlen("steadystate") &&
	    !strncmp(in, "steadystate", strlen("steadystate")))
		val = (bs_get_reason() & 0xff00) | BOOT_PHASE_LINUX_RUN |
		      BOOT_REASON_WATCHDOG;
	else
		val = (bs_get_reason() & 0xff00) |
		      (simple_strtoul(in, NULL, 16) & 0xff);
	bs_set_reason(val);
	mutex_unlock(&bs_lock);
	return count;
}

static const struct proc_ops reason_ops = {
	.proc_open = reason_open,
	.proc_read = seq_read,
	.proc_lseek = seq_lseek,
	.proc_release = single_release,
	.proc_write = reason_write,
};

static int status_show(struct seq_file *m, void *v)
{
	seq_printf(m, "%x", bs_reset_status());
	return 0;
}

static int word_show(struct seq_file *m, void *v)
{
	seq_printf(m, "%08x\n", readl(rr_reg));
	return 0;
}

static int __init cudy_bootstate_init(void)
{
	int ret = -ENOMEM;

	rr_reg = ioremap(RESET_REASON_PHYS, 4);
	rs_reg = ioremap(RESET_STATUS_PHYS, 4);
	if (!rr_reg || !rs_reg)
		goto err_unmap;

	bs_dir = proc_mkdir("bootstate", NULL);
	if (!bs_dir) {
		ret = -EEXIST;
		goto err_unmap;
	}
	if (!proc_create("reset_reason", 0600, bs_dir, &reason_ops) ||
	    !proc_create_single("reset_status", 0400, bs_dir, status_show) ||
	    !proc_create_single("reset_reason_word", 0400, bs_dir, word_show))
		goto err_proc;

	pr_info("reset_reason word %08x, reset_status %08x, reset_reason reads %x\n",
		readl(rr_reg), readl(rs_reg), bs_get_reason());
	return 0;

err_proc:
	remove_proc_subtree("bootstate", NULL);
err_unmap:
	if (rs_reg)
		iounmap(rs_reg);
	if (rr_reg)
		iounmap(rr_reg);
	return ret;
}

static void __exit cudy_bootstate_exit(void)
{
	remove_proc_subtree("bootstate", NULL);
	iounmap(rs_reg);
	iounmap(rr_reg);
}

module_init(cudy_bootstate_init);
module_exit(cudy_bootstate_exit);

MODULE_DESCRIPTION("BCM6764 boot-state word as /proc/bootstate (stock semantics)");
MODULE_LICENSE("GPL");
