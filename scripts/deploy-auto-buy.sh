#!/usr/bin/env bash
# Run deploy-auto-switch.sh first: plans with a second asset place their orders there.
# auto_buy takes a 0.2% fee, fixed at deployment. Earlier versions still serve their plans:
# auto_buy_v1 (no fee), auto_buy_v2 (no second asset) and auto_buy_v3 (every purchase needs a put).
# Deploy the auto-buy contract to Stellar testnet (once) and prepare the
# `sideriq-pools` identity, which holds TEST tokens only and keeps the test
# pools near the market price (scripts/ts/rebalance-pool.ts). Safe to re-run.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
NET=testnet
OUT="$ROOT/deployments/$NET.json"
DEPLOYER="${DEPLOYER:-sideriq-deployer}"
get() { python3 -I -c "import json,sys;print(json.load(open(sys.argv[1])).get(sys.argv[2],''))" "$OUT" "$1"; }

if [ -z "$(get auto_buy)" ]; then
  (cd "$ROOT/contracts/stellar" && stellar contract build --package sideriq-auto-buy >/dev/null 2>&1)
  ID=$(stellar contract deploy --network $NET --source "$DEPLOYER" \
    --wasm "$ROOT/contracts/stellar/target/wasm32v1-none/release/sideriq_auto_buy.wasm" -- \
    --admin "$(stellar keys address "$DEPLOYER")" --registry "$(get registry)" --options "$(get options_market)" \
    --engine "$(get order_engine)" --switch "$(get auto_switch)" --adapters "[\"$(get soroswap_adapter)\",\"$(get aquarius_adapter)\",\"$(get test_amm)\"]" --fee_bps 20)
  python3 -I - "$OUT" "$ID" <<'PY'
import json,sys
p,v=sys.argv[1:]
d=json.load(open(p)); d["auto_buy"]=v
open(p,"w").write(json.dumps(d,indent=2,sort_keys=True)+"\n")
PY
fi
echo "auto_buy $(get auto_buy)"

if ! stellar keys address sideriq-pools >/dev/null 2>&1; then
  stellar keys generate sideriq-pools --network $NET --fund >/dev/null
fi
POOLS=$(stellar keys address sideriq-pools)
give() { # asset key, issuer identity, whole units
  local asset; asset=$(get "$1_asset")
  stellar tx new change-trust --network $NET --source sideriq-pools --line "$asset" >/dev/null 2>&1
  local have; have=$(stellar contract invoke --network $NET --source sideriq-pools --id "$(get "$1")" -- balance --id "$POOLS" 2>/dev/null | tr -d '"')
  [ "${have:-0}" != 0 ] || stellar tx new payment --network $NET --source "$2" --destination "$POOLS" --asset "$asset" --amount "${3}0000000" >/dev/null 2>&1
  echo "sideriq-pools: $1 ready"
}
give testusd sideriq-usd-issuer 200000
give tgold sideriq-gold-issuer 50
give tsilver "${SILVER_ISSUER:-sideriq-silver-issuer}" 5000
give teur "${EUR_ISSUER:-sideriq-eur-issuer}" 200000
