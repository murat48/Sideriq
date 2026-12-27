# Demo runbook

Everything below runs against the contracts that are already deployed on Stellar testnet (`deployments/testnet.json`). Every command shown exists in `package.json` or `scripts/`.

## 0. Setup (once)

```bash
npm install
# Stellar CLI identities used by the scripts (testnet, friendbot-funded):
for k in sideriq-deployer sideriq-keeper sideriq-writer sideriq-user sideriq-orders; do   # sideriq-pools: ./scripts/deploy-auto-buy.sh
  stellar keys generate $k --network testnet --fund 2>/dev/null || true
done
```

To redeploy your own instance instead of using ours, run `npm run build:contracts && npm run deploy:testnet && npm run seed:testnet`.

## 1. Oracle prices

`npm run demo` runs the price relay, which posts gold (Reflector mainnet and gold-api.com), silver and bond prices every 5 minutes; TEUR reads Reflector's testnet oracle directly. Without the relay there is no gold price after 15 minutes. At weekends and on holidays metals and FX have no prices and the guard rejects the old one, which is itself a demo of the freshness check.

Offers #1–#2 were created under the earlier FIXTURE policy and keep it. Only to settle those, run:

```bash
npm run keeper:fixture          # posts FIXTURE XAU to oracles A and B every 5 min
```

## 1b. Contract lifetimes (the day before, and again on the day)

```bash
npm run ttl                     # "renews itself in N days" must stay above 0 through the demo
npm run ttl -- --days 2         # top up with throwaway friendbot XLM (npm run demo also does this, every 6 hours)
```

If a contract reaches 0 while testnet rent is high, swaps through it fail with a fee error.

The TESTUSD faucet can run empty (it did on 2026-12-25). `./scripts/setup-faucet.sh` adds 100,000 more; run it the day before.

## 1c. Positions whose date falls on the demo

```bash
npm run short -- --expiry 2026-12-28T12:00:00Z --for <your G… or C… address>   # weekdays only: no gold price on weekends
npm run short -- --minutes 6 --for <address>                                     # settles about 16 minutes later
```

The demo writer locks the collateral and `sideriq-user` pays the premium. The default strike is 2% **above** the current price so that a payment is likely. Say this when you show it: the premium already includes that difference, so it is not a profit. `npm run demo` must be running within 24 hours after the date.

## 2. Start the app

```bash
npm run demo                    # builds, then http://localhost:3000 + the always-on cross-chain keeper (demo:dev = live reload)
```

The home page has a **Get started** checklist: connect a wallet (Stellar Wallets Kit: Freighter/Varial, xBull, LOBSTR, Albedo, …, switched to **Testnet**), get test XLM from friendbot, enable the TESTUSD/TGOLD trustlines with one signature, and get 5 000 TESTUSD from the in-app faucet. The faucet needs `./scripts/setup-faucet.sh` once (it writes the server-only `FAUCET_SECRET` to `apps/web/.env.local`). Without it, add a trustline to `TESTUSD:GBGVGMO6HFI777ZAFFHWB4BZETECQ6AGRVWH5EMWE7RBKB2I756FGACT` in your wallet, then send some from a funded CLI identity:

```bash
stellar contract invoke --network testnet --source sideriq-user \
  --id CCK4KJGLGAKSZ55VWBZON7NG4TMDGRMDHQI2O6O6QMT5VYQ2JYBON664 -- \
  transfer --from $(stellar keys address sideriq-user) --to <YOUR_G_ADDRESS> --amount 50000000000
```

## 3. Demo script (about 6 minutes)

1. **Home.** In a browser without an account it opens with **First, which account do you want to use?** (step 2 below); after that, with "What do you want to do?" and six answers: buy every day, buy with a price floor, buy and move into bonds, sell, protect gold you already have, earn a fee by selling a floor. Each opens its page with that answer filled in. **Just show me how it works** opens Demo gold with one day, +5% and the bond token already chosen. Say once: "TESTUSD stands in for USDT0, which exists only on mainnet." The account setup with test money moves under the answers once an account exists; LayerZero and ML-DSA-65 are supporting features further down.
2. **Home → ML-DSA account → Create my ML-DSA account.** The home page asks which account to use (ML-DSA, a Stellar wallet or an Ethereum wallet) and lists the differences; nothing is preselected. Then three steps: create, back up, get test dollars. (The Buy page offers the same choice when no wallet is connected.) The browser generates an ML-DSA-65 key and deploys the account; a local testnet fee key pays, so there is no wallet prompt. **Download key file**, tick the box, **Use my ML-DSA account**, then **Get 5,000 TESTUSD**. (With a Stellar wallet connected, use **Set it up here** under the home page title; the local testnet fee key still pays, so the wallet does not have to be funded.) To use the Stellar wallet itself (Varial, formerly Freighter) instead, set it to Testnet and follow the bar at the top of the page: **Activate → Add tokens → Get test dollars**.
3. **Buy gold** (the ML-DSA account is selected automatically). Three steps. **1 Buy:** $50 a day, 7 days. **2 Protect** (optional): **Add a price floor?**, the default is No. **3 Rotate** (optional): sell at +5% (or type any percentage; at +1% the page warns if the fees cost more than the gain), and what to buy with that money (choose **US bond token**; the default keeps the dollars). The box shows about $51 in TBOND if it rises 5% and "worth less, the loss is yours" if it falls; the 0.2% fee (10 cents) is shown under it. Say it in one sentence: "It buys $50 of gold every day; when a purchase is up 5% it sells it and buys the bond token; if gold falls, that is your risk, unless you add a floor." Click **Yes, buy one from a seller** to show it: the box changes to "at least $46", and the text says that a seller locks the money, not SIDERIQ, and that on testnet this seller is our demo bot. This is the options venue; for the demo choose either. The three steps on real gold prices are linked in the README, "See it run"; that run used a +0.01% target and a pool we moved, so say so. For the demo open **Details & settings → How often → Every 5 minutes (test setting)** and say so. Click **Start**: the first purchase appears within a minute in the plan card, with what was paid, what it is worth now and the profit or loss (the live gold price is above it). The card links the signing, purchase and sale transactions on stellar.expert; click them to show that it happened on chain. Open **Each purchase** (**Each purchase and its price floor** with a floor), then **Stop and get the rest back**.
   **Then the 5% rise, live, on Demo gold.** Choose **Demo gold** in the product picker (label: FIXTURE PRICE). Set 1 day, +5% and **US bond token**, and click **Buy $50 of demo gold**. Its price is a wave of ±8% every 10 minutes: start while the chart is near its lowest point, and the purchase is sold and TBOND bought about 3 minutes later. The low point comes 7.5 minutes after every full 10 minutes on the clock (12:07:30, 12:17:30, …), so click at about minute 7, 17, 27 and so on. Bought near the top it has to wait for the next wave and may not reach +5%. Say: "To show a 5% move in minutes, this product uses a simulated price. The contracts are the same ones that run on real gold prices." Never present it as a real market move.
4. **Sell.** Set a price it "falls to", "rises to" or both (with both, the amount is split in half). SIDERIQ takes no fee on a plain sale (the pool takes about 0.3%), and the order bot sells when the price is reached.
   Then the switch: "rises to" **+5%**, a small amount, and under *What should happen with the money?* choose **Buy the US bond token**. Say it in one sentence: "When gold is up 5%, it sells the gold and buys the bond token, in one transaction." Place it and show it waiting. To show one being executed, run `npm run switch:test` beside it (its trigger is already reached; say so).
   **Then the market behind the guarantee (two accounts).** Say: "SIDERIQ does not insure anyone. It brings together someone who wants a floor and someone who accepts the risk for a fee." As the first account, open **Price floors → Sell a floor** (or **Earn a fee by selling a floor** on the home page), keep the defaults (about $200 worth), read the dark box aloud ("the most you can lose") and lock the money. As the second account (another browser profile), choose that offer under **Price floors → Buy a floor** (the **Seller** column shows the first account's address; the other offers say "demo bot") and buy a part of it. If both accounts are yours, say "two accounts, no bot in between", not "two independent users". The money stays locked in the contract until the date; **Shortest** picks the next day with market prices. A short example with a floor at the market price ends on 28 Dec 2026, 15:00 UTC (`two_account_floor_short` evidence). The defaults need a live gold price. To show a seller who limits the loss, choose **How much of a fall do you cover? → First 10%**: a tenth of the money is locked, and the buyer sees that the fall below it is theirs.
   **The whole floor in minutes, any day:** both accounts choose **Demo gold** (FIXTURE PRICE) on the same page. The seller publishes at about minute 2 of a 10-minute wave (12:02, 12:12, …) with **6 minutes**; the buyer buys within five minutes. The price is then low at the end, and about two minutes later the order bot settles it and pays both. The buyer sees the payment in **My gold → History**. Say that the price is simulated and that the time was chosen so that it falls. With one account only, **Get a 7-minute floor from the demo bot** opens an offer from our bot; press it in the first two minutes of a wave to see a payout.
   **Without a fee: share the gain.** **Price floors → Share the gain → Demo gold.** Alone: buy 0.05 oz of demo gold first, then **Get a 7-minute offer from the demo bot** and accept it. In the first two minutes of a wave you see a fall covered; four to eight minutes in you see a gain shared. With two accounts, the first chooses **I have dollars and cover somebody** and sets where the cover begins, how much of a fall it covers, its part of a rise and the most it can earn. Read both dark boxes aloud: nobody pays a fee, the seller can lose only what is locked, and above the limit the whole rise is the owner's. The bot pays both about two minutes after the end (**My gold → History**). Say that the price is simulated.
5. **Negative case.** On `/trade` (linked from System & evidence), set the amount to 2 500 (above the policy's 2 000 per-transaction limit). Simulation fails with *Authorization rejected*: the smart account's `__check_auth` enforces the policy before any funds move. (The Buy page warns about the same limit before signing.)
6. **My gold.** Left: what is owned and its total value. Right: what is running now (plans, waiting orders, price floors). Finished plans and the technical tables are under **History**. About 10 minutes after the date the order bot settles the position and pays; **Get result** does the same by hand. For a completed lifecycle, see position 2 in Activity: the FIXTURE expiry observation, settlement at 3 750.50, and both claims.
7. **More → LayerZero: buy from Ethereum.** Explain the LayerZero path (EIDs 40231 ↔ 40600, 313-byte payload preview). With **Details & settings → Send the funds with the order** checked (the default), the escrow travels as TESTUSD through the LayerZero OFT and the order is opened on Stellar by `lz_compose`; unchecked, it is the message-only path funded from the test escrow.
8. **More → System & evidence.** Show live solvency (balance ≥ liabilities) and the oracle guard: the two gold sources that must agree, 15 min freshness, decimals and resolution checks. Point out the live/FIXTURE badges and testnet labels.
9. **Activity** (linked at the top of System & evidence)**.** Recorded evidence (each row links to stellar.expert) and live contract events.

**When:** live gold and euro prices exist on weekdays only. On 25 to 27 December 2026 (Christmas and a weekend) the price may be missing or stand still; plans can then wait and guarantees may not be quoted. Demo gold works at any time, and on closed days the Buy, Sell and Price floors pages offer it.

## 4. Command-line evidence (already recorded)

```bash
npm run demo:mldsa              # ML-DSA protected_buy + tampered / wrong-key / policy rejections
```

The evidence is appended to `deployments/testnet-evidence.json`. That file already contains the atomic Protected Order, the ML-DSA run, and the full option lifecycle for position 2: FIXTURE expiry observation, settle (3 750.50), buyer claim 37.375, writer claim 62.625.

## 4b. Other products: silver, a euro fund and a bond token

The **Buy**, **Sell**, **Price floors**, **Spot trading** (`/trade`) and **Buy from Ethereum** pages have a product picker: **Gold** (TGOLD), **Silver** (TSILVER), **Euro fund** (TEUR, a euro money-market fund stand-in) and **US bond token** (TBOND, follows USTRY; a test token, not a bond). Sources: README "Prices". Pick one, then buy it spot or with protection exactly as for gold. `npm run demo` keeps the prices fresh by running the relay; **System** shows the feeds and their age. Stellar-wallet users add the new trustlines with one signature on the home page.

## 5a. Coming from Ethereum (web app)

Click **Ethereum wallet** in the top bar and pick MetaMask from the list (every installed wallet that supports EIP-6963 is listed; MetaMask, Phantom and Rabby have install links). The app adds/switches to Arbitrum Sepolia and opens the Cross-chain page. **Get 2,000 test TESTUSD** pays from the Arbitrum faucet (`/api/evm-faucet`, set up once with `scripts/ts/setup-evm-faucet.ts`, which bridges TESTUSD to a dedicated faucet wallet through the OFT; the OFT has no mint function). The gold goes to your own Stellar account, controlled by your MetaMask key. If that account does not exist yet, it is created automatically when you send (no extra MetaMask prompt). **Change** lets you connect a Stellar wallet or paste another address instead. Then **Send order + funds**.

### 5b. Trade on Stellar with MetaMask only (no Stellar wallet)

1. With MetaMask connected and no Stellar wallet, the home page (From Ethereum, last step) or the Cross-chain page shows **Create my Stellar account**. The factory deploys a Stellar account owned by the MetaMask address (no MetaMask prompt; a throwaway testnet fee key funded by friendbot pays). The top bar then shows `Stellar · C…` (or an **Act as: MetaMask account** option when a Stellar wallet is also connected).
2. Open **Buy gold**. If the account has no TESTUSD, click **Get 5,000 test TESTUSD** (the Stellar faucet pays C-addresses through the TESTUSD asset contract).
3. Click **Start**: MetaMask shows EIP-712 "StellarAuthorization" requests. Accounts made before plans existed first sign a policy update that allows the auto-buy contract, then the plan itself. The purchases need no further signature.
4. Amounts above the account's policy (2,000 TESTUSD per transaction, 5,000 per day) are blocked in the page before MetaMask is asked to sign.
5. **My gold → Withdraw to a Stellar wallet**: pick a Stellar wallet (the connected one, or paste a G-address with a TGOLD trustline), a token and an amount. The first time, MetaMask signs twice (add the wallet to the account's allowed recipients, then the transfer); after that, once.

Command-line version of the same flow (an ethers wallet in place of MetaMask): `node --experimental-strip-types scripts/ts/evm-account-demo.ts`.

## 5. Cross-chain round trip with a real token transfer (OFT)

Status: **demonstrated twice** on 2026-12-21. Order `0x72edb039…` ran on Soroswap with manual `lz_receive`/`lz_compose`; order `0x8edbd2b3…` ran on Aquarius fully automatically after the executor budgets were raised. Everything is deployed and wired; a new run needs:

```bash
export EVM_DEPLOYER_KEY=0x…            # testnet key; never commit it
# 1. TESTUSD to Arbitrum Sepolia (once; Stellar lock -> Arbitrum mint)
node --experimental-strip-types scripts/ts/oft-bridge.ts 0x<your EVM address> 1100
# 2. funded intent: approve + submitFundedIntent (OFT send with the order as compose)
STELLAR_OWNER=<G or C address> OFFER_ID=3 SPEND=80 LIMIT=3900 npm -w @sideriq/evm run submit-funded:arbsep
# 3. execute on a venue and ACK back
ADAPTER=aquarius_adapter npm run keeper:crosschain -- 0x<orderId printed above>
```

If LayerZero Scan shows the OFT packet or the compose as `SIMULATION_REVERTED`, anyone can execute them:

```bash
RECEIVER=testusd_oft npm run deliver:lz -- 0x<source tx hash>              # OFT lz_receive
node --experimental-strip-types scripts/ts/lz-compose.ts 0x<source tx hash>  # gateway lz_compose
```

To change the budgets, run `LZ_STELLAR_OFT_GAS=<n> LZ_STELLAR_COMPOSE_GAS=<n> npm -w @sideriq/evm run deploy-oft:arbsep` (idempotent; it only re-sets peers and options).

## 6. Cross-chain round trip, message only (requires Arbitrum Sepolia ETH)

Status: **demonstrated twice** on 2026-12-21 against gateway v1 (orders `0xaec77d5f…73bd` and `0x7a124f16…c5b7`; the second ran fully automatically). Gateway v2 keeps this path. A new run needs only the last two commands:

```bash
export EVM_DEPLOYER_KEY=0x…            # testnet key; never commit it
npm run deploy:evm                     # deploy SideriqIntentGateway, setPeer(40600), enforced options
npm run wire:lz                        # Stellar gateway: set_peer(40231), enforced ACK options
STELLAR_OWNER=<G or C address> OFFER_ID=1 SPEND=1000 LIMIT=4000 npm run submit:evm
# nothing else: `npm run demo` (or `npm run keeper:watch`) funds, executes and ACKs it automatically
# one-off alternative: npm run keeper:crosschain -- 0x<orderId printed above>
```

Track the message on https://testnet.layerzeroscan.com. The Transfer page shows the five-step status for the order ID. Evidence is written to `deployments/crosschain-evidence.json`.

If LayerZero Scan shows `SIMULATION_REVERTED` with "Gas limit exceeded" on Stellar, the message is still verified and anyone can execute it:

```bash
npm run deliver:lz -- 0x<source tx hash>
```

The keeper then proceeds automatically. To change the budget for future messages, run `LZ_STELLAR_GAS=<n> npm run deploy:evm` (idempotent; it only re-sets options).
