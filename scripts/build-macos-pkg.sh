#!/bin/bash

set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd)"
FRONTEND_DIR="$REPO_ROOT/frontend"
APP_SIGNING_IDENTITY="${APP_SIGNING_IDENTITY:-Developer ID Application: Matthew Johnson (DCGN5QTCKT)}"
INSTALLER_SIGNING_IDENTITY="${INSTALLER_SIGNING_IDENTITY:-Developer ID Installer: Matthew Johnson (DCGN5QTCKT)}"

case "$(uname -m)" in
  arm64) TARGET="${MACOS_TARGET:-aarch64-apple-darwin}" ;;
  x86_64) TARGET="${MACOS_TARGET:-x86_64-apple-darwin}" ;;
  *) echo "Unsupported Mac architecture: $(uname -m)" >&2; exit 1 ;;
esac

if [[ "${SKIP_BUILD:-0}" != "1" ]]; then
  npm ci --prefix "$FRONTEND_DIR"
  (
    cd "$FRONTEND_DIR"
    cargo tauri build --target "$TARGET" --bundles app
  )
fi

BUNDLE_DIR="$FRONTEND_DIR/src-tauri/target/$TARGET/release/bundle"
APP_PATH="$BUNDLE_DIR/macos/Scriptures.app"
if [[ ! -d "$APP_PATH" ]]; then
  echo "Built app not found: $APP_PATH" >&2
  exit 1
fi

VERSION="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$APP_PATH/Contents/Info.plist")"
OUTPUT_DIR="${OUTPUT_DIR:-$BUNDLE_DIR/pkg}"
WORK_DIR="$BUNDLE_DIR/pkg-work"
PAYLOAD_ROOT="$WORK_DIR/root"
PACKAGE_SCRIPTS="$WORK_DIR/scripts"
OUTPUT_PKG="$OUTPUT_DIR/Scriptures_${VERSION}_$(uname -m).pkg"

codesign --force --deep --options runtime --timestamp \
  --sign "$APP_SIGNING_IDENTITY" "$APP_PATH"
codesign --verify --deep --strict --verbose=2 "$APP_PATH"

rm -rf "$WORK_DIR"
mkdir -p "$PAYLOAD_ROOT" "$PACKAGE_SCRIPTS" "$OUTPUT_DIR"
ditto "$APP_PATH" "$PAYLOAD_ROOT/Scriptures.app"
cp "$SCRIPT_DIR/macos/preinstall" "$PACKAGE_SCRIPTS/preinstall"
chmod 755 "$PACKAGE_SCRIPTS/preinstall"

rm -f "$OUTPUT_PKG"
pkgbuild --root "$PAYLOAD_ROOT" \
  --scripts "$PACKAGE_SCRIPTS" \
  --identifier com.scriptures.app.pkg \
  --version "$VERSION" \
  --install-location /Applications \
  --sign "$INSTALLER_SIGNING_IDENTITY" \
  "$OUTPUT_PKG"

pkgutil --check-signature "$OUTPUT_PKG"
echo "Package: $OUTPUT_PKG"
