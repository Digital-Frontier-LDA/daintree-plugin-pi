#!/bin/sh
# Captures how Pi answers Daintree's pane restore, with the old resume args
# (--session <id>) and the new ones (--session-id <id>), for an untouched
# pane, a used pane, and a conversation stored under another folder.
#
#   PI_BIN=<path to pi> tools/capture-pi-session-fixtures.sh <outdir>
#
# Linux runner only (util-linux script(1), jq); the pi-capture workflow runs it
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
# Messages are sent only once the server has bound 127.0.0.1:$PORT.
i=0
until grep -q '^listening$' "$O/server.log"; do
  i=$((i + 1))
  [ "$i" -le 50 ] || { echo "capture FAILED: the made-up model server did not start" >&2; exit 1; }
  sleep 0.1
done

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

# rec <step> <folder> <keys> <pi args...>: one recording; its exit code goes
# to summary.txt. timeout(1) stops the recorder after 45 s (then kills it 5 s
# later); closing its terminal ends Pi with it. A timeout fails the capture.
rec() {
  step=$1; dir=$2; keys=$3; shift 3
  CMD="stty cols 120 rows 40 2>/dev/null; exec pi --tui-mode regular $*"
  if ( cd "$dir" && "$keys" | env -i HOME="$H" \
      PATH="$PB:$NB:/usr/bin:/bin:/usr/local/bin" \
      TERM=xterm-256color LANG=en_US.UTF-8 TZ=UTC \
      timeout -k 5 45 script -q -e -c "$CMD" "$O/$step.raw" ); then RC=0; else RC=$?; fi
  if [ "$RC" = 124 ] || [ "$RC" = 137 ]; then
    echo "$step exit=$RC" >> "$S"
    echo "FAIL $step did not exit within 45 s" >> "$S"
    echo "capture FAILED: $step did not exit within 45 s" >&2
    exit 1
  fi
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

# count_files: how many session files exist (any id, any folder, empty or not).
count_files() { find "$H/.pi/agent/sessions" -type f -name '*.jsonl' 2>/dev/null | wc -l | tr -d ' '; }

# only_user_message <file> <text>: the file's header names the pane folder and
# the id, and it holds exactly one user message, equal to <text>.
pane_file_holds() {
  head -n 1 "$1" | jq -e --arg id "$W" --arg cwd "$T/pane" '.type == "session" and .id == $id and .cwd == $cwd' >/dev/null &&
  jq -e -s --arg t "$2" '[.[] | select(.type == "message" and .message.role == "user")
    | .message.content | if type == "string" then . else (map(select(.type == "text") | .text) | join("")) end]
    | length == 1 and .[0] == $t' "$1" >/dev/null
}

# session_file <id> <folder name>: the session file with that id whose header names that folder.
session_file() {
  for f in "$H/.pi/agent/sessions"/*/*.jsonl; do
    [ -e "$f" ] || continue
    if head -n 1 "$f" | grep -q -F "\"id\":\"$1\"" && head -n 1 "$f" | grep -q -F "/$2\""; then echo "$f"; return 0; fi
  done
  return 1
}

# 1. Untouched pane: launched, closed before any message; Pi writes no file.
rec untouched-launch "$T/pane" exit_only --session-id "$U"
N_AFTER_LAUNCH=$(count_files)
rec untouched-restore-old "$T/pane" exit_only --session "$U"
rec untouched-restore-new "$T/pane" exit_only --session-id "$U"
N_AFTER_RESTORE=$(count_files)

# 2. Used pane: one message and its reply, then restored.
MSG=$USED_TEXT
rec used-launch "$T/pane" say_then_exit --session-id "$V"
rec used-restore-old "$T/pane" exit_only --session "$V"
rec used-restore-new "$T/pane" exit_only --session-id "$V"

# 3. A conversation under another folder, then the pane restored in its own
#    folder, one message typed there, and the way back by the old file's path.
MSG=$OLD_TEXT
rec other-launch "$T/old-place" say_then_exit --session-id "$W"
OLDF=$(session_file "$W" old-place) || true
if [ -z "$OLDF" ]; then
  echo "FAIL no session file for the conversation under the other folder" >> "$S"
  echo "capture FAILED: no file for the old conversation" >&2
  exit 1
fi
OLDSUM=$(sha256sum "$OLDF" | cut -c1-64)
MSG=$NEW_TEXT
rec other-restore-new "$T/pane" say_then_exit --session-id "$W"
rec other-id-alone "$T/pane" exit_only --session "$W"
rec other-by-path "$T/pane" exit_only --session "$OLDF"
files

ok() { [ "$(code "$1")" = 0 ] && has "$1" "Press ctrl+o to show full startup help"; }
untouched_launch() { ok untouched-launch; }
untouched_old() { [ "$(code untouched-restore-old)" = 1 ] && has untouched-restore-old "No session found matching '$U'"; }
untouched_new() { ok untouched-restore-new && ! has untouched-restore-new "No session found"; }
untouched_nofile() { [ "$N_AFTER_LAUNCH" = 0 ] && [ "$N_AFTER_RESTORE" = 0 ]; }
used_reply() { ok used-launch && has used-launch "$REPLY"; }
used_old() { ok used-restore-old && has used-restore-old "$USED_TEXT"; }
used_new() { ok used-restore-new && has used-restore-new "$USED_TEXT"; }
other_launch() { ok other-launch && has other-launch "$REPLY"; }
other_new() { ok other-restore-new && has other-restore-new "$REPLY" && ! has other-restore-new "Fork this session" && ! has other-restore-new "$OLD_TEXT"; }
other_newfile() { f=$(session_file "$W" pane) && pane_file_holds "$f" "$NEW_TEXT"; }
other_id() { ok other-id-alone && has other-id-alone "$NEW_TEXT" && ! has other-id-alone "$OLD_TEXT"; }
other_path() { ok other-by-path && has other-by-path "$OLD_TEXT"; }
other_kept() { [ "$(sha256sum "$OLDF" | cut -c1-64)" = "$OLDSUM" ]; }
check "untouched: the launch starts" untouched_launch
check "untouched: old args end the pane (exit 1, No session found matching the id)" untouched_old
check "untouched: new args start the pane" untouched_new
check "untouched: no session file at all after the launch and after the restore" untouched_nofile
check "used: the launch got the made-up reply" used_reply
check "used: old args show the first message again" used_old
check "used: new args show the first message again" used_new
check "other folder: the first conversation got the made-up reply" other_launch
check "other folder: new args ask nothing, show no old text, and the typed message got a reply" other_new
check "other folder: the pane's new file has the id, the pane folder and exactly one user message, the new one" other_newfile
check "other folder: after one message, the id alone opens the new one" other_id
check "other folder: the old file opens by its path, with its old text" other_path
check "other folder: the old file is unchanged" other_kept
# Three messages were sent; the server log must be exactly "listening" and
# three "chat" lines: each reached the made-up server, and nothing else asked it.
local_only() { [ "$(cat "$O/server.log")" = "$(printf 'listening\nchat\nchat\nchat')" ]; }
check "model: exactly the three messages reached 127.0.0.1, and nothing else was asked" local_only
cat "$S"
[ "$FAILS" = 0 ]
