# Demo runbook

Everything below runs against the contracts that are already deployed on Stellar testnet (`deployments/testnet.json`). Every command shown exists in `package.json` or `scripts/`.

## 0. Setup (once)

```bash
npm install
# Stellar CLI identities used by the scripts (testnet, friendbot-funded):
for k in sideriq-deployer sideriq-keeper sideriq-writer sideriq-user; do
  stellar keys generate $k --network testnet --fund 2>/dev/null || true
done
```

To redeploy your own instance instead of using ours, run `npm run build:contracts && npm run deploy:testnet && npm run seed:testnet`.

## 1. Keep FIXTURE prices fresh

The TGOLD oracle policy rejects prices older than 15 minutes. Run the keeper in its own terminal:

```bash
npm run keeper:fixture          # posts FIXTURE XAU to oracles A and B every 5 min
```

Expected output: `… FIXTURE XAU  A=3905.34  B=3906.84`. The Dashboard's "Guarded reference price" then shows the median. If the keeper is stopped, the guard visibly rejects stale feeds (`InsufficientQuorum`).

## 2. Start the app

```bash
npm run demo                    # http://localhost:3000
```

Install [Freighter](https://freighter.app), switch it to **Testnet**, and fund the account with friendbot. To get TESTUSD, add a trustline to `TESTUSD:GBGVGMO6HFI777ZAFFHWB4BZETECQ6AGRVWH5EMWE7RBKB2I756FGACT` in Freighter, then send some from a funded CLI identity:

```bash
stellar contract invoke --network testnet --source sideriq-user \
  --id CCK4KJGLGAKSZ55VWBZON7NG4TMDGRMDHQI2O6O6QMT5VYQ2JYBON664 -- \
  transfer --from $(stellar keys address sideriq-user) --to <YOUR_G_ADDRESS> --amount 50000000000
```

## 3. Demo script (about 6 minutes)

1. **Dashboard.** Show live solvency (balance ≥ liabilities) and the oracle guard: two FIXTURE feeds, median, 100 bps deviation, 15 min freshness. Point out the FIXTURE and testnet labels.
2. **Options.** Select offer #1 (put spread 3 800 / 3 400). Show premium, max payout and the payoff curve. Mention that the writer's collateral is locked up front, and that the registry rejects crypto underlyings.
3. **Security → Create smart account.** The browser generates an ML-DSA-65 key; Freighter pays the deployment. Then **Fund** it with 2 500 TESTUSD.
4. **Protected Orders** ("Act as: ML-DSA smart account" is selected automatically). Spend 1 000 TESTUSD with limit 4 000. The breakdown shows the spot quote, min out, protected quantity and premium, alongside the protected vs unprotected payoff chart. Click **Execute protected buy**. Status reads "Signing authorization with ML-DSA-65…", then confirmed. The result card shows spent, received, premium and option position, as one transaction.
5. **Negative case.** On Protected Orders, set spend to 2 500 (above the policy's 2 000 per-transaction limit). Simulation fails with *Authorization rejected*: the smart account's `__check_auth` enforces the policy before any funds move.
6. **Portfolio.** The new position appears with status Open and its expiry. Settle and Claim buttons appear once the position is past expiry plus the observation delay. For a completed lifecycle, see position 2 in Activity: the FIXTURE expiry observation, settlement at 3 750.50, and both claims.
7. **Activity.** Recorded evidence (each row links to stellar.expert) and live contract events.
8. **Transfer.** Explain the LayerZero path (EIDs 40231 ↔ 40600, 313-byte payload preview) and the testnet funding model: *message delivery demonstrated; token transfer simulated or pre-funded*. Until the EVM gateway is deployed, this page says so.

## 4. Command-line evidence (already recorded)

```bash
npm run demo:mldsa              # ML-DSA protected_buy + tampered / wrong-key / policy rejections
```

The evidence is appended to `deployments/testnet-evidence.json`. That file already contains the atomic Protected Order, the ML-DSA run, and the full option lifecycle for position 2: FIXTURE expiry observation, settle (3 750.50), buyer claim 37.375, writer claim 62.625.

## 5. Cross-chain round trip (requires Arbitrum Sepolia ETH)

Status: **demonstrated twice** on 2026-12-21 (orders `0xaec77d5f…73bd` and `0x7a124f16…c5b7`; the second ran fully automatically). The EVM gateway is already deployed and wired, so a new run needs only the last two commands:

```bash
export EVM_DEPLOYER_KEY=0x…            # testnet key; never commit it
npm run deploy:evm                     # deploy SideriqIntentGateway, setPeer(40600), enforced options
npm run wire:lz                        # Stellar gateway: set_peer(40231), enforced ACK options
STELLAR_OWNER=<G or C address> OFFER_ID=1 SPEND=1000 LIMIT=4000 npm run submit:evm
npm run keeper:crosschain -- 0x<orderId printed above>   # waits for delivery, funds, executes, ACKs
```

Track the message on https://testnet.layerzeroscan.com. The Transfer page shows the five-step status for the order ID. Evidence is written to `deployments/crosschain-evidence.json`.

If LayerZero Scan shows `SIMULATION_REVERTED` with "Gas limit exceeded" on Stellar, the message is still verified and anyone can execute it:

```bash
npm run deliver:lz -- 0x<source tx hash>
```

The keeper then proceeds automatically. To change the budget for future messages, run `LZ_STELLAR_GAS=<n> npm run deploy:evm` (idempotent; it only re-sets options).
