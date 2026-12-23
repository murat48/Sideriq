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
- **Testnet rent can block swaps.** Our contracts renew their own storage lifetime (TTL) for about 25 days once it falls below 100,000 ledgers. On 2026-12-22 testnet rent was so high that this renewal was simulated at about 6,700 XLM, above the maximum transaction fee, and every Soroswap and Aquarius swap failed. `npm run ttl -- --days 2` extends the lifetime in small steps ahead of time, paid by a throwaway friendbot account. `npm run demo` does this at start and every 6 hours while it runs; otherwise it must be repeated by hand before the days run out. While rent is high, a swap that happens to renew a DEX pool's own storage also pays for that (8–107 XLM simulated that day); other swaps cost under 0.01 XLM. A redeploy should use a much shorter renewal.
- **SDEX is not integrated, and cannot be inside a Protected Order.** Classic path payments are Stellar operations, not contract calls. A Soroban contract cannot invoke them, so they cannot be an atomic leg next to the option fill.
- **AXIS** is not integrated.

## Instruments

- **TSILVER's price is relayed by one operator.** No on-chain oracle on Stellar testnet publishes silver (Reflector FX, Reflector CEX/DEX and DIA were probed on 2026-12-22). `scripts/ts/price-relay.ts` (started by `npm run demo`) fetches the public gold-api.com XAG/USD spot price and posts it to the `relay_oracle` contract with the SIDERIQ deployer key. The number is market data, but it is only as trustworthy as that key and that website: this is not a decentralized oracle, and there is one source, so the deviation guard has nothing to compare. Guards: the script skips stale source data (> 15 min) and moves over 5% per 5-minute step; the contract rejects steps over 10% and non-increasing timestamps. The registry rejects prices older than 15 minutes, so the TSILVER reference price and stop-losses only work while the relay runs and the metals market is open (weekends go stale, like Reflector XAU). Buys do not read the oracle; the user's limit price and minimum output bound them. **The relay must run in the hour before a TSILVER option expires**: settlement reads a record from that hour, and if there is none the position voids after 24 h and the buyer gets only the premium back, even if silver fell. Earlier TSILVER trades (offer #6, cancelled) used a FIXTURE price. On mainnet a real multi-source oracle would be required.
- **TEUR is a stand-in** for a euro money-market fund: 1 unit tracks 1 EUR through the real Reflector EUR/USD feed. It is not a fund share, pays no yield and cannot be redeemed.
- The TEST AMM is a single TESTUSD/TGOLD pool. TSILVER and TEUR trade only on Soroswap and Aquarius, in pools that hold only the deployer's liquidity.
- MetaMask-controlled accounts made by the factory have spend limits for TESTUSD and TGOLD only. Buying TSILVER or TEUR works. Selling them from that account fails until a limit is added. The withdraw screen adds one when needed (TSILVER 50 per transaction / 100 per day, TEUR 2,000 / 5,000).

## Cross-chain

- The Stellar gateway is deployed against the real LayerZero EndpointV2 on Stellar testnet.
- **Two funding paths.** `submitFundedIntent` moves the escrow as TESTUSD through a LayerZero OFT (Arbitrum mint/burn ↔ Stellar lock/unlock) with the order as compose payload; this round trip was demonstrated twice on testnet. The older `submitIntent` path is message-only (`fundingRef = 0`) and is funded on Stellar from a TESTUSD test escrow by `fund_intent`.
- **TESTUSD is not USDT0.** The OFT is the mechanism USDT0 uses, applied to a test token with no value. Its Stellar side is a lock/unlock adapter over the TESTUSD SAC, so the TESTUSD that can leave Stellar is bounded by what was locked.
- **Executor budgets were found by measurement.** On Stellar, the executor "gas" option acts as a fee budget in stroops. Gateway messages fit 400 000. The OFT `lz_receive` needed ~2.75M and `lz_compose` ~2.99M, so the first funded run was delivered through the permissionless entrypoints (`lz-deliver.ts` with `RECEIVER=testusd_oft`, `lz-compose.ts`). After raising the OFT options to 3 000 000 / 4 000 000, the second funded run was delivered automatically. Heavier messages may need more.
- **Funds can be stranded, not lost.** If a compose arrives from an untrusted `composeFrom`, the tokens are refunded to the payload's Stellar owner. If the payload cannot be decoded, the tokens stay in the gateway and are counted in `stranded()`; there is no admin path to move them.
- The first message-only round trip needed a manual `lz_receive` at gas 200 000; the second, at 400 000, was automatic.
- The keeper (`fund_intent`, `execute`, `expire`, `send_ack`) runs automatically while `npm run demo` (or `npm run keeper:watch`) runs: it follows the gateway's events and needs no per-order action. It is a local process with the `sideriq-keeper` key, not a hosted service; while it is not running, orders wait at `Funded` and are picked up (within the RPC's ~7-day event window) when it starts again. The keeper can pay fees and the labelled test escrow only; it cannot move user funds.
- There is no cross-chain atomicity. Only the Stellar-local spot + option execution is atomic.

## MetaMask-controlled Stellar account

- MetaMask cannot show what a Stellar authorization does. It displays the EIP-712 message with a 32-byte payload hash, so the user relies on the SIDERIQ page for the meaning of what they sign.
- There is no recovery key. If the Ethereum key is lost, the account and its balances are lost. The owner can rotate to another Ethereum address while they still hold the key.
- Fees are paid by a throwaway key in the browser's localStorage, funded with free testnet XLM by friendbot. This only works on testnet. Mainnet would need a fee sponsor or relayer.
- The factory gives every account the same default policy (TESTUSD 2,000 per transaction and 5,000 per day; TGOLD 1 per transaction and 2 per day). Withdrawals obey the same limits. The web app changes the policy only to add a withdrawal wallet to the recipients; there is no screen for other policy changes.
- MetaMask's own Stellar wallet (G-address) is not used: its dapp adapter signs on Stellar mainnet only, so on testnet it cannot open the TGOLD trustline. Delivering directly to it is a mainnet plan, not built (see README).
- This account covers trading on Stellar. Cross-chain orders from Arbitrum still go through the gateway. The cross-chain page offers the account as the order's Stellar recipient; a spot buy was delivered to one on 2026-12-22 (engine order #27, 0.2518629 TGOLD). A protected cross-chain order to such an account has not been run.

## Post-quantum scope

ML-DSA-65 protects **authorization of smart-account operations** only. Transactions are still submitted and fee-paid by Ed25519 accounts, and Stellar consensus, LayerZero, EVM and oracles are not post-quantum. The browser stores the ML-DSA secret key in localStorage, and the key file the app asks users to save is **not encrypted**: anyone who has it controls the account, and without it and the browser data the account cannot be opened. That is acceptable for testnet only.

## Product scope

- Puts and put spreads only. No calls (covered calls are P1), no early exercise, no secondary market for positions.
- Premiums are writer-quoted firm offers. The demo writer's offers are priced by a simple off-chain model (`scripts/ts/quote-bot.ts`: Black-Scholes, one flat realized volatility from Yahoo Finance, 10% margin; a fixed fallback if that source fails). It is a single writer we run, with no hedging, so it shows a plausible price, not a market.
- **"Worth at least" holds on one date.** The guaranteed price is a put settled once, at expiry. Before that the position can be worth less than that. The guaranteed amount is below the total paid: the difference (the premium, pool fees and the gap between the market price and the guaranteed price) is what a buyer can lose. If no valid price exists at expiry (for example a feed outage), it is void: the premium is refunded and the loss is not limited.
- Three RWA test instruments (TGOLD, TSILVER, TEUR), all stand-ins with no value.
- **Free choice of date needs the quote bot.** The price for a chosen date comes from one demo writer's bot (`scripts/ts/quote-bot.ts`), a local process that also signs the offer. While it is off, the app offers the nearest of three standing dates and says so. Days without metal and FX prices (weekends, 25 December, 1 January) move to the next open day.
- **Automatic sales and payments need a running bot.** Stop-loss and limit orders created on Stellar are executed, and expired options settled and paid to buyer and writer, by `scripts/ts/order-bot.ts` (started by `npm run demo`), which checks every 20 seconds. If it is down they wait; `execute` is permissionless, so anyone can call it. The same holds for `settle` and `claim`, which can only pay the entitled account; My gold has a button for them. **If the bot is down for the 24 hours after an expiry and nobody else settles, the price can no longer be read and the position voids.**
- **A stop-loss is a trigger, not a guaranteed exit price.** The web app sets a floor 5% below the trigger (adjustable). In a deeper gap the order waits instead of selling. It cannot trigger without a fresh reference price, so not at weekends.
- **No "whichever comes first" order.** A stop-loss and a profit target each lock their own tokens, so one token cannot back both. With both prices filled in, the Sell page splits the amount into two halves, and selling one half does not cancel the other.
- A MetaMask-controlled account can sell at most 1 TGOLD per order and move 2 per day (its default policy), and cannot sell TSILVER or TEUR until a limit is added.
- RPC event history in the Activity page is limited to the RPC retention window.
- The web app has no indexer, so lists scale linearly with on-chain counts (fine for a demo).
