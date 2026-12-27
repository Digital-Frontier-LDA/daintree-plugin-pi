#!/bin/sh
# Captures how Pi answers Daintree's pane restore, with the old resume args
# (--session <id>) and the new ones (--session-id <id>), for an untouched
# pane, a used pane, and a conversation stored under another folder.
#
#   PI_BIN=<path to pi> tools/capture-pi-session-fixtures.sh <outdir>
#
# Linux runner only (util-linux script(1)); the pi-capture workflow runs it
# when started by hand. Like the other capture scripts: a throwaway HOME, env
# -i, fd/rg stubbed, made-up text, 120x40, regular mode. Unlike them, messages
# are sent (Enter) so a pane can be "used", but only to a made-up model server
# on 127.0.0.1 (tools/fake-openai-server.mjs) configured in the throwaway
# HOME's models.json: no credentials, no outside model call.
#
# Writes <outdir>/<step>.raw for each step and <outdir>/summary.txt with each
# step's exit code, the session files (folder, id, sha256) and one PASS or
# FAIL line per expectation. Exits non-zero if any expectation fails.
set -eu

O=${1:?outdir}
mkdir -p "$O"
O=$(cd "$O" && pwd)
PI=${PI_BIN:?PI_BIN names the pi to run}
[ "$(basename "$PI")" = pi ] || { echo "PI_BIN must name a file called pi: $PI" >&2; exit 1; }
PB=$(dirname "$PI")
NB=$(dirname "$(command -v node)")
HERE=$(cd "$(dirname "$0")" && pwd)

T=$(mktemp -d /tmp/pi-sess.XXXXXX)
H="$T/home"
mkdir -p "$H/.pi/agent/bin" "$T/old-place" "$T/pane"
printf '#!/bin/sh\nexit 0\n' > "$H/.pi/agent/bin/fd"
cp "$H/.pi/agent/bin/fd" "$H/.pi/agent/bin/rg"
chmod +x "$H/.pi/agent/bin/fd" "$H/.pi/agent/bin/rg"

PORT=18455
cat > "$H/.pi/agent/models.json" <<EOF
{"providers":{"local":{"baseUrl":"http://127.0.0.1:$PORT/v1","api":"openai-completions","apiKey":"made-up","models":[{"id":"made-up-model"}]}}}
EOF
printf '{"defaultProvider":"local","defaultModel":"made-up-model"}\n' > "$H/.pi/agent/settings.json"

node "$HERE/fake-openai-server.mjs" "$PORT" > "$O/server.log" 2>&1 &
SRV=$!
trap 'kill "$SRV" 2>/dev/null || true' EXIT
sleep 1

# Made-up session ids, one per scenario.
U=0a1b2c3d-0000-4000-8000-00000000000a   # untouched pane
V=0a1b2c3d-0000-4000-8000-00000000000b   # used pane
W=0a1b2c3d-0000-4000-8000-00000000000c   # conversation under another folder
OLD_TEXT='an old made up message about lighthouses'
USED_TEXT='a made up first message about paper boats'
NEW_TEXT='one new made up message about kites'
REPLY='This is a made up reply from a local test server.'

S="$O/summary.txt"
: > "$S"

exit_only() { sleep 10; printf '\004'; sleep 3; }
say_then_exit() { sleep 10; printf '%s' "$MSG"; printf '\r'; sleep 10; printf '\004'; sleep 3; }

# rec <step> <folder> <keys> <pi args...>: one recording; its exit code goes to summary.txt.
rec() {
  step=$1; dir=$2; keys=$3; shift 3
  CMD="stty cols 120 rows 40 2>/dev/null; exec pi --tui-mode regular $*"
  rm -f "$T/timed-out"
  ( cd "$dir" && "$keys" | env -i HOME="$H" \
      PATH="$PB:$NB:/usr/bin:/bin:/usr/local/bin" \
      TERM=xterm-256color LANG=en_US.UTF-8 TZ=UTC \
      script -q -e -c "$CMD" "$O/$step.raw" ) &
  REC=$!
  ( sleep 60; touch "$T/timed-out"; kill "$REC" 2>/dev/null ) >/dev/null 2>&1 &
  WD=$!
  if wait "$REC"; then RC=0; else RC=$?; fi
  kill "$WD" 2>/dev/null || true
  if [ -e "$T/timed-out" ]; then echo "capture FAILED: $step did not exit within 60 s" >&2; exit 1; fi
  echo "$step exit=$RC" >> "$S"
}

FAILS=0
# check <label> <function>: one PASS or FAIL line in summary.txt.
check() { if "$2"; then echo "PASS $1" >> "$S"; else echo "FAIL $1" >> "$S"; FAILS=$((FAILS + 1)); fi; }
code() { sed -n "s/^$1 exit=//p" "$S"; }
has() { grep -a -q -F "$2" "$O/$1.raw"; }

files() {
  for f in "$H/.pi/agent/sessions"/*/*.jsonl; do
    [ -e "$f" ] || continue
    echo "file $(basename "$(dirname "$f")")/$(basename "$f") sha256=$(sha256sum "$f" | cut -c1-64)" >> "$S"
  done
}

# 1. Untouched pane: launched, closed before any message; Pi writes no file.
rec untouched-launch "$T/pane" exit_only --session-id "$U"
rec untouched-restore-old "$T/pane" exit_only --session "$U"
rec untouched-restore-new "$T/pane" exit_only --session-id "$U"

# 2. Used pane: one message and its reply, then restored.
MSG=$USED_TEXT
rec used-launch "$T/pane" say_then_exit --session-id "$V"
rec used-restore-old "$T/pane" exit_only --session "$V"
rec used-restore-new "$T/pane" exit_only --session-id "$V"

# 3. A conversation under another folder, then the pane restored in its own
#    folder, one message typed there, and the way back by the old file's path.
MSG=$OLD_TEXT
rec other-launch "$T/old-place" say_then_exit --session-id "$W"
OLDF=""
for f in "$H/.pi/agent/sessions"/*/*.jsonl; do
  if head -n 1 "$f" | grep -q -F "\"id\":\"$W\"" && head -n 1 "$f" | grep -q -F "old-place"; then OLDF=$f; fi
done
[ -n "$OLDF" ] || { echo "capture FAILED: no file for the old conversation" >&2; exit 1; }
OLDSUM=$(sha256sum "$OLDF" | cut -c1-64)
MSG=$NEW_TEXT
rec other-restore-new "$T/pane" say_then_exit --session-id "$W"
rec other-id-alone "$T/pane" exit_only --session "$W"
rec other-by-path "$T/pane" exit_only --session "$OLDF"
files

untouched_old() { [ "$(code untouched-restore-old)" != 0 ] && has untouched-restore-old "No session found matching"; }
untouched_new() { [ "$(code untouched-restore-new)" = 0 ] && ! has untouched-restore-new "No session found"; }
used_reply() { has used-launch "$REPLY"; }
used_old() { [ "$(code used-restore-old)" = 0 ] && has used-restore-old "$USED_TEXT"; }
used_new() { [ "$(code used-restore-new)" = 0 ] && has used-restore-new "$USED_TEXT"; }
other_new() { [ "$(code other-restore-new)" = 0 ] && ! has other-restore-new "Fork this session" && ! has other-restore-new "$OLD_TEXT"; }
other_id() { has other-id-alone "$NEW_TEXT" && ! has other-id-alone "$OLD_TEXT"; }
other_path() { [ "$(code other-by-path)" = 0 ] && has other-by-path "$OLD_TEXT"; }
other_kept() { [ "$(sha256sum "$OLDF" | cut -c1-64)" = "$OLDSUM" ]; }
check "untouched: old args end the pane (exit non-zero, No session found)" untouched_old
check "untouched: new args start the pane (exit 0)" untouched_new
check "used: the launch got the made-up reply" used_reply
check "used: old args show the first message again" used_old
check "used: new args show the first message again" used_new
check "other folder: new args ask nothing and show no old text" other_new
check "other folder: after one message, the id alone opens the new one" other_id
check "other folder: the old file opens by its path, with its old text" other_path
check "other folder: the old file is unchanged" other_kept
cat "$S"
[ "$FAILS" = 0 ]
