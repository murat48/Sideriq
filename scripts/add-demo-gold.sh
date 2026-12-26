#!/usr/bin/env bash
# TGOLDSIM, "Demo gold": a FIXTURE product on Stellar testnet whose price is SIMULATED (scripts/ts/sim-price.ts),
# so that a whole plan (buy, 5% rise, sale, bond token) can be shown in minutes. TEST token, no value, not market data.
# It has its own token, its own FIXTURE oracle and its own pool: nothing about real-price TGOLD changes.
# Creates: keys sideriq-sim-issuer and sideriq-sim, SAC, oracle, registry instrument, Soroswap TEST liquidity. Idempotent.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
NET=testnet
OUT="$ROOT/deployments/$NET.json"
DEP=sideriq-deployer
ISSUER=sideriq-sim-issuer
SIM=sideriq-sim
S7=10000000
LP=20 # TGOLDSIM in the pool
addr() { stellar keys address "$1"; }
j() { python3 -I -c "import json;print(json.load(open('$OUT')).get('$1',''))"; }
put() { python3 -I - "$OUT" "$1" "$2" <<'PY'
import json,sys
p,k,v=sys.argv[1:4]
d=json.load(open(p)); d[k]=v
open(p,'w').write(json.dumps(d,indent=2,sort_keys=True)+"\n")
PY
}
inv() { stellar contract invoke --network $NET --source "$1" --id "$2" -- "${@:3}" 2>/dev/null; }
pay() { stellar tx new payment --network $NET --source "$1" --destination "$(addr "$2")" --asset "$3" --amount "$4" >/dev/null 2>&1; }
trust() { stellar tx new change-trust --network $NET --source "$1" --line "$2" >/dev/null 2>&1 || true; }
step() { echo "==> $*"; }

for k in $ISSUER $SIM; do addr $k >/dev/null 2>&1 || stellar keys generate $k --network $NET --fund >/dev/null 2>&1; done
ASSET="TGOLDSIM:$(addr $ISSUER)"
for h in $DEP $SIM sideriq-user; do trust $h "$ASSET"; done
trust $SIM "$(j testusd_asset)"
if [ -z "$(j tgoldsim)" ]; then
  step "deploy SAC $ASSET"
  put tgoldsim "$(stellar contract asset deploy --network $NET --source $DEP --asset "$ASSET" 2>/dev/null || stellar contract id asset --network $NET --asset "$ASSET")"
  put tgoldsim_asset "$ASSET"
  pay $ISSUER $SIM "$ASSET" $((300 * S7))
  pay sideriq-usd-issuer $SIM "$(j testusd_asset)" $((1000000 * S7))
fi
if [ -z "$(j fixture_oracle_sim)" ]; then
  step "deploy FIXTURE oracle (30-second records)"
  (cd "$ROOT/contracts/stellar" && stellar contract build --package sideriq-fixture-oracle >/dev/null 2>&1)
  put fixture_oracle_sim "$(stellar contract deploy --network $NET --source $DEP --wasm "$ROOT/contracts/stellar/target/wasm32v1-none/release/sideriq_fixture_oracle.wasm" -- \
    --admin "$(addr $SIM)" --base '{"Other":"USD"}' --decimals 14 --resolution 30 2>/dev/null)"
fi
step "first simulated price"
node --experimental-strip-types "$ROOT/scripts/ts/sim-price.ts" --once --price-only 2>/dev/null
step "register TGOLDSIM (options for at most a day)"
inv $DEP "$(j registry)" set_instrument --inst "$(cat <<JSON
{"id":"TGOLDSIM","token":"$(j tgoldsim)","decimals":7,"class":"Rwa",
 "issuer":"SIDERIQ TEST ISSUER $(addr $ISSUER) (FIXTURE, testnet only)",
 "underlying":"FIXTURE: a simulated gold price, not market data and not gold",
 "restrictions":"FIXTURE for demonstrations on testnet. No value, no backing. The price is computed by a script.",
 "oracle":{"feeds":[
   {"oracle":"$(j fixture_oracle_sim)","asset":{"Other":"XAUSIM"},"decimals":14,"resolution":30,"max_age":300,"label":"FIXTURE: simulated price, not market data"}],
   "min_sources":1,"max_dev_bps":100,"obs_window":300,"max_future_skew":60},
 "spot_enabled":true,"options_enabled":true,
 "max_option_collateral":"100000000000","max_expiry_secs":86400,"is_test_asset":true}
JSON
)" >/dev/null
P=$(inv $DEP "$(j registry)" spot_price --id TGOLDSIM | python3 -I -c "import json,sys;print(json.load(sys.stdin)['price'])")
if [ "$(j seeded_lp_TGOLDSIM)" != 1 ]; then
  step "Soroswap pool: $LP TGOLDSIM at the simulated price (TEST tokens)"
  inv $SIM "$(j soroswap_router)" add_liquidity --token_a "$(j testusd)" --token_b "$(j tgoldsim)" --amount_a_desired $((LP * P)) --amount_b_desired $((LP * S7)) \
    --amount_a_min 0 --amount_b_min 0 --to "$(addr $SIM)" --deadline $(($(date +%s) + 600)) >/dev/null
  put seeded_lp_TGOLDSIM 1
fi
echo "TGOLDSIM ready: $(j tgoldsim)"
