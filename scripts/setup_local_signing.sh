#!/usr/bin/env bash
set -euo pipefail

IDENTITY="CorgiBox Local Signing"
KEYCHAIN="$HOME/Library/Keychains/corgibox-signing.keychain-db"
PASSWORD_DIR="$HOME/Library/Application Support/com.chenjianhui01.corgibox"
PASSWORD_FILE="$PASSWORD_DIR/signing-keychain-password"

if security find-identity -v -p codesigning "$KEYCHAIN" 2>/dev/null | grep -q "$IDENTITY"; then
  echo "Local signing identity already exists."
  exit 0
fi

mkdir -p "$PASSWORD_DIR"
WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT

KEYCHAIN_PASSWORD="$(openssl rand -hex 24)"
P12_PASSWORD="$(openssl rand -hex 24)"
printf '%s' "$KEYCHAIN_PASSWORD" >"$PASSWORD_FILE"
chmod 600 "$PASSWORD_FILE"

cat >"$WORK_DIR/openssl.cnf" <<'EOF'
[req]
distinguished_name = dn
x509_extensions = v3_req
prompt = no

[dn]
CN = CorgiBox Local Signing
O = CorgiBox

[v3_req]
basicConstraints = critical, CA:false
keyUsage = critical, digitalSignature
extendedKeyUsage = critical, codeSigning
subjectKeyIdentifier = hash
EOF

openssl req \
  -new \
  -newkey rsa:2048 \
  -nodes \
  -x509 \
  -days 3650 \
  -sha256 \
  -keyout "$WORK_DIR/key.pem" \
  -out "$WORK_DIR/cert.pem" \
  -config "$WORK_DIR/openssl.cnf"

openssl pkcs12 \
  -export \
  -legacy \
  -inkey "$WORK_DIR/key.pem" \
  -in "$WORK_DIR/cert.pem" \
  -name "$IDENTITY" \
  -out "$WORK_DIR/identity.p12" \
  -passout "pass:$P12_PASSWORD"

if [[ -f "$KEYCHAIN" ]]; then
  security delete-keychain "$KEYCHAIN" || true
fi
security create-keychain -p "$KEYCHAIN_PASSWORD" "$KEYCHAIN"
security set-keychain-settings -lut 21600 "$KEYCHAIN"
security unlock-keychain -p "$KEYCHAIN_PASSWORD" "$KEYCHAIN"
security import "$WORK_DIR/identity.p12" \
  -k "$KEYCHAIN" \
  -P "$P12_PASSWORD" \
  -T /usr/bin/codesign \
  -T /usr/bin/security
security set-key-partition-list \
  -S apple-tool:,apple: \
  -s \
  -k "$KEYCHAIN_PASSWORD" \
  "$KEYCHAIN"

# A local trust entry makes the self-signed identity usable by codesign.
security add-trusted-cert \
  -d \
  -r trustRoot \
  -k "$KEYCHAIN" \
  "$WORK_DIR/cert.pem"

echo "Local signing identity created: $IDENTITY"
