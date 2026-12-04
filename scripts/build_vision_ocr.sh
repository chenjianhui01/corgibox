#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

HOST_TRIPLE="$(rustc -vV | awk '/^host:/ { print $2 }')"
SOURCE="src-tauri/native/macos/VisionOcr.swift"
OUTPUT_DIR="src-tauri/binaries"
OUTPUT="${OUTPUT_DIR}/vision-ocr"
TAURI_OUTPUT="${OUTPUT_DIR}/vision-ocr-${HOST_TRIPLE}"

mkdir -p "${OUTPUT_DIR}"

xcrun swiftc \
  -O \
  -swift-version 5 \
  -framework Vision \
  -framework ImageIO \
  -framework NaturalLanguage \
  -framework CoreGraphics \
  "${SOURCE}" \
  -o "${OUTPUT}"

cp "${OUTPUT}" "${TAURI_OUTPUT}"
chmod +x "${OUTPUT}" "${TAURI_OUTPUT}"
