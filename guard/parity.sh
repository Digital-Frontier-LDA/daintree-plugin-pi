#!/bin/bash
# Parity check: runs the shared fleet hook (ga-shared/policy/no-interpreter-hook.sh) on guard/cases.tsv.
# Rows with source hook|both must get the same verdict from the hook; rows with source guard must be
# ALLOWED by the hook (they are the guard's additions). bash + jq only, no interpreter.
# Usage: bash guard/parity.sh [path-to-no-interpreter-hook.sh]
H=${1:-$HOME/.daintree/ga-shared/policy/no-interpreter-hook.sh}
C="$(cd "$(dirname "$0")" && pwd)/cases.tsv"
[ -r "$H" ] && [ -r "$C" ] || { echo "parity: missing hook or cases"; exit 2; }
pass=0; fail=0
while IFS=$'\t' read -r want src cmd; do
  case "$want" in allow|refuse) ;; *) continue ;; esac
  cmd=${cmd//\\n/$'\n'}
  printf '%s' "$(jq -n --arg c "$cmd" '{tool_name:"Bash",tool_input:{command:$c}}')" | bash "$H" 2>/dev/null; rc=$?
  case "$rc" in 0) got=allow ;; 2) got=refuse ;; *) got=error ;; esac
  [ "$src" = guard ] && want=allow
  if [ "$got" = "$want" ]; then pass=$((pass+1)); else fail=$((fail+1)); echo "FAIL src=$src want=$want got=$got: $cmd"; fi
done < "$C"
echo "parity: pass=$pass fail=$fail"
[ "$fail" = 0 ] && [ "$pass" -gt 0 ]
