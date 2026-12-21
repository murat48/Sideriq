#!/usr/bin/env bash
# Seed v2 demo state on Stellar testnet (run after upgrade-testnet-v2.sh):
#   * TESTUSD/TGOLD liquidity on Soroswap and on Aquarius, priced at the live
#     Reflector XAU/USD reading (TEST tokens, test liquidity only);
#   * writer option offers with strikes around that price.
# Everything here is TEST data. Liquidity belongs to the deployer key.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
NET="${STELLAR_NETWORK:-testnet}"
OUT="$ROOT/deployments/$NET.json"
j() { python3 -I -c "import json;print(json.load(open('$OUT'))['$1'])"; }
addr() { stellar keys address "$1"; }
inv() { local src=$1 id=$2; shift 2; stellar contract invoke --network "$NET" --source "$src" --id "$id" -- "$@"; }
pay() { stellar tx new payment --network "$NET" --source "$1" --destination "$(addr "$2")" --asset "$3" --amount "$4" >/dev/null; }
step() { echo "==> $*" >&2; }
py() { python3 -I -c "$1"; }
S7=10000000
DEP=sideriq-deployer
ADMIN=$(addr $DEP)

USD=$(j testusd); GOLD=$(j tgold); REG=$(j registry); OPT=$(j options_market)
SSR=$(j soroswap_router); AQR=$(j aquarius_router)
USD_ASSET=$(j testusd_asset); GOLD_ASSET=$(j tgold_asset)
GOLD_LP=${GOLD_LP:-20}   # TGOLD units per venue

# Reflector reference price, settlement units (7 dp) per TGOLD
P=$(inv $DEP "$REG" spot_price --id TGOLD | py "import json,sys;print(json.load(sys.stdin)['price'])")
step "Reflector XAU/USD = $(py "print($P/1e7)")"
USD_LP=$(py "print($GOLD_LP * $P)")
G_LP=$((GOLD_LP * S7))

if [ "${SKIP_FUNDING:-0}" != 1 ]; then
  step "mint TESTUSD / TGOLD to the deployer for two pools"
  pay sideriq-usd-issuer $DEP "$USD_ASSET" $((2 * USD_LP + 10 * S7))
  pay sideriq-gold-issuer $DEP "$GOLD_ASSET" $((2 * G_LP))
fi

NOW=$(py "import time;print(int(time.time()))")

# --- Soroswap ---------------------------------------------------------------------------
if [ "${SKIP_SOROSWAP:-0}" != 1 ]; then
step "Soroswap add_liquidity: $(py "print($USD_LP/1e7)") TESTUSD / $GOLD_LP TGOLD (creates the pair if needed)"
inv $DEP "$SSR" add_liquidity --token_a "$USD" --token_b "$GOLD" \
  --amount_a_desired "$USD_LP" --amount_b_desired "$G_LP" --amount_a_min 0 --amount_b_min 0 \
  --to "$ADMIN" --deadline $((NOW + 600))
fi
step "Soroswap pair: $(inv $DEP "$SSR" router_pair_for --token_a "$USD" --token_b "$GOLD")"

# --- Aquarius ---------------------------------------------------------------------------
# tokens must be sorted by contract id bytes
sorted() { python3 -I -c "
import base64,sys
def raw(c): return base64.b32decode(c)[1:33]
a=sorted(sys.argv[1:],key=raw); print(' '.join(a))" "$@"; }
read -r T0 T1 < <(sorted "$USD" "$GOLD")
TOK="[\"$T0\",\"$T1\"]"
POOLS=$(inv $DEP "$AQR" get_pools --tokens "$TOK")
if [ "$POOLS" = "{}" ]; then
  AQUA_SAC=$(inv $DEP "$AQR" get_init_pool_payment_token | tr -d '"')
  FEE=$(inv $DEP "$AQR" get_standard_pool_payment_amount | tr -d '"')
  AQUA_ASSET=$(inv $DEP "$AQUA_SAC" name | tr -d '"')
  BAL=$(inv $DEP "$AQUA_SAC" balance --id "$ADMIN" 2>/dev/null | tr -d '"' || echo 0)
  if [ "$(py "print(int('$BAL' or 0) < $FEE)")" = True ]; then
    step "acquire $(py "print($FEE/1e7)") AQUA for the Aquarius pool-creation fee (swap testnet XLM)"
    stellar tx new change-trust --network "$NET" --source $DEP --line "$AQUA_ASSET" >/dev/null 2>&1 || true
    XLM=$(stellar contract id asset --network "$NET" --asset native)
    read -r X0 X1 < <(sorted "$XLM" "$AQUA_SAC")
    XT="[\"$X0\",\"$X1\"]"
    XPOOLS=$(inv $DEP "$AQR" get_pools --tokens "$XT")
    IDX=$(py "import json;print(next(iter(json.loads('$XPOOLS'))))")
    # spend up to 200 XLM, require at least 2x the fee in AQUA
    inv $DEP "$AQR" swap --user "$ADMIN" --tokens "$XT" --token_in "$XLM" --token_out "$AQUA_SAC" \
      --pool_index "$IDX" --in_amount $((200 * S7)) --out_min $((2 * FEE))
  fi
  step "Aquarius init_standard_pool TESTUSD/TGOLD (fee 0.30%)"
  inv $DEP "$AQR" init_standard_pool --user "$ADMIN" --tokens "$TOK" --fee_fraction 30
  POOLS=$(inv $DEP "$AQR" get_pools --tokens "$TOK")
fi
IDX=$(py "import json;print(next(iter(json.loads('$POOLS'))))")
AMTS=$(py "
usd,t0='$USD','$T0'
a=[$USD_LP,$G_LP] if t0==usd else [$G_LP,$USD_LP]
print('[\"%d\",\"%d\"]'%tuple(a))")
step "Aquarius deposit $AMTS into pool $IDX"
inv $DEP "$AQR" deposit --user "$ADMIN" --tokens "$TOK" --pool_index "$IDX" --desired_amounts "$AMTS" --min_shares 0
step "Aquarius pool: $(py "import json;print(json.loads('$POOLS')['$IDX'])")"

# --- writer offers around the Reflector price --------------------------------------------
W=$(addr sideriq-writer)
KH=$(py "print(int(round($P*0.98/1e7/50))*50)")
KL=$((KH - 300))
# 30-day expiry on a weekday at 15:00 UTC: Reflector's FX feed has no XAU records on weekends
EXP30=$(py "
import time,datetime as d
t=d.datetime.fromtimestamp($NOW,d.timezone.utc).replace(hour=15,minute=0,second=0,microsecond=0)+d.timedelta(days=30)
while t.weekday()>=5: t+=d.timedelta(days=1)
print(int(t.timestamp()))")
step "writer offer: $KH/$KL put spread, 1 unit, 40 TESTUSD/unit, expiry $(date -u -d @"$EXP30")"
inv sideriq-writer "$OPT" create_offer --writer "$W" --instrument TGOLD \
  --payoff "{\"PutSpread\":[\"$((KH*S7))\",\"$((KL*S7))\"]}" --qty $S7 --premium_per_unit $((40*S7)) \
  --expiry "$EXP30" --valid_until $((EXP30 - 86400))
WD=$(py "import datetime as d;print(d.datetime.fromtimestamp($NOW,d.timezone.utc).weekday())")
if [ "$WD" -lt 5 ]; then
  EXPS=$(( (NOW + ${SHORT_TENOR:-1800}) / 300 * 300 + 300 ))
  KS=$(py "print(int(round($P/1e7/50))*50)")
  step "writer offer: short-maturity $KS/$((KS-400)) put spread for the live settlement demo, expiry $(date -u -d @"$EXPS")"
  inv sideriq-writer "$OPT" create_offer --writer "$W" --instrument TGOLD \
    --payoff "{\"PutSpread\":[\"$((KS*S7))\",\"$(((KS-400)*S7))\"]}" --qty $S7 --premium_per_unit $((30*S7)) \
    --expiry "$EXPS" --valid_until $((EXPS - 120))
else
  step "weekend: no short-maturity offer (Reflector publishes XAU on weekdays only)"
fi
inv $DEP "$OPT" solvency
