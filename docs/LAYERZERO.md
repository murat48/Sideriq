# Cross-chain orders

Back to the [README](../README.md).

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

**Limits.** From Ethereum a user can make single purchases, with or without a floor; daily plans and shared gains start on Stellar. The app cannot send dollars back to Arbitrum yet: the user sells on Stellar and can withdraw to a Stellar wallet. The bridge itself works in both directions, and we have sent TESTUSD from Stellar to Arbitrum with a [script](../scripts/ts/oft-bridge.ts). LayerZero's automatic delivery sometimes stopped because its fee budget was too low; those messages were then delivered by hand, which anyone may do. [Details](LIMITATIONS.md) · [Architecture](ARCHITECTURE.md) · [All cross-chain transactions](../deployments/crosschain-evidence.json)
