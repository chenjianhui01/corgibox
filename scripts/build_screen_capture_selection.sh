#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

source scripts/macos_target.sh
SOURCE="src-tauri/native/macos/ScreenCaptureSelection.swift"
SCROLL_SUPPORT="src-tauri/native/macos/ScrollCaptureSupport.swift"
OUTPUT_DIR="src-tauri/binaries"
OUTPUT="${OUTPUT_DIR}/screen-capture-selection"
TAURI_OUTPUT="${OUTPUT_DIR}/screen-capture-selection-${TARGET_TRIPLE}"

mkdir -p "${OUTPUT_DIR}"

xcrun swiftc \
  -target "$SWIFT_TARGET" \
  -O \
  -parse-as-library \
  -swift-version 5 \
  -framework AppKit \
  -framework ApplicationServices \
  -framework CoreGraphics \
  -framework ImageIO \
  -framework ScreenCaptureKit \
  -framework UniformTypeIdentifiers \
  "${SOURCE}" \
  "${SCROLL_SUPPORT}" \
  -o "${TAURI_OUTPUT}"

chmod +x "${TAURI_OUTPUT}"
if [[ "$TARGET_TRIPLE" == "$HOST_TRIPLE" ]]; then
  cp "${TAURI_OUTPUT}" "${OUTPUT}"
fi
