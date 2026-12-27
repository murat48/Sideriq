# Architecture

## Components

```
                         Arbitrum Sepolia (EID 40231)                         Stellar testnet (EID 40600)
                ┌──────────────────────────────────┐   LayerZero V2   ┌───────────────────────────────────────────┐
 EVM wallet ───▶│ SideriqIntentGateway (OApp)       │ ───────────────▶ │ SIDERIQ gateway OApp (soroban-sdk 25.1.1)  │
                │  submitIntent / requestCancel     │  ORDER / CANCEL   │  __lz_receive: dedupe by GUID, decode,     │
                │  submitFundedIntent ──▶ TESTUSD   │  OFT + compose    │  record or reject; lz_compose (OFT-funded);│
                │  OFT (mint/burn) ═══════════════════════════════════▶│  fund_intent (test escrow); send_ack       │
                │  holds NO funds                   │ ◀─────────────── │  Stellar TESTUSD OFT: lock/unlock          │
                │  monotonic ACK state              │        ACK        └──────────────┬────────────────────────────┘
                └──────────────────────────────────┘                                  │ create_remote_order
                                                                                       ▼
 Wallet (Ed25519) ────┐                       ┌─────────────────────────────────────────────────────────────────┐
                      ├── create_order /      │ OrderEngine (soroban-sdk 30)                                       │
 ML-DSA smart account ┘   protected_buy  ───▶ │  escrow → [adapter swap, balance-delta verified] → [options fill] │
  (__check_auth: ML-DSA-65                    │  Buy / Sell / StopLoss / Protected; permissionless execute         │
   + trading policy)                          └───────┬──────────────────────────┬───────────────────────────────┘
                                                      │ swap_exact_in            │ fill_offer(payer=engine, owner=user)
                                                      ▼                          ▼
                                ┌────────────────────────────┐     ┌────────────────────────────────────────────┐
                                │ adapters: Soroswap router,  │     │ OptionsMarket                                │
                                │ Aquarius pool, TEST AMM     │     │  offers (writer collateral locked up front)  │
                                └────────────────────────────┘     │                                              │
                                                                   │  positions, settle (oracle guard), credits   │
                                                                   └────────────────┬───────────────────────────┘
                                                                                    │ observe_at / observe_spot
                                          ┌─────────────────────────────────────────▼──────────────────────────┐
                                          │ Registry: instruments, AssetClass (options only for Rwa), OraclePolicy│
                                          │ SEP-40 feeds (price relays, Reflector FX; FIXTURE for #1–#2): age…    │
                                          └──────────────────────────────────────────────────────────────────────┘
```

### Why two Rust workspaces

LayerZero's Stellar OApp libraries pin `soroban-sdk` 25.1.1. The ML-DSA host function (`env.crypto().ml_dsa_65_verify`) only exists in `soroban-sdk` 30. The gateway therefore lives in `contracts/stellar-lz` (SDK 25) and calls the engine (SDK 30) through **mirrored contract types**. Soroban encodes contract types by field and variant *name*, so a mirror is wire-compatible as long as the names and field types match exactly. `scripts/check-abi.sh` compares the two contract specs and fails on any drift.

## Contracts

| Contract | Responsibility | Admin powers (cannot touch user funds) |
|---|---|---|
| `registry` | Instruments (token, decimals, class, issuer identity, restrictions), oracle policy, risk caps; `spot_price` runs the oracle guard | list/disable instruments, two-step admin transfer, upgrade |
| `options_market` | Offers, fills, positions, settlement, void fallback, credits, claims; solvency asserted after each funds-moving call | pause, fee ≤ 500 bps, withdraw **accrued fees only**; not upgradeable |
| `order_engine` | Escrowed orders; atomic Protected Orders; adapter allow-list; gateway-only `create_remote_order` | pause, adapter allow-list, set gateway |
| `auto_buy` | Prepaid buy plans: at most one run per interval buys spot, a put for the same quantity if the owner asked for one (`with_put`) and an optional take-profit order in the engine, or a switch order in `auto_switch` when the plan names a second asset (`then_buy`), all owned by the plan owner. 0.2% fee inside the daily amount | pause (never blocks `stop`), adapter allow-list, withdraw collected fees; the rate is immutable |
| `smart_account` | ML-DSA-65 custom account; per-context policy; timelocked recovery | none (self-administered by the owner key) |
| `evm_account` | Custom account owned by a 20-byte Ethereum address; EIP-712 signatures checked with `secp256k1_recover`; same per-context policy as `smart_account` | none (self-administered by the Ethereum key) |
| `evm_account_factory` | Deploys one `evm_account` per Ethereum address at a deterministic address (salt = the address); `deploy` is permissionless and idempotent | none (wasm hash and default policy fixed at construction) |
| `test_amm` | Constant-product pool implementing the `SwapAdapter` interface | liquidity management (test venue) |
| `soroswap_adapter` | Stateless `SwapAdapter` over the Soroswap router (`swap_exact_tokens_for_tokens`); the nested router transfer is pre-authorized with `authorize_as_current_contract`; returns the measured output | none (router fixed at construction) |
| `aquarius_adapter` | Stateless `SwapAdapter` that picks the best of up to 4 Aquarius pools (`router.get_pools`) and swaps on the pool directly | none (router fixed at construction) |
| `fixture_oracle` | SEP-40 FIXTURE source with aligned, non-future timestamps | sets prices (it is a fixture) |
| `auto_switch` | Orders that sell one RWA and buy another in one transaction when the reference price reaches the owner's trigger; both trades bounded against the reference price; `create_for` lets a payer (an `auto_buy` plan) fund an order that belongs to the owner; `cancel` by the owner, `expire` by anyone after the deadline, both returning the deposit | pause (never blocks `cancel` or `expire`), adapter allow-list, withdraw collected fees; the rate is immutable (0.2% of the sale) |
| `gain_share` | A floor without a premium. The owner lists `qty` of an RWA (locked) with four percentages: the loss carried alone, the other side's part of a deeper fall, the gain kept alone, and the other side's part (≤ 50%) of a larger gain; `accept` reads the guarded price, fixes the floor and the price above which a gain is shared, and locks that part of `qty × floor` in dollars of the other side; at expiry the owner is paid a fall, or the other side its share of a rise, in the asset. The percentages mean that a waiting listing cannot go stale. `accept` transfers the signed `max_lock` and returns the rest at once, because a smart account signs an exact amount before the price is known. Oracle policy snapshotted at listing; void returns both deposits; credits per account and token | none (no admin, no fee, not upgradeable) |
| `relay_oracle` | SEP-40 price relay for a named off-chain source (`source()`): aligned, increasing, non-future timestamps; each step bounded by `max_step_bps` | posts prices (single operator; one instance per source: two for TGOLD, one each for TSILVER and TBOND) |
| `gateway` (LZ) | OApp receive and send; intents; OFT compose funding; test funding; ACKs | owner: peers, enforced options, engine address, OFT address. No path moves credits, escrow or stranded tokens |
| `testusd_oft` (LZ) | Vendored LayerZero OFT, `LockUnlock` over the TESTUSD SAC | OFT owner: peers, enforced options |

## Universal Protected Order: one transaction

1. `protected_buy(owner, instrument, terms, adapter, offer_id, deadline)` with `owner.require_auth()`. For a smart account this triggers `__check_auth`, which verifies the ML-DSA signature and checks every auth context against the policy.
2. The engine creates the order and escrows `spot_amount_in + max_premium` of the settlement token from the owner. It verifies its balance delta.
3. Spot leg: the instrument must be RWA and spot-enabled, and the adapter allow-listed. It transfers `spot_amount_in` to the adapter, calls `swap_exact_in`, and checks that the engine's balance delta of the underlying is at least `min_qty_out`. The effective price must be ≤ `limit_price`. Execution-time price protection comes from the user's own limit and min-out, not from the oracle. The oracle guard governs stop-loss triggers and option settlement.
4. Option leg: it checks that the offer's payoff equals `terms.payoff`, that its expiry is in `[expiry_min, expiry_max]`, that `protect_qty` ≤ received, and that premium ≤ `max_premium`. Then `fill_offer(payer=engine, owner=user, …)`.
5. It delivers the underlying to the owner, refunds unused escrow, stores the `ExecResult` and emits events.

Any failed check reverts the whole transaction, including the escrow.

## Cross-chain intent state machine

Canonical execution state lives on **Stellar**. The EVM side only mirrors ACKs, and only forward: its status never moves backwards.

```
EVM: Sent ──(ACK RECEIVED)──▶ Received ──(ACK FUNDED)──▶ Funded ──(ACK EXECUTED)──▶ Executed
                                   └──────────────(ACK CANCELLED)──────────────▶ Cancelled
Stellar gateway: Received → Funded(engine order) → Executed | Cancelled
                 malformed or unknown → recorded in `rejected(guid)`, never panics (no stuck channel)
```

- **Idempotency:** LayerZero GUIDs are recorded, and a duplicate delivery is a no-op. A duplicate order ID is rejected with code 20.
- **Cancel:** `requestCancel` on EVM sends CANCEL. On Stellar, an unfunded intent is marked cancelled; a funded, unexecuted engine order is cancelled through `gateway_cancel` and refunded to the **Stellar owner**, never to the EVM sender. There is no time-based refund on the source chain, so a late execution cannot race a refund.
- **Funding, OFT path (`submitFundedIntent`):** the EVM gateway pulls `escrowAmount(order)` TESTUSD from the user (it must be a multiple of the OFT's shared-decimal step, 10 units at 7 dp, or the call reverts with `DustAmount`; the scripts and the web app round inputs accordingly) and calls `oft.send` to the Stellar gateway with the v1 order as compose message; `fundingRef` = the OFT address. On Stellar the OFT unlocks TESTUSD to the gateway, and the endpoint queues the compose. `lz_compose` (called by the executor, or by anyone) checks `from == OFT`, clears the compose at the endpoint, decodes the order, and opens the engine order with exactly that credit if `composeFrom` is the EVM peer. Otherwise the credit is refunded to the payload's Stellar owner (wrong origin, duplicate order, under-funded, past deadline, engine refusal), or, if the payload names no owner, counted in `stranded()`. A balance check closes every compose.
- **Funding, message-only path (`submitIntent`):** `fundingRef = 0` means no source-chain tokens moved. A keeper calls `fund_intent`, which pays the escrow from a TESTUSD test balance.
- **ACK:** `send_ack(order_id, …)` encodes `(order_id, status, stellar_order, amount, option_position)` and sends it over LayerZero with enforced options for message type 1.

## Payload v1 (big-endian)

| Message | Length | Layout |
|---|---|---|
| ORDER | 313 B | `ver(1)=1, kind(1)=1, orderId(32), ownerType(1), owner(32), instrument(12, ASCII, NUL-padded), orderType(1), amountIn(16), limitPrice(16), minOut(16), payoffType(1), strikeHigh(16), strikeLow(16), protectQty(16), maxPremium(16), expiryMin(8), expiryMax(8), deadline(8), fundingRef(32), refundTo(32), policyHash(32)` |
| CANCEL | 34 B | `ver, kind=2, orderId(32)` |
| ACK | 67 B | `ver, kind=0x81, orderId(32), status(1), stellarOrder(8), amount(16), optionPosition(8)` |

Rust (`gateway/src/codec.rs`), Solidity (`SideriqCodec.sol`) and TypeScript (`packages/sdk/src/codec.ts`) are each tested against the same vector file, `vector_order_v1.hex`. The EVM side runs the same validation as the Stellar decoder, so users do not pay to send messages that would be rejected.

## ML-DSA smart account

- Signed message: `payload(32) ‖ XDR(ScVal::Address(account))`, with the FIPS 204 context `SIDERIQ/smart-account/auth/v1`. Binding the account address prevents cross-account replay. Soroban's payload already binds the network, nonce, expiry ledger and invocation tree.
- `AuthSig { role: Owner | Recovery, sig: BytesN<3309> }`.
- **Owner** contexts are checked against the policy:
  - Self-calls are allowed (rotate, policy, recovery settings).
  - A token `transfer` must come from this account, go to an allow-listed recipient, and stay within `per_tx` and the rolling `per_day` limit.
  - Any other call must be in the `calls` allow-list.
- **Recovery** can only call `recovery_propose` and `recovery_finalize`. Finalize waits out a delay of at least 24 h; the owner can cancel in the meantime.
- Measured cost is about 2.63M CPU instructions per `__check_auth`. A full ML-DSA-authorized `protected_buy` fits comfortably in the per-transaction limits.

## EVM-key Stellar account (MetaMask)

- A MetaMask user gets a Soroban custom account whose owner is their Ethereum address. The factory computes its C-address from the address alone, so the same MetaMask account finds the same Stellar account on any device.
- The signed message is EIP-712 typed data: domain `{name: "SIDERIQ Stellar Account", version: "1"}`, type `StellarAuthorization(string account, bytes32 payload)`. `payload` is Soroban's signature payload (it binds network, nonce, expiry ledger and invocation tree), and `account` is the account's C-address, which prevents cross-account replay. The domain has no `chainId` because the payload already binds the Stellar network.
- `__check_auth` takes a 65-byte `r‖s‖v` signature (v = 27/28 or 0/1), recovers the public key with `secp256k1_recover` and compares `keccak256(pubkey)[12..]` with the stored owner. Each context is then checked against the same policy as the ML-DSA account: call allow-list, recipient allow-list, per-tx and per-day token limits. There is no recovery key. The owner can rotate to another Ethereum address (`rotate_owner`).
- Default policy (testnet factory): `order_engine` cancel / create_order / protected_buy, `options_market` cancel_offer / claim_to / create_offer / fill_offer; transfers only to the engine and the market; TESTUSD 2,000 per tx and 5,000 per day, TGOLD 1 per tx and 2 per day.
- Withdrawals: the web app adds the user's own Stellar wallet to `recipients` with `set_policy` (a self-call the owner signs; calls and limits are copied unchanged), then calls the token's `transfer`, which the policy checks against `per_tx` / `per_day`.
- Cost: about 2.51M CPU instructions and 40 KB memory per `__check_auth` (ML-DSA: 2.63M / 100 KB).
- Fees: Stellar transactions need an Ed25519 source account. The web app keeps a throwaway fee key in localStorage, funded by friendbot. It has no authority over the account. This is a testnet shortcut; on mainnet a sponsor or relayer would pay fees.

## Web app

Next.js (App Router) reads all state by simulating contract calls through Stellar RPC; there is no backend database. Writes are signed by the wallet the user picks in Stellar Wallets Kit (Freighter/Varial, xBull, LOBSTR, Albedo, …). In "act as smart account" mode, the app records the simulation, signs the smart account's auth entries with ML-DSA-65 in the browser (`signSmartAccountEntries`), re-simulates and submits, and a local testnet fee key pays the fee. In "act as MetaMask account" mode the same flow asks MetaMask for an EIP-712 signature (`eth_signTypedData_v4`, `signEvmAccountEntries`) per authorization entry, and the local fee key submits. `/api/deployments` serves only the public files in `deployments/`.

## MetaMask users: testnet today, mainnet plan

MetaMask has its own Stellar wallet (a G-address derived from the same recovery phrase), and dapps can reach it through MetaMask's SEP-43 adapter (`@metamask/connect-stellar`, bundled in Stellar Wallets Kit). That adapter signs **on Stellar mainnet only**, and a G-address needs a signed trustline before it can hold TGOLD. On testnet MetaMask can therefore neither open the trustline nor sign Stellar transactions, so SIDERIQ gives MetaMask users a Soroban account controlled by their Ethereum key (EIP-712) instead. They trade from it and can withdraw to any Stellar wallet they own (Portfolio → *Withdraw to my Stellar wallet*).

**Mainnet plan (not built or deployed; mainnet needs explicit authorization):** offer the MetaMask Stellar wallet as a receiving and trading option, so gold arrives directly at the user's MetaMask Stellar address after a one-time trustline signed in MetaMask. The EVM-key account would stay as the option for users who do not want to manage a Stellar address. Nothing in this repository runs on mainnet.
