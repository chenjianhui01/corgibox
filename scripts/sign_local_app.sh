#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

IDENTITY="CorgiBox Local Signing"
KEYCHAIN="$HOME/Library/Keychains/corgibox-signing.keychain-db"
PASSWORD_FILE="$HOME/Library/Application Support/com.chenjianhui01.corgibox/signing-keychain-password"
APP="${1:-src-tauri/target/release/bundle/macos/CorgiBox.app}"
if [[ "$APP" != /* ]]; then
  APP="$PWD/$APP"
fi

if [[ ! -f "$KEYCHAIN" || ! -f "$PASSWORD_FILE" ]]; then
  echo "Run scripts/setup_local_signing.sh first." >&2
  exit 1
fi

if [[ ! -d "$APP" ]]; then
  echo "Build the app first, then pass its .app path to this script." >&2
  exit 1
fi

KEYCHAIN_PASSWORD="$(cat "$PASSWORD_FILE")"
ORIGINAL_KEYCHAINS="$(security list-keychains -d user | tr -d '"' | xargs)"

restore_keychains() {
  # shellcheck disable=SC2086
  security list-keychains -d user -s $ORIGINAL_KEYCHAINS >/dev/null
}
trap restore_keychains EXIT

security unlock-keychain -p "$KEYCHAIN_PASSWORD" "$KEYCHAIN"
# shellcheck disable=SC2086
security list-keychains -d user -s "$KEYCHAIN" $ORIGINAL_KEYCHAINS

codesign \
  --force \
  --deep \
  --options runtime \
  --timestamp=none \
  --identifier "com.chenjianhui01.corgibox" \
  --sign "$IDENTITY" \
  "$APP"

codesign --verify --deep --strict --verbose=2 "$APP"
echo "Signed with stable local identity: $IDENTITY"
