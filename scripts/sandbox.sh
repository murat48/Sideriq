#!/usr/bin/env bash
# Your own SIDERIQ on Stellar testnet: your keys, your contracts, your bots. TEST tokens only.
# Nothing depends on the SIDERIQ team afterwards. Takes about five minutes; safe to run again if it stops.
#
#   npm run sandbox            then   npm run demo
#
# What it does
#   1. creates six testnet keys in the Stellar CLI keystore, funded by friendbot (test XLM)
#   2. deploys the contracts from the code that is already on testnet, so neither Rust nor a build is
#      needed (BUILD=1 compiles contracts/stellar and uses that instead)
#   3. issues test tokens, registers the products, fills one Soroswap pool for each, opens the faucet offer
# The new addresses replace the team's in deployments/testnet.json; the old file is kept beside it as
# testnet.team.json. To go back:  mv deployments/testnet.team.json deployments/testnet.json
# Not included: LayerZero and Arbitrum, the Aquarius pools.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
NET=testnet
OUT=deployments/$NET.json
TEAM=deployments/$NET.team.json
DEP=sideriq-deployer    # admin of the contracts; also posts the real prices
ISSUER=sideriq-usd-issuer # issues every test token
SIM=sideriq-sim         # posts the simulated price of Demo gold
WRITER=sideriq-writer   # the demo bot: sells price floors, takes the other side
POOLS=sideriq-pools     # keeps the pools at the market price
ORDERS=sideriq-orders   # makes due purchases, sales and payouts
S7=10000000

die() { echo "sandbox: $*" >&2; exit 1; }
step() { echo "==> $*"; }
command -v stellar >/dev/null || die "install the Stellar CLI first: https://developers.stellar.org/docs/tools/cli/install-cli"
command -v python3 >/dev/null || die "python3 is needed"
[ -d node_modules ] || die "run npm install first"
addr() { stellar keys address "$1" 2>/dev/null; }
get() { python3 -I -c "import json,sys;print(json.load(open(sys.argv[1])).get(sys.argv[2],''))" "${2:-$OUT}" "$1"; }
put() { python3 -I - "$OUT" "$1" "$2" <<'PY'
import json,sys
p,k,v=sys.argv[1:4]
d=json.load(open(p)); d[k]=v
open(p,'w').write(json.dumps(d,indent=2,sort_keys=True)+"\n")
PY
}
# Testnet drops a request now and then, or answers from a server that is a few seconds behind.
retry() {
  local n out err; err=$(mktemp)
  for n in 1 2 3 4 5; do
    if out=$("$@" 2>"$err"); then rm -f "$err"; printf '%s' "$out"; return 0; fi
    sleep $((n * 3))
  done
  tail -5 "$err" >&2; rm -f "$err"; return 1
}
inv() { retry stellar contract invoke --network $NET --source "$1" --id "$2" -- "${@:3}"; }

# --- 1. keys -----------------------------------------------------------------------------
if [ "$(get sandbox)" != 1 ]; then
  [ "$(get deployer)" != "$(addr $DEP || true)" ] || die "this computer holds the key of the contracts in $OUT; a sandbox would replace them"
fi
for k in $DEP $ISSUER $SIM $WRITER $POOLS $ORDERS; do
  [ -n "$(addr $k || true)" ] || { step "key $k"; retry stellar keys generate $k --network $NET >/dev/null; }
  curl -sf -o /dev/null "https://horizon-testnet.stellar.org/accounts/$(addr $k)" || retry curl -sf -o /dev/null "https://friendbot.stellar.org/?addr=$(addr $k)"
done
ADMIN=$(addr $DEP)
if [ "$(get sandbox)" != 1 ]; then
  cp $OUT $TEAM
  # keep only the public infrastructure and the parts that belong to nobody
  python3 -I - "$TEAM" "$OUT" "$ADMIN" "$(addr $WRITER)" <<'PY'
import json,sys
src,out,admin,writer=sys.argv[1:]
t=json.load(open(src))
keep="aquarius_router soroswap_router reflector_fx network lz_eid lz_endpoint evm_account_factory evm_account_wasm_hash gateway testusd_oft smart_account_demo".split()
d={k:t[k] for k in keep if k in t}
d.update(sandbox="1",deployer=admin,demo_writer=writer)
open(out,"w").write(json.dumps(d,indent=2,sort_keys=True)+"\n")
PY
fi

# --- 2. tokens and contracts ---------------------------------------------------------------
sac() { # key CODE
  [ -z "$(get "$1")" ] || return 0
  local asset; asset="$2:$(addr $ISSUER)"
  step "token $2"
  stellar contract asset deploy --network $NET --source $DEP --asset "$asset" >/dev/null 2>&1 || sleep 3
  local id; id=$(stellar contract id asset --network $NET --asset "$asset")
  [ -n "$(inv $DEP "$id" decimals)" ] || die "token $2 was not deployed; run the command again"
  put "${1}_asset" "$asset"; put "$1" "$id"
}
sac testusd TESTUSD; sac tgold TGOLD; sac tsilver TSILVER; sac teur TEUR; sac tbond TBOND; sac tgoldsim TGOLDSIM

if [ "${BUILD:-0}" = 1 ]; then step "build the contracts"; (cd contracts/stellar && stellar contract build >/dev/null); fi
deploy() { # key wasm-name code-hash constructor args…
  local key=$1 name=$2 hash=$3 id; shift 3
  [ -z "$(get "$key")" ] || return 0
  step "contract $key"
  local code=(--wasm-hash "$hash")
  [ "${BUILD:-0}" != 1 ] || code=(--wasm "contracts/stellar/target/wasm32v1-none/release/sideriq_$name.wasm")
  id=$(retry stellar contract deploy --network $NET --source $DEP "${code[@]}" -- "$@") ||
    die "$key could not be deployed. If its code is no longer on testnet, install Rust 1.96.0 with the wasm32v1-none target and run: BUILD=1 npm run sandbox"
  put "$key" "$id"
}
RELAY=9d26b894243ab835d19104ded5722036e4396193ed16b0dd760909997ccfa7a3
USD_BASE='{"Other":"USD"}'
deploy registry registry 90444dbb4753b2fa9bd56dd81e0c85a234d02f8bda0611d9f48d1a2e2064793f --admin "$ADMIN" --settlement_token "$(get testusd)"
relay() { deploy "$1" relay_oracle $RELAY --admin "$ADMIN" --base "$USD_BASE" --decimals 14 --resolution 300 --source "$2" --max_step_bps 1000; }
relay relay_oracle_xau_reflector "Reflector FX on Stellar mainnet, XAU/USD"
relay relay_oracle_xau_goldapi "gold-api.com XAU/USD"
relay relay_oracle_xag "gold-api.com XAG/USD"
relay relay_oracle_ustry "Reflector DEX on Stellar mainnet, USTRY/USDC"
deploy fixture_oracle_sim fixture_oracle cfd9b12813c493c3afad04e6902c920c117b15c59f7a985120dc220b8087ffa4 --admin "$(addr $SIM)" --base "$USD_BASE" --decimals 14 --resolution 30
deploy soroswap_adapter soroswap_adapter 90c1f6af51f6c585ae3a1a99f3a24600a8c48a86fcb4019a41b3aab5f91a6cb1 --router "$(get soroswap_router)"
VENUES="[\"$(get soroswap_adapter)\"]"
deploy options_market options_market 2d4951d3f3d3988d4142b6c0b4689fef131abda9ccd08d30ba7f5c71966fcb5d --admin "$ADMIN" --registry "$(get registry)" --fee_bps 100 --void_after 86400
deploy order_engine order_engine 973855ef2f61b16fb53fdceb065b1272282b43a9d9f00907ffdce629db6cf576 --admin "$ADMIN" --registry "$(get registry)" --options "$(get options_market)" --adapters "$VENUES"
deploy auto_switch auto_switch a74dd1e0f2ff96316e339630fdcac9a7f2ce045a29f81a2e516139462bee7909 --admin "$ADMIN" --registry "$(get registry)" --adapters "$VENUES" --fee_bps 20
deploy auto_buy auto_buy 7f3dff26cd87936395e5d7d6fab1388cbd1f2df109829c78b678ed4c7b70a5d9 --admin "$ADMIN" --registry "$(get registry)" \
  --options "$(get options_market)" --engine "$(get order_engine)" --switch "$(get auto_switch)" --adapters "$VENUES" --fee_bps 20
deploy gain_share gain_share f5cefcb2f686d2de3f99e668f5c9dd2f85dac1ea61dccb92dbe3369e053b7ba2 --registry "$(get registry)" --void_after 86400

# --- 3. products -----------------------------------------------------------------------------
feed() { echo "{\"oracle\":\"$1\",\"asset\":{\"Other\":\"$2\"},\"decimals\":14,\"resolution\":${4:-300},\"max_age\":${5:-900},\"label\":\"$3\"}"; }
product() { # CODE key underlying feeds min_sources max_dev window max_expiry
  [ "$(get "product_$1")" != 1 ] || return 0
  step "product $1"
  inv $DEP "$(get registry)" set_instrument --inst "{\"id\":\"$1\",\"token\":\"$(get "$2")\",\"decimals\":7,\"class\":\"Rwa\",
   \"issuer\":\"SANDBOX TEST ISSUER $(addr $ISSUER) (testnet stand-in)\",\"underlying\":\"$3\",
   \"restrictions\":\"Testnet test asset. No redemption, no value.\",
   \"oracle\":{\"feeds\":[$4],\"min_sources\":$5,\"max_dev_bps\":$6,\"obs_window\":$7,\"max_future_skew\":60},
   \"spot_enabled\":true,\"options_enabled\":true,\"max_option_collateral\":\"100000000000\",\"max_expiry_secs\":$8,\"is_test_asset\":true}" >/dev/null
  put "product_$1" 1
}
product TGOLD tgold "Gold price exposure, 1 unit = 1 troy oz reference (test token)" \
  "$(feed "$(get relay_oracle_xau_reflector)" XAU "SIDERIQ relay: Reflector mainnet XAU/USD (single operator)"),$(feed "$(get relay_oracle_xau_goldapi)" XAU "SIDERIQ relay: gold-api.com XAU/USD (single operator)")" 2 50 3600 7776000
product TSILVER tsilver "Silver price exposure, 1 unit = 1 troy oz reference (test token)" "$(feed "$(get relay_oracle_xag)" XAG "SIDERIQ relay: gold-api.com XAG/USD (single operator)")" 1 100 3600 7776000
product TEUR teur "Euro money-market fund exposure, 1 unit = 1 EUR reference (test token, not a fund share)" "$(feed "$(get reflector_fx)" EUR "Reflector FX (testnet) EUR/USD")" 1 100 3600 7776000
product TBOND tbond "US Treasury exposure, 1 unit = 1 Etherfuse USTRY token reference (test token, not a bond)" "$(feed "$(get relay_oracle_ustry)" USTRY "SIDERIQ relay: Reflector mainnet USTRY/USDC (single operator)")" 1 100 3600 7776000
product TGOLDSIM tgoldsim "FIXTURE: a simulated gold price, not market data and not gold" "$(feed "$(get fixture_oracle_sim)" XAUSIM "FIXTURE: simulated price, not market data" 30 300)" 1 100 300 86400

# --- 4. balances and pools ---------------------------------------------------------------------
give() { # identity key whole-units
  [ "$(get "gave_$1_$2")" != 1 ] || return 0
  local asset; asset=$(get "$2_asset")
  retry stellar tx new change-trust --network $NET --source "$1" --line "$asset" >/dev/null
  [ "$3" = 0 ] || retry stellar tx new payment --network $NET --source $ISSUER --destination "$(addr "$1")" --asset "$asset" --amount "${3}0000000" >/dev/null
  put "gave_$1_$2" 1
}
step "test tokens for the bots"
give $DEP testusd 1000000;  give $DEP tgold 20;    give $DEP tsilver 1000;    give $DEP teur 30000;    give $DEP tbond 30000
give $POOLS testusd 1000000; give $POOLS tgold 100; give $POOLS tsilver 10000; give $POOLS teur 200000; give $POOLS tbond 200000
give $SIM testusd 1000000;  give $SIM tgoldsim 300
give $WRITER testusd 1000000; give $WRITER tgold 0; give $WRITER tsilver 0; give $WRITER teur 0; give $WRITER tbond 0; give $WRITER tgoldsim 10

step "first prices (real markets are closed at weekends; Demo gold always has one)"
node --experimental-strip-types --no-warnings scripts/ts/price-relay.ts --once || true
retry node --experimental-strip-types --no-warnings scripts/ts/sim-price.ts --once --price-only
# The price now; when that market is closed, what the team's test pool pays, near enough for a start (the pool keeper corrects it)
price() { # CODE key
  stellar contract invoke --network $NET --source $DEP --id "$(get registry)" -- spot_price --id "$1" 2>/dev/null | python3 -I -c "import json,sys;print(json.load(sys.stdin)['price'])" 2>/dev/null ||
    inv $DEP "$(get soroswap_router)" router_get_amounts_out --amount_in $((S7 / 100)) --path "[\"$(get "$2" $TEAM)\",\"$(get testusd $TEAM)\"]" |
      python3 -I -c "import json,sys;print(int(json.load(sys.stdin)[-1])*100)"
}
pool() { # CODE key identity whole-units
  [ "$(get "pool_$1")" != 1 ] || return 0
  local p; p=$(price "$1" "$2"); [ -n "$p" ] || die "no price for $1; run the command again"
  step "pool $1: $4 at $(python3 -I -c "print(f'{$p/1e7:,.2f}')")"
  inv "$3" "$(get soroswap_router)" add_liquidity --token_a "$(get testusd)" --token_b "$(get "$2")" --amount_a_desired $(($4 * p)) --amount_b_desired $(($4 * S7)) \
    --amount_a_min 0 --amount_b_min 0 --to "$(addr "$3")" --deadline $(($(date +%s) + 600)) >/dev/null
  put "pool_$1" 1
}
pool TGOLDSIM tgoldsim $SIM 20
pool TGOLD tgold $DEP 20
pool TSILVER tsilver $DEP 1000
pool TEUR teur $DEP 30000
pool TBOND tbond $DEP 30000

if [ "$(get faucet_offer)" != 1 ]; then
  step "test dollars for the app's faucet"
  retry ./scripts/open-faucet.sh >/dev/null
  put faucet_offer 1
fi
echo
echo "Your sandbox is ready. Your keys are in the Stellar CLI keystore (stellar keys ls), your contracts in $OUT."
echo "Start the app and all your bots:  npm run demo"
