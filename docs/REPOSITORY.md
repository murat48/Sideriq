# How it is built

Back to the [README](../README.md).

## How it works underneath

A **plan contract** (`auto_buy`) holds the deposit. On each due date anyone may trigger the purchase; the contract checks the oracle price, buys on a DEX, adds the put if the user asked for one, and places the sell or switch order, all in one transaction or not at all. **Switch orders** (`auto_switch`) sell one asset and buy another in one transaction. **Shared gains** (`gain_share`) hold both sides of a deal and settle at the first valid price for its date.

The main contracts on Stellar testnet ([all addresses](OPERATIONS.md)):

| Contract | Address |
|---|---|
| Auto-buy plans | [`CBZWT7WHMEXWHL4GCGKXL52BGQZCM2SKLYPORAYK6BRN62RC2AJXIG6O`](https://stellar.expert/explorer/testnet/contract/CBZWT7WHMEXWHL4GCGKXL52BGQZCM2SKLYPORAYK6BRN62RC2AJXIG6O) |
| Switch orders | [`CBTQNAIAX5MFYDFLSMX5RMUBKLJAUILHVRYIR4A5LLDFUJFFS5ANPR7B`](https://stellar.expert/explorer/testnet/contract/CBTQNAIAX5MFYDFLSMX5RMUBKLJAUILHVRYIR4A5LLDFUJFFS5ANPR7B) |
| Shared gains | [`CC5YJHWUYVPDBJY5H5SVYSBWNHCB4RUHBB2PZ2C4OXB573T3VQDLF73B`](https://stellar.expert/explorer/testnet/contract/CC5YJHWUYVPDBJY5H5SVYSBWNHCB4RUHBB2PZ2C4OXB573T3VQDLF73B) |
| Options market | [`CCKMGEPZYPJXBX4FIYFB5KEV7UV4HLP7PIMBGJ5WM3NCSU4ROSRM6D6V`](https://stellar.expert/explorer/testnet/contract/CCKMGEPZYPJXBX4FIYFB5KEV7UV4HLP7PIMBGJ5WM3NCSU4ROSRM6D6V) |
| Order engine | [`CC5CF72Q2DO75777PQGGWPB3EBLGZLFOQEWCBKAC4A6U7NS26AWRJBZ3`](https://stellar.expert/explorer/testnet/contract/CC5CF72Q2DO75777PQGGWPB3EBLGZLFOQEWCBKAC4A6U7NS26AWRJBZ3) |
| Registry and oracle guard | [`CCIQVCBD23KLQZHFPHHPZ6E3HN2QOWOVMEW5VABMHY5AFIMXUL7CJMQJ`](https://stellar.expert/explorer/testnet/contract/CCIQVCBD23KLQZHFPHHPZ6E3HN2QOWOVMEW5VABMHY5AFIMXUL7CJMQJ) |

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

## Third-party code and baseline

All SIDERIQ code was written during the hackathon. Third-party components are:

- LayerZero Stellar OApp/OFT/endpoint crates, vendored under `contracts/stellar-lz/vendor/layerzero`. MIT, upstream commit `02ccabdc1a9b011a42777fa94a54460ddf0fb445`.
- `@layerzerolabs/oapp-evm` 0.4.1, `@layerzerolabs/oft-evm` 4.0.1 and OpenZeppelin 5.6.1 (EVM).
- Third-party testnet contracts called (not vendored): Reflector FX oracle, Soroswap router/factory, Aquarius router and pools.
- soroban-sdk 30.0.0 / 25.1.1.
- `@stellar/stellar-sdk` 17.4.0, `@noble/post-quantum` 0.8.0, `ml-dsa` 0.1.3 (Rust tests only).
- Next.js 16, React 19, Tailwind 4, ethers 6, Stellar Wallets Kit 2.8.0 (MIT), Vercel Analytics 2 (counts visits only where the app is hosted on Vercel).

See [docs/HACKATHON_CONTRIBUTIONS.md](HACKATHON_CONTRIBUTIONS.md).
