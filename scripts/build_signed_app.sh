#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

pnpm tauri build --bundles app
./scripts/sign_local_app.sh
