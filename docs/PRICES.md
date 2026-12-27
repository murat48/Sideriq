# Prices, fixtures and the floors' premium

## Where the prices come from

Every price of the four products is **real market data**. Three of the four reach the testnet contracts through **one operator**, and this section says how.

| Product | Source the contracts use | How it gets there |
|---|---|---|
| TGOLD | Reflector **mainnet** XAU/USD **and** gold-api.com XAU/USD; both must be fresh and within 0.5% of their mean, or there is no price | relay, two contracts |
| TSILVER | gold-api.com XAG/USD | relay |
| TBOND | Reflector **mainnet** USTRY/USDC (Stellar DEX price) | relay |
| TEUR | Reflector testnet EUR/USD | read directly, no relay |

- **Demo gold (TGOLDSIM) is the exception, on purpose.** Its price is **simulated**: a wave of ±8% around 3,600 every 10 minutes, computed from the clock by `scripts/ts/sim-price.ts` and posted to a FIXTURE oracle; the same script moves the token's own test pool to it. Real gold rarely moves 5% in a day, so this is how a sale at the target can be shown live. It has its own token, oracle and pool, options of at most one day, is labelled FIXTURE PRICE in the app and is not counted in the account's total. The plan and switch contracts are the ones the real prices use. Set up with `scripts/add-demo-gold.sh`.
- **Why a relay:** testnet contracts cannot read mainnet. Reflector's testnet gold price repeated 3570.66 for at least 21 hours on 2026-12-24 while the market was at about 3635, and no testnet oracle has silver or USTRY.
- **Path:** `scripts/ts/price-relay.ts` (started by `npm run demo`) reads the sources every 5 minutes and posts each to its own `relay_oracle` contract, which records its source on chain (`source()`) and serves it through the same SEP-40 interface and registry guard as Reflector. Mainnet is only read: unsigned simulations, nothing is signed or sent.
- **Guards:** the script skips source data older than 15 minutes and moves over 5% per step. The contract rejects steps over 10%, misaligned or future timestamps and non-increasing timestamps. The registry rejects prices older than 15 minutes and, for gold, sources that disagree.
- **Trust:** this is **not a decentralized oracle**. One key posts all of it. Two gold sources protect against one of them being wrong or frozen, not against that key. While the relay is stopped or a market is closed (weekends, holidays) there is no reference price: plans, switch orders and stop-losses wait. Settlement needs a relayed record in the hour before expiry; without one the position voids 24 h later and only the premium is refunded.
- **Mainnet:** the contracts would read Reflector directly there. Nothing here runs on mainnet.

## Mocks, fixtures and stand-ins

| Item | What it is | Why |
|---|---|---|
| TESTUSD | Classic test asset + SAC, issued by a test key; bridged as a LayerZero OFT named "SIDERIQ TESTUSD (test token, no value)" | USDT0 has no official testnet deployment. The OFT uses the same mechanism as USDT0 but is not USDT0 |
| TGOLD | Classic test asset + SAC, "1 unit = 1 oz reference (test)" | Matrixdock XAUm identity and testnet availability not verified |
| TSILVER | Classic test asset + SAC, "1 unit = 1 troy oz silver reference (test)" | No silver RWA token was verified for testnet |
| TEUR | Classic test asset + SAC, "1 unit = 1 EUR reference, euro money-market fund stand-in (not a fund share, no yield)" | No tokenized euro fund was verified for testnet |
| TBOND | Classic test asset + SAC, "1 unit = 1 Etherfuse USTRY token reference (test token)"; no coupon, no redemption, not a claim on a bond | The real USTRY is on mainnet only |
| FIXTURE oracles A/B | SEP-40 contracts whose prices the deployer sets (`scripts/ts/fixture-keeper.ts`) | XAU/USD for offers #1–#2, whose policy was snapshotted before the switch to Reflector |
| Price relays (TGOLD, TBOND) | `relay_oracle` contracts fed by the same script from Reflector mainnet (read-only) and gold-api.com | Testnet contracts cannot read mainnet oracles, and Reflector's testnet gold feed was frozen |
| Price relay (TSILVER) | `relay_oracle` fed by `scripts/ts/price-relay.ts` (started by `npm run demo`) with the public gold-api.com XAG/USD spot price; the source is stored on chain (`source()`) | No on-chain silver feed exists on Stellar testnet (Reflector FX/CEX/DEX, DIA probed 2026-12-22). Market data, but one operator key; skipped when the source is stale or moves > 5% per step (the contract caps 10%) |
| TEST AMM | Constant-product pool seeded by the deployer | Still allow-listed; Soroswap and Aquarius adapters are the live-DEX alternatives |
| Soroswap / Aquarius pools | Real testnet DEX contracts, but the TESTUSD/TGOLD, TESTUSD/TSILVER, TESTUSD/TEUR and TESTUSD/TBOND pools and their liquidity were created by the deployer | Test tokens have no organic liquidity |
| Message-only cross-chain funding | `submitIntent` intents are funded from a TESTUSD test escrow (`fund_intent`) | Kept for comparison; `submitFundedIntent` moves tokens through the OFT |

## Floors for a fee: who sells the protection, and at what price

Anyone can sell a floor by calling the contract; the web page now offers shared gains instead (**Price floors**); the full maximum payout is locked up front. On testnet the offers come from **one demo writer** run by us, kept fresh by `scripts/ts/quote-bot.ts` (`npm run quotes`, also started by `npm run demo`). No independent writers use the system. The same page also ran between two test accounts of ours with no bot in between: [offer](https://stellar.expert/explorer/testnet/tx/97ac2bbffd22d5a2dea22347306bd85622a03e963ce3a20e64cc86baae2e5647), [purchase of a third of it](https://stellar.expert/explorer/testnet/tx/5ad713320d1a3db88d9fd40471afb8514ac1a4537c75782f5abd7c5c46cafc17), [unsold part taken back](https://stellar.expert/explorer/testnet/tx/368f806ca1face70b9d7f98ec6db4d3826b8e0019724fb9811c1bf02be9969b9).

**Who carries the risk:** the seller. In a sharp fall every floor pays at once, so fees that look like steady income can turn into a large loss. At the light level's price on 2026-12-24 (about 0.04% for a week), 7,000 open $50 purchases would bring a seller about $140, and a 20% fall would cost about $42,000. A real seller would probably ask for more than our bot does, and in a real product SIDERIQ would not sell floors itself.

- **What is offered:** three **price floors** per asset (tight, balanced, light), as fully collateralized puts, for **any date the buyer picks** up to about three months ahead. The writer's bot prices the date on request (`/api/quote`) and opens an offer for exactly that quantity when the user buys; offers for about a week, a month and three months stay open on chain and are the fallback when the bot is off. The web app shows them as "worth at least $…", next to the total paid. For gold at $3,655 on 2026-12-22 they were $3,600, $3,500 and $3,400 per oz.
- **Premium:** Black-Scholes put value at zero rates, plus a 10% writer margin (`packages/sdk/src/pricing.ts`). Volatility is the higher of the 20- and 60-day realized volatility from Yahoo Finance daily closes, clamped per instrument. The three gold levels cost 2.46%, 1.37% and 0.68% of the price.
- **The lowest worth shown to a buyer** counts only the least quantity the swap may deliver, so pool fees and slippage are inside it. It holds at expiry, not before. If no valid price exists at expiry, the floor is void and only its premium is refunded.
- **Collateral:** a put locks its full strike. A seller can cover only the first part of a fall instead (a put spread, for example the first 10%): that locks, and can lose, a tenth as much, and the buyer carries whatever lies below it. The demo bot and the daily plans use full puts only. The registry caps one offer at 10,000 TESTUSD, so a single gold offer covers 2.5 oz.
- **Replacing offers:** an offer is replaced when its fair premium moves over 25%, under a quarter of its capacity is left, or it is close to expiry. The old one is cancelled 30 minutes later; sold positions are not affected.
- **Not covered:** one flat volatility, no skew, no hedging, no jump risk. The contracts never read this model.
