#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

./scripts/build_screen_capture_selection.sh
./src-tauri/binaries/screen-capture-selection --self-test
./src-tauri/binaries/screen-capture-selection --toolbar-self-test
