#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

HOST_TRIPLE="$(rustc -vV | awk '/^host:/ { print $2 }')"
SOURCE="src-tauri/native/macos/ScreenCaptureSelection.swift"
SCROLL_SUPPORT="src-tauri/native/macos/ScrollCaptureSupport.swift"
OUTPUT_DIR="src-tauri/binaries"
OUTPUT="${OUTPUT_DIR}/screen-capture-selection"
TAURI_OUTPUT="${OUTPUT_DIR}/screen-capture-selection-${HOST_TRIPLE}"

mkdir -p "${OUTPUT_DIR}"

xcrun swiftc \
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
  -o "${OUTPUT}"

cp "${OUTPUT}" "${TAURI_OUTPUT}"
chmod +x "${OUTPUT}" "${TAURI_OUTPUT}"
