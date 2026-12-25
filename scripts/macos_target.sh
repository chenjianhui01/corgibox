# 由应用和原生工具的构建脚本共同引用。Tauri 配置是最低版本的唯一来源。
HOST_TRIPLE="$(rustc -vV | awk '/^host:/ { print $2 }')"
TARGET_TRIPLE="${CORGIBOX_TARGET:-${TAURI_ENV_TARGET_TRIPLE:-$HOST_TRIPLE}}"
case "$TARGET_TRIPLE" in
  aarch64-apple-darwin) MAC_ARCH=arm64 ;;
  x86_64-apple-darwin) MAC_ARCH=x86_64 ;;
  *) echo "不支持的 macOS 构建目标：$TARGET_TRIPLE" >&2; exit 1 ;;
esac
MACOSX_DEPLOYMENT_TARGET="$(plutil -extract bundle.macOS.minimumSystemVersion raw src-tauri/tauri.conf.json)"
export MACOSX_DEPLOYMENT_TARGET
SWIFT_TARGET="$MAC_ARCH-apple-macosx$MACOSX_DEPLOYMENT_TARGET"
