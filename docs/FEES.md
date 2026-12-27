# Fees

Back to the [README](../README.md).

## Fees

| What | Fee |
|---|---|
| Daily purchase | 0.2% of the money that goes to the purchase, inside the daily amount: about 10 cents of $50 |
| Switch into another asset | 0.2% of what the sale brings, taken only when the order is carried out |
| Price floor | 1% of its price, taken from the seller's side; the contract caps it at 5% |
| Shared gain | none; the contract has no fee and no admin |
| Plain sales, waiting orders, cancelling, stopping, withdrawing | none |

The 0.2% rate is fixed when the auto-buy and auto-switch contracts are deployed (they accept at most 0.5%) and nobody can change it afterwards. The admin can withdraw collected fees; deposits are counted separately and cannot leave that way. The app shows the fee in dollars before signing. Pools take about 0.3% per trade on top. The rate is a starting assumption, not tested against the market. A plan that sells and buys another asset pays the 0.2% twice: on the purchase and on the switch. Plans and orders in the first versions of both contracts pay no such fee and keep working there.
