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

# Build only the small encoder for the same architecture as the capture helper.
if [[ -z "${CARGO_ENCODED_RUSTFLAGS:-}" ]]; then
  CARGO_ENCODED_RUSTFLAGS="$(python3 -B scripts/build_paths.py)"
  export CARGO_ENCODED_RUSTFLAGS
fi
cargo build --locked --release --manifest-path src-tauri/gif-encoder/Cargo.toml \
  --target-dir src-tauri/target --target "$TARGET_TRIPLE"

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
  -import-objc-header src-tauri/native/macos/GifEncoder.h \
  -Xlinker -dead_strip \
  "src-tauri/target/$TARGET_TRIPLE/release/libcorgibox_gif.a" \
  src-tauri/native/macos/CaptureOutline.swift src-tauri/native/macos/GifCaptureController.swift \
  src-tauri/native/macos/GifCapture.swift \
  "${SCROLL_SUPPORT}" \
  -o "${TAURI_OUTPUT}"

# ld adds local Rust archive paths to the Mach-O debug map even when rustc
# remaps source paths. Strip local/debug symbols before signing the sidecar.
xcrun strip -S -x "${TAURI_OUTPUT}"
codesign --force --sign - "${TAURI_OUTPUT}"
python3 -B - "${TAURI_OUTPUT}" <<'PYTHON'
import sys
from pathlib import Path
sys.path.insert(0, "scripts")
from build_paths import check_binary
check_binary(Path(sys.argv[1]))
PYTHON

chmod +x "${TAURI_OUTPUT}"
if [[ "$TARGET_TRIPLE" == "$HOST_TRIPLE" ]]; then
  cp "${TAURI_OUTPUT}" "${OUTPUT}"
fi
