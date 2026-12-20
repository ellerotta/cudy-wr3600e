#!/bin/bash
# Fail if anything private or out of policy made it into the tree or the
# commit messages: SSIDs, addresses, MACs, hostnames and paths of the machines
# this was built on, proxy subscription links, Russian text, Python files.
#
#   scripts/scrub-check.sh [dir]     (default: the repo root)
set -uo pipefail
# Byte semantics everywhere: CI images may not have en_US.UTF-8, and in a
# locale that is missing, grep turns [А-Я] into a byte range that matches
# arrows and other harmless UTF-8.
export LC_ALL=C
# [А-Яа-яЁё] as UTF-8 bytes: U+0401, U+0410-U+044F, U+0451
CYRILLIC=$'\xd0[\x81\x90-\xbf]|\xd1[\x80-\x8f\x91]'
ROOT=${1:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}
cd "$ROOT" || exit 2
SELF=scripts/scrub-check.sh
fail=0

# label|extended regex (matched case-insensitively)
PATTERNS='
ssid|akita
public ip|212\.48\.
device mac|9c[:-]?6b[:-]?00|f8[:-]?5b[:-]?1b
private lan|(^|[^0-9])10\.0\.1\.[0-9]
build host|buildpc|/home/forge|(^|[^a-z])forge([^a-z]|$)
local paths|/Users/|/tmp/wt-|\.qa/|cudy-flash|\.ssh/cudy_
project name|miogram
messenger|telegram|t\.me/
proxy links|(vless|vmess|trojan|ss|ssr|hysteria2?|tuic)://
uci secrets|option[[:space:]]+(key|password|username)[[:space:]]+.[^$]
'

files=()
while IFS= read -r -d '' f; do files+=("$f"); done < <(
	find . -path ./.git -prune -o -path ./work -prune -o -type f ! -path "./$SELF" -print0)

report() { # label, matches
	[ -n "$2" ] || return 0
	printf 'FAIL %s:\n%s\n' "$1" "$2" | head -20
	fail=1
}

while IFS='|' read -r label re; do
	[ -n "$label" ] || continue
	report "$label" "$(grep -InEi -- "$re" "${files[@]}" 2>/dev/null)"
	if git rev-parse --git-dir >/dev/null 2>&1 && git rev-parse HEAD >/dev/null 2>&1; then
		report "$label (commit messages)" "$(git log --format='%h %B' | grep -Ei -- "$re")"
	fi
done <<<"$PATTERNS"

# no Russian anywhere, patches and copied port files included
report "cyrillic" "$(grep -InE "$CYRILLIC" "${files[@]}" 2>/dev/null)"
git rev-parse HEAD >/dev/null 2>&1 &&
	report "cyrillic (commit messages)" "$(git log --format='%h %B' | grep -E "$CYRILLIC")"

# no Python: tools are bash, POSIX sh on the router, or TypeScript for bun
report "python files" "$(printf '%s\n' "${files[@]}" | grep -E '\.py$')"
report "python shebang" "$(grep -InE '^#!.*python' "${files[@]}" 2>/dev/null)"
report "python in patches" "$(printf '%s\n' "${files[@]}" | grep -E '\.(patch|diff)$' | xargs grep -nE '^\+\+\+ b/.*\.py$|^\+.*python3? -' 2>/dev/null)"

# no Broadcom binaries
report "broadcom blobs" "$(printf '%s\n' "${files[@]}" | grep -Ei '(^|/)(wl|hnd|wlshared)\.ko$|\.(bin|trx|itb|sq|ko)$')"

if [ "$fail" = 0 ]; then
	echo "scrub-check: clean (${#files[@]} files)"
else
	exit 1
fi
