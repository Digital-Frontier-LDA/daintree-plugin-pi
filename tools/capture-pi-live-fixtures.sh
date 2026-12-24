#!/bin/sh
# Captures one Pi "live turn" terminal fixture: a raw PTY recording of the
# installed Pi CLI making ONE short model call against its own configured
# provider, then quitting.
#
#   tools/capture-pi-live-fixtures.sh <cols> <rows> <regular|fullscreen> <outdir> <label> <prompt> <esc-at> <provider/model>
#
# The <provider/model> argument is the exact --model pin for the run (the
# pinned model id is recorded in the committed fixture metadata, provider
# slug redacted there — the slug is an internal name and must not appear in
# committed files).
#
# Differences from capture-pi-fixtures.sh (round 1, zero model calls):
#   - runs under the REAL HOME so Pi's own configured provider resolves
#     itself (no credential is ever read, printed, or copied by us);
#   - `--session-dir <mktemp -d>` keeps all session data out of the real
#     agent directory;
#   - the model is pinned on the command line (pinned in the committed
#     fixture metadata; the provider slug is redacted in the raw stream and
#     in the metadata, see fixtures/pi/README.md);
#   - the prompt is sent at t=8s, an optional Esc at t=<esc-at>s (mid-turn
#     cancellation when a tool call keeps the turn in flight), /quit at
#     t=45s, EOF at t=50s — every run under the 60 s cap.
#
# Writes <outdir>/<label>.raw. Redaction (throwaway paths, provider slug,
# /Users/<username>) is done afterwards and verified — see
# fixtures/pi/README.md. This script is provenance documentation: it is not
# run in CI and is not part of the test suite.
set -eu

C=${1:?cols}
R=${2:?rows}
M=${3:?regular|fullscreen}
O=${4:?outdir}
mkdir -p "$O"
O=$(cd "$O" && pwd)  # absolute: the capture cds into a temp dir before copying
L=${5:?label}
P=${6:?prompt}
E=${7:-0}
MDL=${8:?provider/model}

T=$(mktemp -d /tmp/pi-fx2.XXXXXX)
S=$(mktemp -d /tmp/pi-sess.XXXXXX)
mkdir -p "$T/cwd"

cd "$T/cwd"
{
  sleep 8
  printf '%s\r' "$P"
  if [ "$E" -gt 8 ]; then
    sleep $((E - 8))
    printf '\033'
    sleep $((45 - E))
  else
    sleep 37
  fi
  printf '/quit\r'
  sleep 5
} \
| script -q "$T/out.raw" sh -c "stty cols $C rows $R 2>/dev/null; exec pi --model $MDL --tui-mode $M --session-dir $S"

cp "$T/out.raw" "$O/$L.raw"
echo "captured: $O/$L.raw (throwaway cwd $T, session dir $S; redact before committing)"
