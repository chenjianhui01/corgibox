#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

source scripts/macos_target.sh
SOURCE="src-tauri/native/macos/VisionOcr.swift"
OUTPUT_DIR="src-tauri/binaries"
OUTPUT="${OUTPUT_DIR}/vision-ocr"
TAURI_OUTPUT="${OUTPUT_DIR}/vision-ocr-${TARGET_TRIPLE}"

mkdir -p "${OUTPUT_DIR}"

xcrun swiftc \
  -target "$SWIFT_TARGET" \
  -O \
  -swift-version 5 \
  -framework Vision \
  -framework ImageIO \
  -framework NaturalLanguage \
  -framework CoreGraphics \
  "${SOURCE}" \
  -o "${TAURI_OUTPUT}"

chmod +x "${TAURI_OUTPUT}"
if [[ "$TARGET_TRIPLE" == "$HOST_TRIPLE" ]]; then
  cp "${TAURI_OUTPUT}" "${OUTPUT}"
fi
