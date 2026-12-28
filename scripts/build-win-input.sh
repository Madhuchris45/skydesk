#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WIN_INPUT_DIR="$ROOT_DIR/native/win-input"
OUT_DIR="$ROOT_DIR/bin"

mkdir -p "$OUT_DIR"

echo "==> Running Go unit tests"
(cd "$WIN_INPUT_DIR" && go test -v ./...)

echo "==> Vetting Windows amd64 & arm64 targets"
(cd "$WIN_INPUT_DIR" && CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go vet ./...)
(cd "$WIN_INPUT_DIR" && CGO_ENABLED=0 GOOS=windows GOARCH=arm64 go vet ./...)

echo "==> Cross-compiling skydesk-input-x64.exe (windows/amd64)"
(cd "$WIN_INPUT_DIR" && CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build -ldflags="-s -w -H=windowsgui" -o "$OUT_DIR/skydesk-input-x64.exe" .)

echo "==> Cross-compiling skydesk-input-arm64.exe (windows/arm64)"
(cd "$WIN_INPUT_DIR" && CGO_ENABLED=0 GOOS=windows GOARCH=arm64 go build -ldflags="-s -w -H=windowsgui" -o "$OUT_DIR/skydesk-input-arm64.exe" .)

ls -lh "$OUT_DIR"/skydesk-input-*.exe
