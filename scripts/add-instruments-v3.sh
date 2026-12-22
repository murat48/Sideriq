#!/usr/bin/env bash
# v3: two more RWA test instruments next to TGOLD, on Stellar testnet.
#
#   TSILVER  silver-exposure stand-in, 1 unit = 1 troy oz reference (test token).
#            Reflector's testnet FX oracle has no XAG feed, so its price comes from
#            the two SIDERIQ FIXTURE oracles (deployer-set, NOT market data; posted
#            by scripts/ts/fixture-keeper.ts). Labelled FIXTURE everywhere.
#   TEUR     euro money-market fund stand-in, 1 unit = 1 EUR reference (test token,
#            not a fund share). Priced by the real Reflector FX testnet feed EUR/USD.
#
# Both are AssetClass::Rwa test assets with no value. For each: issuer key, trustlines,
# SAC, registry instrument, Soroswap and Aquarius liquidity (TEST tokens, the
# deployer's liquidity only) and writer put-spread offers. Idempotent per step.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
NET="${STELLAR_NETWORK:-testnet}"
OUT="$ROOT/deployments/$NET.json"
DEP=sideriq-deployer
HOLDERS="sideriq-deployer sideriq-writer sideriq-user sideriq-keeper"
S7=10000000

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
pay() { stellar tx new payment --network "$NET" --source "$1" --destination "$(addr "$2")" --asset "$3" --amount "$4" >/dev/null; }
step() { echo "==> $*" >&2; }
py() { python3 -I -c "$1"; }
sorted() { python3 -I -c "
import base64,sys
def raw(c): return base64.b32decode(c)[1:33]
print(' '.join(sorted(sys.argv[1:],key=raw)))" "$@"; }

ADMIN=$(addr $DEP)
USD=$(j testusd); USD_ASSET=$(j testusd_asset); REG=$(j registry); OPT=$(j options_market)
SSR=$(j soroswap_router); AQR=$(j aquarius_router); REFLECTOR=$(j reflector_fx)
ORA1=$(j fixture_oracle_a); ORA2=$(j fixture_oracle_b)

# --- 1. issuers, assets, trustlines, SACs ----------------------------------------------
asset_setup() { # key code issuer-identity
  local key=$1 code=$2 issuer=$3
  stellar keys address "$issuer" >/dev/null 2>&1 || { step "new issuer key $issuer (funded by friendbot)"; stellar keys generate "$issuer" --network "$NET" --fund >/dev/null; }
  local asset="$code:$(addr "$issuer")"
  for h in $HOLDERS; do stellar tx new change-trust --network "$NET" --source "$h" --line "$asset" >/dev/null 2>&1 || true; done
  local id; id=$(j "$key")
  if [ -z "$id" ]; then
    step "deploy SAC $asset"
    id=$(stellar contract asset deploy --network "$NET" --source $DEP --asset "$asset" 2>/dev/null || stellar contract id asset --network "$NET" --asset "$asset")
    put "$key" "$id"
  fi
  put "${key}_asset" "$asset"
}
asset_setup tsilver TSILVER sideriq-silver-issuer
asset_setup teur TEUR sideriq-eur-issuer
SILVER=$(j tsilver); EUR=$(j teur)

# --- 2. prices + registry --------------------------------------------------------------
step "post FIXTURE XAG prices (both fixture oracles)"
(cd "$ROOT" && node --experimental-strip-types scripts/ts/fixture-keeper.ts --once)

step "register TSILVER (FIXTURE XAG/USD, two feeds)"
inv $DEP "$REG" set_instrument --inst "$(cat <<JSON
{"id":"TSILVER","token":"$SILVER","decimals":7,"class":"Rwa",
 "issuer":"SIDERIQ TEST ISSUER $(addr sideriq-silver-issuer) (testnet stand-in, not a real silver token)",
 "underlying":"Silver price exposure, 1 unit = 1 troy oz reference (test token)",
 "restrictions":"Testnet test asset. No redemption, no physical delivery, no value. Price is a FIXTURE (no XAG feed on Reflector testnet).",
 "oracle":{"feeds":[
   {"oracle":"$ORA1","asset":{"Other":"XAG"},"decimals":14,"resolution":300,"max_age":900,"label":"FIXTURE-A XAG/USD"},
   {"oracle":"$ORA2","asset":{"Other":"XAG"},"decimals":14,"resolution":300,"max_age":900,"label":"FIXTURE-B XAG/USD"}],
   "min_sources":2,"max_dev_bps":100,"obs_window":3600,"max_future_skew":60},
 "spot_enabled":true,"options_enabled":true,
 "max_option_collateral":"100000000000","max_expiry_secs":7776000,"is_test_asset":true}
JSON
)" >/dev/null

step "register TEUR (Reflector FX testnet EUR/USD)"
inv $DEP "$REG" set_instrument --inst "$(cat <<JSON
{"id":"TEUR","token":"$EUR","decimals":7,"class":"Rwa",
 "issuer":"SIDERIQ TEST ISSUER $(addr sideriq-eur-issuer) (testnet stand-in, not a real fund)",
 "underlying":"Euro money-market fund exposure, 1 unit = 1 EUR reference (test token, not a fund share)",
 "restrictions":"Testnet test asset. No redemption, no yield, no value.",
 "oracle":{"feeds":[
   {"oracle":"$REFLECTOR","asset":{"Other":"EUR"},"decimals":14,"resolution":300,"max_age":900,"label":"Reflector FX (testnet) EUR/USD"}],
   "min_sources":1,"max_dev_bps":100,"obs_window":3600,"max_future_skew":60},
 "spot_enabled":true,"options_enabled":true,
 "max_option_collateral":"100000000000","max_expiry_secs":7776000,"is_test_asset":true}
JSON
)" >/dev/null

# --- 3. liquidity + offers per instrument ------------------------------------------------
seed() { # SYMBOL token asset issuer lp_units tick(7dp) qty(units) premium_bps spread_bps
  local SYM=$1 TOKEN=$2 ASSET=$3 ISSUER=$4 LP=$5 TICK=$6 QTY=$7 PBPS=$8 SBPS=$9
  local P; P=$(inv $DEP "$REG" spot_price --id "$SYM" | py "import json,sys;print(json.load(sys.stdin)['price'])")
  step "$SYM reference price $(py "print($P/1e7)")"
  local USD_LP; USD_LP=$(py "print($LP * $P)")
  local T_LP=$((LP * S7))
  local NOW; NOW=$(py "import time;print(int(time.time()))")

  if [ "$(j "seeded_lp_$SYM")" != "1" ]; then
    step "$SYM: mint for two pools"
    pay sideriq-usd-issuer $DEP "$USD_ASSET" "$((2 * USD_LP + 10 * S7))"
    pay "$ISSUER" $DEP "$ASSET" "$((2 * T_LP))"

    step "$SYM: Soroswap add_liquidity $(py "print($USD_LP/1e7)") TESTUSD / $LP $SYM"
    inv $DEP "$SSR" add_liquidity --token_a "$USD" --token_b "$TOKEN" \
      --amount_a_desired "$USD_LP" --amount_b_desired "$T_LP" --amount_a_min 0 --amount_b_min 0 \
      --to "$ADMIN" --deadline $((NOW + 600)) >/dev/null

    local T0 T1; read -r T0 T1 < <(sorted "$USD" "$TOKEN")
    local TOK="[\"$T0\",\"$T1\"]"
    local POOLS; POOLS=$(inv $DEP "$AQR" get_pools --tokens "$TOK")
    if [ "$POOLS" = "{}" ]; then
      step "$SYM: Aquarius init_standard_pool (fee 0.30%; pays the AQUA creation fee)"
      inv $DEP "$AQR" init_standard_pool --user "$ADMIN" --tokens "$TOK" --fee_fraction 30 >/dev/null
      POOLS=$(inv $DEP "$AQR" get_pools --tokens "$TOK")
    fi
    local IDX; IDX=$(py "import json;print(next(iter(json.loads('$POOLS'))))")
    local AMTS; AMTS=$(py "
a=[$USD_LP,$T_LP] if '$T0'=='$USD' else [$T_LP,$USD_LP]
print('[\"%d\",\"%d\"]'%tuple(a))")
    step "$SYM: Aquarius deposit $AMTS"
    inv $DEP "$AQR" deposit --user "$ADMIN" --tokens "$TOK" --pool_index "$IDX" --desired_amounts "$AMTS" --min_shares 0 >/dev/null
    put "seeded_lp_$SYM" 1
  fi

  if [ "$(j "seeded_offer_$SYM")" != "1" ]; then
    local W; W=$(addr sideriq-writer)
    # strikes: high ~2% below the reference, low SBPS below that, both on the tick grid
    local KH KL PREM EXP
    KH=$(py "t=$TICK;print(int(round($P*0.98/t))*t)")
    KL=$(py "t=$TICK;print($KH - max(t, int(round($P*$SBPS/10000/t))*t))")
    PREM=$(py "print(max(1, $P*$PBPS//10000))")
    # 30-day expiry on a weekday at 15:00 UTC (Reflector FX has no weekend records)
    EXP=$(py "
import datetime as d
t=d.datetime.fromtimestamp($NOW,d.timezone.utc).replace(hour=15,minute=0,second=0,microsecond=0)+d.timedelta(days=30)
while t.weekday()>=5: t+=d.timedelta(days=1)
print(int(t.timestamp()))")
    step "$SYM: writer offer put spread $(py "print($KH/1e7)")/$(py "print($KL/1e7)"), qty $QTY, premium $(py "print($PREM/1e7)")/unit, expiry $(date -u -d @"$EXP")"
    inv sideriq-writer "$OPT" create_offer --writer "$W" --instrument "$SYM" \
      --payoff "{\"PutSpread\":[\"$KH\",\"$KL\"]}" --qty $((QTY * S7)) --premium_per_unit "$PREM" \
      --expiry "$EXP" --valid_until $((EXP - 86400))
    put "seeded_offer_$SYM" 1
  fi
}
#    SYMBOL  token    asset                 issuer                  LP     tick      qty    prem  spread
seed TSILVER "$SILVER" "$(j tsilver_asset)" sideriq-silver-issuer   1000   5000000   200    110   800
seed TEUR    "$EUR"    "$(j teur_asset)"    sideriq-eur-issuer      30000  100000    20000  40    800
inv $DEP "$OPT" solvency
echo "Done. See $OUT" >&2
