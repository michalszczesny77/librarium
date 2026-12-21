#!/bin/bash
# Build LibrariumMenuBar (xcodegen + xcodebuild), sign ad-hoc, and copy the app
# to macos/Librarium.app and ~/Applications/Librarium.app.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$ROOT/LibrariumMenuBar"
DERIVED_DATA="${DERIVED_DATA:-$TMPDIR/librarium-macos-derived}"
DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
XCODEGEN="${XCODEGEN:-/opt/homebrew/bin/xcodegen}"

if [ -x "$XCODEGEN" ]; then
  (cd "$PROJECT_DIR" && "$XCODEGEN" generate --spec project.yml)
else
  echo "xcodegen not found at $XCODEGEN (brew install xcodegen). Using the existing project."
fi

DEVELOPER_DIR="$DEVELOPER_DIR" xcodebuild \
  -project "$PROJECT_DIR/LibrariumMenuBar.xcodeproj" \
  -scheme LibrariumMenuBar \
  -configuration Release \
  -derivedDataPath "$DERIVED_DATA" \
  build

APP_SRC="$DERIVED_DATA/Build/Products/Release/Librarium.app"
APP_DST="$ROOT/Librarium.app"

rm -rf "$APP_DST"
cp -R "$APP_SRC" "$APP_DST"
codesign --force --deep --sign - "$APP_DST"

mkdir -p "$HOME/Applications"
rm -rf "$HOME/Applications/Librarium.app"
cp -R "$APP_DST" "$HOME/Applications/Librarium.app"
codesign --force --deep --sign - "$HOME/Applications/Librarium.app"

echo "Done:"
echo "  $APP_DST"
echo "  $HOME/Applications/Librarium.app"
