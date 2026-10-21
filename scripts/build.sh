#!/bin/bash
# Builds build/editmd.app: the editor page, the Swift app, and the bundle.
set -euo pipefail
cd "$(dirname "$0")/.."

config="${CONFIG:-release}"
app="build/editmd.app"

echo "==> Bundling editor page"
(cd web && bun install --frozen-lockfile --silent && bun run build.ts)

echo "==> Compiling app ($config)"
swift build -c "$config"
bin="$(swift build -c "$config" --show-bin-path)/editmd"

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
