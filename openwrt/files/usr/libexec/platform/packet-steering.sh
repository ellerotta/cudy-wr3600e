#!/bin/sh

opts=
flows=$(uci -q get network.@globals[0].steering_flows)
[ "${flows:-0}" -gt 0 ] 2>/dev/null && opts="-l $flows"
# shellcheck disable=SC2086
/usr/libexec/network/packet-steering.uc $opts "$1"

p=/sys/module/bcm_shim/parameters/wl_worker_cpus
[ -r "$p" ] || exit 0
read -r workers < "$p"

unmask() {
	for q in /sys/class/net/"$1"/queues/rx-*/rps_cpus; do
		[ -w "$q" ] || continue
		read -r cur < "$q"
		cur=$((0x$(echo "$cur" | tr -d ,)))
		new=$((cur & ~$2))
		[ "$cur" -eq 0 ] || [ "$new" -eq 0 ] || [ "$new" -eq "$cur" ] || printf '%x\n' "$new" > "$q"
	done
}

for w in $workers; do
	dev=${w%%=*}
	mask=$((0x${w#*=}))
	unmask "$dev" "$mask"
	[ "$dev" != wl0 ] || unmask eth1 "$mask"
done
exit 0
