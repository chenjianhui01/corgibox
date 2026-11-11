#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

pnpm tauri build --debug --bundles app
./scripts/sign_local_app.sh
