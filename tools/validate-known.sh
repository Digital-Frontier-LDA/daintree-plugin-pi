#!/bin/bash
# Runs "daintree-plugin validate" and passes only when its output is clean, or is
# exactly the one known message of the published CLI 0.1.0, which predates agent
# keys this manifest uses (upstream: daintreehq/daintree#18448). Any other
# message, or any change to that one, fails. Remove this wrapper once a newer
# daintree-plugin is on npm.
set -u
KNOWN='✗  contributes.agents.0: Unrecognized keys: "packages", "nativePaths", "executableNames", "resume", "initialPromptForm"'
out=$(npx --no-install daintree-plugin validate 2>&1); rc=$?
if [ "$rc" = 0 ]; then printf '%s\n' "$out"; echo "validate-known: clean"; exit 0; fi
msgs=$(printf '%s\n' "$out" | grep -E '^(✗|✖|Error|error)' || true)
if [ -z "$msgs" ]; then printf '%s\n' "$out"; echo "validate-known: FAIL (exit $rc with no validator message)"; exit 1; fi
if [ "$msgs" = "$KNOWN" ]; then echo "validate-known: only the known message of daintree-plugin 0.1.0 (daintreehq/daintree#18448); pass"; exit 0; fi
printf '%s\n' "$out"; echo "validate-known: FAIL (a validator message beyond the known one)"; exit 1
