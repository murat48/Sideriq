#!/usr/bin/env bash
# v4: price TSILVER from a real market source instead of the FIXTURE oracles.
#
# No on-chain oracle on Stellar testnet has XAG, so the relay_oracle contract is fed
# by scripts/ts/price-relay.ts with the public gold-api.com XAG/USD spot price.
# Single operator (the deployer key), labelled "RELAYED" in code, UI and docs.
#
#   1. deploy relay_oracle (source recorded on chain) and post the first price
#   2. re-register TSILVER with that one feed (min_sources 1)
#   3. move the deployer's TEST pools (Soroswap, Aquarius) to the new price
#   4. cancel the old FIXTURE-priced writer offer and write a new one
# Idempotent per step.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
NET="${STELLAR_NETWORK:-testnet}"
OUT="$ROOT/deployments/$NET.json"
DEP=sideriq-deployer
S7=10000000
SRC="gold-api.com XAG/USD"

addr() { stellar keys address "$1"; }
j() { python3 -I -c "import json;print(json.load(open('$OUT')).get('$1',''))"; }
put() { python3 -I - "$OUT" "$1" "$2" <<'PY'
import json,sys
p,k,v=sys.argv[1:4]
d=json.load(open(p)); d[k]=v
json.dump(d,open(p,'w'),indent=2,sort_keys=True)
PY
}
inv() { local src=$1 id=$2; shift 2; stellar contract invoke --network "$NET" --source "$src" --id "$id" -- "$@"; }
step() { echo "==> $*" >&2; }
py() { python3 -I -c "$1"; }
node_ts() { (cd "$ROOT" && node --experimental-strip-types "$@"); }

REG=$(j registry); OPT=$(j options_market); SILVER=$(j tsilver)

# --- 1. relay oracle ------------------------------------------------------------------
if [ -z "$(j relay_oracle_xag)" ]; then
  step "build + deploy relay_oracle (source: $SRC)"
  (cd "$ROOT/contracts/stellar" && stellar contract build --package sideriq-relay-oracle >/dev/null)
  WASM="$ROOT/contracts/stellar/target/wasm32v1-none/release/sideriq_relay_oracle.wasm"
  ID=$(stellar contract deploy --network "$NET" --source $DEP --wasm "$WASM" -- \
    --admin "$(addr $DEP)" --base '{"Other":"USD"}' --decimals 14 --resolution 300 \
    --source "$SRC" --max_step_bps 1000)
  put relay_oracle_xag "$ID"
fi
RELAY=$(j relay_oracle_xag)
step "relay oracle $RELAY: $(inv $DEP "$RELAY" source)"
node_ts scripts/ts/price-relay.ts --once

# --- 2. registry ----------------------------------------------------------------------
step "re-register TSILVER (relayed $SRC, one feed)"
inv $DEP "$REG" set_instrument --inst "$(cat <<JSON
{"id":"TSILVER","token":"$SILVER","decimals":7,"class":"Rwa",
 "issuer":"SIDERIQ TEST ISSUER $(addr sideriq-silver-issuer) (testnet stand-in, not a real silver token)",
 "underlying":"Silver price exposure, 1 unit = 1 troy oz reference (test token)",
 "restrictions":"Testnet test asset. No redemption, no physical delivery, no value. Price: $SRC relayed on chain by the SIDERIQ operator (single operator, not a decentralized oracle).",
 "oracle":{"feeds":[
   {"oracle":"$RELAY","asset":{"Other":"XAG"},"decimals":14,"resolution":300,"max_age":900,"label":"SIDERIQ relay: $SRC (single operator)"}],
   "min_sources":1,"max_dev_bps":100,"obs_window":3600,"max_future_skew":60},
 "spot_enabled":true,"options_enabled":true,
 "max_option_collateral":"100000000000","max_expiry_secs":7776000,"is_test_asset":true}
JSON
)" >/dev/null
P=$(inv $DEP "$REG" spot_price --id TSILVER | py "import json,sys;print(json.load(sys.stdin)['price'])")
TARGET=$(py "print($P/1e7)")
step "TSILVER reference price now $TARGET"

# --- 3. pools ---------------------------------------------------------------------------
step "top up deployer TSILVER for rebalancing"
stellar tx new payment --network "$NET" --source sideriq-silver-issuer --destination "$(addr $DEP)" \
  --asset "$(j tsilver_asset)" --amount $((200 * S7)) >/dev/null
for A in soroswap_adapter aquarius_adapter; do node_ts scripts/ts/rebalance-pool.ts $A tsilver "$TARGET"; done

# --- 4. offer -----------------------------------------------------------------------------
if [ "$(j relay_offer_TSILVER)" = "" ]; then
  W=$(addr sideriq-writer)
  OLD=$(inv $DEP "$OPT" offers --start 0 --limit 50 | py "
import json,sys
o=[x for x in json.load(sys.stdin) if x['instrument']=='TSILVER' and int(x['qty_total'])>int(x['qty_filled'])]
print(' '.join(str(x['id']) for x in o))")
  for id in $OLD; do step "cancel FIXTURE-priced TSILVER offer #$id"; inv sideriq-writer "$OPT" cancel_offer --writer "$W" --offer_id "$id" >/dev/null; done
  TICK=5000000
  KH=$(py "t=$TICK;print(int(round($P*0.98/t))*t)")
  KL=$(py "t=$TICK;print($KH - max(t, int(round($P*800/10000/t))*t))")
  PREM=$(py "print(max(1, $P*110//10000))")
  NOW=$(py "import time;print(int(time.time()))")
  EXP=$(py "
import datetime as d
t=d.datetime.fromtimestamp($NOW,d.timezone.utc).replace(hour=15,minute=0,second=0,microsecond=0)+d.timedelta(days=30)
while t.weekday()>=5: t+=d.timedelta(days=1)
print(int(t.timestamp()))")
  step "TSILVER writer offer put spread $(py "print($KH/1e7)")/$(py "print($KL/1e7)"), qty 200, premium $(py "print($PREM/1e7)")/unit"
  NEW=$(inv sideriq-writer "$OPT" create_offer --writer "$W" --instrument TSILVER \
    --payoff "{\"PutSpread\":[\"$KH\",\"$KL\"]}" --qty $((200 * S7)) --premium_per_unit "$PREM" \
    --expiry "$EXP" --valid_until $((EXP - 86400)))
  put relay_offer_TSILVER "$NEW"
fi
inv $DEP "$OPT" solvency
echo "Done. Keep scripts/ts/price-relay.ts running (npm run demo starts it)." >&2
