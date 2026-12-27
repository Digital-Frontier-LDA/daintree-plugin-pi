#!/bin/sh
# Captures one Pi terminal fixture of unsent drafts: a raw PTY recording of the
# installed Pi CLI under a throwaway HOME (no credentials, no model calls).
#
#   tools/capture-pi-draft-fixtures.sh <cols> <rows> <outdir>
#
# Writes <outdir>/drafts-regular-<cols>x<rows>.raw. Same method as
# capture-pi-fixtures.sh (throwaway HOME, env -i, fd/rg stubbed, script(1) at
# the requested size), regular mode. Enter is never pressed, so nothing is
# submitted: a long made-up line that wraps over several rows is typed and
# cleared with Ctrl-C, then a two-line made-up draft (Ctrl-J inserts the line
# break) is typed and cleared, and Ctrl-D on the empty editor exits. A watchdog
# stops the recorder after 60 s if Pi has not exited.
# Redaction (throwaway path, username) is done by hand; see fixtures/pi/README.md.
# Not part of the test suite; the pi-capture workflow runs it only when
# started by hand (PI_BIN).
set -eu

C=${1:?cols}
R=${2:?rows}
O=${3:?outdir}
mkdir -p "$O"
O=$(cd "$O" && pwd)

T=$(mktemp -d /tmp/pi-fx.XXXXXX)
mkdir -p "$T/cwd" "$T/.pi/agent/bin"
printf '#!/bin/sh\nexit 0\n' > "$T/.pi/agent/bin/fd"
cp "$T/.pi/agent/bin/fd" "$T/.pi/agent/bin/rg"
chmod +x "$T/.pi/agent/bin/fd" "$T/.pi/agent/bin/rg"

NB=$(dirname "$(command -v node)")
# PI_BIN names the pi to run (default: the one on PATH).
PI=${PI_BIN:-$(command -v pi)}
PB=$(dirname "$PI")
# The recorder runs "pi" from PATH, so the chosen file must be named pi.
[ "$(basename "$PI")" = pi ] || { echo "PI_BIN must name a file called pi: $PI" >&2; exit 1; }

# macOS script(1) takes the file then the command; util-linux takes -c.
CMD="stty cols $C rows $R 2>/dev/null; exec pi --tui-mode regular"
if [ "$(uname)" = Darwin ]; then set -- script -q "$T/out.raw" sh -c "$CMD"; else set -- script -q -e -c "$CMD" "$T/out.raw"; fi

cd "$T/cwd"
{ sleep 12; printf '%s' 'This is a made up draft that nobody will send, written only to see how the editor wraps a long line across several rows of the screen, so it keeps going with plain words about weather, gardens, quiet trains, paper maps and tea for well over three hundred characters before it stops here'; sleep 5; printf '\003'; \
  sleep 4; printf '%s' 'first line of a made up note'; printf '\012'; printf '%s' 'second line of the same note, still not sent'; \
  sleep 5; printf '\003'; sleep 4; printf '\004'; sleep 5; } \
| env -i HOME="$T" \
    PATH="$PB:$NB:/usr/bin:/bin:/usr/local/bin" \
    TERM=xterm-256color LANG=en_US.UTF-8 TZ=UTC \
  "$@" &
REC=$!
# Watchdog: stop the recorder after 60 s and leave a mark, so a timeout fails.
# Its output goes to /dev/null so a leftover sleep holds no caller's pipe open.
( sleep 60; touch "$T/timed-out"; kill "$REC" 2>/dev/null ) >/dev/null 2>&1 &
WD=$!
if wait "$REC"; then RC=0; else RC=$?; fi
kill "$WD" 2>/dev/null || true
if [ -e "$T/timed-out" ]; then echo "capture FAILED: Pi did not exit within 60 s" >&2; exit 1; fi
if [ "$RC" != 0 ]; then echo "capture FAILED: the recorder exited with $RC" >&2; exit 1; fi

cp "$T/out.raw" "$O/drafts-regular-${C}x${R}.raw"
echo "captured: $O/drafts-regular-${C}x${R}.raw (throwaway HOME was $T; redact before committing)"
