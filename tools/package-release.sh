#!/bin/sh
# Builds the plugin package and its checksum file from the committed tree.
#
#   tools/package-release.sh [<tag>]
#
# Writes dist/digitalfrontier.pi-<version>.dntr (a zip of the files a Daintree
# plugin needs, taken from HEAD with git archive, so nothing uncommitted can
# slip in; plugin.json is the first entry, which Daintree requires) and
# dist/SHA256SUMS. Needs git, tar, python3 and sha256sum. <version> is plugin.json's "version". When a
# tag is given it must be exactly v<version>, or the script stops.
#
# Why not "daintree-plugin package": the only published CLI (0.1.0) refuses
# agent keys this manifest uses (daintreehq/daintree#18448), so it builds
# nothing. Switch back once a newer CLI is on npm.
set -eu

cd "$(git rev-parse --show-toplevel)"
version=$(sed -n 's/^[[:space:]]*"version":[[:space:]]*"\([^"]*\)".*/\1/p' plugin.json | head -1)
[ -n "$version" ] || { echo "package-release: no version in plugin.json"; exit 1; }
if [ "$#" -ge 1 ] && [ "$1" != "v$version" ]; then
  echo "package-release: tag $1 does not match plugin.json version $version (expected v$version)"; exit 1
fi
if ! git diff --quiet HEAD -- plugin.json icons skills README.md LICENSE; then
  echo "package-release: packaged files differ from HEAD; commit them first"; exit 1
fi

out=dist
name="digitalfrontier.pi-$version.dntr"
rm -rf "$out"
mkdir -p "$out"
files="plugin.json icons/pi.svg skills/operating-pi.md README.md LICENSE"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
# shellcheck disable=SC2086 # word splitting of $files is intended
git archive --format=tar HEAD $files | tar -x -C "$tmp"
# Zip in the listed order (plugin.json first), with fixed timestamps so the
# same commit always gives the same bytes.
# shellcheck disable=SC2086
python3 -I -c '
import sys, zipfile
src, dst, names = sys.argv[1], sys.argv[2], sys.argv[3:]
with zipfile.ZipFile(dst, "w", zipfile.ZIP_DEFLATED) as z:
    for n in names:
        info = zipfile.ZipInfo(n, date_time=(1980, 1, 1, 0, 0, 0))
        info.compress_type = zipfile.ZIP_DEFLATED
        info.external_attr = 0o644 << 16
        with open(src + "/" + n, "rb") as f:
            z.writestr(info, f.read())
' "$tmp" "$out/$name" $files
(cd "$out" && sha256sum "$name" > SHA256SUMS)
echo "package-release: $out/$name"
cat "$out/SHA256SUMS"
