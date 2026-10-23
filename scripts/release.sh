#!/bin/bash
# Publishes the version in Resources/Info.plist: runs every check, builds a
# universal app, tags it, attaches the zipped app to a GitHub release, and
# points the cask in kirahowe/homebrew-tap at it.
#
#   scripts/release.sh                 publish
#   DRY_RUN=1 scripts/release.sh       build and write the cask, publish nothing
#   NOTES=notes.md scripts/release.sh  release notes from a file
#   DEMOS="a b" scripts/release.sh     record scripts/demo/scenarios/{a,b}.ts
#                                      from the release build and attach them
#
# The app is signed ad hoc, not with a Developer ID, so the cask removes the
# quarantine flag after installing; otherwise Gatekeeper refuses to open it.
set -euo pipefail
cd "$(dirname "$0")/.."

repo="kirahowe/editmd"
tap="kirahowe/homebrew-tap"
version="$(/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" Resources/Info.plist)"
tag="v$version"
out="build/release"
zip="$out/editmd-$version.zip"
publish() { [[ -z "${DRY_RUN:-}" ]]; }

if publish; then
  [[ "$(git branch --show-current)" == main ]] || { echo "Release from main." >&2; exit 1; }
  [[ -z "$(git status --porcelain)" ]] || { echo "Commit or stash your changes first." >&2; exit 1; }
  if git rev-parse -q --verify "refs/tags/$tag" >/dev/null || git ls-remote --exit-code --tags origin "$tag" >/dev/null; then
    echo "$tag already exists. Bump CFBundleShortVersionString in Resources/Info.plist." >&2
    exit 1
  fi
fi

echo "==> Releasing editmd $version"
make check

rm -rf "$out"
OUT="$out" UNIVERSAL=1 scripts/build.sh
lipo "$out/editmd.app/Contents/MacOS/editmd" -verify_arch arm64 x86_64

echo "==> Smoke-testing the release build"
sample="$(mktemp -d)/sample.md"
cp web/test/sample.md "$sample"
"$out/editmd.app/Contents/MacOS/editmd" --roundtrip "$sample" | cmp - "$sample"

demos=()
if [[ -n "${DEMOS:-}" ]]; then
  # Recorded before anything is published, so a broken demo stops the release.
  read -ra names <<< "$DEMOS"
  APP="$out/editmd.app" scripts/demo/record.sh "${names[@]}"
  for name in "${names[@]}"; do demos+=("build/demo/$name.mp4" "build/demo/$name.gif"); done
else
  echo "==> No DEMOS given: releasing without demo videos"
fi

ditto -c -k --keepParent "$out/editmd.app" "$zip"
sha="$(shasum -a 256 "$zip" | cut -d' ' -f1)"
echo "==> $zip ($sha)"

cask="$out/editmd.rb"
cat > "$cask" <<EOF
cask "editmd" do
  version "$version"
  sha256 "$sha"

  url "https://github.com/$repo/releases/download/v#{version}/editmd-#{version}.zip"
  name "editmd"
  desc "WYSIWYG markdown editor that saves plain markdown"
  homepage "https://kirahowe.github.io/editmd/"

  livecheck do
    url :url
    strategy :github_latest
  end

  depends_on macos: :sonoma

  app "editmd.app"

  # Signed ad hoc rather than with a Developer ID, so Gatekeeper would refuse
  # to open the downloaded app.
  postflight_steps do
    run "/usr/bin/xattr",
        args:           ["-dr", "com.apple.quarantine", "{{appdir}}/editmd.app"],
        writable_paths: ["editmd.app"],
        writable_base:  :appdir
  end

  zap trash: [
    "~/Library/Caches/com.kirahowe.editmd",
    "~/Library/Preferences/com.kirahowe.editmd.plist",
    "~/Library/Saved Application State/com.kirahowe.editmd.savedState",
    "~/Library/WebKit/com.kirahowe.editmd",
  ]
end
EOF

if ! publish; then
  echo "==> Dry run: built $zip and $cask${demos[*]:+, recorded ${demos[*]}}, published nothing"
  exit 0
fi

echo "==> Tagging $tag"
git tag -a "$tag" -m "editmd $version"
git push origin main "$tag"

echo "==> Creating the GitHub release"
notes=(--generate-notes)
[[ -n "${NOTES:-}" ]] && notes=(--notes-file "$NOTES")
gh release create "$tag" "$zip" ${demos[@]+"${demos[@]}"} --repo "$repo" --title "editmd $version" --verify-tag "${notes[@]}"

echo "==> Updating the cask in $tap"
checkout="$(mktemp -d)/tap"
gh repo clone "$tap" "$checkout" -- --quiet --depth 1
mkdir -p "$checkout/Casks"
cp "$cask" "$checkout/Casks/editmd.rb"
git -C "$checkout" add Casks/editmd.rb
git -C "$checkout" commit --quiet -m "editmd $version"
git -C "$checkout" push --quiet

echo "==> Released editmd $version: brew install --cask kirahowe/tap/editmd"
