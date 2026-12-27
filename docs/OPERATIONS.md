# Commands, tests and deployed contracts

## Prerequisites

- Rust 1.96.0 with the `wasm32v1-none` target (pinned in `rust-toolchain.toml`)
- Stellar CLI 30.0.1
- Node ≥ 22.12 (developed on Node 24) and npm (workspaces; no pnpm)
- A Stellar wallet set to **Testnet** to use the web app. The app connects through [Stellar Wallets Kit](https://stellarwalletskit.dev): Freighter (now Varial), xBull, LOBSTR, Albedo, Rabet, Hana, Klever, OneKey, Bitget and others

## Commands

```bash
npm install                 # all JS workspaces (root .npmrc sets legacy-peer-deps)
npm test                    # Rust (both workspaces) + SDK + EVM tests
npm run build:contracts     # build all Soroban wasm
npm run build               # SDK + web production build
./scripts/check-abi.sh      # gateway<->engine ABI mirror check (cross-SDK)

npm run sandbox             # your own keys, contracts, tokens and pools on testnet (refuses to run where the team's key is)
npm run deploy:testnet      # idempotent testnet deployment → deployments/testnet.json
npm run seed:testnet        # mint test tokens, AMM liquidity, FIXTURE prices, offers
npm run keeper:fixture      # post FIXTURE XAU prices (only for offers #1–#2, which snapshot the FIXTURE policy)
npm run demo:mldsa          # on-chain ML-DSA demo (positive + 3 negative cases)
npm run deploy:evm          # Arbitrum Sepolia gateway (needs EVM_DEPLOYER_KEY)
npm run submit:evm          # send a Protected Order intent from Arbitrum Sepolia
npm run keeper:watch                       # always-on keeper: funds, executes (best venue), expires and ACKs every intent
npm run keeper:crosschain -- 0x<orderId>   # the same for one order, then exit
npm run deliver:lz -- 0x<src tx>           # permissionless lz_receive for a verified message
                                           # (RECEIVER=testusd_oft for OFT packets)

./scripts/upgrade-testnet-v2.sh             # DEX adapters, Reflector policy, TESTUSD OFT, gateway v2
./scripts/seed-testnet-v2.sh                # Soroswap + Aquarius pools, offers near the Reflector price
./scripts/add-instruments-v3.sh             # TSILVER + TEUR (Reflector EUR): assets, registry, pools, offers
./scripts/relay-silver.sh                   # TSILVER -> relayed gold-api.com XAG/USD: relay_oracle, registry, pool rebalance, offer
npm -w @sideriq/evm run deploy-oft:arbsep    # EVM OFT + gateway v2, peers, enforced options
node --experimental-strip-types scripts/ts/oft-wire.ts     # Stellar OFT peer + options
node --experimental-strip-types scripts/ts/oft-bridge.ts   # bridge TESTUSD Stellar -> Arbitrum
npm -w @sideriq/evm run submit-funded:arbsep # OFT-funded intent from Arbitrum Sepolia
node --experimental-strip-types scripts/ts/lz-compose.ts 0x<src tx>   # permissionless lz_compose
./scripts/open-faucet.sh                    # team: puts TESTUSD on sale for test XLM, so a clone without keys has a faucet
./scripts/setup-faucet.sh                   # team: Stellar TESTUSD faucet for the web app (server-only key)
EVM_DEPLOYER_KEY=0x… node --experimental-strip-types scripts/ts/setup-evm-faucet.ts  # Arbitrum TESTUSD faucet
node --experimental-strip-types scripts/ts/deploy-evm-account.ts   # upload evm_account wasm + deploy its factory
node --experimental-strip-types scripts/ts/evm-account-demo.ts     # on-chain demo: Ethereum key -> Stellar account -> protected buy

npm run quotes              # quote bot only: -- --dry-run shows what it would do
npm run orders              # order bot only: makes due auto-buy purchases, executes switch orders, stop-loss and limit orders, returns expired escrow, settles and pays expired options and shared gains
npm run pools               # pool keeper only: moves the TEST pools to the market price (operator's own TEST tokens; not trading volume)
./scripts/real-prices.sh                    # TGOLD -> two relayed sources that must agree (Reflector mainnet + gold-api.com)
./scripts/add-bond.sh                       # TBOND: asset, registry, pools (run real-prices.sh first)
./scripts/deploy-auto-switch.sh             # switch orders contract
./scripts/deploy-gain-share.sh              # shared-gain contract
npm run relay               # price relay only: gold, silver and bond prices, every 5 minutes
npm run switch:test         # end-to-end check of switch orders (needs the order bot running)
npm run sim                 # the simulated price of Demo gold (FIXTURE); also part of npm run demo
npm run plan:test           # end-to-end check of auto-buy plans (add `-- --level 0` for a plan with a price floor)
npm run short               # opens one real price-floor position with a chosen date (6 minutes by default), to show a settlement
npm run ttl                 # contract lifetimes on testnet; -- --days 2 extends the short ones (see docs/LIMITATIONS.md)
npm run demo                # web app at http://localhost:3000 + the always-on cross-chain keeper + the price relay (gold, silver, bond) + the quote bot + the order bot + the pool keeper + the contract lifetime top-up
```

**Demo start:** `npm install` and `npm run demo`, then open http://localhost:3000. Bots whose key is not in the Stellar CLI keystore are skipped. The contracts are already deployed on testnet (addresses below). You only need to redeploy if you want your own instance. The step-by-step script is in [docs/DEMO_RUNBOOK.md](DEMO_RUNBOOK.md).

Test totals at the time of writing are 194 passing:

| Suite | Tests |
|---|---|
| math | 14 (includes proptests) |
| registry | 9 |
| options_market | 21 (includes a randomized conservation property) |
| order_engine | 14 |
| auto_buy | 24 (includes a randomized conservation property) |
| auto_switch | 13 |
| gain_share | 15 (includes a randomized conservation property) |
| smart_account | 13 |
| evm_account / evm_account_factory | 12 / 1 |
| relay_oracle | 5 |
| soroswap_adapter | 6 |
| aquarius_adapter | 6 |
| gateway | 19 |
| SDK | 12 |
| EVM | 10 |

## Testnet deployment (Stellar testnet, protocol 30)

| Contract | Address |
|---|---|
| Registry | [`CCIQVCBD23KLQZHFPHHPZ6E3HN2QOWOVMEW5VABMHY5AFIMXUL7CJMQJ`](https://stellar.expert/explorer/testnet/contract/CCIQVCBD23KLQZHFPHHPZ6E3HN2QOWOVMEW5VABMHY5AFIMXUL7CJMQJ) |
| Options market | [`CCKMGEPZYPJXBX4FIYFB5KEV7UV4HLP7PIMBGJ5WM3NCSU4ROSRM6D6V`](https://stellar.expert/explorer/testnet/contract/CCKMGEPZYPJXBX4FIYFB5KEV7UV4HLP7PIMBGJ5WM3NCSU4ROSRM6D6V) |
| Auto-buy plans | [`CBZWT7WHMEXWHL4GCGKXL52BGQZCM2SKLYPORAYK6BRN62RC2AJXIG6O`](https://stellar.expert/explorer/testnet/contract/CBZWT7WHMEXWHL4GCGKXL52BGQZCM2SKLYPORAYK6BRN62RC2AJXIG6O) (third version, a floor with every purchase: [`CBBRGQTYCC2AWYSRCHQUEGDUXZFE53PXWU7CXBWO6WMXNCS6GDIKUIPX`](https://stellar.expert/explorer/testnet/contract/CBBRGQTYCC2AWYSRCHQUEGDUXZFE53PXWU7CXBWO6WMXNCS6GDIKUIPX); second version: [`CCWK6NPBXLSVMQAS6EINGE3SSMER3HTQ5N54LOWTGHBIMWAZGBDMHOZI`](https://stellar.expert/explorer/testnet/contract/CCWK6NPBXLSVMQAS6EINGE3SSMER3HTQ5N54LOWTGHBIMWAZGBDMHOZI); first version, no fee: [`CDDRD7PDNSH2R5T6FO37AYBEKWVAS3D5NUPQ7X2RLKKBDOFWJJLMZ6GY`](https://stellar.expert/explorer/testnet/contract/CDDRD7PDNSH2R5T6FO37AYBEKWVAS3D5NUPQ7X2RLKKBDOFWJJLMZ6GY)) |
| Switch orders | [`CBTQNAIAX5MFYDFLSMX5RMUBKLJAUILHVRYIR4A5LLDFUJFFS5ANPR7B`](https://stellar.expert/explorer/testnet/contract/CBTQNAIAX5MFYDFLSMX5RMUBKLJAUILHVRYIR4A5LLDFUJFFS5ANPR7B) (second version: [`CATAUJSDJWK44EWU6456SEUDF5DPCPVKOWTYXSQ5QX57I3S6WFB3U7D2`](https://stellar.expert/explorer/testnet/contract/CATAUJSDJWK44EWU6456SEUDF5DPCPVKOWTYXSQ5QX57I3S6WFB3U7D2); first version, no fee: [`CCEO2CIZQGXFPCPRLLLGAPM63B5WM3DIIFWEVNKQAQIAWFG2H3SYCOR4`](https://stellar.expert/explorer/testnet/contract/CCEO2CIZQGXFPCPRLLLGAPM63B5WM3DIIFWEVNKQAQIAWFG2H3SYCOR4)) |
| Shared gains | [`CC5YJHWUYVPDBJY5H5SVYSBWNHCB4RUHBB2PZ2C4OXB573T3VQDLF73B`](https://stellar.expert/explorer/testnet/contract/CC5YJHWUYVPDBJY5H5SVYSBWNHCB4RUHBB2PZ2C4OXB573T3VQDLF73B) (second version, limited loss only: [`CDY5IHRRCFMF5LHN6B4W3PZIIL3S3Z5G2Y7XKBFZPXTJFSFAVWM4KKWD`](https://stellar.expert/explorer/testnet/contract/CDY5IHRRCFMF5LHN6B4W3PZIIL3S3Z5G2Y7XKBFZPXTJFSFAVWM4KKWD); first version, offers from the seller: [`CDJGV4C7O4FWIPLIKGSBAIQFQJK2H35RD6IEHL6AWU5KWMHPFMABQSBO`](https://stellar.expert/explorer/testnet/contract/CDJGV4C7O4FWIPLIKGSBAIQFQJK2H35RD6IEHL6AWU5KWMHPFMABQSBO)) |
| Order engine | [`CC5CF72Q2DO75777PQGGWPB3EBLGZLFOQEWCBKAC4A6U7NS26AWRJBZ3`](https://stellar.expert/explorer/testnet/contract/CC5CF72Q2DO75777PQGGWPB3EBLGZLFOQEWCBKAC4A6U7NS26AWRJBZ3) |
| TEST AMM | [`CACEI2DB6ZPVSDP3EJGYM5HEZCCD3YLICZH6JYC7KSJI6SE5BE4F6R7B`](https://stellar.expert/explorer/testnet/contract/CACEI2DB6ZPVSDP3EJGYM5HEZCCD3YLICZH6JYC7KSJI6SE5BE4F6R7B) |
| Soroswap adapter / Aquarius adapter | [`CDE7H4DS7HV6TD5PYH3QDQQJBAG74G2SF3ASRPQM3TDQCYSQDUR5R7AN`](https://stellar.expert/explorer/testnet/contract/CDE7H4DS7HV6TD5PYH3QDQQJBAG74G2SF3ASRPQM3TDQCYSQDUR5R7AN) / [`CBSHKYPGJSAAIG2KVFYTFRDNBNRZZ3RFLIEPOZEALBCNQSWFTSXVHYW5`](https://stellar.expert/explorer/testnet/contract/CBSHKYPGJSAAIG2KVFYTFRDNBNRZZ3RFLIEPOZEALBCNQSWFTSXVHYW5) |
| SIDERIQ LayerZero gateway (v2) | [`CD2B4G224XACK3BGK7XP4W2I35M6JWDNJQV7NWM5BUZVQXD5SXFQ2MMC`](https://stellar.expert/explorer/testnet/contract/CD2B4G224XACK3BGK7XP4W2I35M6JWDNJQV7NWM5BUZVQXD5SXFQ2MMC) (v1 `CDV7TJXI…QRPG` superseded) |
| TESTUSD OFT (lock/unlock, Stellar) | [`CACYSTAUYYSD6KNIQS2NL2AY2GIMTNWVRMBGF3U23YIQHPLZ4D6S2XYL`](https://stellar.expert/explorer/testnet/contract/CACYSTAUYYSD6KNIQS2NL2AY2GIMTNWVRMBGF3U23YIQHPLZ4D6S2XYL) |
| TESTUSD OFT (Arbitrum Sepolia) / EVM gateway v2 | [`0xD9f9a4C447D3e15DA97d1B8f2D512d376dAfeDFe`](https://sepolia.arbiscan.io/address/0xD9f9a4C447D3e15DA97d1B8f2D512d376dAfeDFe) / [`0xE704faBAE0cCBf7321FB58084883dE1E5BF77d9c`](https://sepolia.arbiscan.io/address/0xE704faBAE0cCBf7321FB58084883dE1E5BF77d9c) |
| Reflector FX oracle (testnet, third-party) | [`CCSSOHTBL3LEWUCBBEB5NJFC2OKFRC74OWEIJIZLRJBGAAU4VMU5NV4W`](https://stellar.expert/explorer/testnet/contract/CCSSOHTBL3LEWUCBBEB5NJFC2OKFRC74OWEIJIZLRJBGAAU4VMU5NV4W) |
| LayerZero EndpointV2 (Stellar testnet, EID 40600) | [`CALTBA5S6GRJEHAXFP45LGGLKWWAF7HTZCPNUBUJF2HWWRRLQNV35AIV`](https://stellar.expert/explorer/testnet/contract/CALTBA5S6GRJEHAXFP45LGGLKWWAF7HTZCPNUBUJF2HWWRRLQNV35AIV) |
| FIXTURE oracle A / B (offers #1–#2 only) | `CDJSVVHE…NWM5` / `CDAVEYN6…XGKR` |
| Price relays, XAU/USD (TGOLD): Reflector mainnet / gold-api.com | [`CC73YIVMET7EVY3XGRMQSMRB3Y5ZC5U6RAGQAUXXCEVPE6OJ74L37WXN`](https://stellar.expert/explorer/testnet/contract/CC73YIVMET7EVY3XGRMQSMRB3Y5ZC5U6RAGQAUXXCEVPE6OJ74L37WXN) / [`CAPQ5ZZHJPVGJTL5TCCQJEXYZJSQKRDEU3NRYN4FDG7ME2XAEXE26BXA`](https://stellar.expert/explorer/testnet/contract/CAPQ5ZZHJPVGJTL5TCCQJEXYZJSQKRDEU3NRYN4FDG7ME2XAEXE26BXA) |
| Price relay, USTRY/USDC from Reflector mainnet (TBOND) | [`CBDVLNCFGEQVZCHMHV6ASCJQKDE32AYZEMSQBXYSZOQQ5SQITQO7TANG`](https://stellar.expert/explorer/testnet/contract/CBDVLNCFGEQVZCHMHV6ASCJQKDE32AYZEMSQBXYSZOQQ5SQITQO7TANG) |
| Price relay, XAG/USD from gold-api.com (TSILVER) | [`CD325S55WOZUGVIIFN7UTRIQMKA7CABEEWV2WSY7ED62W66KSZJ5J3AQ`](https://stellar.expert/explorer/testnet/contract/CD325S55WOZUGVIIFN7UTRIQMKA7CABEEWV2WSY7ED62W66KSZJ5J3AQ) |
| TESTUSD (SAC) | [`CCK4KJGLGAKSZ55VWBZON7NG4TMDGRMDHQI2O6O6QMT5VYQ2JYBON664`](https://stellar.expert/explorer/testnet/contract/CCK4KJGLGAKSZ55VWBZON7NG4TMDGRMDHQI2O6O6QMT5VYQ2JYBON664) |
| TGOLD (SAC) | [`CCMP2RXFRXCW5A772VQK5ATTEDYLZMXKNXSOGBA3E6LCSLA4ZNL24IBM`](https://stellar.expert/explorer/testnet/contract/CCMP2RXFRXCW5A772VQK5ATTEDYLZMXKNXSOGBA3E6LCSLA4ZNL24IBM) |
| TSILVER (SAC) / TEUR (SAC) | [`CALWPNDIPM234WZZ7ZNMRCIH4UUPECS4NVMC5JLZ6NSCBLE4VXMFIJIX`](https://stellar.expert/explorer/testnet/contract/CALWPNDIPM234WZZ7ZNMRCIH4UUPECS4NVMC5JLZ6NSCBLE4VXMFIJIX) / [`CBR6ITZQTLY3Z2C6GGHQE3BKH74ETBM4NI3GUFPYYUCMQI5D3W4UA5EY`](https://stellar.expert/explorer/testnet/contract/CBR6ITZQTLY3Z2C6GGHQE3BKH74ETBM4NI3GUFPYYUCMQI5D3W4UA5EY) |
| TBOND (SAC) | [`CBOCSNRNNK6Q3UJRN4ANPHARGQ7AUWITCODBQBBAG3WXCRXIN2XNFRVP`](https://stellar.expert/explorer/testnet/contract/CBOCSNRNNK6Q3UJRN4ANPHARGQ7AUWITCODBQBBAG3WXCRXIN2XNFRVP) |
| TGOLDSIM (SAC, FIXTURE) | [`CAYGEQ3XYL5GDCQOSRSKLBXU7KQTJPO6KDWRBNKSYF23BMI5DGX72UHM`](https://stellar.expert/explorer/testnet/contract/CAYGEQ3XYL5GDCQOSRSKLBXU7KQTJPO6KDWRBNKSYF23BMI5DGX72UHM) |
| Demo gold price (FIXTURE oracle, simulated) | [`CDPAASHLGZJHWFA4GBHRE3T6TEUBP25W5YFKPEOZETNF4AS3KVE2IVQ7`](https://stellar.expert/explorer/testnet/contract/CDPAASHLGZJHWFA4GBHRE3T6TEUBP25W5YFKPEOZETNF4AS3KVE2IVQ7) |
| Demo ML-DSA smart account | [`CD5JQO7HKNBBVFZVVKFBFB4RRQ76NE57MVLASKFRQMOZNLVJ6KX7G5G2`](https://stellar.expert/explorer/testnet/contract/CD5JQO7HKNBBVFZVVKFBFB4RRQ76NE57MVLASKFRQMOZNLVJ6KX7G5G2) |
| EVM account factory (wasm `69995c9b…6cf3`) | [`CANFUJ5GPS4VS6VIGB4WIOHFIMRVABBXTIHHQYOLILGVQUJM7IPA76AF`](https://stellar.expert/explorer/testnet/contract/CANFUJ5GPS4VS6VIGB4WIOHFIMRVABBXTIHHQYOLILGVQUJM7IPA76AF) |

Full IDs are in [deployments/testnet.json](../deployments/testnet.json), and every transaction hash is in [deployments/testnet-evidence.json](../deployments/testnet-evidence.json).
