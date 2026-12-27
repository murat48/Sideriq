# Threat model

Scope: the Soroban contracts, the EVM intent gateway, the TypeScript SDK and the web app on **testnet**. Nothing here has been audited.

## Assets

User escrow in the order engine, writer collateral and credits in the options market, smart-account balances, protocol fees, and the integrity of cross-chain intents.

## Trust assumptions

| Party | Trusted for | Not trusted for |
|---|---|---|
| Registry admin | Listing instruments and oracle policies, upgrading the registry | Moving any user funds. Changing terms of existing offers, which snapshot their oracle policy |
| Options market admin | Pause (new offers and fills only), fee ≤ 5%, withdrawing accrued fees | Collateral, credits, filled terms. The contract is not upgradeable |
| Order engine admin | Adapter allow-list, gateway address, pause | Escrow. Outputs always go to the order owner; adapters are balance-checked |
| Auto-buy admin | Adapter allow-list, pause, withdrawing collected fees | Deposits. `stop` works while paused; each run is bounded by the owner's signed terms and checked against the reference price and balances |
| Auto-switch admin | Adapter allow-list, pause, withdrawing collected fees | Deposits. `cancel` and `expire` work while paused and return the token deposited, whatever the registry says later; `execute` pays the owner only |
| Shared-gain contract (`gain_share`) | Nobody: it has no admin, pause, fee or upgrade | `settle` and `claim` are permissionless; the caller chooses neither the price nor the receiver. A listing is in percent and starts at the guarded price of the moment it is accepted, so waiting for the price to move first gains nothing; the accepting side signs the most it will lock. A price move seen before the oracle records it is still an advantage of seconds to minutes. The registry admin can stop new listings and acceptances for an asset, not change or block a running deal |
| Oracle feeds | Expiry and reference prices within the guard's quorum and deviation bounds | With `min_sources ≥ 2`, a single feed cannot set the price |
| Price relay operator (one key; TGOLD, TSILVER, TBOND) | **Those prices**, within 10% per 5-minute step. For TGOLD it posts two sources that must agree, but it posts both | — |
| Reflector FX (testnet; TEUR, and TGOLD guarantees sold before 2026-12-24) | **The price**: one source, so the guard cannot cross-check it | — |
| FIXTURE oracle admin (testnet, offers #1–#2 only) | **Everything about the price**: it is a fixture | — |
| Soroswap / Aquarius contracts | Executing swaps they are called with | Output amounts: the engine measures its own balance deltas against `min_out` and the limit |
| LayerZero OFT (TESTUSD) | Crediting the bridged amount to the gateway before `lz_compose` | Opening orders by itself: the gateway accepts a compose only from the configured OFT, and opens an order only if `composeFrom` is its EVM peer |
| LayerZero DVNs/executor | Delivering authentic messages from the configured peer | Funds. Intents cannot spend a Stellar user's balance |
| Keeper | Liveness (execute, settle, fund_intent, send_ack) | Correctness. Every keeper action is permissionless and fully checked on-chain |

## Threats and mitigations

| # | Threat | Mitigation | Residual |
|---|---|---|---|
| T1 | Server or admin key drains user funds | No admin path moves collateral, escrow or credits; fees only. Per-token solvency is asserted after each funds-moving call | Registry upgrade could list a malicious instrument for **new** offers. Existing offers are protected by the snapshot |
| T2 | Malicious or buggy swap adapter | Allow-list; engine checks its own balance deltas, `min_out` and the limit with exact integer math; atomic revert (tested with a lying adapter) | Adapter price quality is bounded only by the user's limit and min-out |
| T3 | Oracle manipulation or stale price | Freshness (`max_age`), future-skew bound, decimals and resolution must match metadata, asset identity, quorum `min_sources`, deviation filter, median, deterministic expiry record | TGOLD has two sources posted by one operator key; the other instruments have one source, so there is no cross-feed check. Reflector's 24 h history and weekday-only XAU can leave a position unsettleable; it then voids and refunds the premium |
| T4 | Settlement timing games | Settle only after `expiry + 2 × resolution`; walk-back observation; the caller cannot choose the record; void fallback after `void_after` | A coordinated oracle outage triggers void (premium refund), by design |
| T5 | ML-DSA signature forgery or replay | On-chain `ml_dsa_65_verify`; message binds the Soroban payload (network, nonce, expiry, invocation tree) **and** the account address; FIPS 204 context string | Relies on ML-DSA-65's security and the correctness of the host implementation |
| T6 | Compromised session, valid signature misused | Policy: call allow-list, recipient allow-list, per-tx and per-day spend limits (on-chain rejection demonstrated on testnet) | Within policy limits a compromised key can still trade badly |
| T7 | Lost owner key | Recovery key (ML-DSA) with a timelock of at least 24 h; the owner can cancel | If both keys are lost, funds are lost |
| T8 | Cross-chain spoofing | Only the endpoint may call `lz_receive`; the peer is checked per EID; cancel requires the same origin (`src_eid`, sender) as the order | Depends on LayerZero DVN security; DVN and executor defaults are unverified (see INTEGRATION_MATRIX) |
| T9 | Replayed or duplicated LZ messages | GUID dedupe; duplicate order ID rejected (code 20); EVM ACK status is monotonic | — |
| T10 | Malformed message blocks the channel | Decoder never panics; the message is recorded as rejected with a code; EVM validates before sending | — |
| T16 | Forged OFT funding (compose from someone else's OFT send) | `lz_compose` requires `from == configured OFT` and clears the compose at the endpoint (no replay); an order is opened only when `composeFrom == peer(src_eid)`; otherwise the credit is refunded to the Stellar owner the payload names. Duplicate order IDs, under-funding, past deadline and engine failures also refund | Undecodable payloads strand the credit in the gateway (`stranded()`), with no admin path to move it |
| T17 | Gateway keeps or loses OFT credits | Balance check at the end of `lz_compose`: every unit received is either in the engine escrow, refunded, or counted as stranded | — |
| T11 | Cross-chain refund race | No time-based source refund; cancel is a message; refunds happen on Stellar to the Stellar owner; ACK reports the outcome | A lost ACK leaves the EVM mirror stale. The Stellar state is canonical and queryable |
| T12 | Crypto options sneaked in | Registry rejects `options_enabled` for non-RWA classes; market and engine re-check `AssetClass::Rwa` | — |
| T13 | Rounding exploits | Conservative rounding (see FINANCIAL_MODEL), telescoping slices, property tests | — |
| T14 | Frontend key exposure | No secrets in `NEXT_PUBLIC_*`; ML-DSA secret stays in the tab (localStorage, testnet demo only); the user's wallet (via Stellar Wallets Kit) holds the Ed25519 key | localStorage is readable by any script on the origin (XSS risk). Production needs a hardware or OS keystore |
| T18 | EVM-key account: signature replay or forgery | EIP-712 digest binds the Soroban payload (network, nonce, expiry ledger, invocation tree) and the account's C-address; `secp256k1_recover` plus an owner-address comparison; the policy bounds what even a valid signature can do (tested on testnet: another key's signature is rejected) | MetaMask shows the payload as an opaque 32-byte hash, so the user cannot see what they authorise in the wallet itself; they rely on the SIDERIQ page. No recovery key: losing the Ethereum key loses the account |
| T19 | Browser fee key (EVM-account mode) | A throwaway friendbot-funded key in localStorage pays fees only; it is not a signer of the account | An attacker with the key can waste its test XLM. Testnet only; production needs a sponsor or relayer |
| T20 | Relayed prices (TGOLD, TSILVER, TBOND) | The relay contract records its source and caps each step at 10%; the relayer skips stale data and > 5% moves; the registry's freshness guard rejects data older than 15 min; options and engine cannot read a price the guard rejects | One operator key. A compromised key (or, for TSILVER and TBOND, a compromised source) can move the price by up to 10% per 5 minutes, which can trigger stop-losses and switch orders or shift option settlement. Testnet stand-in only; mainnet needs a multi-source oracle |
| T15 | Signer secrets in repo or logs | `.secrets/` and `.env*` are gitignored; scripts read keys from the Stellar CLI keystore and never print them | Local machine security |

## What ML-DSA does *not* cover

Stellar consensus, Ed25519 transaction source and fee-payer accounts, EVM accounts, LayerZero DVNs and executors, token issuer keys, USDT0, oracle signers, RPC and TLS transport, and the web app's supply chain. SIDERIQ never claims the whole system is quantum-safe.

## Known gaps

- No external audit, and no formal verification.
- Under-provisioned executor gas leaves verified messages undelivered (observed once at 200 000). Liveness can be restored by anyone calling `lz_receive`, and the keeper does so for funded orders; safety is unaffected.
- Executor budgets (400 000 for gateway messages, 3 000 000 / 4 000 000 for OFT `lz_receive` / `lz_compose`) come from measurement, not from LayerZero documentation. Heavier messages may need more.
- The live XAU price has a single source. FIXTURE oracles (old offers) and the TEST AMM are single-operator test infrastructure, and the Soroswap/Aquarius TESTUSD/TGOLD pools hold only our own liquidity.
