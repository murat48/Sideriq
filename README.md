# SIDERIQ

**Buy gold every day, protect it if you want, and rotate into bonds. One signature.**

SIDERIQ is an app on Stellar for people who save in gold. A plan has up to three steps:

| 1. Buy | 2. Protect (optional) | 3. Rotate (optional) |
|---|---|---|
| An amount every day, for as many days as you choose. Stop at any time and the rest comes back. | A price floor for each purchase. Another user sells it and locks the full payout first. | At your target, for example +5%, the gold is sold and all of the money buys a bond token, in one transaction. |

![A finished plan on demo gold, whose price is simulated: paid 49.99 dollars, sold at +5%, now 51.77 dollars in the bond token](docs/images/sold.png)

*A finished plan on Demo gold, whose price is simulated (FIXTURE). The user signed once: [bought](https://stellar.expert/explorer/testnet/tx/4e428fd8af1ea5ae184fe3953366744460d3e0e6d7aa01cf0afc857986dca1b5), then [sold and moved into the bond token](https://stellar.expert/explorer/testnet/tx/6c74edcbce4d8774cacd48446f2864728dad4aed9716d0684eca120bd12ed77e) under three minutes later. [More runs, also at the real gold price](#see-it-run).*

**Everything here runs on Stellar testnet with test tokens that have no value.** Without a price floor, a fall is the user's loss.

## Who needs this

- **Someone who saves in gold a little at a time** and does not want to watch the price every day. One signature replaces the daily purchase, the sell order and the move into bonds.
- **The same person, afraid of a fall.** Large investors protect gold with put options; here a $50 purchase can have one, shown as "at least $46, a week later", with its cost.
- **Someone who will sell their gold soon**, for a house, a wedding or a debt in dollars, and does not want to receive far less on that day. They limit the loss without paying a fee. Someone who keeps gold for years and counts in ounces does not need this, and the page says so.
- **Someone with idle dollars** who expects the price to rise and is ready to take the other side: they get half of a large gain, and pay for a large fall.

The hard part is the last group. A floor exists only if somebody sells it, and on testnet the only regular seller is our own demo bot. We have not tested demand with real users. With a limited loss, the other side carries the rare large fall and earns nothing extra for it, and locked dollars earn no interest. **Next steps:** let those dollars wait in the bond token and keep what it earns, and let the two sides agree on a share other than half; the contract already accepts any share of a fall, and up to half of a gain.

## The options venue and its oracle guards

- **Between users.** SIDERIQ is the venue, not the insurer, and guarantees nothing itself. The other side is another user, who locks the full payout first and can lose it. A daily plan can also buy a floor for a fee, which is a put option. A floor counts once, on its date. No leverage, no margin, no crypto options: only real-world assets.
- **Protection without a fee, in one sentence.** You can lose at most, say, $20; the first $12 of a gain is yours; anything above it you share half and half with the person who covers you. The owner of the gold posts a listing; somebody with dollars picks it and locks enough to pay for any fall. The $12 is not a taste: it is computed from the loss and the length of time so that both sides give about as much as they get. The contract has no admin and takes no fee. After a large gain, that half is taken from the gold, so the owner has a little less gold, worth more; **My gold** offers to buy the missing part back with dollars, and after a fall to buy more gold with the dollars received.
- **Or simply half and half.** The owner can instead choose to share every gain and every loss equally, whatever the amount. Both sides then get and give exactly the same, and the other side locks only half of the value. It halves the risk; it does not limit it.
- **No good price, no trade.** The contracts refuse a price that is stale, two gold sources more than 0.5% from their mean, and a pool more than 1% above the market. If there is no valid price at the end, the floor is void and its fee goes back.
- **Nobody can move the money.** Contracts hold it for the user's account only, and check that they can pay everyone after every transfer. Admin keys cannot touch deposits, and anyone may run the bot's transactions, because the contracts check price, amount and target themselves.

## Also built in

- **ML-DSA-65 accounts:** a Stellar smart account that accepts only a post-quantum signature, checked on chain with Protocol 30, with spending limits. No wallet needed. It protects this account's authorization, not the whole network.
- **LayerZero:** pay on Arbitrum, own on Stellar. One order carries the money and the instructions, and Stellar reports back.
- **Any wallet:** Stellar wallets through Stellar Wallets Kit, or a Stellar account controlled by an Ethereum key.

> **TESTUSD stands in for USDT0.** USDT0 exists only on mainnet, so everything here is paid, locked and settled in TESTUSD, a test token with no value. It crosses from Arbitrum as a LayerZero OFT, the token standard USDT0 is built on. It is not USDT0 and is never labelled as it; using the real one is the mainnet plan and has not been tested.

> **Status:** testnet hackathon build. TESTUSD, TGOLD, TSILVER, TEUR and TBOND are test tokens with no value; TBOND is not a bond and pays nothing. Prices are real market data (except Demo gold, a FIXTURE), but the gold, silver and bond prices are **relayed by one SIDERIQ operator key**, not a decentralized oracle. Offers and positions keep the oracle policy they were created with, so older gold floors still settle on Reflector's testnet feed, and offers #1–#2 on the **FIXTURE** oracles. Nothing here is a financial product, has regulatory approval, or should hold real funds. See [docs/LIMITATIONS.md](docs/LIMITATIONS.md).

## See it run

### All three steps, one signature

Run on Stellar testnet on 2026-12-26 at the relayed market price of gold, from a script. The user signed only the first transaction; a separate bot account sent the other two.

| Step | What happened | Transaction |
|---|---|---|
| The user signs | A plan for 50 TESTUSD of TGOLD, with a price floor, then TBOND at the target | [`548ffcff…ecb2`](https://stellar.expert/explorer/testnet/tx/548ffcff7cb65c0ee7414f26ff70f55ce7482499ca5013dd3db518c8760eecb2) |
| Buy + protect | 0.0136 TGOLD bought together with a put at 3,600 until 2026-12-31, for 49.97 in total | [`5f7a0f76…e950`](https://stellar.expert/explorer/testnet/tx/5f7a0f76c62718cef7565d6f5cfbc4471061f341d109bd47e695663b1ec7e950) |
| Rotate | The gold sold for 49.40 and 45.15 TBOND bought with the money | [`bc24d985…d72b`](https://stellar.expert/explorer/testnet/tx/bc24d985051fbeecd554a6299bb136a2d9913320ddcf6298607e54a89179d72b) |

**This run shows the mechanism, not a profit.** The target was set to +0.01% on purpose, and we moved the test pool 0.7% below the market beforehand so that it would be reached at once. After the floor's price and the fees, the bond tokens were worth about 1 TESTUSD less than the 49.97 paid.

The same plan in the web app:

![The Buy page in three steps: how much and how long, a price floor, and when to sell and what to buy with the money](docs/images/plan.png)

### A 5% rise, on a simulated price

Real gold rarely moves 5% in minutes, so this run uses **Demo gold**, whose price is **simulated** (FIXTURE). It was started from the web app with an ML-DSA account and one signature. The plan and switch contracts are the ones that serve real gold prices. This run has no price floor.

**1. Buy:** 50.00 TESTUSD for 0.0149 TGOLDSIM. [Transaction](https://stellar.expert/explorer/testnet/tx/4e428fd8af1ea5ae184fe3953366744460d3e0e6d7aa01cf0afc857986dca1b5)

**2. Rotate, under three minutes later, when the price is up 5%.** The demo gold is sold for 52.29 TESTUSD and 47.79 TBOND are bought, in [one transaction](https://stellar.expert/explorer/testnet/tx/6c74edcbce4d8774cacd48446f2864728dad4aed9716d0684eca120bd12ed77e). The user did nothing in between.

The finished plan is the picture at the top of this page.

The bot that sends these transactions cannot choose the terms: the contracts check price, amount and target themselves, and anyone may send them. The result is lower than +5% because of pool fees and the 0.2% fee on each side. With real gold prices, daily purchases run (`daily_plan` evidence), but no order has yet reached a real 5% rise.

### A price floor that pays, on a simulated price

Two test accounts of ours used the **Price floors** page with **Demo gold** (FIXTURE price), with no bot between them. The offer was opened while the simulated price was rising, so a fall by the end was expected; this shows the mechanism, not a market result.

1. **The seller** locks the full payout for a floor of $3,769 that ends in 6 minutes. [Transaction](https://stellar.expert/explorer/testnet/tx/cfbfb3ef121d3f9a006b83849367c46e00d35204f8b5084e3dd733e45444c38f)
2. **The buyer** takes 0.02 oz of it and pays 0.38 TESTUSD. [Transaction](https://stellar.expert/explorer/testnet/tx/7f6bee45bbea564ad84d8a8199ba06cf634d9e170e7f555d5081cc2637ce52ed)
3. **At the end** the simulated price is $3,326. The contract works out the difference ([transaction](https://stellar.expert/explorer/testnet/tx/f8a9a2d4f99b28428894148d062478e4d0ef80e2252cf01a3ccd97f46a37566d)): the buyer gets 8.85 TESTUSD and the seller gets the rest of the locked money back. The order bot sent this and both payments; neither user did anything.

**With a seller who limits the loss.** In a second run the seller covered only the first 10% below a floor of $3,600 and [locked 18 TESTUSD](https://stellar.expert/explorer/testnet/tx/fd45175d85467b46ff46c766e0be7865938d821b0c47d3174ad50aed70b2b981) for 0.05 oz, where covering the whole fall would lock 180. The buyer [paid 0.90](https://stellar.expert/explorer/testnet/tx/642b13fff31a63baf1f71f06c3cb2a6d8bbcdb3e9d45c88f650bfc6d59e1acb1). The simulated price ended at $3,312, so the buyer [got 14.40](https://stellar.expert/explorer/testnet/tx/cd59d1373c80cf36e13fcd3bbce5f7a61ada39d9df1fd3a14a21eb41578bfe0a) and [3.60 went back](https://stellar.expert/explorer/testnet/tx/b6e854222365f299881dfcb21e59a17972d249f385bcce5b8c956374198780f6) to the seller. Below $3,240 the buyer would have received no more than 18.

**Without a fee: a shared gain.** The first runs used an earlier version of the contract, in which the seller made the offer and chose the terms: here they cover the first 10% of a fall and get 20% of a rise, up to a limit. Two runs of 0.05 oz on the same simulated price, started so that one rises and one falls:

| | Seller locks | Price | Seller gets | Owner gets |
|---|---|---|---|---|
| Rise, between two accounts | [16.63 TESTUSD](https://stellar.expert/explorer/testnet/tx/2c1245b27c58f79f67130c6d37e9e26c2d4a2dfcf9b39d729ea62eac3ceb5ebd), limit $25 | $3,326 → [$3,769](https://stellar.expert/explorer/testnet/tx/6eda17b2cfc7a7c1f7cad1779c8f907713228d093393f57efc85a5eaea794f69) | [demo gold worth 4.43](https://stellar.expert/explorer/testnet/tx/e93aa6ca10afcec1da32f5f26e53999c54d3cb4f90e481f6f4dcf87c27d35b2a), and the 16.63 back | [the rest of the demo gold](https://stellar.expert/explorer/testnet/tx/d1df7c482d54b2c2b9d0204364ddb8ab8e962e20c0951eba2006f40461be356f), with 80% of the gain |
| Fall, our demo bot as the seller | [18 TESTUSD](https://stellar.expert/explorer/testnet/tx/cee543cfa52a9f7e9b0f32002fcd93b435f66f31dfb061ddb36742d51f5578c3), limit $36 | $3,600 → [$3,326](https://stellar.expert/explorer/testnet/tx/7a5bb6e799ba267ef46c414bd80dc3b5029dc3837983f4880c3a473c33b2a293) | [4.30 of the 18 back](https://stellar.expert/explorer/testnet/tx/af1bf8209286a6208d402017dc5779ffd7cb732e3eb7ca0628ac57dc00c69d5e) | [13.69 TESTUSD](https://stellar.expert/explorer/testnet/tx/6c048d5d4a7179c56f3cb1bb489bf611b96ca3da2ff44361817853676f150415) and all of the demo gold |

**Then one rule: half and half**, still on the earlier version. An owner accepted to lose at most 3.67 dollars on 0.0552 oz of demo gold; the seller [locked 180 TESTUSD](https://stellar.expert/explorer/testnet/tx/f4a2aec51d23ebd6867e0879e2665d95c2c98c81f35f1b4e277a6d8e880d2b6f) for the whole fall. The simulated price [rose from $3,326 to $3,689](https://stellar.expert/explorer/testnet/tx/a6e05775e581f6e4bf18b3253c63cf4ebf257e4e40290ef6b89255f80e53e578), a gain of 20.05. The first 3.67 were the owner's, and the other 16.37 were halved: 11.87 for the owner, 8.18 for the seller.

**Now: the owner posts a listing, somebody with dollars takes it.** Same simulated price, 2% most to lose, 6 to 8 minutes. On Demo gold the first gain equals the most to lose; on real assets it is computed from the loss and the time. The starts were chosen to show each ending, and all accounts are ours:

| | Listing taken | Price | Owner | The other side |
|---|---|---|---|---|
| Fall, our demo bot protects | [184.69 TESTUSD locked](https://stellar.expert/explorer/testnet/tx/e7db6e395203bba41fdafb0e626e34040e8b6122d37b4fe6500e2135b549b6e2) | $3,769 → [$3,326](https://stellar.expert/explorer/testnet/tx/a9a0a2e52f5ef253680694def384440ec06fb2eb3cdd32d6fd719a32e8b3d48d) | the gold fell by 22.16; [18.39 paid](https://stellar.expert/explorer/testnet/tx/e71b40397218c4649b09fb4a8e4924a8f21d24ca9fe729527efe33c119c0170b), so −3.77 | −18.39 |
| Rise, our demo bot lists | [197.98 TESTUSD locked](https://stellar.expert/explorer/testnet/tx/b8b0e108ded3377ad93a8df7db87ed13b4f035bf1ec05cedc7f6292f19a1c040) | $3,367 → [$3,769](https://stellar.expert/explorer/testnet/tx/510e3c7eb5d4a3d122476aaa97473c969dddcb52f574002e993344f4668d6f40) | +14.09 of a gain of 24.14 | [+10.05](https://stellar.expert/explorer/testnet/tx/5109a3634e2fa07f1788d0ebaf2a98983c9113c797532c36d7fc01bde27106ac), paid in demo gold |
| In between, two accounts, no bot between them | [164.98 TESTUSD locked](https://stellar.expert/explorer/testnet/tx/eed66cddde6c0c3398bca7fa1035cbc9fa3f409f19207585a53540cd96985e95) | $3,367 → [$3,326](https://stellar.expert/explorer/testnet/tx/b3dd74b7cfeee3404f5330087797750b2d1d416615bc6883a562578632f365e6) | −2.05 | 0, everything back |

**Half and half, always.** Two more runs of 0.05 oz. The price [fell from $3,769 to $3,689](https://stellar.expert/explorer/testnet/tx/1f163e060bca99acb2f2b20ff73935cc3748f7bf0e3430511b863691660deef3): 4.01 lost, 2.01 by each side. It [rose from $3,326 to $3,833](https://stellar.expert/explorer/testnet/tx/5792d435caf75dd30298c6794f1ec9a5c515504b33450e14c757421cb5dfb6c9): 25.35 gained, 12.67 for each side.

**Keeping the ounces.** After another rise the other side's share left the owner with 0.0478 of 0.05 oz. One button in **My gold** [bought the missing part for 7.77 dollars](https://stellar.expert/explorer/testnet/tx/2cccfd17faba04360efe10d9d828fca8c559e01e48e43c2064cc2489ad233ed8). After the fall above, the same button [turned the 18.39 dollars into about 0.0055 oz more](https://stellar.expert/explorer/testnet/tx/1f096964ef8a043351b122983fe10820ab9ae3b4cf47b4f82a8600de6ebf782d).

**Try it yourself:** `npm run demo`, then **Buy → Demo gold** or **Price floors → Demo gold** (two browser profiles, or one: the demo bot can take your listing or post one for you). The bots need funded testnet identities; see [Commands](#commands) and the [step-by-step guide](docs/DEMO_RUNBOOK.md).

## What works today (verified on Stellar testnet)

What works ran on testnet; its transactions are recorded in [deployments/testnet-evidence.json](deployments/testnet-evidence.json) and [crosschain-evidence.json](deployments/crosschain-evidence.json). `npm test` runs 172 Rust tests, plus the SDK and EVM tests.

| | Status |
|---|---|
| Buy, protect and rotate with one signature | ✅ at the real gold price with a +0.01% test target; at +5% only on the simulated price |
| Price floors bought, settled and paid | ✅ including two accounts with no bot between them |
| Purchases at real 24-hour intervals | ⏳ a 7-day plan started on 2026-12-26 |
| ML-DSA and Ethereum-key accounts | ✅ created and used from the web app |
| Arbitrum → Stellar → Arbitrum with a token transfer | ✅ twice, once fully automatic |
| Real USDT0, real gold token, mainnet | ❌ |

<details>
<summary><b>Every feature with its evidence</b></summary>

| Feature | Status | Evidence |
|---|---|---|
| **Auto-buy plans**: "every day, $50 of gold; sell it if it rises 5%", with a price floor for each purchase only if the user asks for it. One signature and one deposit; each purchase and its sell order (and its put, if chosen) are created in one transaction and belong to the user. The contract refuses a stale price, a pool more than 1% above the market, or a premium over the signed limit, and that day is skipped. Stop at any time and the rest comes back | ✅ testnet, with a 60-second and 5-minute **test interval** (gold and silver); a 7-day plan at real 24-hour intervals was started on 2026-12-26 (`daily_plan` evidence) and has not finished | without a floor: `plan_no_guarantee` evidence, buys `b85036ec…dfb3`, `dca91bfa…05b8`; with one: `auto_buy_plan`, `auto_buy_web` evidence, buys `e5c95f2d…334f`, `5b16f8b8…1d72` |
| **The two in one plan**: "every day, $50 of gold; when a purchase is up 5%, sell it and buy the US bond token with the money". Optional, set on the Buy page (step 3, **Rotate**; the default keeps the dollars), one signature; every purchase places its own switch order, which only the user can cancel | ✅ testnet: bought 0.0136 TGOLD with its price floor, sold it at the target and bought 45.15 TBOND, with no further signature by the user. The target was +0.01% and the test pool was moved by us beforehand; no plan has yet waited for a real 5% rise. On **Demo gold**, whose price is simulated (FIXTURE), the whole sequence ran at a +5% target in about four minutes: bought for 50.00, sold for 53.26, 48.74 TBOND received. Started, cancelled and stopped from the web app with an ML-DSA account | `plan_then_buy` evidence, tx `bc24d985…d72b`; simulated price: `plan_then_buy_sim` |
| **Switch orders**: "when gold rises 5%, sell it and buy the bond token with the money". One signature; the sale and the purchase happen in one transaction or not at all, each at most 1.5% from the market price (signed limit). Works between any two of the four products, for a rise or a fall; only gold to bond has been run. Cancel at any time | ✅ testnet: the order bot sold 0.01 TGOLD on one pool and bought 33.32 TBOND on Aquarius in one transaction, on a trigger set below the price on purpose; placed and cancelled from the web app with an ML-DSA account. No order has yet waited for a real price move | `auto_switch` evidence; tx `9937d36c…a266` |
| **0.2% fee** on daily purchases and switches, fixed at deployment, shown before signing | ✅ testnet: two purchases (fee 0.0987 of 49.97 TESTUSD each) and a switch; the admin withdrew the collected switch fee | `fees` evidence |
| **Gold price from two sources that must agree** (Reflector mainnet and gold-api.com, within 0.5% of their mean) | ✅ testnet, both relayed by one operator key | `gold_real_price` evidence |
| Atomic Protected Order: escrow, AMM spot buy and put-spread fill in one tx | ✅ testnet (TEST AMM) | tx `ad89dc93…f442` |
| **Shared gain**: a floor without a fee. The owner lists an asset and the most they can lose; whoever accepts locks dollars for the whole fall and gets half of a gain above the first part. Or both share every gain and loss half and half. Its own contract, without admin or fee; starts at the guarded price of the moment it is accepted; settled and paid by the order bot | ✅ testnet, on the simulated price (FIXTURE): a rise, a fall and an ending in between | `shared_gain_listings_demo_gold`, `shared_gain_even_demo_gold` evidence; earlier version: `shared_gain_demo_gold`, `shared_gain_half_and_half_demo_gold` |
| Same Protected Order routed through live testnet DEXes | ✅ testnet: **Soroswap** router (tx `d7c9390f…fa49`) and **Aquarius** pool (tx `7049debf…8d16`) | `deployments/testnet-evidence.json` |
| Reflector oracle read directly: TGOLD policy until 2026-12-24, TEUR still, from Reflector FX testnet (`registry.spot_price` = 3652.77) | ✅ testnet, single source | `reflector_oracle_policy` evidence |
| **Price floor settled and paid automatically** by the order bot from the live Reflector price (position 26, strike 3728.56 set 2% above the market on purpose, settle 3655.45, buyer paid 14.62 TESTUSD) | ✅ testnet | settle `55ecb6c8…072a`, payment `c016ed9d…d40e` |
| Option settled from the live Reflector expiry price (position 9, put spread 3650/3250, settle 3652.77, out of the money) | ✅ testnet | settle `94fb7aec…8429` |
| ML-DSA-65 smart account authorizing a Protected Order (2.63M CPU per `__check_auth`) | ✅ testnet | tx `9214669e…a199` |
| **Account choice in the web app**: normal (wallet key) or ML-DSA. The ML-DSA account needs no wallet, is used only after its key file is downloaded, and can be restored from that file | ✅ testnet: created, bought gold with a price floor, restored in a clean browser, withdrew to a Stellar wallet | tx `938afa7e…a782`, `37a3f9de…d1b1` |
| **Stellar account controlled by a MetaMask key** (EIP-712 `eth_signTypedData_v4`, verified on-chain with `secp256k1_recover`; 2.51M CPU per `__check_auth`). Permissionless factory gives each Ethereum address one deterministic account; same trading policy as the ML-DSA account | ✅ testnet: account `CDCZ7KYP…4OEL` bought gold with protection, authorised only by an EIP-712 signature (tx `a7d0e9fc…e0a1`); another key's signature rejected. Also driven from the web app: create account, protected buy, spot buy, and **withdraw to the user's own Stellar wallet** (first time: `set_policy` adds the wallet to the recipient allow-list, then the transfer; tx `7c343c66…d046`, `e768f361…abaa`) | `evm_account_*` evidence |
| Network rejects a tampered ML-DSA signature, a wrong key, and a validly signed policy violation | ✅ testnet (simulation rejections) | `deployments/testnet-evidence.json` |
| Option lifecycle: offer, fill, expiry observation, settle, claim (buyer and writer) | ✅ testnet | settle `4d615845…7987`, claims `be6a284e…`, `a59f9f84…` |
| Oracle guard: freshness, quorum, deviation filter, asset/feed identity, decimals, resolution | ✅ unit tests + live (rejects stale feeds) | Dashboard |
| Spot market, limit and stop-loss orders with permissionless execution; **Sell** page and an order bot that sells when the price is reached | ✅ testnet: the bot executed a stop-loss and a limit sell | `order_bot_first_run` evidence; unit tests |
| LayerZero V2 Stellar gateway OApp (v2, OFT compose receiver) deployed against the real Stellar EndpointV2 | ✅ deployed | `CD2B4G22…2MMC` |
| EVM intent gateway v2 (Arbitrum Sepolia) | ✅ deployed, peered with the Stellar gateway | `0xE704faBAE0cCBf7321FB58084883dE1E5BF77d9c` |
| TESTUSD as a LayerZero OFT: Stellar lock/unlock adapter ↔ Arbitrum Sepolia mint/burn token | ✅ testnet: 1 100 TESTUSD bridged Stellar → Arbitrum (tx `a185b69f…`, delivered `0xbd0152a1…`) | `oft_bridge_*` evidence |
| Cross-chain round trip, message only (v1): Arbitrum Sepolia intent → Stellar → test-escrow funding → execution → ACK `Executed` | ✅ testnet, twice (run 2 fully automatic) | `deployments/crosschain-evidence.json` |
| **Cross-chain round trip with real token transfer (v2):** `submitFundedIntent` on Arbitrum moves the escrow as OFT TESTUSD with a compose payload → Stellar OFT unlocks to the gateway → `lz_compose` opens the engine order → atomic DEX spot + option → ACK `Executed` | ✅ testnet, twice. Run 1 (order `0x72edb039…`, Soroswap): executor budgets were too low, so `lz_receive` and `lz_compose` were executed via their permissionless entrypoints. Run 2 (order `0x8edbd2b3…`, Aquarius, budgets raised): fully automatic in both directions | `deployments/crosschain-evidence.json` |
| USDT0 | ❌ not integrated (USDT0 is mainnet-only). **Testnet equivalent used instead:** TESTUSD bridged as a LayerZero **OFT**, the same token standard USDT0 is built on (Stellar lock/unlock adapter `CACYSTAU…2XYL` ↔ Arbitrum Sepolia mint/burn token `0xD9f9a4C4…eDFe`). It carries the escrow of cross-chain Protected Orders via OFT `send` + compose, which is the path USDT0 would use on mainnet. TESTUSD is a test token with no value and is not named or styled USDT0 | `oft_bridge_*`, `lz_auto_delivery_oft_and_compose` evidence |
| More RWA instruments: **TEUR** (euro money-market fund stand-in, Reflector EUR/USD) and **TSILVER** (silver, gold-api.com XAG/USD via the SIDERIQ price relay), each with Soroswap + Aquarius pools and price-floor (put) offers priced by the quote bot | ✅ testnet: listed in the registry as `AssetClass::Rwa`; bought from the web app as a spot buy (TSILVER) and a protected buy (TEUR, offer #7) | `rwa_instruments_v3`, `rwa_instruments_web_buys`, `tsilver_price_relay` evidence |
| **TBOND** (follows USTRY, a US Treasury token; Reflector mainnet USTRY/USDC via the price relay), with Soroswap + Aquarius TEST pools and price-floor offers | ✅ testnet: listed as `AssetClass::Rwa`; bought through a switch order | `tbond_instrument` evidence |
| Matrixdock XAUm | ❌ not verified; TGOLD stands in | [INTEGRATION_MATRIX](docs/INTEGRATION_MATRIX.md) |
| SDEX (classic order book) | ❌ not integrable: classic path payments cannot be invoked from a Soroban contract, so they cannot be a leg of an atomic Protected Order | — |

Cross-chain funding: `submitFundedIntent` moves real (test) tokens through the OFT. The older `submitIntent` path is message-only, funded on Stellar from a TESTUSD test escrow by `fund_intent`.

</details>

### How it works underneath

Underneath is the **Universal Protected Order**. In one Soroban transaction it escrows funds, buys a tokenized real-world asset on a spot venue (limit price and minimum output enforced), and buys a fully collateralized put or put spread for the quantity received. If any leg fails a constraint, the whole transaction reverts.

Users can authorize orders with an **ML-DSA-65 (FIPS 204) smart account**, verified on-chain by the Protocol 30 host function and bounded by a trading policy. MetaMask users get a **Stellar account controlled by their Ethereum key**: a Soroban custom account that verifies EIP-712 signatures (`secp256k1_recover`), so they trade on Stellar without installing a Stellar wallet. A **LayerZero V2** gateway lets the same orders arrive as authenticated intents from Arbitrum Sepolia, funded by a real token transfer through a LayerZero **OFT** (TESTUSD) and executed on **Soroswap** or **Aquarius** testnet pools, with reference prices from **Reflector** and gold-api.com (see [Prices](#prices)).

Four RWA test instruments are listed: **TGOLD** (gold), **TSILVER** (silver), **TEUR** (a euro money-market fund stand-in) and **TBOND** (a token that follows the price of USTRY, Etherfuse's US Treasury token on Stellar mainnet). The same contracts, payload and keeper handle all of them; the web app has a product picker. A fifth entry, **Demo gold** (TGOLDSIM), is a FIXTURE with a simulated price, for [showing a whole plan in minutes](#prices).

## MetaMask users: testnet today, mainnet plan

MetaMask has its own Stellar wallet (a G-address derived from the same recovery phrase), and dapps can reach it through MetaMask's SEP-43 adapter (`@metamask/connect-stellar`, bundled in Stellar Wallets Kit). That adapter signs **on Stellar mainnet only**, and a G-address needs a signed trustline before it can hold TGOLD. On testnet MetaMask can therefore neither open the trustline nor sign Stellar transactions, so SIDERIQ gives MetaMask users a Soroban account controlled by their Ethereum key (EIP-712) instead. They trade from it and can withdraw to any Stellar wallet they own (Portfolio → *Withdraw to my Stellar wallet*).

**Mainnet plan (not built or deployed; mainnet needs explicit authorization):** offer the MetaMask Stellar wallet as a receiving and trading option, so gold arrives directly at the user's MetaMask Stellar address after a one-time trustline signed in MetaMask. The EVM-key account would stay as the option for users who do not want to manage a Stellar address. Nothing in this repository runs on mainnet.

## Repository

```
contracts/stellar/        Soroban workspace (soroban-sdk 30.0.0)
  crates/math             integer option math (payoffs, collateral, premium, fees, median/deviation)
  crates/types            shared contract types, SEP-40 client, oracle guard
  crates/testkit          test helpers
  contracts/registry      instrument registry + oracle policies (rejects crypto options)
  contracts/options_market fully collateralized puts / put spreads
  contracts/order_engine  spot/limit/stop + atomic Protected Orders, adapter allow-list
  contracts/auto_buy      daily buy plans: spot + optional put + optional take-profit or switch order per run, oracle guard, refund on stop
  contracts/auto_switch   switch orders: at a price, sell one RWA and buy another in one transaction, refund on cancel or expiry
  contracts/gain_share    a floor without a fee: the owner lists the asset, somebody locks dollars for the fall, a rise is shared; no admin
  contracts/smart_account ML-DSA-65 custom account with trading policy and timelocked recovery
  contracts/evm_account   custom account owned by an Ethereum address (EIP-712 / secp256k1), same trading policy
  contracts/evm_account_factory  permissionless, deterministic deployer: one evm_account per Ethereum address
  contracts/test_amm      constant-product TEST AMM (swap adapter)
  contracts/soroswap_adapter  swap adapter over the Soroswap router (testnet)
  contracts/aquarius_adapter  swap adapter over Aquarius pools (picks the best pool from the router)
  contracts/fixture_oracle SEP-40 FIXTURE oracle (labelled test price source)
  contracts/relay_oracle   SEP-40 price relay: one operator posts a named off-chain market source (step-bounded)
contracts/stellar-lz/     LayerZero workspace (soroban-sdk 25.1.1, pinned by LayerZero's OApp libs)
  gateway                 SIDERIQ gateway OApp: receive intents, OFT compose funding, hand to engine, ACK
  testusd-oft             LayerZero OFT (lock/unlock) for TESTUSD, built from the vendored OFT crate
  vendor/layerzero        vendored LayerZero Stellar OApp/OFT/endpoint crates (MIT, upstream commit pinned)
contracts/evm/            Hardhat: SideriqIntentGateway (OApp) + SideriqCodec + SideriqTestUSD (OFT)
packages/sdk/             TypeScript SDK: ML-DSA signer, EIP-712 account signer, payload codec, payoff math
apps/web/                 Next.js app (8 pages)
scripts/                  deploy, seed, keeper, demo and wiring scripts
deployments/              public contract IDs and evidence (no secrets)
docs/                     architecture, financial model, threat model, runbook, ...
```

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
./scripts/setup-faucet.sh                   # Stellar TESTUSD faucet for the web app (server-only key)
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

**Demo start:** `npm install && ./scripts/setup-faucet.sh` (once, enables the in-app TESTUSD faucet) and `npm run demo`, then open http://localhost:3000. The contracts are already deployed on testnet (addresses below). You only need to redeploy if you want your own instance. The step-by-step script is in [docs/DEMO_RUNBOOK.md](docs/DEMO_RUNBOOK.md).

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
| SDK | 11 |
| EVM | 10 |

## Testnet deployment (Stellar testnet, protocol 30)

| Contract | Address |
|---|---|
| Registry | `CCIQVCBD23KLQZHFPHHPZ6E3HN2QOWOVMEW5VABMHY5AFIMXUL7CJMQJ` |
| Options market | `CCKMGEPZYPJXBX4FIYFB5KEV7UV4HLP7PIMBGJ5WM3NCSU4ROSRM6D6V` |
| Auto-buy plans | `CBZWT7WHMEXWHL4GCGKXL52BGQZCM2SKLYPORAYK6BRN62RC2AJXIG6O` (third version, a floor with every purchase: `CBBRGQTYCC2AWYSRCHQUEGDUXZFE53PXWU7CXBWO6WMXNCS6GDIKUIPX`; second version: `CCWK6NPBXLSVMQAS6EINGE3SSMER3HTQ5N54LOWTGHBIMWAZGBDMHOZI`; first version, no fee: `CDDRD7PDNSH2R5T6FO37AYBEKWVAS3D5NUPQ7X2RLKKBDOFWJJLMZ6GY`) |
| Switch orders | `CBTQNAIAX5MFYDFLSMX5RMUBKLJAUILHVRYIR4A5LLDFUJFFS5ANPR7B` (second version: `CATAUJSDJWK44EWU6456SEUDF5DPCPVKOWTYXSQ5QX57I3S6WFB3U7D2`; first version, no fee: `CCEO2CIZQGXFPCPRLLLGAPM63B5WM3DIIFWEVNKQAQIAWFG2H3SYCOR4`) |
| Shared gains | `CC5YJHWUYVPDBJY5H5SVYSBWNHCB4RUHBB2PZ2C4OXB573T3VQDLF73B` (second version, limited loss only: `CDY5IHRRCFMF5LHN6B4W3PZIIL3S3Z5G2Y7XKBFZPXTJFSFAVWM4KKWD`; first version, offers from the seller: `CDJGV4C7O4FWIPLIKGSBAIQFQJK2H35RD6IEHL6AWU5KWMHPFMABQSBO`) |
| Order engine | `CC5CF72Q2DO75777PQGGWPB3EBLGZLFOQEWCBKAC4A6U7NS26AWRJBZ3` |
| TEST AMM | `CACEI2DB6ZPVSDP3EJGYM5HEZCCD3YLICZH6JYC7KSJI6SE5BE4F6R7B` |
| Soroswap adapter / Aquarius adapter | `CDE7H4DS7HV6TD5PYH3QDQQJBAG74G2SF3ASRPQM3TDQCYSQDUR5R7AN` / `CBSHKYPGJSAAIG2KVFYTFRDNBNRZZ3RFLIEPOZEALBCNQSWFTSXVHYW5` |
| SIDERIQ LayerZero gateway (v2) | `CD2B4G224XACK3BGK7XP4W2I35M6JWDNJQV7NWM5BUZVQXD5SXFQ2MMC` (v1 `CDV7TJXI…QRPG` superseded) |
| TESTUSD OFT (lock/unlock, Stellar) | `CACYSTAUYYSD6KNIQS2NL2AY2GIMTNWVRMBGF3U23YIQHPLZ4D6S2XYL` |
| TESTUSD OFT (Arbitrum Sepolia) / EVM gateway v2 | `0xD9f9a4C447D3e15DA97d1B8f2D512d376dAfeDFe` / `0xE704faBAE0cCBf7321FB58084883dE1E5BF77d9c` |
| Reflector FX oracle (testnet, third-party) | `CCSSOHTBL3LEWUCBBEB5NJFC2OKFRC74OWEIJIZLRJBGAAU4VMU5NV4W` |
| LayerZero EndpointV2 (Stellar testnet, EID 40600) | `CALTBA5S6GRJEHAXFP45LGGLKWWAF7HTZCPNUBUJF2HWWRRLQNV35AIV` |
| FIXTURE oracle A / B (offers #1–#2 only) | `CDJSVVHE…NWM5` / `CDAVEYN6…XGKR` |
| Price relays, XAU/USD (TGOLD): Reflector mainnet / gold-api.com | `CC73YIVMET7EVY3XGRMQSMRB3Y5ZC5U6RAGQAUXXCEVPE6OJ74L37WXN` / `CAPQ5ZZHJPVGJTL5TCCQJEXYZJSQKRDEU3NRYN4FDG7ME2XAEXE26BXA` |
| Price relay, USTRY/USDC from Reflector mainnet (TBOND) | `CBDVLNCFGEQVZCHMHV6ASCJQKDE32AYZEMSQBXYSZOQQ5SQITQO7TANG` |
| Price relay, XAG/USD from gold-api.com (TSILVER) | `CD325S55WOZUGVIIFN7UTRIQMKA7CABEEWV2WSY7ED62W66KSZJ5J3AQ` |
| TESTUSD (SAC) | `CCK4KJGLGAKSZ55VWBZON7NG4TMDGRMDHQI2O6O6QMT5VYQ2JYBON664` |
| TGOLD (SAC) | `CCMP2RXFRXCW5A772VQK5ATTEDYLZMXKNXSOGBA3E6LCSLA4ZNL24IBM` |
| TSILVER (SAC) / TEUR (SAC) | `CALWPNDIPM234WZZ7ZNMRCIH4UUPECS4NVMC5JLZ6NSCBLE4VXMFIJIX` / `CBR6ITZQTLY3Z2C6GGHQE3BKH74ETBM4NI3GUFPYYUCMQI5D3W4UA5EY` |
| TBOND (SAC) | `CBOCSNRNNK6Q3UJRN4ANPHARGQ7AUWITCODBQBBAG3WXCRXIN2XNFRVP` |
| TGOLDSIM (SAC, FIXTURE) | `CAYGEQ3XYL5GDCQOSRSKLBXU7KQTJPO6KDWRBNKSYF23BMI5DGX72UHM` |
| Demo gold price (FIXTURE oracle, simulated) | `CDPAASHLGZJHWFA4GBHRE3T6TEUBP25W5YFKPEOZETNF4AS3KVE2IVQ7` |
| Demo ML-DSA smart account | `CD5JQO7HKNBBVFZVVKFBFB4RRQ76NE57MVLASKFRQMOZNLVJ6KX7G5G2` |
| EVM account factory (wasm `69995c9b…6cf3`) | `CANFUJ5GPS4VS6VIGB4WIOHFIMRVABBXTIHHQYOLILGVQUJM7IPA76AF` |

Full IDs are in [deployments/testnet.json](deployments/testnet.json), and every transaction hash is in [deployments/testnet-evidence.json](deployments/testnet-evidence.json).

## Who sells the protection, and at what price

Anyone can sell a floor by calling the contract; the web page now offers shared gains instead (**Price floors**); the full maximum payout is locked up front. On testnet the offers come from **one demo writer** run by us, kept fresh by `scripts/ts/quote-bot.ts` (`npm run quotes`, also started by `npm run demo`). No independent writers use the system. The same page also ran between two test accounts of ours with no bot in between: [offer](https://stellar.expert/explorer/testnet/tx/97ac2bbffd22d5a2dea22347306bd85622a03e963ce3a20e64cc86baae2e5647), [purchase of a third of it](https://stellar.expert/explorer/testnet/tx/5ad713320d1a3db88d9fd40471afb8514ac1a4537c75782f5abd7c5c46cafc17), [unsold part taken back](https://stellar.expert/explorer/testnet/tx/368f806ca1face70b9d7f98ec6db4d3826b8e0019724fb9811c1bf02be9969b9).

**Who carries the risk:** the seller. In a sharp fall every floor pays at once, so fees that look like steady income can turn into a large loss. At the light level's price on 2026-12-24 (about 0.04% for a week), 7,000 open $50 purchases would bring a seller about $140, and a 20% fall would cost about $42,000. A real seller would probably ask for more than our bot does, and in a real product SIDERIQ would not sell floors itself.

- **What is offered:** three **price floors** per asset (tight, balanced, light), as fully collateralized puts, for **any date the buyer picks** up to about three months ahead. The writer's bot prices the date on request (`/api/quote`) and opens an offer for exactly that quantity when the user buys; offers for about a week, a month and three months stay open on chain and are the fallback when the bot is off. The web app shows them as "worth at least $…", next to the total paid. For gold at $3,655 on 2026-12-22 they were $3,600, $3,500 and $3,400 per oz.
- **Premium:** Black-Scholes put value at zero rates, plus a 10% writer margin (`packages/sdk/src/pricing.ts`). Volatility is the higher of the 20- and 60-day realized volatility from Yahoo Finance daily closes, clamped per instrument. The three gold levels cost 2.46%, 1.37% and 0.68% of the price.
- **The lowest worth shown to a buyer** counts only the least quantity the swap may deliver, so pool fees and slippage are inside it. It holds at expiry, not before. If no valid price exists at expiry, the floor is void and only its premium is refunded.
- **Collateral:** a put locks its full strike. A seller can cover only the first part of a fall instead (a put spread, for example the first 10%): that locks, and can lose, a tenth as much, and the buyer carries whatever lies below it. The demo bot and the daily plans use full puts only. The registry caps one offer at 10,000 TESTUSD, so a single gold offer covers 2.5 oz.
- **Replacing offers:** an offer is replaced when its fair premium moves over 25%, under a quarter of its capacity is left, or it is close to expiry. The old one is cancelled 30 minutes later; sold positions are not affected.
- **Not covered:** one flat volatility, no skew, no hedging, no jump risk. The contracts never read this model.

## Fees

| What | Fee |
|---|---|
| Daily purchase | 0.2% of the money that goes to the purchase, inside the daily amount: about 10 cents of $50 |
| Switch into another asset | 0.2% of what the sale brings, taken only when the order is carried out |
| Price floor | 1% of its price, taken from the seller's side; the contract caps it at 5% |
| Shared gain | none; the contract has no fee and no admin |
| Plain sales, waiting orders, cancelling, stopping, withdrawing | none |

The 0.2% rate is fixed when the auto-buy and auto-switch contracts are deployed (they accept at most 0.5%) and nobody can change it afterwards. The admin can withdraw collected fees; deposits are counted separately and cannot leave that way. The app shows the fee in dollars before signing. Pools take about 0.3% per trade on top. The rate is a starting assumption, not tested against the market. A plan that sells and buys another asset pays the 0.2% twice: on the purchase and on the switch. Plans and orders in the first versions of both contracts pay no such fee and keep working there.

## Not built yet

- Locking a buying price ahead of time (calls), and being paid to buy lower.
- Taking a part of a shared-gain offer, or combining several sellers for one amount: today one owner accepts one whole offer.
- Gold price sources posted by independent operators. The two sources agree on chain today, but one key posts both.

## Prices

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

## Security summary

- **No unrestricted server key over user funds.** Admin keys can pause, set fees (capped at 5%), list instruments and withdraw *protocol fees only* (the 0.2% purchase and switch fee cannot be changed at all). Collateral, escrow and credits can only reach their owners. Solvency (balance ≥ liabilities) is asserted after every funds-moving call.
- **ML-DSA scope.** ML-DSA-65 protects authorization of the smart account's operations. It does **not** make Stellar consensus, Ed25519 fee-payer accounts, EVM accounts, LayerZero DVNs, issuer keys, oracles or the app as a whole post-quantum secure.
- Secrets are never committed (`.gitignore` covers `.env*`, `.secrets/`), and no admin key is exposed via `NEXT_PUBLIC_*`.

Details are in [THREAT_MODEL](docs/THREAT_MODEL.md).

## Third-party code and baseline

All SIDERIQ code was written during the hackathon. Third-party components are:

- LayerZero Stellar OApp/OFT/endpoint crates, vendored under `contracts/stellar-lz/vendor/layerzero`. MIT, upstream commit `02ccabdc1a9b011a42777fa94a54460ddf0fb445`.
- `@layerzerolabs/oapp-evm` 0.4.1, `@layerzerolabs/oft-evm` 4.0.1 and OpenZeppelin 5.6.1 (EVM).
- Third-party testnet contracts called (not vendored): Reflector FX oracle, Soroswap router/factory, Aquarius router and pools.
- soroban-sdk 30.0.0 / 25.1.1.
- `@stellar/stellar-sdk` 17.4.0, `@noble/post-quantum` 0.8.0, `ml-dsa` 0.1.3 (Rust tests only).
- Next.js 16, React 19, Tailwind 4, ethers 6, Stellar Wallets Kit 2.8.0 (MIT).

See [docs/HACKATHON_CONTRIBUTIONS.md](docs/HACKATHON_CONTRIBUTIONS.md).

## Docs

[Architecture](docs/ARCHITECTURE.md) · [Integration matrix](docs/INTEGRATION_MATRIX.md) · [Financial model](docs/FINANCIAL_MODEL.md) · [Threat model](docs/THREAT_MODEL.md) · [Demo runbook](docs/DEMO_RUNBOOK.md) · [Limitations](docs/LIMITATIONS.md) · [Hackathon contributions](docs/HACKATHON_CONTRIBUTIONS.md) · [Spec](docs/SPEC.md)

## License

Apache-2.0. Vendored LayerZero code remains MIT; see its LICENSE file.
