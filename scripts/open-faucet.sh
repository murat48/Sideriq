#!/usr/bin/env bash
# TESTNET ONLY. Puts TESTUSD (a test token with no value) on sale on Stellar's own testnet exchange,
# 1 test XLM for 1 TESTUSD, so that anybody who clones the repository gets test dollars without a key
# of ours: apps/web/app/api/faucet/route.ts buys them with friendbot XLM. Run by the issuer, once.
#
#   ./scripts/open-faucet.sh                      # 1,000,000 TESTUSD
#   OFFER_ID=<id> AMOUNT=0 ./scripts/open-faucet.sh   # take the offer back (another AMOUNT refills it)
set -euo pipefail
cd "$(dirname "$0")/.."
ASSET=$(python3 -I -c "import json;print(json.load(open('deployments/testnet.json'))['testusd_asset'])")
ISSUER=${ASSET#*:}
stellar tx new manage-sell-offer --network testnet --source "${SOURCE:-sideriq-usd-issuer}" \
  --selling "$ASSET" --buying native --price 1:1 --amount "$((${AMOUNT:-1000000} * 10000000))" --offer-id "${OFFER_ID:-0}" >/dev/null
curl -s "https://horizon-testnet.stellar.org/offers?seller=$ISSUER" | python3 -I -c "
import json,sys
for o in json.load(sys.stdin)['_embedded']['records']: print('offer', o['id'], o['amount'], 'TESTUSD at', o['price'], 'XLM')"
