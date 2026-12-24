# shellcheck shell=sh
# the loader's slot metadata, two copies: the tpl (board_tpl.c
# get_fit_load_vol_id) reads copy 1 and only falls back to copy 2 when copy 1
# cannot be read or has a wrong crc. so copy 1 is the truth when both are good
# and differ, and a copy is only rewritten while the other one is good

# the COMMITTED slot of copy $1, nothing for a copy the loader skips
cudy_meta_slot() {
	local f=/tmp/.cudy-meta.$$ size=0 want='' got='' x
	head -c 1280 "/dev/ubi0_$1" > "$f" 2>/dev/null || true
	# shellcheck disable=SC2034
	read -r x size want <<-EOF
		$(head -c 12 "$f" | hexdump -v -e '3/4 "%u "')
	EOF
	if [ "${size:-0}" -gt 4 ] && [ "$size" -le 1272 ]; then
		got=$(tail -c +13 "$f" | head -c $((size - 4)) | gzip -c | tail -c 8 | head -c 4 | hexdump -v -e '1/4 "%u"')
		[ -z "$want" ] || [ "$got" != "$want" ] ||
			tr '\000' '\n' < "$f" | sed -n 's/^.*COMMITTED=\([12]\).*$/\1/p' | head -n1
	fi
	rm -f "$f"
}

# META1, META2: the copies, META: what the loader goes by, empty when neither is good
cudy_meta_read() {
	META1=$(cudy_meta_slot 1)
	META2=$(cudy_meta_slot 2)
	META=${META1:-$META2}
}

# bring the copy the loader does not go by in line with the other one
cudy_meta_repair() {
	local src=1 dst=2 f=/tmp/.cudy-meta-copy.$$ rc=0
	cudy_meta_read
	[ -n "$META" ] || return 1
	[ "$META1" != "$META2" ] || return 0
	[ -n "$META1" ] || { src=2; dst=1; }
	head -c 1280 "/dev/ubi0_$src" > "$f" && ubiupdatevol "/dev/ubi0_$dst" "$f" && sync || rc=1
	rm -f "$f"
	cudy_meta_read
	[ "$rc" = 0 ] && [ "$META1" = "$META2" ]
}

# commit slot $1. 1: nothing changed, the old slot stays committed; 2: committed,
# but copy 2 could not be written
cudy_meta_commit() {
	local blob="/usr/share/cudy/meta-committed$1.bin"
	[ -f "$blob" ] || return 1
	cudy_meta_read
	[ -z "$META" ] || cudy_meta_repair || return 1
	ubiupdatevol /dev/ubi0_1 "$blob" || true
	sync
	[ "$(cudy_meta_slot 1)" = "$1" ] || return 1
	ubiupdatevol /dev/ubi0_2 "$blob" || true
	sync
	[ "$(cudy_meta_slot 2)" = "$1" ] || return 2
}
