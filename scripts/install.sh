#!/bin/bash
# Installs editmd into ~/Applications and registers it with Launch Services,
# so `open -a editmd FILE` finds it.
set -euo pipefail
cd "$(dirname "$0")/.."

dest="${DEST:-$HOME/Applications}"
[[ -d build/editmd.app ]] || scripts/build.sh

mkdir -p "$dest"
rm -rf "$dest/editmd.app"
cp -R build/editmd.app "$dest/editmd.app"
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$dest/editmd.app"
echo "==> Installed $dest/editmd.app"
