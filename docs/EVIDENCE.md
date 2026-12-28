# Evidence

Everything here ran on Stellar testnet with test tokens that have no value. The transactions are recorded in [testnet-evidence.json](../deployments/testnet-evidence.json) and [crosschain-evidence.json](../deployments/crosschain-evidence.json). All accounts are ours: the runs show that the mechanism works, not that there is demand. Runs on Demo gold use a simulated price (FIXTURE).

## Runs, step by step

### All three steps, one signature

Run on Stellar testnet on 2026-12-26 at the relayed market price of gold, from a script. The user signed only the first transaction; a separate bot account sent the other two.

| Step | What happened | Transaction |
|---|---|---|
| The user signs | A plan for 50 TESTUSD of TGOLD, with a price floor, then TBOND at the target | [`548ffcff…ecb2`](https://stellar.expert/explorer/testnet/tx/548ffcff7cb65c0ee7414f26ff70f55ce7482499ca5013dd3db518c8760eecb2) |
| Buy + protect | 0.0136 TGOLD bought together with a put at 3,600 until 2026-12-31, for 49.97 in total | [`5f7a0f76…e950`](https://stellar.expert/explorer/testnet/tx/5f7a0f76c62718cef7565d6f5cfbc4471061f341d109bd47e695663b1ec7e950) |
| Rotate | The gold sold for 49.40 and 45.15 TBOND bought with the money | [`bc24d985…d72b`](https://stellar.expert/explorer/testnet/tx/bc24d985051fbeecd554a6299bb136a2d9913320ddcf6298607e54a89179d72b) |

**This run shows the mechanism, not a profit.** The target was set to +0.01% on purpose, and we moved the test pool 0.7% below the market beforehand so that it would be reached at once. After the floor's price and the fees, the bond tokens were worth about 1 TESTUSD less than the 49.97 paid.

The same plan in the web app:

![The Buy page in three steps: how much and how long, a price floor, and when to sell and what to buy with the money](images/plan.png)

### A 5% rise, on a simulated price

Real gold rarely moves 5% in minutes, so this run uses **Demo gold**, whose price is **simulated** (FIXTURE). It was started from the web app with an ML-DSA account and one signature. The plan and switch contracts are the ones that serve real gold prices. This run has no price floor.

**1. Buy:** 50.00 TESTUSD for 0.0149 TGOLDSIM. [Transaction](https://stellar.expert/explorer/testnet/tx/4e428fd8af1ea5ae184fe3953366744460d3e0e6d7aa01cf0afc857986dca1b5)

**2. Rotate, under three minutes later, when the price is up 5%.** The demo gold is sold for 52.29 TESTUSD and 47.79 TBOND are bought, in [one transaction](https://stellar.expert/explorer/testnet/tx/6c74edcbce4d8774cacd48446f2864728dad4aed9716d0684eca120bd12ed77e). The user did nothing in between.

The finished plan is the picture at the top of the [README](../README.md).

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

**An ML-DSA account and a MetaMask account in one deal.** The owner's account accepts only ML-DSA-65 signatures; the account of the other side is controlled by an Ethereum key in MetaMask. The owner [listed 0.0035 oz of demo gold](https://stellar.expert/explorer/testnet/tx/65ecc7fe219c460d0839fe5cf499bec16d18b619cd9f0515c88a8c71cff87478) with at most 2% to lose, and 25 seconds later the other one [locked 12.04 TESTUSD](https://stellar.expert/explorer/testnet/tx/8523c8cd377690a551fec6cbb58a9910398e86327e35c46308ae8734c60ea1ed). The simulated price [rose from $3,511 to $3,833](https://stellar.expert/explorer/testnet/tx/b995b72056ef7b8839e8454f0b8253e4e40707748526ad93b2d3634d0470ea1c): of 1.13 gained, 0.69 stayed with the owner and [0.44 went to the other side](https://stellar.expert/explorer/testnet/tx/d8d679182ed7a4b68bf8be0ca868a0e241bafce1103685d91a9066b9afbd943b) in demo gold, and the 12.04 came back. Both accounts are ours.

**Limited loss on the contract in use.** The same rule as in the table above, 2% and 0.05 oz, repeated on the third version. The price [fell from $3,833 to $3,326](https://stellar.expert/explorer/testnet/tx/879ca13cfde1807c8aafa1c5476e208e1951888e82ee822339377e26ab743bf9): the gold lost 25.35, the other side [paid 21.51](https://stellar.expert/explorer/testnet/tx/4602926c4a7f0a1cf2af2b02277a829fe50fad5787c60d5ce4eadd89fbc03501), so the owner lost 3.83. It [rose from $3,326 to $3,833](https://stellar.expert/explorer/testnet/tx/25ce4ab7080aacc4bf06f78aa5af1d7f688e2282c4d43dc81b3e92909fbb9bc7): of 25.35 gained, 14.34 stayed with the owner and 11.01 went to the other side.

**Keeping the ounces.** After another rise the other side's share left the owner with 0.0478 of 0.05 oz. One button in **My gold** [bought the missing part for 7.77 dollars](https://stellar.expert/explorer/testnet/tx/2cccfd17faba04360efe10d9d828fca8c559e01e48e43c2064cc2489ad233ed8). After the fall above, the same button [turned the 18.39 dollars into about 0.0055 oz more](https://stellar.expert/explorer/testnet/tx/1f096964ef8a043351b122983fe10820ab9ae3b4cf47b4f82a8600de6ebf782d).

## Every feature with its evidence

The first "limited loss" runs of the shared gain used the second version of its contract. Both rules have since run on the third, which is the one in use (`shared_gain_limit_loss_v3_demo_gold`, `shared_gain_even_demo_gold` evidence).

| Feature | Status | Evidence |
|---|---|---|
| **Auto-buy plans**: "every day, $50 of gold; sell it if it rises 5%", with a price floor for each purchase only if the user asks for it. One signature and one deposit; each purchase and its sell order (and its put, if chosen) are created in one transaction and belong to the user. The contract refuses a stale price, a pool more than 1% above the market, or a premium over the signed limit, and that day is skipped. Stop at any time and the rest comes back | ✅ testnet, with a 60-second and 5-minute **test interval** (gold and silver); a 7-day plan at real 24-hour intervals was started on 2026-12-26 (`daily_plan`, `daily_plan_24h` and `daily_plan_four_days` evidence): four purchases so far, and it has not finished | without a floor: `plan_no_guarantee` evidence, buys `b85036ec…dfb3`, `dca91bfa…05b8`; with one: `auto_buy_plan`, `auto_buy_web` evidence, buys `e5c95f2d…334f`, `5b16f8b8…1d72` |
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
| Matrixdock XAUm | ❌ not verified; TGOLD stands in | [INTEGRATION_MATRIX](INTEGRATION_MATRIX.md) |
| SDEX (classic order book) | ❌ not integrable: classic path payments cannot be invoked from a Soroban contract, so they cannot be a leg of an atomic Protected Order | — |

Cross-chain funding: `submitFundedIntent` moves real (test) tokens through the OFT. The older `submitIntent` path is message-only, funded on Stellar from a TESTUSD test escrow by `fund_intent`.
