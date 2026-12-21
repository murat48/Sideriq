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

## 1. Oracle prices

The TGOLD policy reads XAU/USD from the **Reflector FX testnet oracle**, so no keeper is needed for fresh quotes on weekdays. Reflector publishes no XAU prices on weekends; then the guard visibly rejects the stale price, which is itself a demo of the freshness check.

Offers #1–#2 were created under the earlier FIXTURE policy and keep it. Only to settle those, run:

```bash
npm run keeper:fixture          # posts FIXTURE XAU to oracles A and B every 5 min
```

## 2. Start the app

```bash
npm run demo                    # http://localhost:3000
```

The home page has a **Get started** checklist: connect a wallet (Stellar Wallets Kit: Freighter/Varial, xBull, LOBSTR, Albedo, …, switched to **Testnet**), get test XLM from friendbot, enable the TESTUSD/TGOLD trustlines with one signature, and get 5 000 TESTUSD from the in-app faucet. The faucet needs `./scripts/setup-faucet.sh` once (it writes the server-only `FAUCET_SECRET` to `apps/web/.env.local`). Without it, add a trustline to `TESTUSD:GBGVGMO6HFI777ZAFFHWB4BZETECQ6AGRVWH5EMWE7RBKB2I756FGACT` in your wallet, then send some from a funded CLI identity:

```bash
stellar contract invoke --network testnet --source sideriq-user \
  --id CCK4KJGLGAKSZ55VWBZON7NG4TMDGRMDHQI2O6O6QMT5VYQ2JYBON664 -- \
  transfer --from $(stellar keys address sideriq-user) --to <YOUR_G_ADDRESS> --amount 50000000000
```

## 3. Demo script (about 6 minutes)

1. **Home → More → System & evidence.** Show live solvency (balance ≥ liabilities) and the oracle guard: the live Reflector XAU feed, 15 min freshness, decimals and resolution checks. Point out the live/FIXTURE badges and testnet labels.
2. **Options.** Select offer #3 (put spread 3 600 / 3 300, Reflector policy). Show premium, max payout and the payoff curve. Mention that the writer's collateral is locked up front, and that the registry rejects crypto underlyings.
3. **Security → Create smart account.** The browser generates an ML-DSA-65 key; the connected wallet pays the deployment. Then **Fund** it with 2 500 TESTUSD.
4. **Buy & Protect** ("Act as: smart account" is selected automatically). Spend 1 000 TESTUSD and pick a protection level; the best venue (Soroswap or Aquarius) is chosen automatically. The review shows what you receive, the protection cost and the payout, next to the protected vs unprotected chart; **Advanced settings & details** shows venue quotes, slippage, limit price, min out and escrow. Click **Buy & protect**. Status reads "Signing authorization with ML-DSA-65…", then confirmed. The result card shows spent, received, premium and option position, as one transaction.
5. **Negative case.** On Protected Orders, set spend to 2 500 (above the policy's 2 000 per-transaction limit). Simulation fails with *Authorization rejected*: the smart account's `__check_auth` enforces the policy before any funds move.
6. **Portfolio.** The new position appears with status Open and its expiry. Settle and Claim buttons appear once the position is past expiry plus the observation delay. For a completed lifecycle, see position 2 in Activity: the FIXTURE expiry observation, settlement at 3 750.50, and both claims.
7. **Activity.** Recorded evidence (each row links to stellar.expert) and live contract events.
8. **Transfer.** Explain the LayerZero path (EIDs 40231 ↔ 40600, 313-byte payload preview). With "fund via OFT" checked, the escrow travels as TESTUSD through the LayerZero OFT and the order is opened on Stellar by `lz_compose`; unchecked, it is the message-only path funded from the test escrow.

## 4. Command-line evidence (already recorded)

```bash
npm run demo:mldsa              # ML-DSA protected_buy + tampered / wrong-key / policy rejections
```

The evidence is appended to `deployments/testnet-evidence.json`. That file already contains the atomic Protected Order, the ML-DSA run, and the full option lifecycle for position 2: FIXTURE expiry observation, settle (3 750.50), buyer claim 37.375, writer claim 62.625.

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
npm run keeper:crosschain -- 0x<orderId printed above>   # waits for delivery, funds, executes, ACKs
```

Track the message on https://testnet.layerzeroscan.com. The Transfer page shows the five-step status for the order ID. Evidence is written to `deployments/crosschain-evidence.json`.

If LayerZero Scan shows `SIMULATION_REVERTED` with "Gas limit exceeded" on Stellar, the message is still verified and anyone can execute it:

```bash
npm run deliver:lz -- 0x<source tx hash>
```

The keeper then proceeds automatically. To change the budget for future messages, run `LZ_STELLAR_GAS=<n> npm run deploy:evm` (idempotent; it only re-sets options).
