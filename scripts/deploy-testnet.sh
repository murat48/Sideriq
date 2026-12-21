#!/usr/bin/env bash
# Deploy the SIDERIQ Soroban contracts to Stellar testnet and write
# deployments/testnet.json. Idempotent per step: re-running reuses IDs
# already recorded in the deployments file.
#
# Test assets are SIDERIQ-issued stand-ins, NOT USDT0 and NOT Matrixdock XAUm:
#   TESTUSD  settlement stand-in (7 dp)
#   TGOLD    gold-exposure stand-in (7 dp), class RWA, is_test_asset = true
# Price feeds are two SIDERIQ FIXTURE oracles (SEP-40 interface) because no
# verified XAU/USD SEP-40 feed with expiry history was confirmed for testnet
# (see docs/INTEGRATION_MATRIX.md). Every UI/API surface labels them FIXTURE.
# scripts/upgrade-testnet-v2.sh later switches the TGOLD policy to the
# Reflector FX testnet oracle; offers created before that keep this policy.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
NET="${STELLAR_NETWORK:-testnet}"
OUT="$ROOT/deployments/$NET.json"
WASM="$ROOT/contracts/stellar/target/wasm32v1-none/release"
LZWASM="$ROOT/contracts/stellar-lz/target/wasm32v1-none/release"
LZ_ENDPOINT="${LZ_ENDPOINT:-CALTBA5S6GRJEHAXFP45LGGLKWWAF7HTZCPNUBUJF2HWWRRLQNV35AIV}" # Stellar testnet EndpointV2 (eid 40600)

DEPLOYER="${DEPLOYER:-sideriq-deployer}"
USD_ISSUER="${USD_ISSUER:-sideriq-usd-issuer}"
GOLD_ISSUER="${GOLD_ISSUER:-sideriq-gold-issuer}"
HOLDERS="${HOLDERS:-sideriq-deployer sideriq-writer sideriq-user sideriq-keeper}"

addr() { stellar keys address "$1"; }
get() { python3 -I -c "import json,sys;d=json.load(open('$OUT')) if __import__('os').path.exists('$OUT') else {};print(d.get('$1',''))"; }
put() { python3 -I - "$OUT" "$1" "$2" <<'PY'
import json,os,sys
p,k,v=sys.argv[1:4]
d=json.load(open(p)) if os.path.exists(p) else {}
d[k]=v
json.dump(d,open(p,'w'),indent=2,sort_keys=True)
PY
}
inv() { stellar contract invoke --network "$NET" --source "$DEPLOYER" --id "$1" -- "${@:2}"; }

step() { echo "==> $*" >&2; }

[ -f "$OUT" ] || echo '{}' > "$OUT"
put network "$NET"
put lz_endpoint "$LZ_ENDPOINT"
put lz_eid "40600"

# --- test assets ---------------------------------------------------------------
USD_ASSET="TESTUSD:$(addr "$USD_ISSUER")"
GOLD_ASSET="TGOLD:$(addr "$GOLD_ISSUER")"
for h in $HOLDERS; do
  for a in "$USD_ASSET" "$GOLD_ASSET"; do
    step "trustline $h -> ${a%%:*}"
    stellar tx new change-trust --network "$NET" --source "$h" --line "$a" >/dev/null 2>&1 || true
  done
done
deploy_sac() {
  local key=$1 asset=$2 id
  id=$(get "$key")
  if [ -z "$id" ]; then
    step "deploy SAC $asset"
    id=$(stellar contract asset deploy --network "$NET" --source "$DEPLOYER" --asset "$asset" 2>/dev/null || stellar contract id asset --network "$NET" --asset "$asset")
    put "$key" "$id"
  fi
  echo "$id"
}
USD=$(deploy_sac testusd "$USD_ASSET")
GOLD=$(deploy_sac tgold "$GOLD_ASSET")
put testusd_asset "$USD_ASSET"
put tgold_asset "$GOLD_ASSET"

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

ADMIN=$(addr "$DEPLOYER")
ORA1=$(deploy fixture_oracle_a "$WASM/sideriq_fixture_oracle.wasm" --admin "$ADMIN" --base '{"Other":"USD"}' --decimals 14 --resolution 300)
ORA2=$(deploy fixture_oracle_b "$WASM/sideriq_fixture_oracle.wasm" --admin "$ADMIN" --base '{"Other":"USD"}' --decimals 14 --resolution 300)
REG=$(deploy registry "$WASM/sideriq_registry.wasm" --admin "$ADMIN" --settlement_token "$USD")

step "register TGOLD instrument"
INST=$(cat <<JSON
{"id":"TGOLD","token":"$GOLD","decimals":7,"class":"Rwa",
 "issuer":"SIDERIQ TEST ISSUER $(addr "$GOLD_ISSUER") (testnet stand-in, not Matrixdock XAUm)",
 "underlying":"Gold price exposure, 1 unit = 1 troy oz reference (test token)",
 "restrictions":"Testnet test asset. No redemption, no physical delivery, no value.",
 "oracle":{"feeds":[
   {"oracle":"$ORA1","asset":{"Other":"XAU"},"decimals":14,"resolution":300,"max_age":900,"label":"FIXTURE-A"},
   {"oracle":"$ORA2","asset":{"Other":"XAU"},"decimals":14,"resolution":300,"max_age":900,"label":"FIXTURE-B"}],
   "min_sources":2,"max_dev_bps":100,"obs_window":3600,"max_future_skew":60},
 "spot_enabled":true,"options_enabled":true,
 "max_option_collateral":"100000000000","max_expiry_secs":7776000,"is_test_asset":true}
JSON
)
inv "$REG" set_instrument --inst "$INST" >/dev/null

OPT=$(deploy options_market "$WASM/sideriq_options_market.wasm" --admin "$ADMIN" --registry "$REG" --fee_bps 100 --void_after 86400)
AMM=$(deploy test_amm "$WASM/sideriq_test_amm.wasm" --admin "$ADMIN" --token_a "$USD" --token_b "$GOLD" --fee_bps 30)
ENG=$(deploy order_engine "$WASM/sideriq_order_engine.wasm" --admin "$ADMIN" --registry "$REG" --options "$OPT" --adapters "[\"$AMM\"]")
GW=$(deploy gateway "$LZWASM/sideriq_gateway.wasm" --owner "$ADMIN" --endpoint "$LZ_ENDPOINT" --delegate "$ADMIN" --engine "$ENG" --settlement_token "$USD")
step "engine.set_gateway"
inv "$ENG" set_gateway --gateway "$GW" >/dev/null

put deployer "$ADMIN"
echo "Deployed. See $OUT" >&2
cat "$OUT"
