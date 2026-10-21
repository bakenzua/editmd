#!/bin/bash
# Runs every check: the editor's type check and unit tests, the Swift core's
# tests, then the built app against the real WebKit page (round trip,
# normalization, and the document self-test).
set -euo pipefail
cd "$(dirname "$0")/.."

echo "==> Editor type check and unit tests"
(cd web && bun run --silent typecheck && bun test)

echo "==> Core unit tests"
swift test --quiet

[[ -x build/editmd.app/Contents/MacOS/editmd ]] || scripts/build.sh
bin=build/editmd.app/Contents/MacOS/editmd
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
cp web/test/sample.md "$tmp/sample.md"

echo "==> Untouched documents round-trip byte for byte"
"$bin" --roundtrip "$tmp/sample.md" > "$tmp/roundtrip.md"
cmp "$tmp/sample.md" "$tmp/roundtrip.md"

echo "==> Serialization is stable"
"$bin" --normalize "$tmp/sample.md" > "$tmp/once.md"
"$bin" --normalize "$tmp/once.md" > "$tmp/twice.md"
cmp "$tmp/once.md" "$tmp/twice.md"

echo "==> Document self-test"
"$bin" --selftest "$tmp/sample.md"

echo "==> All checks passed"
