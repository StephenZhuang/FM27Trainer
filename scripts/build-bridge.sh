#!/usr/bin/env bash
set -euo pipefail

# 必须与 src-tauri/Cargo.toml 中 fmlibre-core/fmlibre-mem 的 rev 保持一致
REV="eec46c6ec9e28960879d28cad23a58fe41b1e2f0"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
VENDOR="$ROOT/.vendor/FMLibreEditor"
OUT="$ROOT/src-tauri/resources/macos"

if [ ! -d "$VENDOR/.git" ]; then
  git clone https://github.com/tozmoz/FMLibreEditor.git "$VENDOR"
fi

git -C "$VENDOR" fetch origin "$REV"
git -C "$VENDOR" checkout --detach "$REV"

(cd "$VENDOR" && cargo build -p fmlibre-bridge)

mkdir -p "$OUT"
cp "$VENDOR/target/debug/libfmlibre_bridge.dylib" "$OUT/"
cp "$VENDOR/target/debug/fmlibre-launch" "$OUT/"
echo "桥接产物已就位：$OUT"
