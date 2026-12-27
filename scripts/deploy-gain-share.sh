#!/usr/bin/env bash
# Deploy the shared-gain contract (an owner is protected against a fall and gives a part of the rise) to Stellar testnet, once.
# It has no admin and no fee, and changes no existing contract. Safe to re-run.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
NET=testnet
OUT="$ROOT/deployments/$NET.json"
DEPLOYER="${DEPLOYER:-sideriq-deployer}"
get() { python3 -I -c "import json,sys;print(json.load(open(sys.argv[1])).get(sys.argv[2],''))" "$OUT" "$1"; }

if [ -z "$(get gain_share)" ]; then
  (cd "$ROOT/contracts/stellar" && stellar contract build --package sideriq-gain-share >/dev/null 2>&1)
  ID=$(stellar contract deploy --network $NET --source "$DEPLOYER" \
    --wasm "$ROOT/contracts/stellar/target/wasm32v1-none/release/sideriq_gain_share.wasm" -- \
    --registry "$(get registry)" --void_after 86400)
  [ -n "$ID" ] || { echo "deploy failed" >&2; exit 1; }
  python3 -I - "$OUT" "$ID" <<'PY'
import json,sys
p,v=sys.argv[1:]
d=json.load(open(p)); d["gain_share"]=v
open(p,"w").write(json.dumps(d,indent=2,sort_keys=True)+"\n")
PY
fi
echo "gain_share $(get gain_share)"
