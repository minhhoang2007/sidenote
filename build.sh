#!/bin/bash
# Builds dist/Sidenote.app. Set ARCHS="arm64 x86_64" for a universal app.
set -euo pipefail
cd "$(dirname "$0")"
archs=${ARCHS:-$(uname -m)}
export MACOSX_DEPLOYMENT_TARGET=14.0

npm ci --no-audit --no-fund
npm run build

app=dist/Sidenote.app/Contents
rm -rf dist
mkdir -p "$app/MacOS" "$app/Resources" dist/tmp
apps=() servers=()
for arch in $archs; do
  rust=${arch/arm64/aarch64}-apple-darwin
  cargo build --release --locked --manifest-path server/Cargo.toml --target "$rust"
  swiftc -O -swift-version 5 -target "$arch-apple-macos14.0" mac/*.swift -o "dist/tmp/app-$arch"
  apps+=("dist/tmp/app-$arch")
  servers+=("server/target/$rust/release/sidenote-server")
done
lipo -create "${apps[@]}" -output "$app/MacOS/Sidenote"
lipo -create "${servers[@]}" -output "$app/MacOS/sidenote-server"
cp mac/Info.plist "$app/Info.plist"

icons=dist/tmp/icon.iconset
mkdir "$icons"
for s in 16 32 128 256 512; do
  sips -z $s $s mac/icon.png --out "$icons/icon_${s}x${s}.png" >/dev/null
  sips -z $((s * 2)) $((s * 2)) mac/icon.png --out "$icons/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$icons" -o "$app/Resources/icon.icns"
rm -r dist/tmp

codesign --force --sign - "$app/MacOS/sidenote-server"
codesign --force --sign - dist/Sidenote.app
ditto -c -k --keepParent dist/Sidenote.app dist/Sidenote.zip
echo "Built dist/Sidenote.app"
