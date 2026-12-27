# Financial model

The options here are European, cash-settled and **fully collateralized**, and exist only on RWA instruments. SIDERIQ is never the writer or counterparty. There is no leverage, margin, liquidation, platform token or yield.

## Units

- Settlement token: TESTUSD on testnet, 7 decimals. Prices are settlement units per **whole** unit of the underlying, with 7 decimals (`PRICE_DECIMALS = 7`).
- `unit_scale = 10^underlying_decimals` (TGOLD has 7, so `unit_scale = 10^7`). Quantities are in base units of the underlying.
- Oracle prices of any precision are normalized to 7 dp, rounding down when precision is reduced. A feed's decimals and resolution must match its registered `Feed` metadata, or the guard rejects it.

## Payoffs (per whole unit, expiry price S)

| Payoff | Payout per unit | Max payout per unit | Validity |
|---|---|---|---|
| Put(K) | `max(K − S, 0)` | `K` | `K > 0` |
| PutSpread(Kh, Kl) | `min(max(Kh − S, 0), Kh − Kl)` | `Kh − Kl` | `Kh > Kl > 0` |

## Rounding (always against the party asking the protocol for money)

| Quantity | Formula | Rounding |
|---|---|---|
| Writer collateral | `ceil(qty × maxPayout / unit_scale)` | **up** |
| Collateral slice for a partial fill | `required(filled_before + qty) − required(filled_before)` | telescoping, exact |
| Premium | `ceil(qty × premium_per_unit / unit_scale)` | **up** |
| Protocol fee | `floor(premium × fee_bps / 10 000)`, `fee_bps ≤ 500` | **down** |
| Buyer payout | `floor(qty × intrinsic(S) / unit_scale)`, clamped to the slice | **down** |
| Writer remainder | `slice − buyer payout` | exact |
| Buy limit check | `spent × unit_scale ≤ limit × received` | exact integer comparison |
| Sell limit check | `received × unit_scale ≥ limit × sold` | exact integer comparison |

Because slices telescope, the collateral assigned across any sequence of partial fills plus the unassigned remainder always equals the collateral locked for the whole offer. A randomized property test in `options_market` checks conservation and solvency.

## Cash flows

1. **Write:** the writer transfers `required_collateral(qty_total)` to the market. The offer records the instrument's oracle policy **snapshot**, the fee rate and the void window. Later registry changes cannot alter an existing offer.
2. **Fill:** the payer (the user, or the order engine on their behalf) pays `premium` (≤ `max_premium`). The writer receives `premium − fee` immediately, and the fee accrues to the protocol. The position holds its collateral slice.
3. **Cancel:** the writer can reclaim collateral for the **unfilled** quantity only.
4. **Settle:** this is permissionless once `now ≥ expiry + settle_delay`, where `settle_delay = 2 × max feed resolution`. The expiry price is observed deterministically. For each feed the contract walks back from the resolution-aligned timestamp at or before expiry and takes the first record in `[expiry − obs_window, expiry]`. The guard then applies quorum, the deviation filter and the median. The caller cannot choose the record. Buyer payout and writer remainder are credited.
5. **Void fallback:** if no valid observation exists by `expiry + void_after` (24 h on testnet), the buyer is credited `min(premium_paid, slice)` and the writer the rest. The writer thereby gives back the premium they received, including the fee portion; the fee itself is not clawed back from the protocol.
6. **Claim:** this is permissionless and can only pay the credited account (`claim_to` requires that account's authorization). It is retryable and cannot double-pay.

**Solvency invariant**, asserted after every funds-moving call:

`token balance ≥ offer collateral + position collateral + credits + fees`

## Worked example (live testnet, position 2)

| Item | Value |
|---|---|
| Offer | PutSpread(3 900, 3 500), quantity 0.25 TGOLD, premium 30 per unit, fee 1% |
| Collateral | `ceil(0.25 × 400)` = 100.00 TESTUSD |
| Premium | 0.25 × 30 = 7.50 TESTUSD, of which the writer gets 7.425 and the fee is 0.075 |
| FIXTURE expiry observations | 3 750.00 (A) and 3 751.00 (B), within the 100 bps deviation limit; aggregate 3 750.50 |
| Buyer payout | `floor(0.25 × (3 900 − 3 750.5))` = **37.375** TESTUSD |
| Writer remainder | 100 − 37.375 = **62.625** TESTUSD |

Both claims were executed on testnet, and afterwards the market balance equalled its liabilities (700.195). The transaction hashes are in `deployments/testnet-evidence.json`.

## Protected Order economics

With spot cost `C` for quantity `Q` (entry price `E = C/Q`), protected quantity `q ≤ Q` and premium `P`, P&L at expiry price `S` is:

`P&L(S) = Q × (S − E) + q × payoff(S) − P`

For a put spread with `q = Q`, the loss is bounded for `Kl ≤ S` at `Q × (E − Kh) − P` (when `E > Kh`). Below `Kl` the cover is capped at `Q × (Kh − Kl)` and losses resume. The UI plots both the protected and the unprotected curve.

The spot leg's slippage is bounded by `min_qty_out` and `limit_price`. The option leg is bounded by the exact payoff, the expiry window and `max_premium`. Escrow equals `spot_amount_in + max_premium`, and anything unspent is refunded in the same transaction.

## Shared gain (`gain_share`)

The owner lists a quantity `Q` with four percentages: the first part of a fall they carry alone, `l` (0 to 50%), the other side's part of the rest of it, `c` (up to 100%), the first part of a rise they keep alone, `k` (0 to 100%), and the share `s` of the rest that they give (up to 50%). When somebody accepts, the reference price `P` of that moment fixes the floor `F = P × (1 − l)`, rounded down, and `G = P × (1 + k)`, rounded up. At the settlement price `S`:

| | Amount | Rounding |
|---|---|---|
| Owner locks | `Q` of the asset | exact |
| The other side locks | `c × Q × F` dollars | up |
| Owner receives, `S < F` | `c × Q × (F − S)` dollars | down, at every step |
| The other side receives, `S > G` | `s × Q × (S − G) / S` of the asset | down, at every step |

Both obligations are always covered: the first is at most the dollars locked, and the second is at most `Q × (S − G) / S / 2 < Q`. `F ≤ P ≤ G` means that at most one of them is not zero. Everything else returns to the side that locked it, so the two payouts and the two refunds add up exactly to the two deposits. If there is no valid price within 24 hours, both sides get their deposit back.

In option terms the owner holds a fraction `c` of a put struck at `F` and has sold a fraction `s` of a call struck at `G`; no premium changes hands.

**Half and half.** `l = k = 0` and `c = s = 50%`: `F = G = P`, and each side ends with exactly half of the change, `Q × (S − P) / 2`, but for rounding. The other side locks `Q × P / 2`. This is the same as the other side holding half of the asset, so no estimate of volatility is needed. The owner's loss is halved, not limited.

**Balance of a limited loss.** The page fixes `c = 100%` and `s = 50%`, and computes `k`, so that the two are worth about the same. With `σ = vol × √T` and `h(d)` the average excess of a standard normal variable over `d`, it solves `h(k / σ) = 2 × h(l / σ)` (`balancedKeep` in `packages/sdk/src/pricing.ts`) and rounds `k` down to 0.1%. The yearly volatilities are fixed: gold 20%, silver 45%, euro 8%, bond token 2%. For $200 of gold and a loss of at most $20, the owner keeps the first $19 for a week, $17 for a month and $12 for three months. If even `k = 0` is not enough (a small loss over a long time), the page says that the listing is not balanced. This is an estimate: the model is symmetric, has no trend and no dealer's margin, and real volatility changes. The contract does not check it; whoever accepts sees the table and whether the listing is balanced. Demo gold follows a simulated wave, so there the page simply uses `k = l`.

## Protocol fees

| Contract | Fee | Rounding |
|---|---|---|
| `options_market` | `floor(premium × 100 / 10 000)`, out of the writer's side; hard cap 500 bps | down |
| `auto_buy` | `floor(spot_in × 20 / 10 000)`; swap, premium and fee together never exceed the daily amount | down |
| `auto_switch` | `floor(sale proceeds × 20 / 10 000)`, taken before the purchase | down |
| `order_engine`, `gain_share` | none | |

The rate of `auto_buy` and `auto_switch` is a constructor argument (at most 50 bps) without a setter. Their solvency check is `balance ≥ deposits + fees not withdrawn`, and `withdraw_fees` moves the second part only. "At least" amounts in the app include the fee.

## What the model does not do

- No on-chain pricing model and no implied volatility. Premiums are set by writers (RFQ-style firm offers). The demo writer uses an off-chain Black-Scholes estimate (`packages/sdk/src/pricing.ts`).
- No early exercise and no secondary trading of positions.
- Pausing stops new offers and fills only. Cancel, settle and claim keep working.
