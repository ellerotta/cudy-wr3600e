// SPDX-License-Identifier: GPL-2.0
/*
 * The reset button of the device tree's gpio-keys-polled node, polled through
 * the brcm,bca-gpio registers and sent as the uevents of OpenWrt's
 * gpio-button-hotplug. This kernel has no driver for that gpio controller.
 *
 * What it writes is what the vendor's gpio driver writes when a pin is taken
 * as an input: the pin's mux to gpio and its direction bit to in.
 */
#define pr_fmt(fmt) "cudy-button: " fmt

#include <linux/input-event-codes.h>
#include <linux/io.h>
#include <linux/jiffies.h>
#include <linux/kobject.h>
#include <linux/module.h>
#include <linux/netlink.h>
#include <linux/of.h>
#include <linux/of_address.h>
#include <linux/platform_device.h>
#include <linux/skbuff.h>
#include <linux/workqueue.h>

#define PINMUX_DATA_MSB 0x0
#define PINMUX_DATA_LSB 0x4
#define PINMUX_CMD 0x8
#define PINMUX_FUNC_SHIFT 12
#define PINMUX_LOAD_MUX 0x21

#define DEBOUNCE_POLLS 3

struct cudy_button {
	struct delayed_work work;
	void __iomem *data;	/* the gpio-data bank */
	u32 reg;
	u32 mask;
	bool active_low;
	unsigned long interval;
	unsigned long since;
	unsigned int polls;
	int state;		/* 1 pressed, 0 released, -1 not seen released yet */
};

extern u64 uevent_next_seqnum(void);

static __printf(2, 3) void button_var(struct sk_buff *skb, const char *fmt, ...)
{
	char buf[64];
	va_list args;
	int len;

	va_start(args, fmt);
	len = vscnprintf(buf, sizeof(buf), fmt, args);
	va_end(args);
	skb_put_data(skb, buf, len + 1);
}

static void button_event(const char *action, unsigned long seen)
{
	struct sk_buff *skb = alloc_skb(512, GFP_KERNEL);

	if (!skb)
		return;
	button_var(skb, "%s@", action);
	button_var(skb, "HOME=/");
	button_var(skb, "PATH=/sbin:/bin:/usr/sbin:/usr/bin");
	button_var(skb, "SUBSYSTEM=button");
	button_var(skb, "ACTION=%s", action);
	button_var(skb, "BUTTON=reset");
	button_var(skb, "SEEN=%lu", seen);
	button_var(skb, "SEQNUM=%llu", uevent_next_seqnum());
	NETLINK_CB(skb).dst_group = 1;
	broadcast_uevent(skb, 0, 1, GFP_KERNEL);
}

static bool button_pressed(struct cudy_button *b)
{
	return !!(readl(b->data + b->reg) & b->mask) != b->active_low;
}

static void button_poll(struct work_struct *work)
{
	struct cudy_button *b = container_of(work, struct cudy_button, work.work);
	bool pressed = button_pressed(b);

	/*
	 * nothing counts before the button was seen released: a pin that reads
	 * pressed for ever, or a button still held from u-boot, does no reset
	 */
	if (pressed == b->state || (pressed && b->state < 0)) {
		b->polls = 0;
	} else if (++b->polls >= DEBOUNCE_POLLS) {
		b->polls = 0;
		if (b->state >= 0) {
			unsigned long seen = (jiffies - b->since) / HZ;

			pr_info("reset %s after %lu s\n", pressed ? "pressed" : "released", seen);
			button_event(pressed ? "pressed" : "released", seen);
		}
		b->state = pressed;
		b->since = jiffies;
	}
	schedule_delayed_work(&b->work, b->interval);
}

static int button_take_pin(struct cudy_button *b, struct device_node *gpio, u32 pin)
{
	struct device_node *pinctrl;
	void __iomem *dir, *mux;
	u32 func, val;

	b->reg = pin / 32 * 4;
	b->mask = BIT(pin % 32);

	pinctrl = of_find_compatible_node(NULL, NULL, "brcm,bcmbca-pinctrl");
	if (!pinctrl || of_property_read_u32(pinctrl, "gpio-mux", &func)) {
		of_node_put(pinctrl);
		return -ENODEV;
	}
	mux = of_iomap(pinctrl, 0);
	of_node_put(pinctrl);
	dir = of_iomap(gpio, of_property_match_string(gpio, "reg-names", "gpio-dir"));
	b->data = of_iomap(gpio, of_property_match_string(gpio, "reg-names", "gpio-data"));
	if (mux && dir && b->data) {
		writel(0, mux + PINMUX_DATA_MSB);
		writel(func << PINMUX_FUNC_SHIFT | pin, mux + PINMUX_DATA_LSB);
		writel(PINMUX_LOAD_MUX, mux + PINMUX_CMD);
		val = readl(dir + b->reg);
		if (val & b->mask)
			writel(val & ~b->mask, dir + b->reg);
	} else if (b->data) {
		iounmap(b->data);
		b->data = NULL;
	}
	if (mux)
		iounmap(mux);
	if (dir)
		iounmap(dir);
	return b->data ? 0 : -ENOMEM;
}

static int button_probe(struct platform_device *pdev)
{
	struct device *dev = &pdev->dev;
	struct of_phandle_args gpio;
	struct device_node *key;
	struct cudy_button *b;
	u32 code, ms = 20, pins;
	int ret;

	b = devm_kzalloc(dev, sizeof(*b), GFP_KERNEL);
	if (!b)
		return -ENOMEM;

	for_each_available_child_of_node(dev->of_node, key)
		if (!of_property_read_u32(key, "linux,code", &code) && code == KEY_RESTART)
			break;
	if (!key)
		return -ENODEV;
	ret = of_parse_phandle_with_args(key, "gpios", "#gpio-cells", 0, &gpio);
	of_node_put(key);
	if (ret)
		return ret;
	if (gpio.args_count != 2 || !of_device_is_compatible(gpio.np, "brcm,bca-gpio") ||
	    of_property_read_u32(gpio.np, "ngpios", &pins) || gpio.args[0] >= pins)
		ret = -EINVAL;
	else
		ret = button_take_pin(b, gpio.np, gpio.args[0]);
	of_node_put(gpio.np);
	if (ret)
		return ret;

	of_property_read_u32(dev->of_node, "poll-interval", &ms);
	b->active_low = gpio.args[1] & 1;
	b->interval = msecs_to_jiffies(ms);
	b->since = jiffies;
	b->state = -1;
	platform_set_drvdata(pdev, b);
	INIT_DELAYED_WORK(&b->work, button_poll);
	schedule_delayed_work(&b->work, b->interval);
	dev_info(dev, "reset button on gpio %u, reads %s\n", gpio.args[0],
		 button_pressed(b) ? "pressed" : "released");
	return 0;
}

static void button_remove(struct platform_device *pdev)
{
	struct cudy_button *b = platform_get_drvdata(pdev);

	cancel_delayed_work_sync(&b->work);
	iounmap(b->data);
}

static const struct of_device_id button_of_match[] = {
	{ .compatible = "gpio-keys-polled" },
	{ }
};
MODULE_DEVICE_TABLE(of, button_of_match);

static struct platform_driver button_driver = {
	.probe = button_probe,
	.remove = button_remove,
	.driver = {
		.name = "cudy-button",
		.of_match_table = button_of_match,
	},
};
module_platform_driver(button_driver);

MODULE_DESCRIPTION("BCM6764 reset button as OpenWrt button events");
MODULE_LICENSE("GPL");
