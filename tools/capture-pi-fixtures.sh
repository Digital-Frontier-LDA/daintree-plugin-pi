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
#   - records the PTY master stream with macOS script(1) at the requested
#     size (stty sets the PTY winsize before exec).
#
# Redaction of the recorded file (throwaway path, username) is done by hand /
# see fixtures/pi/README.md. This script is provenance documentation: it is
# not run in CI and is not part of the test suite.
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

cd "$T/cwd"
{ sleep 12; printf 'hi';        sleep 5; printf '\003'; \
  sleep 5; printf '\033';       sleep 5; printf 'hi\r'; \
  sleep 6; printf '\033';       sleep 5; printf '/quit\r'; \
  sleep 5; } \
| env -i HOME="$T" \
    PATH="$NB:/usr/bin:/bin:/usr/local/bin" \
    TERM=xterm-256color LANG=en_US.UTF-8 TZ=UTC \
  script -q "$T/out.raw" sh -c "stty cols $C rows $R 2>/dev/null; exec pi --tui-mode $M"

cp "$T/out.raw" "$O/$M-${C}x${R}.raw"
echo "captured: $O/$M-${C}x${R}.raw (throwaway HOME was $T; redact before committing)"
