#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

case "${1:-native}" in
  native) unset CORGIBOX_TARGET ;;
  arm64) export CORGIBOX_TARGET=aarch64-apple-darwin ;;
  x86_64) export CORGIBOX_TARGET=x86_64-apple-darwin ;;
  *) echo "用法：$0 [native|arm64|x86_64]" >&2; exit 1 ;;
esac
source scripts/macos_target.sh
export CORGIBOX_TARGET="$TARGET_TRIPLE"
# 使用 Cargo 自带的参数分隔符，避免含空格的路径被拆开。
CARGO_ENCODED_RUSTFLAGS="$(python3 -B scripts/build_paths.py)"
export CARGO_ENCODED_RUSTFLAGS
target_dir="src-tauri/target"
if [[ "$TARGET_TRIPLE" == "$HOST_TRIPLE" ]]; then
  pnpm tauri build --bundles app
else
  rustup target list --installed | grep -qx "$TARGET_TRIPLE" || {
    echo "请先运行 rustup target add $TARGET_TRIPLE" >&2
    exit 1
  }
  pnpm tauri build --bundles app --target "$TARGET_TRIPLE"
  target_dir="$target_dir/$TARGET_TRIPLE"
fi
app="$target_dir/release/bundle/macos/CorgiBox.app"
./scripts/sign_local_app.sh "$app"
python3 -B scripts/package_macos.py "$MAC_ARCH" --verify-app "$app"
