#!/usr/bin/env bash
# Its 0.2% fee is fixed at deployment (auto_switch_v1 had none; auto_switch_v2 lacks `create_for`).
# Deploy the auto-switch contract ("when gold reaches this price, sell it and buy the
# bond") to Stellar testnet, once. It changes no existing contract. Safe to re-run.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
NET=testnet
OUT="$ROOT/deployments/$NET.json"
DEPLOYER="${DEPLOYER:-sideriq-deployer}"
get() { python3 -I -c "import json,sys;print(json.load(open(sys.argv[1])).get(sys.argv[2],''))" "$OUT" "$1"; }

if [ -z "$(get auto_switch)" ]; then
  (cd "$ROOT/contracts/stellar" && stellar contract build --package sideriq-auto-switch >/dev/null 2>&1)
  ID=$(stellar contract deploy --network $NET --source "$DEPLOYER" \
    --wasm "$ROOT/contracts/stellar/target/wasm32v1-none/release/sideriq_auto_switch.wasm" -- \
    --admin "$(stellar keys address "$DEPLOYER")" --registry "$(get registry)" \
    --adapters "[\"$(get soroswap_adapter)\",\"$(get aquarius_adapter)\",\"$(get test_amm)\"]" --fee_bps 20)
  [ -n "$ID" ] || { echo "deploy failed" >&2; exit 1; }
  python3 -I - "$OUT" "$ID" <<'PY'
import json,sys
p,v=sys.argv[1:]
d=json.load(open(p)); d["auto_switch"]=v
open(p,"w").write(json.dumps(d,indent=2,sort_keys=True)+"\n")
PY
fi
echo "auto_switch $(get auto_switch)"
