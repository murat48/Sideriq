#!/usr/bin/env bash
# TESTNET ONLY. Creates the web app's TESTUSD faucet account and wires it in.
#
#   * a dedicated Stellar CLI identity `sideriq-faucet` (never the issuer), so
#     a leaked faucet key can only give away the faucet's own test balance;
#   * friendbot XLM, a TESTUSD trustline, and FAUCET_FUND TESTUSD (default
#     100 000) sent from FAUCET_SOURCE (default sideriq-usd-issuer, which
#     issues the TEST asset, so the deployer's own balance is left alone);
#   * FAUCET_SECRET written to apps/web/.env.local (gitignored, server-only:
#     read by app/api/faucet/route.ts, never exposed as NEXT_PUBLIC_*).
#
# The secret is read from the keystore on demand and never printed.
set -euo pipefail
cd "$(dirname "$0")/.."

NET=testnet
FUND="${FAUCET_FUND:-100000}"
SOURCE="${FAUCET_SOURCE:-sideriq-usd-issuer}"
ASSET=$(python3 -I -c "import json;print(json.load(open('deployments/testnet.json'))['testusd_asset'])")
ENV_FILE=apps/web/.env.local

if ! stellar keys address sideriq-faucet >/dev/null 2>&1; then
  echo "• generating sideriq-faucet and funding it with friendbot"
  stellar keys generate sideriq-faucet --network "$NET" --fund >/dev/null
fi
FAUCET=$(stellar keys address sideriq-faucet)
echo "• faucet account $FAUCET"

echo "• TESTUSD trustline"
stellar tx new change-trust --network "$NET" --source sideriq-faucet --line "$ASSET" >/dev/null

echo "• sending $FUND TESTUSD from $SOURCE"
stellar tx new payment --network "$NET" --source "$SOURCE" --destination "$FAUCET" \
  --asset "$ASSET" --amount "$(python3 -I -c "print(int(float('$FUND') * 10**7))")" >/dev/null

touch "$ENV_FILE"
chmod 600 "$ENV_FILE"
grep -v '^FAUCET_SECRET=' "$ENV_FILE" > "$ENV_FILE.tmp" || true
{ cat "$ENV_FILE.tmp"; printf 'FAUCET_SECRET=%s\n' "$(stellar keys secret sideriq-faucet)"; } > "$ENV_FILE"
rm -f "$ENV_FILE.tmp"
echo "• FAUCET_SECRET written to $ENV_FILE (not printed). Restart the web app to enable the faucet."
