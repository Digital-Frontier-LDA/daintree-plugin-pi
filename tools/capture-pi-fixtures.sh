#!/bin/sh
# Captures one Pi terminal fixture: a raw PTY recording of the installed Pi
# CLI under a throwaway HOME (no credentials, no model calls).
#
#   tools/capture-pi-fixtures.sh <cols> <rows> <regular|fullscreen> <outdir>
#
# Writes <outdir>/<mode>-<cols>x<rows>.raw. The capture:
#   - uses a throwaway HOME (mktemp -d) so nothing is read from or written to
#     the real ~/.pi;
#   - scrubs the environment (env -i) so no provider/git credentials leak in;
#   - pre-stubs fd/rg in the throwaway HOME so Pi's first-run auto-provisioning
#     does not download anything;
#   - drives a fixed input timeline (startup -> idle -> clear -> Esc -> submit
#     (fails with no credentials) -> Esc -> /quit) in under 60 s;
#   - records the PTY master stream with script(1) (macOS or util-linux) at
#     the requested size (stty sets the PTY winsize before exec).
#
# Redaction of the recorded file (throwaway path, username) is done by hand /
# see fixtures/pi/README.md. Not part of the test suite; the pi-capture
# workflow runs it only when started by hand (PI_BIN, PI_NO_ENTER=1).
set -eu

C=${1:?cols}
R=${2:?rows}
M=${3:?regular|fullscreen}
O=${4:?outdir}
mkdir -p "$O"
O=$(cd "$O" && pwd)  # absolute: the capture cds into a temp dir before copying

T=$(mktemp -d /tmp/pi-fx.XXXXXX)
mkdir -p "$T/cwd" "$T/.pi/agent/bin"
# Stub the tools Pi would otherwise download on first run (we never run them).
printf '#!/bin/sh\nexit 0\n' > "$T/.pi/agent/bin/fd"
cp "$T/.pi/agent/bin/fd" "$T/.pi/agent/bin/rg"
chmod +x "$T/.pi/agent/bin/fd" "$T/.pi/agent/bin/rg"

# Pi's launcher needs node on PATH; resolve it at runtime, don't hardcode homes.
NB=$(dirname "$(command -v node)")
# PI_BIN names the pi to run (default: the one on PATH).
PI=${PI_BIN:-$(command -v pi)}
PB=$(dirname "$PI")
# The recorder runs "pi" from PATH, so the chosen file must be named pi.
[ "$(basename "$PI")" = pi ] || { echo "PI_BIN must name a file called pi: $PI" >&2; exit 1; }

# PI_NO_ENTER=1: Enter is never pressed. The draft "hi" is cleared with Ctrl-C
# instead of submitted, and Ctrl-D on the empty editor exits instead of /quit.
if [ "${PI_NO_ENTER:-0}" = 1 ]; then
  SUBMIT="hi$(printf '\003')"; QUIT=$(printf '\004')
else
  SUBMIT="hi$(printf '\r')"; QUIT="/quit$(printf '\r')"
fi

# macOS script(1) takes the file then the command; util-linux takes -c.
CMD="stty cols $C rows $R 2>/dev/null; exec pi --tui-mode $M"
if [ "$(uname)" = Darwin ]; then set -- script -q "$T/out.raw" sh -c "$CMD"; else set -- script -q -e -c "$CMD" "$T/out.raw"; fi

cd "$T/cwd"
{ sleep 12; printf 'hi';        sleep 5; printf '\003'; \
  sleep 5; printf '\033';       sleep 5; printf '%s' "$SUBMIT"; \
  sleep 6; printf '\033';       sleep 5; printf '%s' "$QUIT"; \
  sleep 5; } \
| env -i HOME="$T" \
    PATH="$PB:$NB:/usr/bin:/bin:/usr/local/bin" \
    TERM=xterm-256color LANG=en_US.UTF-8 TZ=UTC \
  "$@" &
REC=$!
# Watchdog: stop the recorder after 90 s and leave a mark, so a timeout fails.
# Its output goes to /dev/null so a leftover sleep holds no caller's pipe open.
( sleep 90; touch "$T/timed-out"; kill "$REC" 2>/dev/null ) >/dev/null 2>&1 &
WD=$!
if wait "$REC"; then RC=0; else RC=$?; fi
kill "$WD" 2>/dev/null || true
if [ -e "$T/timed-out" ]; then echo "capture FAILED: Pi did not exit within 90 s" >&2; exit 1; fi
if [ "$RC" != 0 ]; then echo "capture FAILED: the recorder exited with $RC" >&2; exit 1; fi

cp "$T/out.raw" "$O/$M-${C}x${R}.raw"
echo "captured: $O/$M-${C}x${R}.raw (throwaway HOME was $T; redact before committing)"
