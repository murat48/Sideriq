#!/usr/bin/env bash
# Seed the testnet deployment with demo state. Everything here is TEST data:
# TESTUSD/TGOLD balances, TEST AMM liquidity, FIXTURE oracle prices and
# writer offers that are really collateralised on-chain.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
NET="${STELLAR_NETWORK:-testnet}"
OUT="$ROOT/deployments/$NET.json"
j() { python3 -I -c "import json;print(json.load(open('$OUT'))['$1'])"; }
addr() { stellar keys address "$1"; }
inv() { local src=$1 id=$2; shift 2; stellar contract invoke --network "$NET" --source "$src" --id "$id" -- "$@"; }
pay() { stellar tx new payment --network "$NET" --source "$1" --destination "$(addr "$2")" --asset "$3" --amount "$4" >/dev/null; }
step() { echo "==> $*" >&2; }
S7=10000000

USD_ASSET=$(j testusd_asset); GOLD_ASSET=$(j tgold_asset)
REG=$(j registry); OPT=$(j options_market); AMM=$(j test_amm); ORA1=$(j fixture_oracle_a); ORA2=$(j fixture_oracle_b)

if [ "${SKIP_FUNDING:-0}" != 1 ]; then
  step "mint TESTUSD / TGOLD (issuer payments)"
  pay sideriq-usd-issuer sideriq-deployer "$USD_ASSET" $((4000000 * S7))
  pay sideriq-usd-issuer sideriq-writer   "$USD_ASSET" $((100000 * S7))
  pay sideriq-usd-issuer sideriq-user     "$USD_ASSET" $((10000 * S7))
  pay sideriq-usd-issuer sideriq-keeper   "$USD_ASSET" $((20000 * S7))
  pay sideriq-gold-issuer sideriq-deployer "$GOLD_ASSET" $((1000 * S7))
  step "TEST AMM liquidity: 3,900,000 TESTUSD / 1,000 TGOLD (~3,900 per unit)"
  inv sideriq-deployer "$AMM" add_liquidity --amount_a $((3900000 * S7)) --amount_b $((1000 * S7)) >/dev/null
fi

NOW=$(python3 -I -c "import time;print(int(time.time()))")
TS=$(( (NOW - 30) / 300 * 300 ))
step "FIXTURE prices XAU at $TS: 3,900.00 / 3,901.50 (14 dp)"
inv sideriq-deployer "$ORA1" set_price --asset '{"Other":"XAU"}' --price 390000000000000000 --timestamp "$TS" >/dev/null
inv sideriq-deployer "$ORA2" set_price --asset '{"Other":"XAU"}' --price 390150000000000000 --timestamp "$TS" >/dev/null
inv sideriq-deployer "$REG" spot_price --id TGOLD

W=$(addr sideriq-writer)
EXP30=$(( (NOW + 30*86400) / 300 * 300 ))
step "writer offer: 3,800/3,400 put spread, 1 unit, 48 TESTUSD/unit premium, 30 days"
inv sideriq-writer "$OPT" create_offer --writer "$W" --instrument TGOLD \
  --payoff "{\"PutSpread\":[\"$((3800*S7))\",\"$((3400*S7))\"]}" --qty $S7 --premium_per_unit $((48*S7)) \
  --expiry "$EXP30" --valid_until $((EXP30 - 86400))
EXPS=$(( (NOW + ${SHORT_TENOR:-1800}) / 300 * 300 + 300 ))
step "writer offer: short-maturity 3,900/3,500 put spread for the live settlement demo, expiry $EXPS"
inv sideriq-writer "$OPT" create_offer --writer "$W" --instrument TGOLD \
  --payoff "{\"PutSpread\":[\"$((3900*S7))\",\"$((3500*S7))\"]}" --qty $S7 --premium_per_unit $((30*S7)) \
  --expiry "$EXPS" --valid_until $((EXPS - 120))
inv sideriq-deployer "$OPT" solvency
