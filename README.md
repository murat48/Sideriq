# SIDERIQ

**Intelligent markets. Protected value.**

SIDERIQ is a Stellar-centric trading and RWA-protection protocol built for *Stellar Hacks: Full Orbit 2026*. Its core is the **Universal Protected Order**. In one Soroban transaction it escrows funds, buys a tokenized real-world asset on a spot venue (limit price and minimum output enforced), and buys a fully collateralized put or put spread for the quantity received. If any leg fails a constraint, the whole transaction reverts.

Users can authorize orders with an **ML-DSA-65 (FIPS 204) smart account**, verified on-chain by the Protocol 30 host function and bounded by a trading policy. A **LayerZero V2** gateway lets the same orders arrive as authenticated intents from Arbitrum Sepolia.

> **Status:** testnet hackathon build. TESTUSD and TGOLD are test tokens with no value. XAU prices come from **FIXTURE** oracles operated by the deployer key. Nothing here is a financial product, has regulatory approval, or should hold real funds. See [docs/LIMITATIONS.md](docs/LIMITATIONS.md).

## What works today (verified on Stellar testnet)

| Feature | Status | Evidence |
|---|---|---|
| Atomic Protected Order: escrow, AMM spot buy and put-spread fill in one tx | ✅ testnet | tx `ad89dc93…f442` |
| ML-DSA-65 smart account authorizing a Protected Order (2.63M CPU per `__check_auth`) | ✅ testnet | tx `9214669e…a199` |
| Network rejects a tampered ML-DSA signature, a wrong key, and a validly signed policy violation | ✅ testnet (simulation rejections) | `deployments/testnet-evidence.json` |
| Option lifecycle: offer, fill, expiry observation, settle, claim (buyer and writer) | ✅ testnet | settle `4d615845…7987`, claims `be6a284e…`, `a59f9f84…` |
| Oracle guard: freshness, quorum, deviation filter, asset/feed identity, decimals, resolution | ✅ unit tests + live (rejects stale feeds) | Dashboard |
| Spot market, limit and stop-loss orders with permissionless keeper execution | ✅ contracts + UI | unit tests; UI |
| LayerZero V2 Stellar gateway OApp deployed against the real Stellar EndpointV2 | ✅ deployed | `CDV7TJXI…QRPG` |
| EVM intent gateway (Arbitrum Sepolia) | ✅ deployed, peered with the Stellar gateway | `0x0d9754Ae90395A2D878ed84389D233275cCa25D6` |
| Cross-chain round trip: Arbitrum Sepolia intent → LayerZero → Stellar delivery → test-escrow funding → atomic spot + option execution → LayerZero ACK → Arbitrum status `Executed` | ✅ testnet, twice. Run 1: the default executor ran out of budget on Stellar, so the verified message was executed via permissionless `lz_receive`. Run 2 (gas raised to 400 000): fully automatic LayerZero delivery both ways | `deployments/crosschain-evidence.json` |
| USDT0 | ❌ not integrated: USDT0 is mainnet-only, and no stand-in is called USDT0 | — |
| Matrixdock XAUm, real gold feeds | ❌ not verified; TGOLD and FIXTURE oracles stand in | [INTEGRATION_MATRIX](docs/INTEGRATION_MATRIX.md) |

Cross-chain funding on testnet uses the **pre-funded test escrow** model: *message delivery is the thing demonstrated; token transfer is simulated or pre-funded*.

## Repository

```
contracts/stellar/        Soroban workspace (soroban-sdk 30.0.0)
  crates/math             integer option math (payoffs, collateral, premium, fees, median/deviation)
  crates/types            shared contract types, SEP-40 client, oracle guard
  crates/testkit          test helpers
  contracts/registry      instrument registry + oracle policies (rejects crypto options)
  contracts/options_market fully collateralized puts / put spreads
  contracts/order_engine  spot/limit/stop + atomic Protected Orders, adapter allow-list
  contracts/smart_account ML-DSA-65 custom account with trading policy and timelocked recovery
  contracts/test_amm      constant-product TEST AMM (swap adapter)
  contracts/fixture_oracle SEP-40 FIXTURE oracle (labelled test price source)
contracts/stellar-lz/     LayerZero workspace (soroban-sdk 25.1.1, pinned by LayerZero's OApp libs)
  gateway                 SIDERIQ gateway OApp: receive intents, fund, hand to engine, ACK
  vendor/layerzero        vendored LayerZero Stellar OApp/endpoint crates (MIT, upstream commit pinned)
contracts/evm/            Hardhat: SideriqIntentGateway (OApp) + SideriqCodec
packages/sdk/             TypeScript SDK: ML-DSA signer, payload codec, payoff math
apps/web/                 Next.js app (8 pages)
scripts/                  deploy, seed, keeper, demo and wiring scripts
deployments/              public contract IDs and evidence (no secrets)
docs/                     architecture, financial model, threat model, runbook, ...
```

## Prerequisites

- Rust 1.96.0 with the `wasm32v1-none` target (pinned in `rust-toolchain.toml`)
- Stellar CLI 30.0.1
- Node ≥ 22.12 (developed on Node 24) and npm (workspaces; no pnpm)
- [Freighter](https://freighter.app) set to **Testnet** to use the web app

## Commands

```bash
npm install                 # all JS workspaces (root .npmrc sets legacy-peer-deps)
npm test                    # Rust (both workspaces) + SDK + EVM tests
npm run build:contracts     # build all Soroban wasm
npm run build               # SDK + web production build
./scripts/check-abi.sh      # gateway<->engine ABI mirror check (cross-SDK)

npm run deploy:testnet      # idempotent testnet deployment → deployments/testnet.json
npm run seed:testnet        # mint test tokens, AMM liquidity, FIXTURE prices, offers
npm run keeper:fixture      # post FIXTURE XAU prices every 5 min (needed for fresh quotes)
npm run demo:mldsa          # on-chain ML-DSA demo (positive + 3 negative cases)
npm run deploy:evm          # Arbitrum Sepolia gateway (needs EVM_DEPLOYER_KEY)
npm run submit:evm          # send a Protected Order intent from Arbitrum Sepolia
npm run keeper:crosschain -- 0x<orderId>   # fund, execute, ACK on Stellar
npm run deliver:lz -- 0x<src tx>           # permissionless lz_receive for a verified message

npm run demo                # start the web app at http://localhost:3000
```

**Demo start:** `npm install && npm run keeper:fixture` in one terminal, then `npm run demo` in another, then open http://localhost:3000. The contracts are already deployed on testnet (addresses below). You only need to redeploy if you want your own instance. The step-by-step script is in [docs/DEMO_RUNBOOK.md](docs/DEMO_RUNBOOK.md).

Test totals at the time of writing are 93 passing:

| Suite | Tests |
|---|---|
| math | 14 (includes proptests) |
| registry | 9 |
| options_market | 21 (includes a randomized conservation property) |
| order_engine | 14 |
| smart_account | 13 |
| gateway | 10 |
| SDK | 6 |
| EVM | 6 |

## Testnet deployment (Stellar testnet, protocol 30)

| Contract | Address |
|---|---|
| Registry | `CCIQVCBD23KLQZHFPHHPZ6E3HN2QOWOVMEW5VABMHY5AFIMXUL7CJMQJ` |
| Options market | `CCKMGEPZYPJXBX4FIYFB5KEV7UV4HLP7PIMBGJ5WM3NCSU4ROSRM6D6V` |
| Order engine | `CC5CF72Q2DO75777PQGGWPB3EBLGZLFOQEWCBKAC4A6U7NS26AWRJBZ3` |
| TEST AMM | `CACEI2DB6ZPVSDP3EJGYM5HEZCCD3YLICZH6JYC7KSJI6SE5BE4F6R7B` |
| SIDERIQ LayerZero gateway | `CDV7TJXIF6GD5VWOIPSJH4LDSVTN4EMQ7YWPD7PUQWRUHWG6D2YVQRPG` |
| LayerZero EndpointV2 (Stellar testnet, EID 40600) | `CALTBA5S6GRJEHAXFP45LGGLKWWAF7HTZCPNUBUJF2HWWRRLQNV35AIV` |
| FIXTURE oracle A / B | `CDJSVVHE…NWM5` / `CDAVEYN6…XGKR` |
| TESTUSD (SAC) | `CCK4KJGLGAKSZ55VWBZON7NG4TMDGRMDHQI2O6O6QMT5VYQ2JYBON664` |
| TGOLD (SAC) | `CCMP2RXFRXCW5A772VQK5ATTEDYLZMXKNXSOGBA3E6LCSLA4ZNL24IBM` |
| Demo ML-DSA smart account | `CD5JQO7HKNBBVFZVVKFBFB4RRQ76NE57MVLASKFRQMOZNLVJ6KX7G5G2` |

Full IDs are in [deployments/testnet.json](deployments/testnet.json), and every transaction hash is in [deployments/testnet-evidence.json](deployments/testnet-evidence.json).

## Mocks, fixtures and stand-ins (all labelled in the UI)

| Item | What it is | Why |
|---|---|---|
| TESTUSD | Classic test asset + SAC, issued by a test key | USDT0 has no official testnet deployment |
| TGOLD | Classic test asset + SAC, "1 unit = 1 oz reference (test)" | Matrixdock XAUm identity and testnet availability not verified |
| FIXTURE oracles A/B | SEP-40 contracts whose prices the deployer sets | No verified XAU/USD feed on Stellar testnet |
| TEST AMM | Constant-product pool seeded by the deployer | Stand-in swap adapter; a live DEX adapter is not integrated |
| Cross-chain funding | Keeper funds intents from a TESTUSD test escrow (`fund_intent`) | No token bridge on testnet; message delivery is what is shown |

## Security summary

- **No unrestricted server key over user funds.** Admin keys can pause, set fees (capped at 5%), list instruments and withdraw *protocol fees only*. Collateral, escrow and credits can only reach their owners. Solvency (balance ≥ liabilities) is asserted after every funds-moving call.
- **ML-DSA scope.** ML-DSA-65 protects authorization of the smart account's operations. It does **not** make Stellar consensus, Ed25519 fee-payer accounts, EVM accounts, LayerZero DVNs, issuer keys, oracles or the app as a whole post-quantum secure.
- Secrets are never committed (`.gitignore` covers `.env*`, `.secrets/`), and no admin key is exposed via `NEXT_PUBLIC_*`.

Details are in [THREAT_MODEL](docs/THREAT_MODEL.md).

## Third-party code and baseline

All SIDERIQ code was written during the hackathon. Third-party components are:

- LayerZero Stellar OApp/endpoint crates, vendored under `contracts/stellar-lz/vendor/layerzero`. MIT, upstream commit `02ccabdc1a9b011a42777fa94a54460ddf0fb445`.
- `@layerzerolabs/oapp-evm` 0.4.1 and OpenZeppelin 5.6.1 (EVM).
- soroban-sdk 30.0.0 / 25.1.1.
- `@stellar/stellar-sdk` 17.4.0, `@noble/post-quantum` 0.8.0, `ml-dsa` 0.1.3 (Rust tests only).
- Next.js 16, React 19, Tailwind 4, ethers 6, Freighter API 6.

See [docs/HACKATHON_CONTRIBUTIONS.md](docs/HACKATHON_CONTRIBUTIONS.md).

## Docs

[Architecture](docs/ARCHITECTURE.md) · [Integration matrix](docs/INTEGRATION_MATRIX.md) · [Financial model](docs/FINANCIAL_MODEL.md) · [Threat model](docs/THREAT_MODEL.md) · [Demo runbook](docs/DEMO_RUNBOOK.md) · [Limitations](docs/LIMITATIONS.md) · [Hackathon contributions](docs/HACKATHON_CONTRIBUTIONS.md) · [Spec](docs/SPEC.md)

## License

Apache-2.0. Vendored LayerZero code remains MIT; see its LICENSE file.
