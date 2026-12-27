# Setup, your own sandbox and the bots

Back to the [README](../README.md).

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

The website also cannot ask the bot for a price floor with a date of your choice; it shows the offers that are already on chain.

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

The team creates them with `scripts/setup-faucet.sh` and `scripts/ts/setup-evm-faucet.ts`. Settings for the deployment scripts are in [.env.example](../.env.example).

### Good to know

- **Port 3000 is in use:** `PORT=3001 npm run demo`.
- **Test dollars fail:** wait a minute and try again; they depend on Stellar's free testnet service.
- **Paying from Arbitrum** needs test ETH, and the app's Arbitrum test dollars need the team's key. The [recorded run](LAYERZERO.md) shows the whole path.
- **Tests:** `npm test` also needs Rust 1.96.0 with the `wasm32v1-none` target.
- **More:** [step-by-step demo guide](DEMO_RUNBOOK.md) and [all commands, including deployment](OPERATIONS.md).

## Also built in

- **Stellar wallets:** Varial (formerly Freighter), xBull, LOBSTR, Albedo, Rabet, Hana and eight more, through Stellar Wallets Kit. The user approves every order in the wallet. Not every wallet in the list has been tried by hand.
- **Ethereum wallets:** MetaMask, Rabby and others can pay from Arbitrum, or control their own Stellar account with the Ethereum key. Only MetaMask has been used by hand.
