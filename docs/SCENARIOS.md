# Usage scenarios and shared gains

Back to the [README](../README.md).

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

![The Price floors page: how much gold, how to share, until when, and a table of what each side gains or loses](images/floors.png)

The $12 is computed from the loss and the length of time (here three months), so that both sides give about as much as they get. It is an [estimate](FINANCIAL_MODEL.md). After a gain the owner has a little less gold, worth more; one button buys the missing part back.

Tried on testnet with Demo gold (simulated price) and our own accounts:

| Run, 0.05 oz | Price | Owner | Other side |
|---|---|---|---|
| Limit my loss (2%), a fall, no bot between the two accounts | $3,833 → [$3,326](https://stellar.expert/explorer/testnet/tx/879ca13cfde1807c8aafa1c5476e208e1951888e82ee822339377e26ab743bf9) | −3.83 instead of −25.35 | −21.51 |
| Limit my loss (2%), a rise | $3,326 → [$3,833](https://stellar.expert/explorer/testnet/tx/25ce4ab7080aacc4bf06f78aa5af1d7f688e2282c4d43dc81b3e92909fbb9bc7) | +14.34 | +11.01 |
| Half and half, a fall, no bot between the two accounts | $3,769 → [$3,689](https://stellar.expert/explorer/testnet/tx/1f163e060bca99acb2f2b20ff73935cc3748f7bf0e3430511b863691660deef3) | −2.01 | −2.01 |
| Half and half, a rise | $3,326 → [$3,833](https://stellar.expert/explorer/testnet/tx/5792d435caf75dd30298c6794f1ec9a5c515504b33450e14c757421cb5dfb6c9) | +12.67 | +12.67 |

A daily plan can also buy a floor for a fee, a fully collateralized put option. [All runs](EVIDENCE.md).
