#!/usr/bin/env bash
# TBOND: a US Treasury bond stand-in on Stellar testnet (TEST token, no value, pays nothing).
# 1 unit tracks one token of Etherfuse's USTRY, whose mainnet price Reflector publishes and
# scripts/ts/price-relay.ts posts here. AssetClass::Rwa like the others. Run scripts/real-prices.sh first.
# Creates: issuer key, trustlines, SAC, registry instrument, Soroswap and Aquarius TEST liquidity. Idempotent.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
NET=testnet
OUT="$ROOT/deployments/$NET.json"
DEP=sideriq-deployer
ISSUER=sideriq-bond-issuer
S7=10000000
LP=30000 # TBOND per pool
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
step() { echo "==> $*"; }
py() { python3 -I -c "$1"; }

addr $ISSUER >/dev/null 2>&1 || stellar keys generate $ISSUER --network $NET --fund >/dev/null 2>&1
ASSET="TBOND:$(addr $ISSUER)"
for h in sideriq-deployer sideriq-writer sideriq-user sideriq-keeper sideriq-pools; do stellar tx new change-trust --network $NET --source $h --line "$ASSET" >/dev/null 2>&1 || true; done
if [ -z "$(j tbond)" ]; then
  step "deploy SAC $ASSET"
  put tbond "$(stellar contract asset deploy --network $NET --source $DEP --asset "$ASSET" 2>/dev/null || stellar contract id asset --network $NET --asset "$ASSET")"
  put tbond_asset "$ASSET"
  pay $ISSUER sideriq-pools "$ASSET" $((200000 * S7))
fi
BOND=$(j tbond); USD=$(j testusd); ADMIN=$(addr $DEP)

step "register TBOND"
inv $DEP "$(j registry)" set_instrument --inst "$(cat <<JSON
{"id":"TBOND","token":"$BOND","decimals":7,"class":"Rwa",
 "issuer":"SIDERIQ TEST ISSUER $(addr $ISSUER) (testnet stand-in, not a bond or a claim on one)",
 "underlying":"US Treasury exposure, 1 unit = 1 Etherfuse USTRY token reference (test token)",
 "restrictions":"Testnet test asset. No redemption, no coupon, no value. Price: USTRY/USDC from Reflector on Stellar mainnet, relayed by the SIDERIQ operator (single operator, one source).",
 "oracle":{"feeds":[
   {"oracle":"$(j relay_oracle_ustry)","asset":{"Other":"USTRY"},"decimals":14,"resolution":300,"max_age":900,"label":"SIDERIQ relay: Reflector mainnet USTRY/USDC (single operator)"}],
   "min_sources":1,"max_dev_bps":100,"obs_window":3600,"max_future_skew":60},
 "spot_enabled":true,"options_enabled":true,
 "max_option_collateral":"100000000000","max_expiry_secs":7776000,"is_test_asset":true}
JSON
)" >/dev/null
P=$(inv $DEP "$(j registry)" spot_price --id TBOND | py "import json,sys;print(json.load(sys.stdin)['price'])")
step "TBOND price $(py "print($P/1e7)")"

USD_LP=$((LP * P))
T_LP=$((LP * S7))
if [ "$(j seeded_lp_TBOND)" != 1 ]; then
  step "Soroswap pool: $LP TBOND + $(py "print($USD_LP/1e7)") TESTUSD (TEST tokens)"
  pay $ISSUER $DEP "$ASSET" $((2 * T_LP))
  inv $DEP "$(j soroswap_router)" add_liquidity --token_a "$USD" --token_b "$BOND" --amount_a_desired $USD_LP --amount_b_desired $T_LP \
    --amount_a_min 0 --amount_b_min 0 --to "$ADMIN" --deadline $(($(date +%s) + 600)) >/dev/null
  put seeded_lp_TBOND 1
fi
if [ "$(j seeded_aqua_TBOND)" != 1 ]; then
  TOK=$(py "
import base64
s=sorted(['$USD','$BOND'],key=lambda c:base64.b32decode(c)[1:33]); print('[\"%s\",\"%s\"]'%tuple(s))")
  AQR=$(j aquarius_router)
  POOLS=$(inv $DEP "$AQR" get_pools --tokens "$TOK")
  if [ "$POOLS" = "{}" ]; then
    step "Aquarius pool (pays the AQUA creation fee)"
    inv $DEP "$AQR" init_standard_pool --user "$ADMIN" --tokens "$TOK" --fee_fraction 30 >/dev/null
    POOLS=$(inv $DEP "$AQR" get_pools --tokens "$TOK")
  fi
  IDX=$(py "import json;print(next(iter(json.loads('$POOLS'))))")
  AMTS=$(py "
import json
print(json.dumps([str($USD_LP) if t=='$USD' else str($T_LP) for t in json.loads('$TOK')]))")
  inv $DEP "$AQR" deposit --user "$ADMIN" --tokens "$TOK" --pool_index "$IDX" --desired_amounts "$AMTS" --min_shares 0 >/dev/null
  put seeded_aqua_TBOND 1
fi
echo "TBOND ready: $BOND"
