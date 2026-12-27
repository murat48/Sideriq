# ML-DSA accounts

Back to the [README](../README.md).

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

**What it does not cover.** Only the authorization of this account's actions is post-quantum. The network's own consensus, the key that pays the transaction fee, LayerZero and Ethereum are not. The key is kept unencrypted in the browser and in the key file, which is acceptable only on testnet; whoever has the file controls the account. [Threat model](THREAT_MODEL.md) · [Account design](ARCHITECTURE.md#ml-dsa-smart-account)
