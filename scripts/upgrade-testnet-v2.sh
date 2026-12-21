#!/usr/bin/env bash
# Upgrade the live Stellar testnet deployment to v2. Idempotent per step:
# re-running reuses IDs already recorded in deployments/testnet.json.
#
#   1. Real venues: deploy the Soroswap and Aquarius SwapAdapters (pointing at
#      the public testnet routers) and allowlist them in the OrderEngine.
#   2. Real price data: switch the TGOLD oracle policy from the two FIXTURE
#      oracles to Reflector's public testnet FX oracle (XAU/USD). Existing
#      option offers keep the policy snapshotted when they were created.
#   3. Real token transfer: deploy LayerZero's Stellar OFT (unmodified,
#      LockUnlock over the TESTUSD SAC) and gateway v2 (adds lz_compose), and
#      point the OrderEngine at gateway v2. Gateway v1 stays deployed and is
#      recorded as superseded.
#
# Wiring the OFT/gateway peers to Arbitrum Sepolia is done afterwards by
# contracts/evm/scripts/deploy-oft.ts, scripts/ts/lz-wire.ts and
# scripts/ts/oft-wire.ts (see docs/DEMO_RUNBOOK.md).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
NET="${STELLAR_NETWORK:-testnet}"
OUT="$ROOT/deployments/$NET.json"
WASM="$ROOT/contracts/stellar/target/wasm32v1-none/release"
LZWASM="$ROOT/contracts/stellar-lz/target/wasm32v1-none/release"
DEPLOYER="${DEPLOYER:-sideriq-deployer}"

# Public testnet contracts, verified on-chain on 2026-12-21 (docs/INTEGRATION_MATRIX.md)
SOROSWAP_ROUTER="${SOROSWAP_ROUTER:-CCJUD55AG6W5HAI5LRVNKAE5WDP5XGZBUDS5WNTIVDU7O264UZZE7BRD}"
AQUARIUS_ROUTER="${AQUARIUS_ROUTER:-CBCFTQSPDBAIZ6R6PJQKSQWKNKWH2QIV3I4J72SHWBIK3ADRRAM5A6GD}"
REFLECTOR_FX="${REFLECTOR_FX:-CCSSOHTBL3LEWUCBBEB5NJFC2OKFRC74OWEIJIZLRJBGAAU4VMU5NV4W}"

addr() { stellar keys address "$1"; }
get() { python3 -I -c "import json;print(json.load(open('$OUT')).get('$1',''))"; }
put() { python3 -I - "$OUT" "$1" "$2" <<'PY'
import json,sys
p,k,v=sys.argv[1:4]
d=json.load(open(p)); d[k]=v
json.dump(d,open(p,'w'),indent=2,sort_keys=True)
PY
}
inv() { stellar contract invoke --network "$NET" --source "$DEPLOYER" --id "$1" -- "${@:2}"; }
step() { echo "==> $*" >&2; }
deploy() {
  local key=$1 wasm=$2; shift 2
  local id; id=$(get "$key")
  if [ -z "$id" ]; then
    step "deploy $key"
    id=$(stellar contract deploy --network "$NET" --source "$DEPLOYER" --wasm "$wasm" -- "$@")
    put "$key" "$id"
  fi
  echo "$id"
}

step "build wasm"
(cd "$ROOT/contracts/stellar" && stellar contract build >/dev/null)
(cd "$ROOT/contracts/stellar-lz" && stellar contract build --package sideriq-gateway >/dev/null && stellar contract build --package sideriq-testusd-oft >/dev/null)

ADMIN=$(addr "$DEPLOYER")
USD=$(get testusd); GOLD=$(get tgold); REG=$(get registry); ENG=$(get order_engine)
EP=$(get lz_endpoint)

# --- 1. venues -----------------------------------------------------------------------
SSW=$(deploy soroswap_adapter "$WASM/sideriq_soroswap_adapter.wasm" --router "$SOROSWAP_ROUTER")
AQA=$(deploy aquarius_adapter "$WASM/sideriq_aquarius_adapter.wasm" --router "$AQUARIUS_ROUTER")
put soroswap_router "$SOROSWAP_ROUTER"
put aquarius_router "$AQUARIUS_ROUTER"
for a in "$SSW" "$AQA"; do
  step "engine.set_adapter $a"
  inv "$ENG" set_adapter --adapter "$a" --allowed true >/dev/null
done

# --- 2. Reflector ------------------------------------------------------------------------
step "TGOLD oracle policy -> Reflector FX testnet (XAU/USD)"
put reflector_fx "$REFLECTOR_FX"
INST=$(cat <<JSON
{"id":"TGOLD","token":"$GOLD","decimals":7,"class":"Rwa",
 "issuer":"SIDERIQ TEST ISSUER $(addr sideriq-gold-issuer) (testnet stand-in, not Matrixdock XAUm)",
 "underlying":"Gold price exposure, 1 unit = 1 troy oz reference (test token)",
 "restrictions":"Testnet test asset. No redemption, no physical delivery, no value.",
 "oracle":{"feeds":[
   {"oracle":"$REFLECTOR_FX","asset":{"Other":"XAU"},"decimals":14,"resolution":300,"max_age":900,"label":"Reflector FX (testnet) XAU/USD"}],
   "min_sources":1,"max_dev_bps":100,"obs_window":3600,"max_future_skew":60},
 "spot_enabled":true,"options_enabled":true,
 "max_option_collateral":"100000000000","max_expiry_secs":7776000,"is_test_asset":true}
JSON
)
inv "$REG" set_instrument --inst "$INST" >/dev/null
inv "$REG" spot_price --id TGOLD

# --- 3. OFT + gateway v2 ------------------------------------------------------------------
OFT=$(deploy testusd_oft "$LZWASM/sideriq_testusd_oft.wasm" --token "$USD" --shared_decimals 6 --oft_type '"LockUnlock"' --endpoint "$EP" --delegate "$ADMIN")
if [ -z "$(get gateway_v1_superseded)" ]; then
  put gateway_v1_superseded "$(get gateway)"
  put gateway ""
fi
GW=$(deploy gateway "$LZWASM/sideriq_gateway.wasm" --owner "$ADMIN" --endpoint "$EP" --delegate "$ADMIN" --engine "$ENG" --settlement_token "$USD")
step "engine.set_gateway $GW"
inv "$ENG" set_gateway --gateway "$GW" >/dev/null
step "gateway.set_oft $OFT"
inv "$GW" set_oft --oft "$OFT" >/dev/null

echo "Upgraded. See $OUT" >&2
cat "$OUT"
