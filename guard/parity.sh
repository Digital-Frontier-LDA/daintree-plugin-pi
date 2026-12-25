#!/bin/bash
# Parity check: runs the reference hook (no-interpreter-hook.sh, not in this repository) on
# guard/cases.tsv. Rows with source hook|both must get the same verdict from the hook; rows with
# source guard must be ALLOWED by the hook (they are the guard's additions). bash + jq only.
# Usage: bash guard/parity.sh <path-to-no-interpreter-hook.sh>   (or set NO_INTERPRETER_HOOK)
# Without the hook there is nothing to compare: it says so and exits 2. npm test does not need it.
H=${1:-${NO_INTERPRETER_HOOK:-}}
C="$(cd "$(dirname "$0")" && pwd)/cases.tsv"
[ -n "$H" ] || { echo "parity: no reference hook given (pass its path or set NO_INTERPRETER_HOOK); skipped"; exit 2; }
[ -r "$H" ] && [ -r "$C" ] || { echo "parity: cannot read the hook ($H) or the cases"; exit 2; }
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
