# Hackathon contributions

All SIDERIQ code in this repository was written during *Stellar Hacks: Full Orbit 2026*, starting from an empty repository whose only file was the project specification (now `docs/SPEC.md`). No pre-existing personal project code was reused.

## Written for SIDERIQ

| Area | Files |
|---|---|
| Option and order math (integer, conservative rounding, telescoping collateral, median and deviation aggregation) | `contracts/stellar/crates/math` |
| Shared types, SEP-40 client, oracle guard with deterministic expiry observation | `contracts/stellar/crates/types` |
| Registry (RWA-only options, policy validation, feed metadata checks) | `contracts/stellar/contracts/registry` |
| Options market (offers, partial fills, settlement, void fallback, credits, solvency invariant) | `contracts/stellar/contracts/options_market` |
| Shared gain (an owner lists an asset; a floor is paid for with half of a gain above a balanced first part; both sides fully collateralised, no admin, no fee) | `contracts/stellar/contracts/gain_share` |
| Order engine (spot, limit and stop orders; atomic Universal Protected Order; adapter balance checks; remote orders) | `contracts/stellar/contracts/order_engine` |
| ML-DSA-65 smart account (policy engine, rolling spend limits, timelocked recovery) | `contracts/stellar/contracts/smart_account` |
| TEST AMM adapter, FIXTURE SEP-40 oracle | `contracts/stellar/contracts/{test_amm,fixture_oracle}` |
| Soroswap and Aquarius swap adapters (router/pool calls with pre-authorized nested transfers, balance-delta measurement) | `contracts/stellar/contracts/{soroswap_adapter,aquarius_adapter}` |
| LayerZero gateway OApp on Stellar (intent store, GUID idempotency, non-panicking rejects, test funding, OFT compose funding with refund/strand rules, ACKs), cross-SDK ABI mirror | `contracts/stellar-lz/gateway` |
| TESTUSD OFT wrapper crate (deploys the vendored LayerZero OFT unchanged) | `contracts/stellar-lz/testusd-oft` |
| EVM intent gateway OApp (message-only and OFT-funded intents), payload codec, TESTUSD OFT | `contracts/evm/src` |
| Payload v1 format and shared vector across Rust, Solidity and TS | `*/vector_order_v1.hex`, codecs |
| TypeScript SDK: ML-DSA signer for Soroban auth entries (incl. Protocol 30 AddressV2), codec, payoff math | `packages/sdk` |
| Web app (8 pages, multi-wallet via Stellar Wallets Kit, in-browser ML-DSA signing, live contract reads) | `apps/web` |
| Deployment, seeding (incl. Soroswap/Aquarius pools and Reflector-based offers), FIXTURE keeper, ML-DSA demo, LZ and OFT wiring, OFT bridge, manual `lz_receive`/`lz_compose` delivery, cross-chain keeper, ABI check | `scripts/`, `contracts/evm/scripts` |
| Documentation | `README.md`, `docs/*`, `AGENTS.md` |

## Third-party code

| Component | License | Use |
|---|---|---|
| LayerZero Stellar `oapp`, `oapp-macros`, `common-utils`, `common-utils-macros`, `endpoint-v2`, `oft-core`, `oft` (monorepo-external @ `02ccabdc1a9b011a42777fa94a54460ddf0fb445`) | MIT | Vendored in `contracts/stellar-lz/vendor/layerzero`. Changes: tests removed, dev-dependencies and profiles stripped, paths rewritten (see the vendor README) |
| `@layerzerolabs/oapp-evm` 0.4.1, `@layerzerolabs/oft-evm` 4.0.1, `@layerzerolabs/lz-evm-*` 3.0.168 | MIT / LZ terms | EVM OApp and OFT base contracts |
| Reflector oracle, Soroswap, Aquarius (testnet deployments) | — | Called on testnet, not vendored or modified |
| OpenZeppelin Contracts 5.6.1 | MIT | Ownable (via OApp) |
| soroban-sdk 30.0.0, 25.1.1 | Apache-2.0 | Contracts |
| `ml-dsa` 0.1.3 (RustCrypto) | Apache-2.0 / MIT | Rust test-only signer |
| `@noble/post-quantum` 0.8.0, `@noble/hashes` 2.5.1 | MIT | ML-DSA signing in JS |
| `@stellar/stellar-sdk` 17.4.0 | Apache-2.0 | Stellar client |
| `@creit.tech/stellar-wallets-kit` 2.8.0 | MIT | Multi-wallet connection and signing |
| Next.js 16, React 19, Tailwind CSS 4, ethers 6, Hardhat 2.30 | MIT | App and tooling |

## Not claimed

- No claim of being "first", and no claim of whole-system quantum safety.
- No claim of a USDT0 or Matrixdock XAUm integration. The Reflector, Soroswap and Aquarius integrations are testnet-only, with one oracle source and pools seeded by us (see INTEGRATION_MATRIX).
- The cross-chain round trip is claimed only as recorded in `deployments/crosschain-evidence.json`, including the fact that the first message-only delivery and the first OFT-funded delivery (`lz_receive` and `lz_compose`) were executed manually.
