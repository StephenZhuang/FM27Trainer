#!/bin/sh
# 校验 src-tauri/Cargo.toml 与 scripts/build-bridge.sh 锁定的 fmlibre rev 一致。
set -eu
cd "$(dirname "$0")/.."
cargo_rev=$(sed -n 's/.*rev = "\([0-9a-f]\{40\}\)".*/\1/p' src-tauri/Cargo.toml | head -1)
bridge_rev=$(sed -n 's/^REV="\([0-9a-f]\{40\}\)".*/\1/p' scripts/build-bridge.sh | head -1)
if [ -z "$cargo_rev" ] || [ -z "$bridge_rev" ]; then
  echo "无法从 Cargo.toml 或 build-bridge.sh 解析 rev" >&2
  exit 1
fi
if [ "$cargo_rev" != "$bridge_rev" ]; then
  echo "rev 不一致：Cargo.toml=$cargo_rev build-bridge.sh=$bridge_rev" >&2
  exit 1
fi
echo "rev 一致：$cargo_rev"
