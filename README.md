# SIDERIQ

<p align="center"><img src="docs/images/logo.jpg" alt="SIDERIQ logo: a gold and silver S with an orbit, a star and rising bars" width="520"></p>

**Buy gold every day, protect it if you want, and rotate into bonds. One signature.**

**[Try it live: sideriq.vercel.app](https://sideriq.vercel.app)** (Stellar testnet, nothing to install, no wallet needed)

*Our bots post the prices, from the team's computer. If a price is old, they are off at that moment: please try again later, or [run your own sandbox](#your-own-sandbox-your-keys-your-bots), which does not need us. The [recorded transactions](docs/EVIDENCE.md) show every step.*

[Guide and local setup](#try-it) · [What works today](#what-works-today) · [Built on](#built-on) · [All transactions](docs/EVIDENCE.md)

SIDERIQ is an app on Stellar for people who save in gold. A plan has up to three steps:

| 1. Buy | 2. Protect (optional) | 3. Rotate (optional) |
|---|---|---|
| An amount every day, for as many days as you choose. Stop at any time and the rest comes back. | A price floor for each purchase. Another user sells it and locks the full payout first. | At your target, for example +5%, the gold is sold and all of the money buys a bond token, in one transaction. |

![A finished plan on demo gold, whose price is simulated: paid 49.99 dollars, sold at +5%, now 51.77 dollars in the bond token](docs/images/sold.png)

*A finished plan on Demo gold, whose price is simulated (FIXTURE). The user signed once: [bought](https://stellar.expert/explorer/testnet/tx/4e428fd8af1ea5ae184fe3953366744460d3e0e6d7aa01cf0afc857986dca1b5), then [sold and moved into the bond token](https://stellar.expert/explorer/testnet/tx/6c74edcbce4d8774cacd48446f2864728dad4aed9716d0684eca120bd12ed77e) under three minutes later. [More runs, also at the real gold price](docs/EVIDENCE.md).*

**Everything here runs on Stellar testnet with test tokens that have no value.** Without a price floor, a fall is the user's loss.

## Who needs this

- **Someone who saves in gold a little at a time** and does not want to watch the price every day. One signature replaces the daily purchase, the sell order and the move into bonds.
- **Someone who will sell their gold in the coming months** and is afraid of a fall until then. Someone who keeps gold for years and counts in ounces does not need protection, and the page says so.
- **Someone with idle dollars** who expects the price to rise and is ready to carry a part of the risk for a part of the gain.

The hard part is the last group, and we have not tested demand with real users. On testnet the other side is usually our own demo bot.

## Usage scenarios

The people are invented and the amounts are examples, with gold at $3,600 an ounce. They are not results or forecasts.

| Way | What the user does | What happens |
|---|---|---|
| **1. Buy** | Emma buys $50 of gold every day for 30 days and deposits $1,500. | After 10 purchases Emma stops the plan. The gold stays with Emma and the other $1,000 comes back. |
| **2. Buy → Rotate** | James buys $100 of gold and chooses "sell at +5%, then buy the bond token". | At +5% the gold is sold and James has about $104 of the bond token, after fees. If the target is not reached in 30 days, the gold comes back to James. |
| **3. Buy → Protect** | Olivia buys $50 of gold with a price floor of $46 for about a week. The floor costs about $0.64 of the $50. | Gold falls 20%: Olivia's gold is worth about $39 and the seller of the floor pays about $7. If gold rises, all of the gain is Olivia's. |
| **4. Sell at a price** | Noah has 1 oz and sets two prices: sell half if gold falls to $3,420, half if it rises to $3,960. | Each half is sold only if its price is reached. Noah can cancel at any time and get the gold back. |
| **5. Sell and switch** | Isabella has gold and chooses "if it rises 10%, buy silver with the money". | The sale and the purchase happen in one transaction, both or neither. |
| **6. Pay from Ethereum** | Ethan has dollars on Arbitrum and sends one order from an Ethereum wallet. | LayerZero carries the money and the order to Stellar, where the gold is bought for Ethan. |
| **7. Start without a wallet** | Charlotte creates an ML-DSA account in the browser and saves the key file. | Charlotte can buy, sell and use price floors, within the account's spending limits. |

**8. Limit my loss.** Lucas has 1 oz, worth $3,600, and will sell it in three months. Lucas accepts to lose at most 10%, $360. Sophia has dollars, expects a rise, and locks $3,240. The page gives Lucas the first 6% of a gain, $216.

| Gold after three months | Lucas | Sophia |
|---|---|---|
| Falls to $3,000 | −$360 instead of −$600 | −$240 |
| Falls to $3,500 | −$100 | $0 |
| Rises to $4,200 | +$408 of a gain of $600 | +$192, paid in gold (about 0.046 oz) |

Lucas then has about 0.954 oz, worth more than the ounce at the start, and can buy the missing part back for about $192.

**9. Half and half.** Daniel has 0.5 oz, worth $1,800. Mia locks $900. The two share every change equally.

| Gold on the date | Daniel | Mia |
|---|---|---|
| Falls to $3,000 | −$150 instead of −$300 | −$150 |
| Rises to $4,200 | +$150 of a gain of $300 | +$150, paid in gold |

## Sharing the risk of gold you already have

The owner lists their gold on the **Price floors** page. Somebody with dollars takes the listing and locks enough to pay their part of any fall. The deal starts at the price of that moment and ends on the date. Nobody pays a fee. The owner chooses one of two rules:

| | Limit my loss | Half and half |
|---|---|---|
| The rule | "I lose at most $20. The first $12 of a gain is mine, and we share the rest." | "We share every gain and every loss equally." |
| $200 of gold falls to $100 | owner −$20, other side −$80 | −$50 each |
| It rises to $240 | owner +$26, other side +$14 | +$20 each |
| The other side locks | $180 | $100 |

![The Price floors page: how much gold, how to share, until when, and a table of what each side gains or loses](docs/images/floors.png)

The $12 is computed from the loss and the length of time (here three months), so that both sides give about as much as they get. It is an [estimate](docs/FINANCIAL_MODEL.md). After a gain the owner has a little less gold, worth more; one button buys the missing part back.

Tried on testnet with Demo gold (simulated price) and our own accounts:

| Run, 0.05 oz | Price | Owner | Other side |
|---|---|---|---|
| Limit my loss (2%), a fall, no bot between the two accounts | $3,833 → [$3,326](https://stellar.expert/explorer/testnet/tx/879ca13cfde1807c8aafa1c5476e208e1951888e82ee822339377e26ab743bf9) | −3.83 instead of −25.35 | −21.51 |
| Limit my loss (2%), a rise | $3,326 → [$3,833](https://stellar.expert/explorer/testnet/tx/25ce4ab7080aacc4bf06f78aa5af1d7f688e2282c4d43dc81b3e92909fbb9bc7) | +14.34 | +11.01 |
| Half and half, a fall, no bot between the two accounts | $3,769 → [$3,689](https://stellar.expert/explorer/testnet/tx/1f163e060bca99acb2f2b20ff73935cc3748f7bf0e3430511b863691660deef3) | −2.01 | −2.01 |
| Half and half, a rise | $3,326 → [$3,833](https://stellar.expert/explorer/testnet/tx/5792d435caf75dd30298c6794f1ec9a5c515504b33450e14c757421cb5dfb6c9) | +12.67 | +12.67 |

A daily plan can also buy a floor for a fee, a fully collateralized put option. [All runs](docs/EVIDENCE.md).

## The options venue and its oracle guards

- **Between users.** SIDERIQ is the venue, not the insurer, and guarantees nothing itself. The other side locks its full obligation first. No leverage, no margin, no crypto options: only real-world assets.
- **Oracle guards: no good price, no trade.** The contracts refuse a price that is stale, two gold sources more than 0.5% from their mean, and a pool more than 1% above the market. If there is no valid price at the end, both sides get back what they locked.
- **Nobody can move the money.** Contracts check that they can pay everyone after every transfer. Admin keys cannot touch deposits, and the shared-gain contract has no admin at all. Anyone may run the bot's transactions, because the contracts check price, amount and target themselves.

The contracts are not audited. See the [threat model](docs/THREAT_MODEL.md).

## LayerZero: pay on Arbitrum, own on Stellar

Many people hold their dollars on Ethereum networks, while SIDERIQ's gold and price floors are on Stellar. LayerZero connects the two: the user sends one order from an Ethereum wallet, with no separate bridge and no second order on Stellar.

```
Arbitrum                          LayerZero                    Stellar
user sends dollars + order  ───▶  token and order together ──▶ gateway opens the order
                                                               gold is bought, with a floor if chosen
order shows "Executed"      ◀───  confirmation  ◀───────────── gateway reports the result
```

LayerZero does three jobs here:

1. **Carries the money.** TESTUSD is a LayerZero OFT: it is burned on Arbitrum and unlocked on Stellar. USDT0 is built on the same standard.
2. **Carries the order with it.** The instructions travel as a compose message with the token, so the money arrives already knowing what to buy, at what highest price and until when.
3. **Brings back the answer.** Stellar sends the result to the contract on Arbitrum.

One complete run on testnet, with no manual step, in about four minutes:

| Step | Where | What happened |
|---|---|---|
| 1 | Arbitrum | [Order sent](https://sepolia.arbiscan.io/tx/0x27560f704068de589286b091e654d69eebfa68519017e48af606a5361173c6ed) with 80.83 TESTUSD |
| 2 | Stellar | [LayerZero delivered](https://stellar.expert/explorer/testnet/tx/aef7d13ff731643047acf484f4e98dfc764f726f6130b22c8b07a69650c0ccc2) the money, then the order |
| 3 | Stellar | [0.0218 TGOLD bought on Aquarius with a price floor](https://stellar.expert/explorer/testnet/tx/5d1a2dd2fd54f1802d491be59477ecd72de88d9e652da398ac181623eb84bae0), in one transaction |
| 4 | Stellar | [Result sent back](https://stellar.expert/explorer/testnet/tx/45e04079acaccdd28a77570a5e03c0a8b0676d974c9e57cac4a2ae62e1322a03) |
| 5 | Arbitrum | [Order marked as executed](https://sepolia.arbiscan.io/tx/0x3cd0aab0fe8696a5cb74ef76067ac8781c920b061c7d8fb5d0d7b17c002481c6) |

**If something goes wrong**, for example the price limit is not met before the deadline, the money goes to the Stellar account named in the order, not back to Arbitrum. The Arbitrum gateway holds no funds, and the Stellar gateway accepts orders only from its own Arbitrum contract.

**Limits.** From Ethereum a user can make single purchases, with or without a floor; daily plans and shared gains start on Stellar. The app cannot send dollars back to Arbitrum yet: the user sells on Stellar and can withdraw to a Stellar wallet. The bridge itself works in both directions, and we have sent TESTUSD from Stellar to Arbitrum with a [script](scripts/ts/oft-bridge.ts). LayerZero's automatic delivery sometimes stopped because its fee budget was too low; those messages were then delivered by hand, which anyone may do. [Details](docs/LIMITATIONS.md) · [Architecture](docs/ARCHITECTURE.md) · [All cross-chain transactions](deployments/crosschain-evidence.json)

## ML-DSA accounts: a post-quantum signature on every order

Today's wallets sign with elliptic-curve keys. A large enough quantum computer could work out such a key from its public part. None exists yet, but savings are kept for many years. ML-DSA-65 is a signature standard (NIST FIPS 204) designed to resist that, and Stellar's Protocol 30 can check it inside a contract.

SIDERIQ uses this for a **smart account that accepts only ML-DSA-65 signatures**:

1. **Create.** The browser makes the key, the user saves the key file, and the account is created on Stellar. No wallet, extension or XLM is needed.
2. **Sign.** For each plan, order or withdrawal the browser signs, and the account contract verifies the signature on chain before anything moves. A signature is valid for one action of one account.
3. **Limit.** The account checks each order as well as the signature. It calls only the contracts on its list, sends only to recipients on its list, and starts with a limit of 2,000 TESTUSD per transaction and 5,000 a day. The owner's key can change these rules, so they stop a wrong or oversized order, not a thief who has the key.
4. **Replace.** The key can be changed while the account and its balance stay. An optional recovery key can propose a new one, which takes effect after at least 24 hours unless the owner cancels it. Replacing a key has passed automatic tests only; it has not been run on testnet.

Tried on testnet:

| Test | Result |
|---|---|
| Buy gold with a price floor | ✅ [authorized by an ML-DSA-65 signature](https://stellar.expert/explorer/testnet/tx/9214669e9eeabbe103065c753eecc01b316d6d44b3128c3c54a27270afa9a199) |
| List gold on the Price floors page | ✅ [from the web app](https://stellar.expert/explorer/testnet/tx/d78c72cc6b4ec84fa1415ca4555dfa42cd447748eddcb7887082fb9f722a9154) |
| Withdraw to a normal Stellar wallet | ✅ [from the web app](https://stellar.expert/explorer/testnet/tx/29dbc487ba691044587d59f780b12bffedc1496416d78929162673d4c60d33b5) |
| A changed signature, or another key | rejected in simulation |
| A correct signature, but a recipient not on the list | rejected in simulation |

**What it does not cover.** Only the authorization of this account's actions is post-quantum. The network's own consensus, the key that pays the transaction fee, LayerZero and Ethereum are not. The key is kept unencrypted in the browser and in the key file, which is acceptable only on testnet; whoever has the file controls the account. [Threat model](docs/THREAT_MODEL.md) · [Account design](docs/ARCHITECTURE.md#ml-dsa-smart-account)

## Built on

| Service | What SIDERIQ uses it for |
|---|---|
| **Stellar and Soroban** | All contracts, tokens and accounts; Protocol 30 checks the ML-DSA signatures |
| **[Reflector](https://reflector.network)** | Prices: gold and the US Treasury token from Reflector on Stellar mainnet, brought to testnet by our relay; the euro directly from Reflector on testnet |
| **[Soroswap](https://soroswap.finance)** | Exchange: gold, silver, euro and bond tokens are bought and sold in its testnet pools |
| **[Aquarius](https://aqua.network)** | A second exchange for the same tokens except Demo gold; the bot takes the better of the two prices |
| **[LayerZero](https://layerzero.network)** | Carries the money and the order from Arbitrum to Stellar, and the result back |
| **[gold-api.com](https://gold-api.com)** | The second gold price, which must agree with Reflector, and the silver price |
| **[Stellar Wallets Kit](https://stellarwalletskit.dev)** | Connects the Stellar wallets |

The pools are real testnet pools, filled with our test tokens. [How each price arrives](docs/PRICES.md).

## Also built in

- **Stellar wallets:** Varial (formerly Freighter), xBull, LOBSTR, Albedo, Rabet, Hana and eight more, through Stellar Wallets Kit. The user approves every order in the wallet. Not every wallet in the list has been tried by hand.
- **Ethereum wallets:** MetaMask, Rabby and others can pay from Arbitrum, or control their own Stellar account with the Ethereum key. Only MetaMask has been used by hand.

## What works today

| | Status on Stellar testnet |
|---|---|
| Buy, protect and rotate with one signature | ✅ [at the real gold price](https://stellar.expert/explorer/testnet/tx/bc24d985051fbeecd554a6299bb136a2d9913320ddcf6298607e54a89179d72b) with a +0.01% test target; at +5% only on the simulated price |
| Purchases at real 24-hour intervals | ✅ a 7-day gold plan, signed once: [first purchase](https://stellar.expert/explorer/testnet/tx/2d9ec559ac13c6189a7fe10541b726f9ab6620bd2398cd2476461417da2e459c) on 25 December at 21:21 UTC, [second](https://stellar.expert/explorer/testnet/tx/c907fc8e48b60d18b9bcc0c4b6eaa1d466b66fd10f1e7e1a681c3d5d366fdd68) 24 hours later. The plan is still running |
| Floors and shared gains, settled and paid | ✅ including two accounts with no bot between them; shared gains only on the simulated price |
| Trades on Soroswap and Aquarius | ✅ real testnet DEXes, pools filled by us |
| ML-DSA and Ethereum-key accounts | ✅ created and used from the web app. In one deal an ML-DSA account [listed demo gold](https://stellar.expert/explorer/testnet/tx/65ecc7fe219c460d0839fe5cf499bec16d18b619cd9f0515c88a8c71cff87478) and a MetaMask account [took the other side](https://stellar.expert/explorer/testnet/tx/8523c8cd377690a551fec6cbb58a9910398e86327e35c46308ae8734c60ea1ed), with no bot between them |
| Arbitrum → Stellar → Arbitrum with a token transfer | ✅ twice, once fully automatic |
| Real USDT0, real gold token, mainnet | ❌ |

194 tests pass (172 Rust, 12 SDK, 10 EVM). Every feature with its transactions: [docs/EVIDENCE.md](docs/EVIDENCE.md).

**What is not real here**

- **TESTUSD stands in for USDT0**, which exists only on mainnet. It crosses from Arbitrum as a LayerZero OFT, the token standard USDT0 is built on. It is not USDT0 and is never labelled as it; using the real one is the mainnet plan and has not been tested.
- **TGOLD, TSILVER, TEUR and TBOND** are test tokens with no value. TBOND is not a bond and pays nothing.
- **Prices are real market data, except Demo gold**, whose price is simulated (FIXTURE). Gold, silver and bond prices are relayed by one SIDERIQ operator key, not a decentralized oracle. [How prices arrive](docs/PRICES.md).
- Nothing here is a financial product, has regulatory approval, or should hold real funds. [All limitations](docs/LIMITATIONS.md).

## Try it

**Online:** open [sideriq.vercel.app](https://sideriq.vercel.app) and follow the steps under "A whole plan in about ten minutes".

**On your computer, with our bots:** you need [Node.js](https://nodejs.org) 22.12 or later and Git, on Linux, macOS or Windows with WSL. No key, wallet, `.env` file or deployment is needed: the contracts are already on Stellar testnet.

```bash
git clone https://github.com/murat48/Sideriq.git
cd Sideriq
npm install
npm run demo        # builds the app, then open http://localhost:3000
```

The terminal says that the bots were not started. That is expected: this way uses the SIDERIQ team's bots. To run everything yourself, set up your own sandbox below.

**A whole plan in about ten minutes**

1. On the home page choose the **ML-DSA account** and create it. Download the key file when asked. A Stellar wallet set to Testnet works too.
2. Click **Get 5,000 test TESTUSD**. It takes about 10 seconds.
3. Open **Buy** and choose **Demo gold**. Its price is simulated and moves 8% up and down every 10 minutes, so it also works at weekends, when real gold has no price.
4. Set 1 day, sell at **+5%**, then buy the **US bond token**, and sign once. Start when the chart is near its lowest point, at about minute 7, 17, 27 and so on of the hour.
5. The purchase appears within one or two minutes, and the sale into the bond token when the price is up 5%. Each step links to its transaction.

**Price floors in about ten minutes, alone**

1. Buy a little **Demo gold** on the **Buy** page and choose "Keep it".
2. Open **Price floors → I have demo gold**, enter an amount worth up to $500, keep "Limit my loss" and publish.
3. Wait. If nobody takes the listing, our demo bot does after about a minute and a half. It finds the listing on chain, so this works on the website too.
4. The deal ends at the time you chose. A few minutes later the result is paid and appears under **Your results**.

**To be the other side,** list with a second account in another browser profile and take the listing with the first one within a minute, before the bot does. When the app runs on the same computer as the bots, two buttons make this faster: "Let our demo bot take it" and "Get a listing from the demo bot". The website cannot reach the bot directly, so it does not show them.

The bot does this for Demo gold only. A listing of any other product waits for a real person.

### Your own sandbox: your keys, your bots

One command creates your own keys and your own copy of the contracts on Stellar testnet. After that nothing depends on the team.

1. Install the [Stellar CLI](https://developers.stellar.org/docs/tools/cli/install-cli) 30 or later. `python3` and `curl` are needed too. Rust is not.
2. In the project folder, after `npm install`:

```bash
npm run sandbox     # about 7 minutes, once; if it stops, run it again and it continues
npm run demo        # the app and all your bots, then open http://localhost:3000
```

**The keys.** You do not write any key into a file. The command creates these six in the Stellar CLI's own keystore (`~/.config/stellar/identity`, see them with `stellar keys ls`) and gives each free test XLM. The bots read them from there.

| Key | What it does |
|---|---|
| `sideriq-deployer` | Admin of your contracts; posts the gold, silver and bond prices |
| `sideriq-usd-issuer` | Issues your test tokens |
| `sideriq-sim` | Posts the simulated price of Demo gold |
| `sideriq-orders` | Makes due purchases, sales and payouts |
| `sideriq-writer` | The demo bot: sells price floors and takes the other side |
| `sideriq-pools` | Keeps the test pools at the market price |

Never use these keys on mainnet. Your contract addresses are written to `deployments/testnet.json`; the team's are kept in `deployments/testnet.team.json`. To go back to the team's contracts:

```bash
mv deployments/testnet.team.json deployments/testnet.json
```

**Not in the sandbox:** paying from Arbitrum through LayerZero, and the Aquarius pools. Trades run on Soroswap. The recorded evidence on the Activity page is still the team's.

### The bots

Contracts cannot start by themselves, so small programs post prices and send due transactions. `npm run demo` starts every bot whose key is on the computer.

| Bot | What it does | On the team's contracts | In your sandbox |
|---|---|---|---|
| Price relay | Posts gold, silver and bond prices every 5 minutes | team only | you |
| Demo gold | Posts the simulated price every 30 seconds | team only | you |
| Quote bot | Sells price floors and takes the other side on Demo gold | team | you |
| Pool keeper | Keeps the test pools at the market price | team | you |
| Order bot | Makes due purchases, sales and payouts | anyone | you |
| Cross-chain keeper | Finishes orders that come from Arbitrum | anyone | not included |

Only one key may post a price because a false price could move somebody's money. If a price is missing or old, the bots are off or that market is closed: the contracts then refuse to trade, and nothing is lost. **More → System & evidence** shows the age of each price.

### Optional settings

The app runs without these. They go in `apps/web/.env.local`, or in the hosting service's secret settings. Both are private keys of test accounts: never commit them, and never give them a name that starts with `NEXT_PUBLIC_`.

| Name | What it is for | Without it |
|---|---|---|
| `FAUCET_SECRET` | Stellar account that gives out test dollars | The app buys them with free test XLM instead |
| `EVM_FAUCET_KEY` | Arbitrum account that gives out test dollars | "Get 2,000 test TESTUSD" on the Ethereum page does not work |

The team creates them with `scripts/setup-faucet.sh` and `scripts/ts/setup-evm-faucet.ts`. Settings for the deployment scripts are in [.env.example](.env.example).

### Good to know

- **Port 3000 is in use:** `PORT=3001 npm run demo`.
- **Test dollars fail:** wait a minute and try again; they depend on Stellar's free testnet service.
- **Paying from Arbitrum** needs test ETH, and the app's Arbitrum test dollars need the team's key. The [recorded run](#layerzero-pay-on-arbitrum-own-on-stellar) shows the whole path.
- **Tests:** `npm test` also needs Rust 1.96.0 with the `wasm32v1-none` target.
- **More:** [step-by-step demo guide](docs/DEMO_RUNBOOK.md) and [all commands, including deployment](docs/OPERATIONS.md).

## How it works underneath

A **plan contract** (`auto_buy`) holds the deposit. On each due date anyone may trigger the purchase; the contract checks the oracle price, buys on a DEX, adds the put if the user asked for one, and places the sell or switch order, all in one transaction or not at all. **Switch orders** (`auto_switch`) sell one asset and buy another in one transaction. **Shared gains** (`gain_share`) hold both sides of a deal and settle at the first valid price for its date.

The main contracts on Stellar testnet ([all addresses](docs/OPERATIONS.md)):

| Contract | Address |
|---|---|
| Auto-buy plans | `CBZWT7WHMEXWHL4GCGKXL52BGQZCM2SKLYPORAYK6BRN62RC2AJXIG6O` |
| Switch orders | `CBTQNAIAX5MFYDFLSMX5RMUBKLJAUILHVRYIR4A5LLDFUJFFS5ANPR7B` |
| Shared gains | `CC5YJHWUYVPDBJY5H5SVYSBWNHCB4RUHBB2PZ2C4OXB573T3VQDLF73B` |
| Options market | `CCKMGEPZYPJXBX4FIYFB5KEV7UV4HLP7PIMBGJ5WM3NCSU4ROSRM6D6V` |
| Order engine | `CC5CF72Q2DO75777PQGGWPB3EBLGZLFOQEWCBKAC4A6U7NS26AWRJBZ3` |
| Registry and oracle guard | `CCIQVCBD23KLQZHFPHHPZ6E3HN2QOWOVMEW5VABMHY5AFIMXUL7CJMQJ` |

<details>
<summary><b>What is in the repository</b></summary>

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
apps/web/                 Next.js app
scripts/                  deploy, seed, keeper, demo and wiring scripts
deployments/              public contract IDs and evidence (no secrets)
docs/                     architecture, financial model, threat model, runbook, ...
```

</details>

## Fees

| What | Fee |
|---|---|
| Daily purchase | 0.2% of the money that goes to the purchase, inside the daily amount: about 10 cents of $50 |
| Switch into another asset | 0.2% of what the sale brings, taken only when the order is carried out |
| Price floor | 1% of its price, taken from the seller's side; the contract caps it at 5% |
| Shared gain | none; the contract has no fee and no admin |
| Plain sales, waiting orders, cancelling, stopping, withdrawing | none |

The 0.2% rate is fixed when the auto-buy and auto-switch contracts are deployed (they accept at most 0.5%) and nobody can change it afterwards. The admin can withdraw collected fees; deposits are counted separately and cannot leave that way. The app shows the fee in dollars before signing. Pools take about 0.3% per trade on top. The rate is a starting assumption, not tested against the market. A plan that sells and buys another asset pays the 0.2% twice: on the purchase and on the switch. Plans and orders in the first versions of both contracts pay no such fee and keep working there.

## Next steps

**Running without our computer**

- **Bots on a hosted server.** Today they run on a team computer, and prices stop when it is off. Next they run day and night on a server, restart by themselves, and send an alert when a price is late.
- **A separate key for prices.** The price relay now uses the admin key. On a server it should have its own key that can only post prices.
- **The full website.** The [public site](https://sideriq.vercel.app) works today, except for price floors for a date of your choice and listings on request from the demo bot. Those need the bots on a server.
- **Independent price sources.** Several operators post the gold price, so that it does not depend on one key. On mainnet the contracts can read Reflector directly.

**Product**

- **A better reason to take the other side:** let the locked dollars wait in the bond token and keep what it earns, and let the two sides agree on a share other than half.
- **Send dollars back to Arbitrum.** After a sale, one button returns the money to the user's Ethereum wallet through the same LayerZero bridge. It needs a new permission in the account's rules and a way to pay the LayerZero fee without XLM.
- **Taking a part of a listing:** today one person takes a whole one.
- **A test with real users,** above all with people who would take the other side.

**Mainnet**

- Real USDT0 and a real gold token, after an audit.

## Third-party code and baseline

All SIDERIQ code was written during the hackathon. Third-party components are:

- LayerZero Stellar OApp/OFT/endpoint crates, vendored under `contracts/stellar-lz/vendor/layerzero`. MIT, upstream commit `02ccabdc1a9b011a42777fa94a54460ddf0fb445`.
- `@layerzerolabs/oapp-evm` 0.4.1, `@layerzerolabs/oft-evm` 4.0.1 and OpenZeppelin 5.6.1 (EVM).
- Third-party testnet contracts called (not vendored): Reflector FX oracle, Soroswap router/factory, Aquarius router and pools.
- soroban-sdk 30.0.0 / 25.1.1.
- `@stellar/stellar-sdk` 17.4.0, `@noble/post-quantum` 0.8.0, `ml-dsa` 0.1.3 (Rust tests only).
- Next.js 16, React 19, Tailwind 4, ethers 6, Stellar Wallets Kit 2.8.0 (MIT), Vercel Analytics 2 (counts visits only where the app is hosted on Vercel).

See [docs/HACKATHON_CONTRIBUTIONS.md](docs/HACKATHON_CONTRIBUTIONS.md).

## Docs

[Evidence](docs/EVIDENCE.md) · [Commands and addresses](docs/OPERATIONS.md) · [Prices and fixtures](docs/PRICES.md) · [Architecture](docs/ARCHITECTURE.md) · [Financial model](docs/FINANCIAL_MODEL.md) · [Threat model](docs/THREAT_MODEL.md) · [Limitations](docs/LIMITATIONS.md) · [Demo runbook](docs/DEMO_RUNBOOK.md) · [Integration matrix](docs/INTEGRATION_MATRIX.md) · [Hackathon contributions](docs/HACKATHON_CONTRIBUTIONS.md) · [Spec](docs/SPEC.md)

## License

Apache-2.0. Vendored LayerZero code remains MIT; see its LICENSE file.
