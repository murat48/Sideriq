# Limitations

SIDERIQ is a hackathon build on public testnets. Read this before drawing conclusions from the demo.

## Not production

- **Unaudited.** Do not use it with real funds. No mainnet deployment exists and none is planned without an audit and explicit authorization.
- **Not a regulated product.** No license, approval or eligibility assessment exists for options, RWAs or any jurisdiction. Tokenized RWAs typically carry issuer-defined holder restrictions that SIDERIQ does not enforce beyond the instrument's metadata.

## Test stand-ins

- **TESTUSD** is a test asset, not USDT0. USDT0 is mainnet-only, and no stand-in is named or styled as USDT0.
- **TGOLD** is a test asset, not Matrixdock XAUm. It has no backing, redemption or value.
- **XAU prices come from one real source.** The TGOLD policy reads XAU/USD from the Reflector FX testnet oracle with `min_sources = 1`. We could not verify a second independent XAU feed on Stellar testnet, so the quorum and deviation logic is exercised by unit tests, not by live feeds. TGOLD itself is still a test token; the Reflector price is a reference, not a redemption value.
- **Reflector publishes XAU on weekdays only.** Over a weekend the 15-minute freshness check fails, so spot quotes, stop triggers and settlement reject. The seed script only creates expiries on weekdays.
- **Reflector keeps 24 hours of history.** An option must be settled within about 24 h of its expiry (expiry + 2 × resolution ≤ settle time ≤ expiry + ~24 h). If nobody settles in that window, the expiry price can no longer be read and the position voids after `void_after` (premium refunded), by design.
- **Offers #1–#2 keep their FIXTURE policy.** Offers snapshot the oracle policy at creation, so these two still read the deployer-set FIXTURE oracles (`npm run keeper:fixture`). All offers created after the switch use Reflector.
- **DEX liquidity is ours.** Soroswap and Aquarius are real testnet contracts, but the TESTUSD/TGOLD pools and their liquidity were created by the deployer, and prices in them move only with our own trades. The TEST AMM is still allow-listed.
- **SDEX is not integrated, and cannot be inside a Protected Order.** Classic path payments are Stellar operations, not contract calls. A Soroban contract cannot invoke them, so they cannot be an atomic leg next to the option fill.
- **AXIS** is not integrated.

## Cross-chain

- The Stellar gateway is deployed against the real LayerZero EndpointV2 on Stellar testnet.
- **Two funding paths.** `submitFundedIntent` moves the escrow as TESTUSD through a LayerZero OFT (Arbitrum mint/burn ↔ Stellar lock/unlock) with the order as compose payload; this round trip was demonstrated twice on testnet. The older `submitIntent` path is message-only (`fundingRef = 0`) and is funded on Stellar from a TESTUSD test escrow by `fund_intent`.
- **TESTUSD is not USDT0.** The OFT is the mechanism USDT0 uses, applied to a test token with no value. Its Stellar side is a lock/unlock adapter over the TESTUSD SAC, so the TESTUSD that can leave Stellar is bounded by what was locked.
- **Executor budgets were found by measurement.** On Stellar, the executor "gas" option acts as a fee budget in stroops. Gateway messages fit 400 000. The OFT `lz_receive` needed ~2.75M and `lz_compose` ~2.99M, so the first funded run was delivered through the permissionless entrypoints (`lz-deliver.ts` with `RECEIVER=testusd_oft`, `lz-compose.ts`). After raising the OFT options to 3 000 000 / 4 000 000, the second funded run was delivered automatically. Heavier messages may need more.
- **Funds can be stranded, not lost.** If a compose arrives from an untrusted `composeFrom`, the tokens are refunded to the payload's Stellar owner. If the payload cannot be decoded, the tokens stay in the gateway and are counted in `stranded()`; there is no admin path to move them.
- The first message-only round trip needed a manual `lz_receive` at gas 200 000; the second, at 400 000, was automatic.
- The keeper (`fund_intent`, `execute`, `send_ack`) is a script, not a hosted service.
- There is no cross-chain atomicity. Only the Stellar-local spot + option execution is atomic.

## Post-quantum scope

ML-DSA-65 protects **authorization of smart-account operations** only. Transactions are still submitted and fee-paid by Ed25519 accounts, and Stellar consensus, LayerZero, EVM and oracles are not post-quantum. The browser stores the demo ML-DSA secret key in localStorage. That is acceptable for testnet only.

## Product scope

- Puts and put spreads only. No calls (covered calls are P1), no early exercise, no secondary market for positions.
- Premiums are writer-quoted firm offers. There is no pricing model or market making.
- One RWA instrument (TGOLD). The registry is generic, but no second RWA instrument is configured.
- Stop-loss is a trigger, not a guaranteed exit price.
- RPC event history in the Activity page is limited to the RPC retention window.
- The web app has no indexer, so lists scale linearly with on-chain counts (fine for a demo).
