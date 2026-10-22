#!/bin/bash
# Builds build/editmd.app: the editor page, the Swift app, and the bundle.
# OUT puts the app somewhere else, and UNIVERSAL=1 builds it for both Apple
# silicon and Intel, as releases ship it.
set -euo pipefail
cd "$(dirname "$0")/.."

config="${CONFIG:-release}"
app="${OUT:-build}/editmd.app"
arch=()
[[ -n "${UNIVERSAL:-}" ]] && arch=(--arch arm64 --arch x86_64)

echo "==> Bundling editor page"
(cd web && bun install --frozen-lockfile --silent && bun run build.ts)

echo "==> Compiling app ($config)"
# macOS bash 3.2 treats an empty array as unset, hence the ${arch[@]+...}.
swift build -c "$config" ${arch[@]+"${arch[@]}"}
bin="$(swift build -c "$config" ${arch[@]+"${arch[@]}"} --show-bin-path)/editmd"

echo "==> Assembling $app"
rm -rf "$app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp "$bin" "$app/Contents/MacOS/editmd"
cp Resources/Info.plist "$app/Contents/Info.plist"
cp -R build/web "$app/Contents/Resources/web"

icns="build/AppIcon.icns"
if [[ ! -f "$icns" || scripts/make-icon.swift -nt "$icns" ]]; then
  rm -rf build/AppIcon.iconset
  swift scripts/make-icon.swift build/AppIcon.iconset
  iconutil -c icns build/AppIcon.iconset -o "$icns"
fi
cp "$icns" "$app/Contents/Resources/AppIcon.icns"

codesign --force --sign - "$app" >/dev/null 2>&1
echo "==> Built $app"
