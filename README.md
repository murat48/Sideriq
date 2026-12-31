# SIDERIQ

<p align="center"><img src="docs/images/logo.jpg" alt="SIDERIQ logo: a gold and silver S with an orbit, a star and rising bars" width="520"></p>

**Buy gold every day, protect it if you want, and rotate into bonds. One signature.**

**[Try it live: sideriq.vercel.app](https://sideriq.vercel.app)** · nothing to install, no wallet needed, Stellar testnet · **[Run your own copy](#try-it)** in about 10 minutes

SIDERIQ is an app on Stellar for people who save in gold. A plan has up to three steps, and each one has run on testnet:

| Step | What it does | Proof |
|---|---|---|
| **1. Buy** | An amount every day, for as many days as you choose. Stop at any time and the rest comes back. | Signed once: [first purchase](https://stellar.expert/explorer/testnet/tx/2d9ec559ac13c6189a7fe10541b726f9ab6620bd2398cd2476461417da2e459c), then every 24 hours the [second](https://stellar.expert/explorer/testnet/tx/c907fc8e48b60d18b9bcc0c4b6eaa1d466b66fd10f1e7e1a681c3d5d366fdd68), [third](https://stellar.expert/explorer/testnet/tx/ca62d99e4e77b6e36f23e8191e5909d90d35e7f7349b0a00a97d5d0fa4b36448) and [fourth](https://stellar.expert/explorer/testnet/tx/b9d11d164a55fed252db4b73bb31cab6fb281ef6b2184ff35950f36fc3a0f7f7) |
| **2. Protect** (optional) | A price floor: a put option whose seller locks the full payout first. | At the real gold price a floor [settled](https://stellar.expert/explorer/testnet/tx/55ecb6c8ac7958298ada225a31ce1eabbe4adf659b2a1f78232048c6fc2a072a) and [paid $14.62](https://stellar.expert/explorer/testnet/tx/c016ed9d4fed98d405d86e7981574b1a8fa3d2adb169c8181dcc4a8f1653d40e), with no action by the user ¹ |
| **3. Rotate** (optional) | At your target the gold is sold and all of the money buys a bond token, in one transaction. | Bought, then [sold at +5% into the bond token](https://stellar.expert/explorer/testnet/tx/6c74edcbce4d8774cacd48446f2864728dad4aed9716d0684eca120bd12ed77e) under three minutes later ² |

**And one more:** an account with a post-quantum signature (ML-DSA) and an account controlled by MetaMask [made a deal with each other](https://stellar.expert/explorer/testnet/tx/8523c8cd377690a551fec6cbb58a9910398e86327e35c46308ae8734c60ea1ed), with no bot between them. ²

![A finished plan on demo gold, whose price is simulated: paid 49.99 dollars, sold at +5%, now 51.77 dollars in the bond token](docs/images/sold.png)

*The gold's price rose 5%; the money grew 3.6%, from $49.99 to $51.77. The rest went to our 0.2% fee, taken twice, and to about 0.3% in each of the three pool trades.*

<sub>¹ The floor was set 2% above the market on purpose, so that a payment would be visible; it had cost $16.08, more than it paid. The seller was our demo bot. ² On Demo gold, whose price is simulated (FIXTURE), so that a 5% move takes minutes. All accounts are ours. [Every run, with its transactions](docs/EVIDENCE.md).</sub>

**Everything runs on Stellar testnet with test tokens that have no value.** Without a price floor, a fall is the user's loss.

## Who needs this

- **People who save in gold a little at a time** and do not want to watch the price. One signature replaces the daily purchase, the sell order and the move into bonds.
- **People who will sell their gold in the coming months** and are afraid of a fall until then.
- **People with idle dollars** who expect a rise and will carry a part of the risk for a part of the gain.

The hard part is the last group. We have not tested demand with real users, and on testnet the other side is usually our own demo bot.

## Four examples

The people are invented, with gold at $3,600 an ounce. These are not results or forecasts.

| | What they do | What happens |
|---|---|---|
| **James** saves and switches | Buys $100 of gold: "sell at +5%, then buy the bond token" | At +5% James has about $104 of the bond token, after fees. If the target is not reached in 30 days, the gold comes back. |
| **Olivia** buys a floor | Buys $50 of gold with a floor of $46 for a week; the floor costs about $0.64 of the $50 | Gold falls 20%: the gold is worth $39 and the seller of the floor pays about $7. If gold rises, all of the gain is Olivia's. |
| **Lucas and Sophia** share the risk, without a fee | Lucas will sell 1 oz in three months and accepts to lose at most $360. Sophia locks $3,240. | At $3,000 Lucas loses $360 instead of $600 and Sophia $240. At $4,200 Lucas gains $408 and Sophia $192. |
| **Ethan** pays from Ethereum | Sends one order from an Ethereum wallet on Arbitrum | LayerZero carries the money and the order to Stellar, where the gold is bought for Ethan. |

[Nine scenarios, and how sharing a gain works](docs/SCENARIOS.md)

## The options venue and its oracle guards

There are two ways to protect gold. A **price floor** is a put option bought for a fee. A **shared gain** has no fee: the other side covers the fall and gets a part of the rise.

- **Between users.** SIDERIQ is the venue, not the insurer, and guarantees nothing itself. The other side locks its full obligation first. No leverage, no margin, no crypto options: only real-world assets.
- **No good price, no trade.** The contracts refuse a stale price, two gold sources more than 0.5% from their mean, and a pool more than 1% above the market. If there is no valid price at the end, both sides get back what they locked.
- **Admin keys cannot withdraw deposits.** The contracts check after every transfer that they can pay everyone, and the shared-gain contract has no admin at all.
- **The remaining risk is the price.** One key of ours relays the gold, silver and bond prices. It cannot take money, but a wrong price could change who is paid how much. Independent price sources are a next step.

The contracts are not audited. [Threat model](docs/THREAT_MODEL.md) · [Financial model](docs/FINANCIAL_MODEL.md) · [Fees](docs/FEES.md)

## LayerZero: pay on Arbitrum, own on Stellar

```
Arbitrum                          LayerZero                    Stellar
user sends dollars + order  ───▶  token and order together ──▶ gold is bought, with a floor if chosen
order shows "Executed"      ◀───  confirmation  ◀───────────── result is reported
```

The user sends one order from an Ethereum wallet. There is no separate bridge and no second order. In one run of about four minutes, with no manual step, [80.83 TESTUSD left Arbitrum](https://sepolia.arbiscan.io/tx/0x27560f704068de589286b091e654d69eebfa68519017e48af606a5361173c6ed), [bought gold with a price floor on Stellar](https://stellar.expert/explorer/testnet/tx/5d1a2dd2fd54f1802d491be59477ecd72de88d9e652da398ac181623eb84bae0), and [the result came back](https://sepolia.arbiscan.io/tx/0x3cd0aab0fe8696a5cb74ef76067ac8781c920b061c7d8fb5d0d7b17c002481c6). The app cannot send dollars back to Arbitrum yet. [Every step and the limits](docs/LAYERZERO.md)

## ML-DSA accounts: a post-quantum signature on every order

A large enough quantum computer could break the keys of today's wallets. None exists yet, but savings are kept for years. SIDERIQ offers a smart account that accepts only ML-DSA-65 (NIST FIPS 204) signatures, which the contract verifies on chain with Stellar's Protocol 30. It is created in the browser without a wallet and has spending limits and a list of allowed contracts.

Only the authorization of this account's actions is post-quantum: the network's consensus, the fee key, LayerZero and Ethereum are not. The key is kept unencrypted in the browser, which is acceptable only on testnet. [How it works, what was tried](docs/ML-DSA.md)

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

## Contracts

Each address opens in the block explorer.

**Stellar testnet**

| Contract | What it does | Address | Code |
|---|---|---|---|
| Daily buy plans | holds a plan's deposit, buys on each date, places the sell or switch order | [`CBZW…IG6O`](https://stellar.expert/explorer/testnet/contract/CBZWT7WHMEXWHL4GCGKXL52BGQZCM2SKLYPORAYK6BRN62RC2AJXIG6O) | [source](contracts/stellar/contracts/auto_buy) |
| Switch orders | at your price, sells one token and buys another | [`CBTQ…PR7B`](https://stellar.expert/explorer/testnet/contract/CBTQNAIAX5MFYDFLSMX5RMUBKLJAUILHVRYIR4A5LLDFUJFFS5ANPR7B) | [source](contracts/stellar/contracts/auto_switch) |
| Options market | price floors, with the seller's full deposit locked | [`CCKM…6D6V`](https://stellar.expert/explorer/testnet/contract/CCKMGEPZYPJXBX4FIYFB5KEV7UV4HLP7PIMBGJ5WM3NCSU4ROSRM6D6V) | [source](contracts/stellar/contracts/options_market) |
| Shared gains | a floor without a fee: a rise is shared | [`CC5Y…F73B`](https://stellar.expert/explorer/testnet/contract/CC5YJHWUYVPDBJY5H5SVYSBWNHCB4RUHBB2PZ2C4OXB573T3VQDLF73B) | [source](contracts/stellar/contracts/gain_share) |
| Order engine | spot, limit and stop orders, and buying with a floor | [`CC5C…JBZ3`](https://stellar.expert/explorer/testnet/contract/CC5CF72Q2DO75777PQGGWPB3EBLGZLFOQEWCBKAC4A6U7NS26AWRJBZ3) | [source](contracts/stellar/contracts/order_engine) |
| Registry | the allowed assets and the oracle guard | [`CCIQ…JMQJ`](https://stellar.expert/explorer/testnet/contract/CCIQVCBD23KLQZHFPHHPZ6E3HN2QOWOVMEW5VABMHY5AFIMXUL7CJMQJ) | [source](contracts/stellar/contracts/registry) |
| Soroswap adapter | trades in Soroswap pools | [`CDE7…R7AN`](https://stellar.expert/explorer/testnet/contract/CDE7H4DS7HV6TD5PYH3QDQQJBAG74G2SF3ASRPQM3TDQCYSQDUR5R7AN) | [source](contracts/stellar/contracts/soroswap_adapter) |
| Aquarius adapter | trades in Aquarius pools | [`CBSH…HYW5`](https://stellar.expert/explorer/testnet/contract/CBSHKYPGJSAAIG2KVFYTFRDNBNRZZ3RFLIEPOZEALBCNQSWFTSXVHYW5) | [source](contracts/stellar/contracts/aquarius_adapter) |
| ML-DSA account | an example; each user gets their own | [`CD5J…G5G2`](https://stellar.expert/explorer/testnet/contract/CD5JQO7HKNBBVFZVVKFBFB4RRQ76NE57MVLASKFRQMOZNLVJ6KX7G5G2) | [source](contracts/stellar/contracts/smart_account) |
| Ethereum account factory | one Stellar account per Ethereum address | [`CANF…76AF`](https://stellar.expert/explorer/testnet/contract/CANFUJ5GPS4VS6VIGB4WIOHFIMRVABBXTIHHQYOLILGVQUJM7IPA76AF) | [source](contracts/stellar/contracts/evm_account_factory) |
| LayerZero gateway | receives orders from Arbitrum, sends the result back | [`CD2B…2MMC`](https://stellar.expert/explorer/testnet/contract/CD2B4G224XACK3BGK7XP4W2I35M6JWDNJQV7NWM5BUZVQXD5SXFQ2MMC) | [source](contracts/stellar-lz/gateway) |
| TESTUSD bridge (OFT) | receives TESTUSD from Arbitrum | [`CACY…2XYL`](https://stellar.expert/explorer/testnet/contract/CACYSTAUYYSD6KNIQS2NL2AY2GIMTNWVRMBGF3U23YIQHPLZ4D6S2XYL) | [source](contracts/stellar-lz/testusd-oft) |

**Arbitrum Sepolia**

| Contract | What it does | Address | Code |
|---|---|---|---|
| Order gateway | sends the order to Stellar, receives the result | [`0xE704…7d9c`](https://sepolia.arbiscan.io/address/0xE704faBAE0cCBf7321FB58084883dE1E5BF77d9c) | [source](contracts/evm/src/SideriqIntentGateway.sol) |
| TESTUSD (OFT) | the test dollar on Arbitrum | [`0xD9f9…eDFe`](https://sepolia.arbiscan.io/address/0xD9f9a4C447D3e15DA97d1B8f2D512d376dAfeDFe) | [source](contracts/evm/src/SideriqTestUSD.sol) |

**Test tokens on Stellar:** [TESTUSD](https://stellar.expert/explorer/testnet/contract/CCK4KJGLGAKSZ55VWBZON7NG4TMDGRMDHQI2O6O6QMT5VYQ2JYBON664) · [TGOLD](https://stellar.expert/explorer/testnet/contract/CCMP2RXFRXCW5A772VQK5ATTEDYLZMXKNXSOGBA3E6LCSLA4ZNL24IBM) · [TSILVER](https://stellar.expert/explorer/testnet/contract/CALWPNDIPM234WZZ7ZNMRCIH4UUPECS4NVMC5JLZ6NSCBLE4VXMFIJIX) · [TEUR](https://stellar.expert/explorer/testnet/contract/CBR6ITZQTLY3Z2C6GGHQE3BKH74ETBM4NI3GUFPYYUCMQI5D3W4UA5EY) · [TBOND](https://stellar.expert/explorer/testnet/contract/CBOCSNRNNK6Q3UJRN4ANPHARGQ7AUWITCODBQBBAG3WXCRXIN2XNFRVP) · [TGOLDSIM (Demo gold)](https://stellar.expert/explorer/testnet/contract/CAYGEQ3XYL5GDCQOSRSKLBXU7KQTJPO6KDWRBNKSYF23BMI5DGX72UHM)

[All addresses, with price oracles and older versions](docs/OPERATIONS.md#testnet-deployment-stellar-testnet-protocol-30)

## What works today

| | Status on Stellar testnet |
|---|---|
| Buy, protect and rotate with one signature | ✅ [at the real gold price](https://stellar.expert/explorer/testnet/tx/bc24d985051fbeecd554a6299bb136a2d9913320ddcf6298607e54a89179d72b) with a +0.01% test target; at +5% only on the simulated price |
| Purchases every 24 hours | ✅ four so far; the 7-day plan is still running |
| Price floors and shared gains, settled and paid | ✅ also between two accounts with no bot; shared gains only on the simulated price |
| Trades on Soroswap and Aquarius | ✅ real testnet exchanges, pools filled by us |
| ML-DSA, MetaMask and Stellar wallet accounts | ✅ not every wallet has been tried by hand |
| Arbitrum → Stellar → Arbitrum | ✅ twice, once fully automatic |
| Real USDT0, real gold token, mainnet | ❌ |

194 tests pass (172 Rust, 12 SDK, 10 EVM).

**What is not real here**

- **TESTUSD stands in for USDT0**, which exists only on mainnet. It uses the same LayerZero token standard, but it is not USDT0.
- **TGOLD, TSILVER, TEUR and TBOND** are test tokens with no value. TBOND is not a bond and pays nothing.
- **Demo gold's price is simulated** (FIXTURE). The other prices are real market data, [relayed by one key](docs/PRICES.md).
- Nothing here is a financial product, has regulatory approval, or should hold real funds. [All limitations](docs/LIMITATIONS.md)

## Try it

**1. Online:** open [sideriq.vercel.app](https://sideriq.vercel.app), create an ML-DSA account, get test dollars, and buy **Demo gold** for 1 day, sold at +5% into the bond token. Start at about minute 7, 17, 27 and so on of the hour, when the simulated price is low; the sale follows within minutes. [Step by step](docs/SETUP.md#try-it)

*Our bots post the prices from the team's computer. If a price is old, they are off: try again later, or run your own copy, which does not need us.*

**2. Your own copy, with your keys, contracts and bots:** you need Git, Node.js 22.12 or later, the [Stellar CLI](https://developers.stellar.org/docs/tools/cli/install-cli) 30 or later, `python3` and `curl`, on Linux, macOS or WSL.

```bash
git clone https://github.com/murat48/Sideriq.git
cd Sideriq
npm install
npm run sandbox     # once, about 7 minutes: creates your keys and deploys your contracts
npm run demo        # the app and your bots: http://localhost:3000
```

Then open http://localhost:3000 and do the same as in step 1: create an ML-DSA account, get test dollars, buy Demo gold. This copy does not depend on our computer.

No key has to be written into a file. Without `npm run sandbox` the app uses our contracts and bots, and the Stellar CLI is not needed. [Keys, bots and settings](docs/SETUP.md)

## Next steps

- **Bots on a hosted server.** Today they run on a team computer, and prices stop when it is off. Next: day and night on a server, with automatic restart, alerts and a separate key that can only post prices.
- **Independent price sources**, so that the gold price does not depend on one key. On mainnet the contracts can read Reflector directly.
- **A better reason to take the other side:** let the locked dollars wait in the bond token and keep what it earns.
- **A test with real users**, above all with people who would take the other side.
- **Send dollars back to Arbitrum** with one button after a sale. The bridge already works in both directions.
- **Mainnet**, with real USDT0 and a real gold token, after an audit.

## More

[Evidence](docs/EVIDENCE.md) · [Setup and bots](docs/SETUP.md) · [Scenarios](docs/SCENARIOS.md) · [How it is built, contracts, third-party code](docs/REPOSITORY.md) · [Architecture](docs/ARCHITECTURE.md) · [Commands and addresses](docs/OPERATIONS.md) · [Prices and fixtures](docs/PRICES.md) · [Demo runbook](docs/DEMO_RUNBOOK.md) · [Integration matrix](docs/INTEGRATION_MATRIX.md) · [Hackathon contributions](docs/HACKATHON_CONTRIBUTIONS.md) · [Spec](docs/SPEC.md)

All SIDERIQ code was written during the hackathon. Apache-2.0; the vendored LayerZero code remains MIT.
