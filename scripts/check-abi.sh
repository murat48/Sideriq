#!/usr/bin/env bash
# Build both workspaces and check that the gateway's engine ABI mirror matches.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
(cd "$ROOT/contracts/stellar" && stellar contract build --package sideriq-order-engine >/dev/null)
(cd "$ROOT/contracts/stellar-lz" && stellar contract build --package sideriq-gateway >/dev/null)
node "$ROOT/scripts/check-abi.mjs" \
  "$ROOT/contracts/stellar/target/wasm32v1-none/release/sideriq_order_engine.wasm" \
  "$ROOT/contracts/stellar-lz/target/wasm32v1-none/release/sideriq_gateway.wasm"
