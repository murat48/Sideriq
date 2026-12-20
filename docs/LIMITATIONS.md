# Limitations

SIDERIQ is a hackathon build on public testnets. Read this before drawing conclusions from the demo.

## Not production

- **Unaudited.** Do not use it with real funds. No mainnet deployment exists and none is planned without an audit and explicit authorization.
- **Not a regulated product.** No license, approval or eligibility assessment exists for options, RWAs or any jurisdiction. Tokenized RWAs typically carry issuer-defined holder restrictions that SIDERIQ does not enforce beyond the instrument's metadata.

## Test stand-ins

- **TESTUSD** is a test asset, not USDT0. USDT0 is mainnet-only, and no stand-in is named or styled as USDT0.
- **TGOLD** is a test asset, not Matrixdock XAUm. It has no backing, redemption or value.
- **XAU prices come from FIXTURE oracles** that the deployer key sets (`npm run keeper:fixture`). The guard code is real, but feed independence is not: both feeds share one operator.
- **TEST AMM** is a deployer-seeded constant-product pool, not a live DEX. No AXIS, Soroswap, Aquarius or SDEX adapter is integrated.

## Cross-chain

- The Stellar gateway is deployed against the real LayerZero EndpointV2 on Stellar testnet.
- The **EVM gateway is not yet deployed**, because the deployer wallet needs Arbitrum Sepolia ETH. The round trip (intent → Stellar → ACK) has therefore **not** been demonstrated on-chain.
- Once it runs, what it demonstrates is **message delivery; token transfer is simulated or pre-funded**. Intents carry `fundingRef = 0`, and the Stellar side is funded from a TESTUSD test escrow by `fund_intent`.
- Executor gas for Stellar `lz_receive` defaults to 200 000 (`LZ_STELLAR_GAS`), because LayerZero's docs give conflicting guidance. DVN and executor defaults for the 40231↔40600 pathway were not independently verified.
- There is no cross-chain atomicity. Only the Stellar-local spot + option execution is atomic.

## Post-quantum scope

ML-DSA-65 protects **authorization of smart-account operations** only. Transactions are still submitted and fee-paid by Ed25519 accounts, and Stellar consensus, LayerZero, EVM and oracles are not post-quantum. The browser stores the demo ML-DSA secret key in localStorage. That is acceptable for testnet only.

## Product scope

- Puts and put spreads only. No calls (covered calls are P1), no early exercise, no secondary market for positions.
- Premiums are writer-quoted firm offers. There is no pricing model or market making.
- One RWA instrument (TGOLD). The registry is generic, but no second RWA adapter is configured.
- Stop-loss is a trigger, not a guaranteed exit price.
- RPC event history in the Activity page is limited to the RPC retention window.
- The web app has no indexer, so lists scale linearly with on-chain counts (fine for a demo).
