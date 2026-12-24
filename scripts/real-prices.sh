#!/usr/bin/env bash
# Price TGOLD from two real market sources instead of Reflector's testnet feed, which was found
# frozen on 2026-12-24 (same price for a day, new timestamp every 5 minutes).
#
#   1. deploy one relay_oracle per source (the source is recorded on chain) and post first prices
#   2. re-register TGOLD with both feeds, min_sources 2: if they disagree there is no price
#   3. bring the TEST pools to the new price
# Existing option positions keep the oracle policy they were sold with. Idempotent.
# Afterwards keep scripts/ts/price-relay.ts running (npm run demo does).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
NET=testnet
OUT="$ROOT/deployments/$NET.json"
DEP=sideriq-deployer
j() { python3 -I -c "import json;print(json.load(open('$OUT')).get('$1',''))"; }
put() { python3 -I - "$OUT" "$1" "$2" <<'PY'
import json,sys
p,k,v=sys.argv[1:4]
d=json.load(open(p)); d[k]=v
open(p,'w').write(json.dumps(d,indent=2,sort_keys=True)+"\n")
PY
}
inv() { stellar contract invoke --network $NET --source $DEP --id "$1" -- "${@:2}"; }
cd "$ROOT"

(cd contracts/stellar && stellar contract build --package sideriq-relay-oracle >/dev/null 2>&1)
relay() { # key source
  [ -z "$(j "$1")" ] || return 0
  echo "==> deploy $1 ($2)"
  put "$1" "$(stellar contract deploy --network $NET --source $DEP --wasm contracts/stellar/target/wasm32v1-none/release/sideriq_relay_oracle.wasm -- \
    --admin "$(stellar keys address $DEP)" --base '{"Other":"USD"}' --decimals 14 --resolution 300 --source "$2" --max_step_bps 1000)"
}
relay relay_oracle_xau_reflector "Reflector FX on Stellar mainnet, XAU/USD"
relay relay_oracle_xau_goldapi "gold-api.com XAU/USD"
relay relay_oracle_ustry "Reflector DEX on Stellar mainnet, USTRY/USDC"
node --experimental-strip-types --no-warnings scripts/ts/price-relay.ts --once --only=relay_oracle_xau_reflector,relay_oracle_xau_goldapi,relay_oracle_ustry

echo "==> register TGOLD with both feeds"
INST=$(inv "$(j registry)" instrument --id TGOLD 2>/dev/null | python3 -I -c "
import json,sys
i=json.load(sys.stdin)
f=lambda o,l:{'oracle':o,'asset':{'Other':'XAU'},'decimals':14,'resolution':300,'max_age':900,'label':l}
i['oracle']={'feeds':[f('$(j relay_oracle_xau_reflector)','SIDERIQ relay: Reflector mainnet XAU/USD (single operator)'),f('$(j relay_oracle_xau_goldapi)','SIDERIQ relay: gold-api.com XAU/USD (single operator)')],'min_sources':2,'max_dev_bps':50,'obs_window':3600,'max_future_skew':60}
print(json.dumps(i))")
inv "$(j registry)" set_instrument --inst "$INST" >/dev/null
echo "==> TGOLD price now: $(inv "$(j registry)" spot_price --id TGOLD 2>/dev/null)"
node --experimental-strip-types --no-warnings scripts/ts/rebalance-pool.ts --once
