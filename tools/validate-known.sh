#!/bin/bash
# Runs the locked "daintree-plugin validate" and passes only when it is clean, or
# when its whole output is exactly the one known message of the published CLI
# 0.1.0 with exit code 1. That version predates agent keys this manifest uses
# (upstream: daintreehq/daintree#18448). Anything else fails: another line, a
# second message, other wording, another exit code, a missing or different CLI.
# Remove this wrapper once a newer daintree-plugin is on npm.
set -u
BIN=./node_modules/.bin/daintree-plugin
PKG=./node_modules/daintree-plugin/package.json
WANT_VERSION=0.1.0
KNOWN='✗  contributes.agents.0: Unrecognized keys: "packages", "nativePaths", "executableNames", "resume", "initialPromptForm", "inputLine"'
[ -x "$BIN" ] && [ -r "$PKG" ] || { echo "validate-known: FAIL (no locked daintree-plugin; run npm ci first)"; exit 1; }
ver=$(sed -n 's/^[[:space:]]*"version":[[:space:]]*"\([^"]*\)".*/\1/p' "$PKG" | head -1)
out=$("$BIN" validate 2>&1); rc=$?
if [ "$rc" = 0 ]; then printf '%s\n' "$out"; echo "validate-known: clean (daintree-plugin $ver)"; exit 0; fi
if [ "$ver" != "$WANT_VERSION" ]; then printf '%s\n' "$out"; echo "validate-known: FAIL (exit $rc with daintree-plugin $ver; the known message is only accepted from $WANT_VERSION)"; exit 1; fi
if [ "$rc" = 1 ] && [ "$out" = "$KNOWN" ]; then echo "validate-known: only the known message of daintree-plugin $WANT_VERSION (daintreehq/daintree#18448); pass"; exit 0; fi
printf '%s\n' "$out"; echo "validate-known: FAIL (exit $rc; output is not exactly the known message)"; exit 1
