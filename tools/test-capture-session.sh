#!/bin/sh
# Red tests for tools/capture-pi-session-fixtures.sh, without Pi: run on any
# Linux host with util-linux script(1), timeout(1) and jq.
#
#   sh tools/test-capture-session.sh
#
# 1. A "pi" that never exits: the capture must fail within the recording limit
#    and leave neither script(1) nor that "pi" running.
# 2. The checks of the three conversations must FAIL on a non-zero exit even
#    when the screen holds the expected text, and the pane-file check must
#    FAIL on an extra user message.
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
X=$(mktemp -d /tmp/pi-sess-test.XXXXXX)
trap 'rm -rf "$X"' EXIT
FAILS=0
say() { echo "$1 $2"; [ "$1" = PASS ] || FAILS=$((FAILS + 1)); }

# 1. A pi that hangs.
mkdir -p "$X/hang"
printf '#!/bin/sh\nexec sleep 7777\n' > "$X/hang/pi"
chmod +x "$X/hang/pi"
start=$(date +%s)
if PI_BIN="$X/hang/pi" sh "$HERE/capture-pi-session-fixtures.sh" "$X/out-hang" > "$X/hang.log" 2>&1; then
  say FAIL "a pi that never exits made the capture pass"
else
  say PASS "a pi that never exits fails the capture"
fi
took=$(( $(date +%s) - start ))
if [ "$took" -lt 120 ]; then say PASS "it failed within the limit (${took}s)"; else say FAIL "it took ${took}s"; fi
if grep -q "did not exit within 45 s" "$X/hang.log"; then say PASS "the timeout is named"; else say FAIL "no timeout message"; fi
sleep 2
if pgrep -f "sleep 7777" >/dev/null; then say FAIL "the hung pi is still running"; pkill -f "sleep 7777" || true; else say PASS "the hung pi was ended"; fi
if pgrep -f "out-hang/untouched-launch.raw" >/dev/null; then say FAIL "script(1) is still running"; else say PASS "script(1) was ended"; fi

# 2. The checks, fed with screens that hold the right text and a wrong exit.
S="$X/summary.txt"; O="$X/raw"; mkdir -p "$O"
eval "$(sed -n '/^code() {/p; /^has() {/p; /^ok() {/p; /^used_reply() {/p; /^other_launch() {/p; /^other_new() {/p; /^pane_file_holds() {/,/^}/p' "$HERE/capture-pi-session-fixtures.sh")"
# Read by the checks pulled in above.
# shellcheck disable=SC2034
REPLY='This is a made up reply from a local test server.'
# shellcheck disable=SC2034
OLD_TEXT='an old made up message about lighthouses'
BOOT='Press ctrl+o to show full startup help'
for step in used-launch other-launch other-restore-new; do
  printf '%s\n%s\n' "$BOOT" "$REPLY" > "$O/$step.raw"
done
for rc in 0 1; do
  printf 'used-launch exit=%s\nother-launch exit=%s\nother-restore-new exit=%s\n' "$rc" "$rc" "$rc" > "$S"
  for f in used_reply other_launch other_new; do
    if "$f"; then got=pass; else got=fail; fi
    want=pass; [ "$rc" = 0 ] || want=fail
    if [ "$got" = "$want" ]; then say PASS "$f with exit $rc: $got"; else say FAIL "$f with exit $rc: $got, wanted $want"; fi
  done
done
# shellcheck disable=SC2034
W=w1
T="$X/t"; mkdir -p "$T/pane"
NEW='one new made up message about kites'
printf '%s\n%s\n' '{"type":"session","id":"w1","cwd":"'"$T"'/pane","timestamp":"t"}' \
  '{"type":"message","id":"a","parentId":null,"timestamp":"t","message":{"role":"user","content":[{"type":"text","text":"'"$NEW"'"}]}}' > "$X/one.jsonl"
cp "$X/one.jsonl" "$X/two.jsonl"
printf '%s\n' '{"type":"message","id":"b","parentId":"a","timestamp":"t","message":{"role":"user","content":"another made up message"}}' >> "$X/two.jsonl"
if pane_file_holds "$X/one.jsonl" "$NEW"; then say PASS "one user message: holds"; else say FAIL "one user message rejected"; fi
if pane_file_holds "$X/two.jsonl" "$NEW"; then say FAIL "an extra user message passed"; else say PASS "an extra user message fails"; fi

[ "$FAILS" = 0 ]
