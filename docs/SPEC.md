# SIDERIQ — Master Project Development Prompt

> **Intelligent markets. Protected value.**
>
> Omnichain trading and RWA derivatives with post-quantum account authorization, built on Stellar and designed around USDT0.

**Target:** Stellar Hacks: Full Orbit 2026  
**Document status:** Implementation specification, not a claim that any integration is already working.  
**Audience:** Software engineering / coding agents and human developers.

---

## 1. Your role and mission

Act as a senior blockchain protocol engineer, Rust/Soroban developer, EVM integration engineer, financial smart-contract architect, security reviewer and full-stack product designer.

Build a new open-source project named **SIDERIQ**. Create a runnable product, not a landing page or a collection of simulated dashboards. Implement the core flows, write tests, deploy to supported testnets, and collect independently verifiable transaction evidence.

SIDERIQ is a Stellar-centric omnichain trading and risk management protocol. It lets a user access supported crypto and tokenized real-world asset (RWA) markets using capital from another chain. Its distinctive product is the **Universal Protected Order**: an order that buys an eligible RWA and simultaneously acquires a fully collateralized downside-protection option under user-defined price, premium and expiry constraints. The RWA options market is distinct from ordinary crypto trading.

Do not simply build another DEX, bridge, yield aggregator, wallet, or generic options UI. Integrate existing liquidity infrastructure where feasible, and implement the new conditional execution, options and risk-control layers on Stellar.

### Non-negotiable product decisions

- Name: **SIDERIQ**, always styled in uppercase in primary branding.
- Hub and settlement chain: Stellar (Soroban).
- Cross-chain rail: LayerZero V2.
- Intended common settlement and collateral asset: authentic USDT0 on mainnet.
- Crypto markets: spot, limit and stop-loss; **do not launch crypto options on XLM, BTC or ETH**.
- Derivatives: eligible RWAs only; start with tokenized gold and extend via adapters to silver, FX exposures, bonds and equities as supported.
- Protected Orders are not hard-coded to gold or one issuer.
- ML-DSA authorization is a core deliverable, not cosmetic or deferred until after the demo.
- User funds must never depend on an unrestricted server-controlled private key or an operator's discretionary approval.
- SIDERIQ is not itself the option writer and does not promise a return or underwrite losses.
- No platform token, leverage, perpetuals, unsecured lending, artificial TVL, fake volume, or claimed regulatory approval.
- Never market the entire system as quantum-safe. State accurately which account authorization operations use ML-DSA and which external dependencies do not.

---

## 2. Hackathon priorities and scope

The competition scores Working Product (30), Innovation (25), Market Fit (25), Code Quality (20). Working functionality and evidence matter more than claims. Only new work completed during the hackathon is eligible. Do not copy existing personal projects or misattribute pre-existing components. Identify third-party modules, libraries and any pre-hackathon baseline in the README.

| Priority | Deliverable |
|---|---|
| P0 | Real Stellar smart account with native ML-DSA verification and constrained trading authorization |
| P0 | Actual Stellar ↔ Arbitrum Sepolia LayerZero messages, authenticated remote peers, order lifecycle acknowledgment |
| P0 | One basic spot/limit execution route, starting with XLM and one eligible RWA |
| P0 | Fully collateralized RWA put / capped put-spread offers, purchase, expiry observation, settlement and withdrawal |
| P0 | Universal Protected Order with all-or-nothing local spot + option execution |
| P0 | Oracle freshness, deviation and asset identity checks with explicit feed requirements |
| P0 | Runnable UI, deterministic local tests, public testnet contracts and evidence |
| P1 | Mainnet small-value authentic USDT0 transfer only if supported, safe and explicitly authorized; no mainnet derivatives |
| P1 | Stop-loss, live DEX adapter, transparent option-market search, second RWA adapter, covered call, passkey UX |
| P2 | Additional networks, asset classes, advanced market making, portfolio analytics, registry and muxed deposits where practical |

This table defines delivery priority, not completion. If an external integration cannot be made to work, preserve a runnable local/testnet alternative, clearly mark it, and document what remains. Do not count a mock as an integration. Never postpone the option lifecycle and Protected Order to build more UI pages.

### Before implementation: evidence-based preflight

Create `docs/INTEGRATION_MATRIX.md`. For each network, asset, protocol and oracle record official source, version, contract or issuer address, network, supported methods, availability, permissions, observed liquidity, limitations, verification date and actual probe result. Confirm:

1. Stellar and Arbitrum Sepolia LayerZero endpoints, peer encoding, send/receive/quote, message executor/DVN configuration, return route and supported pathway.
2. USDT0 mainnet routes and contract IDs, fees, minimum transfer, trustlines, decimals and delivery status. Official USDT0 is described as mainnet-only in the event resources; do not assume an official testnet token exists.
3. Official Matrixdock XAUm Stellar issuer and asset identity, precision, authorization/clawback flags, eligible holders, actual market route/liquidity, and whether testnet equivalent exists. Asset code alone is not identity.
4. Gold reference price availability on at least two independent trustworthy feeds, units and quote currency, testnet/mainnet support, market session and freshness semantics. Do not invent an XAU/USD feed ID.
5. DEX routes, AXIS API/order support, token pair compatibility and executable quotes. Prefer one verified adapter to three imaginary ones.
6. Protocol 30 host function / SDK ML-DSA API, exact supported variants, inputs, host resource cost and signing library. Use official test vectors and actual network simulation.
7. Issuer permissions and legal/distribution restrictions. No assumptions of retail eligibility, unrestricted secondary transfer, or physical redemption.
8. Comparable Stellar and non-Stellar products: DEX, options, intents and assured execution; document what SIDERIQ actually adds. Do not claim world's first without evidence.

Pin verified versions and dependencies. The supplied hackathon docs specify Stellar CLI 30.0.1, Soroban Rust SDK 30.0.0, Stellar JS SDK 17.4.0 and Node >=22.12. Confirm against network software versions before installing. Do not silently downgrade away from ML-DSA.

---

## 3. User journeys and market design

### Journey A — Omnichain spot/limit trading

A user connects MetaMask (EVM) or a Stellar wallet, selects a supported network, chooses a destination Stellar account, gets a fee/minimum/amount quote, creates an order intent and funds it. Once funding is verified and price/liquidity requirements hold, execute through an approved adapter. Display actual output, fees and transaction IDs. The user may cancel before execution or later sell and withdraw to a supported source chain.

A limit buy executes only when the **actual executable price** including swap constraints is at or below the user's limit and min-out is satisfied; a limit sell executes only at or above the limit. A reference oracle alone is never an execution guarantee. Stop-loss is a trigger, not a guaranteed exit price.

### Journey B — Trade tokenized RWAs

Use canonical asset identities and issuer allowlists to display eligible instruments. Support fractional units according to actual token precision. Display issuer, underlying exposure, currency, restrictions, trading hours, liquidity and quote data. Show a clear explanation that holding a token does not necessarily grant a retail user direct physical redemption.

Begin with an eligible gold instrument. RWA trading uses the same order pipeline as crypto but separate risk parameters.

### Journey C — RWA option marketplace

Two-sided order-driven market. Independent writers post a firm, pre-funded option offer specifying:
- Canonical reference and instrument identifier.
- Settlement asset, quantity/notional, strike(s), expiry, premium, offer validity, optional designated buyer.
- Maximum enforceable payout and required collateral.
- Oracle policy, observation policy, and any transfer/eligibility constraints.

Buyers browse offers and purchase under the exact quoted terms; writers receive premium on successful fill, less disclosed fees. Unfilled offers may be canceled and collateral released. Filled position collateral stays locked until valid settlement. No discretionary payout refusal.

The P0 contract can use bilateral RFQ / fixed-price offers instead of a complex order book, AMM, margin engine, or automated market maker. Public UI names must reflect what is actually implemented.

### Journey D — Universal Protected Order (signature feature)

User requests: buy an eligible RWA only at a specified price, and simultaneously buy downside protection for a specified quantity, expiry and maximum all-in premium.

Example (illustrative, not market pricing): buy 0.25 units of a tokenized gold exposure at or under 4,000 USDT0 per unit, put-spread strikes 3,800 and 3,400, max premium 12 USDT0, maturity 30 days. Writer locks max payout = 0.25 × (3,800 − 3,400) = 100 USDT0. If no qualifying fully funded offer or executable trade exists, remain pending or allow safe cancellation.

Once funds are available on Stellar, spot purchase and option creation/fill must be in **one atomic Stellar transaction**. Either both succeed, or neither does. If the selected adapter cannot support contract-composed execution, do not pretend sequential actions are atomic. Explicitly return an unsupported-route error or use a compatible testnet/local adapter.

If a capped option is chosen, display the cap and remaining downside risk prominently. No automatic sale of the user's RWA is required for cash-settled options. Protection is based on the specified expiry observation, not every intraday price crossing. Do not promise a permanent investment floor.

### Journey E — Settlement and withdrawal

After maturity, anyone can trigger settlement when the contract has a valid historical/expiry-window observation. Compute payout deterministically, distribute buyer payout and writer remainder, and record state. Make payout claim or delivery failure recoverable without double payment. A user may withdraw the returned stablecoin locally or start a separately quoted cross-chain withdrawal. Confirm destination recipient and final delivery.

---

## 4. Financial mechanics

### 4.1 Fully collateralized cash-settled European put

For quantity q, strike K, expiry price S, and paid premium P (total):

```
payout = q * max(K - S, 0)
required_collateral = q * K
buyer_option_pnl = payout - P
writer_option_pnl = P - payout
```

All prices in the same quote units. The writer can lose most of the locked collateral and is not guaranteed a profit. The premium is a market offer, not a static percentage disguised as a market quote.

### 4.2 Capped downside protection / put spread

Prioritize this capital-efficient, defined-risk product alongside a simple put.

```
K_high > K_low >= 0
payout = q * min(max(K_high - S, 0), K_high - K_low)
required_collateral = q * (K_high - K_low)
```

For q = 0.25, strikes 3,800/3,400 and premium 12, all in stablecoin units:

| Expiry gold reference price | Payout | Writer P&L, before fees |
|---|---:|---:|
| 4,000 | 0 | +12 |
| 3,600 | 50 | -38 |
| 3,400 | 100 | -88 |
| 3,000 | 100 | -88 |

Below lower strike the user still incurs further underlying loss. Use the table to test exact outputs.

### 4.3 Future product types

- Covered call: implement only after put mechanics; physically delivered covered calls require custody/transfer permission for the underlying, while cash settlement needs a provable payout cap and sufficient stablecoin collateral. Never create an uncapped cash-settled call backed by a finite fixed reserve.
- FX protection: instrument-specific notional in the local currency and price of one local unit in settlement currency, with explicit conversion and expiry observation. Do not apply a gold formula to a bond price or promised future coupons without defining the exposure.
- RWA price protection: separate from issuer default, token depeg, clawback, custody, redemption, transfer restrictions and credit risk. A gold spot oracle may not perfectly track a particular token's tradeable price; disclose basis risk.

### 4.4 Accounting and precision

Never use floating-point in contract math. Use checked integer/fixed-point operations with explicit per-asset precision and oracle normalization. Use wide intermediates where supported; reject overflow, negative values and invalid input. Define rounding direction conservatively: collateral obligations rounded up, payout bounded and rounded consistently, no residual dust leakage. Calculate on base units, not formatted display values. Document token precision and bridge dust handling. Implement property tests for monotonicity, capped payout, nonnegative balances and conservation of principal/premium/fees.

No rehypothecation, hidden leverage, partial uncollateralized fill or treasury subsidy. Separate user escrow, writer collateral, earned protocol fees and refundable funds; maintain per-position accounting and a solvency invariant for each token.

---

## 5. Architecture

```text
EVM users (Arbitrum Sepolia first)      Stellar users
        |                                   |
EVM intent gateway + escrow                 |
        | LayerZero V2 messages             |
        +-------------------+---------------+
                            |
                     Stellar Gateway
                            |
               ML-DSA Smart Account / Policy
                            |
                  Order & Execution Engine
                  /                         \
          Asset / DEX adapter          Protected Order Engine
                  |                         |
          Approved spot route      Option offers + collateral vault
                  \                         /
                       Oracle & Risk Guard
                               |
                    Expiry Settlement / Claims
                               |
                      USDT0 withdrawal router
```

The diagram is logical, not a claim that all components have deployed endpoints. LayerZero message delivery and cross-chain token transfer are distinct operations; the interface must represent both separately.

### Contract/module boundaries

Choose compact contracts with independently testable pure Rust modules; avoid over-fragmentation just to inflate contract count. A possible layout:

| Component | Required functions / responsibilities |
|---|---|
| SmartAccount | Native ML-DSA signature validation in Soroban auth hook, domain separation, policy management, signer rotation |
| Gateway | quote, authenticated receive, remote order records, processed message IDs, acknowledgments |
| AssetRegistry | canonical IDs, verified token/issuer, decimals, feed policy, risk settings, eligibility |
| OracleGuard | normalized reference readings; freshness, disagreement, session status, expiry observation |
| TradingEngine | create, fund, cancel, execute, expiry; price bounds and DEX adapter allowlist |
| OptionsMarket | create_offer, cancel_offer, fill_offer, position balances and option state |
| CollateralVault | lock, bounded release, segregated accounting and withdrawals |
| ProtectedOrderEngine | match + composed atomic execution with all user constraints |
| Settlement | finalize a valid matured position once; buyer/writer claim/reserve reconciliation |
| Fee logic | transparent fees, limits, authorized withdrawal of earned fees only |

API names may change to match SDK conventions. Generate typed clients from actual contract spec, not hand-invented ABI. Include initialization access controls, upgrade governance, configuration auditability and emergency pause; pause should not unnecessarily trap legitimate refunds or matured claims. Do not implement an admin drain, arbitrary-call proxy, or silently mutable terms on filled positions.

---

## 6. Cross-chain protocol design

### 6.1 Verified LayerZero messaging

Implement an EVM OApp and a compatible Stellar OApp according to official SDK/docs. Use the actual endpoint addresses from verified network configuration. Support the exact Stellar testnet ↔ Arbitrum Sepolia route rather than assuming all chains are supported. Confirm remote peer configuration and delivery; a source-side PacketSent alone is not sufficient evidence of a working route.

Payload schema (versioned, deterministic, strict decoding):
- protocol version
- message kind
- chain endpoint IDs and authenticated sender context
- unique order ID / nonce
- target Stellar account
- canonical asset/market ID
- order type, amount, limit, quantity and min-out
- option type, strikes, expiry, max premium, deadline as applicable
- funding reference and permitted refund/withdrawal recipient
- relevant policy/intent hash

Do not accept peer identity from an untrusted payload alone. Validate sender, destination, route, version, exact byte lengths, address encoding, unit conversions and valid state. Reject replay and out-of-order transitions safely. Idempotency is required for duplicate delivery and acknowledgments. Authenticated message does not prove funds are available: verify actual destination funding and binding to the order.

### 6.2 Asset movement

Production target: supported official USDT0/OFT routes with source quote, minAmount, fee and destination checks. Do not mint an asset and call it official USDT0. Account for trustlines, decimal normalization, dust, route minimum and fee; enforce slippage bounds. A plain message is not token transfer.

Testnet:
- Use real LayerZero messaging in both directions when available.
- Use an unmistakably named test settlement asset (e.g. TESTUSD) and a documented funding path. If demonstrating a custom test OFT, explicitly label it as custom testnet token and validate its cross-chain supply/escrow invariants.
- A locally pre-funded Stellar escrow is acceptable for a messaging-only proof if the UI and README explicitly say **message delivery demonstrated; token transfer simulated or pre-funded**.
- Optional second track: real CCTP testnet USDC movement if desired, separately labeled from USDT0.
- Mainnet transfer is optional, requires explicit authorization and route verification; do not deploy unaudited options with real user funds.

### 6.3 Asynchronous state machine and refund safety

Use a state model such as CREATED → FUNDING → DELIVERED → FUNDED → READY → EXECUTED, with cancel/expiry/refund/recovery states. Store remote acknowledgments and funding state separately. Define which chain holds canonical execution state. Do not design a time-based source refund that can race with late destination execution: require a safe cancellation/acknowledgment or an equivalent enforceable protocol; document limitations and recovery for stuck/missing messages. No promise of atomicity across chains; local RWA + option execution is the atomic component.

Implement fee cap, deadline, retry/recovery, balance checks, message reordering, finality handling, monitoring, and protected receiving address. Acknowledgments must not authorize a second payout. Test remote spoof, replay, delayed receipt, duplicate funding, malformed payload, duplicated acknowledgment, timeout and cancellation race.

---

## 7. Post-quantum account security

Build a contract account using the official Protocol 30 native ML-DSA verification support. Verify real signatures in contract auth; a browser-only signature check is not sufficient. Choose SDK-supported variant after checking documentation and measured network resource limits. Key generation and signing must use vetted libraries and cryptographic randomness; no homemade crypto. Never log or transmit private keys or seed material.

Implement canonical auth payload binding to network, account, target invocation, parameters, nonce and expiry, consistent with Soroban authorization semantics. Validate exact variant/key/signature size and malformed input. Prevent replay and cross-network/domain misuse. Test correct signature, altered payload, different signer, bad nonce, expiration, rotation and revocation.

Trade policy:
- approved contracts and methods only
- exact asset and maximum spend
- daily or per-intent budgets where applicable
- minimum output, limits, max premium and expiry constraints
- no arbitrary calls
- operator/keeper cannot withdraw user funds
- owner-controlled revocation and safe rotation/recovery

Use explicit ML-DSA approval for withdrawals, signer/policy changes and sensitive actions. Automated orders execute only under the exact pre-authorized escrow or policy, not unrestricted delegated signing. If using passkeys for convenient onboarding, do not let an ECDSA/passkey-only fallback bypass the required ML-DSA authorization. Any recovery path must be documented and must not silently weaken the account. For demo, make key backup/recovery behavior explicit and warn before generating keys.

Threat boundary: this protects specified Stellar account operations against signature forgery under the expected security properties of ML-DSA. It does **not** certify Stellar consensus, EVM accounts, LayerZero DVNs, issuer keys, USDT0, oracles or full application security as quantum-resistant. Display that limitation in README and security UI.

---

## 8. Price and risk guard

Integrate independent feeds where they exist. Select a policy per instrument: e.g. 2/2 agreement with maximum relative deviation, or 2-of-3 quorum plus median, subject to verified feed availability. Do not claim multiple independent data sources if they relay the same underlying source. Verify feed authentication, asset/quote identity, precision, timestamp, max age and session status. Reject invalid/negative/stale/outlier data and insufficient quorum; no unsafe fallback to a cached arbitrary price.

For option settlement define a specific expiry observation or bounded window (and deterministic selection rule) at offer creation. Do not allow a caller to select any favorable post-expiry quote. If the applicable market is closed, use the pre-agreed session-aware observation policy. If no valid observation is available, enter awaiting-price/dispute or an explicit pre-agreed safe resolution state; never fabricate a value or release collateral while payout is unresolved. Test expiry boundary, timing, weekends, stale quote, mismatched pair, precision mismatch and disagreement.

Enforce actual trade quote slippage independent of oracle checks. Option market premium remains offer-driven, not calculated from a manipulated spot quote. Risk registry governs max notional, available market type, maximum expiry and collateral requirements; settings changes must not alter existing obligations.

---

## 9. Frontend — product-level implementation prompt

Build a responsive, accessible Next.js + React + TypeScript application. Use Tailwind, a consistent design system, typed contract clients and React query/cache primitives as needed. Create an original interface, not a pixel copy of an existing exchange.

### Visual identity

- Name SIDERIQ; tagline **Intelligent markets. Protected value.**
- Premium financial terminal with deep midnight navy, neutral slate, ice blue, muted gold for RWA, restrained emerald/red for positive/negative values.
- Strong typography, precise tabular numbers, compact order tables, accessible contrast, responsive desktop/mobile.
- Distinct abstract sidereal/orbital brand symbol; don't use an existing exchange logo or claim affiliation.
- Avoid decorative text, marketing badges, giant gradients, generic SaaS cards, fake charts and excessive animation. Use actual sourced market data when available; otherwise show a clearly labeled demonstration dataset.
- Dark-first, optional light mode. Keyboard navigation, visible focus, labels, non-color status cues.

### Navigation / pages

1. **Dashboard / Overview:** balances per network, locked vs available funds, active orders, option positions, pending transactions, security status. No fake TVL or profit.
2. **Trade:** Crypto/RWA toggle, asset search, real quote/order form, market/limit/stop-loss (only implemented order types enabled), min received, fees, price/size fields, execution status, cancellation, order history. Asset metadata includes issuer and restrictions.
3. **Options:** RWA-only filters, offer table (strike, expiry, premium, quantity, cap, collateral, quote age), buy offer, write fully collateralized offer, option payoff chart with buyer AND writer P&L, clearly displayed max loss and premium. Confirm before irreversible actions.
4. **Protected Orders:** choose supported asset, source chain, investment quantity, *actual spot limit*, put vs capped spread, strike(s), expiry, max premium, min output, validity, total maximum cost, payment/refund route. Show live eligible offers or NO MATCH. Visualize payout range and residual risk. Button creates actual order, not a simulated success toast. Show atomic local execution status.
5. **Transfer:** inbound/outbound routes, destination address, exact token/network, live quote, min amounts, estimated delivery if verifiable, fees, transaction hash, LayerZero GUID and verified destination receipt. Distinguish requested, source confirmed, delivered, funded and refunded. Provide retry/recovery instructions.
6. **Portfolio:** owned assets/units, outstanding orders, collateral obligations, paid/received premiums, settled payouts and claim buttons. Unrealized P&L is explicitly marked; show loss risk separately from returns. No guaranteed-income messaging.
7. **Security:** smart account address, signer status, ML-DSA setup and approval, policies, allowlists, spend limits, expiry, revoke, signer rotation and recovery guidance. Clearly distinguish account authorization from full-network security.
8. **Activity / developer proof:** verified contract IDs, transaction evidence and explorer links, event log, route/funding status, feed freshness, network mode. Show testnet banner and obvious label for all mock/sandbox data.

### UX and state integrity

Wallet connection for EVM and Stellar with clear network switching, no secret-key requests. Choose one supported real wallet route first. Do not silently fake passkey or ML-DSA signing. Use accurate loading/error/success states driven by receipt/results, prevent double submission, recover from refresh and timeout. Handle insufficient balance, unsatisfied min amount, missing trustline, unsupported oracle, no option offer, stale quote, rejection, failed swap, and partial cross-chain completion.

No button that only alters local UI may be presented as a successful on-chain action. Disable or mark planned features; provide clear mock-vs-live mode indicators. Never expose admin keys through NEXT_PUBLIC env vars.

---

## 10. Repository and runtime

Suggested monorepo; adapt if scaffold/toolchain dictates:

```text
sideriq/
  apps/web/
  contracts/stellar/
  contracts/evm/
  packages/sdk/
  packages/shared/
  services/keeper/
  services/indexer/
  scripts/
  deployments/
  tests/integration/
  docs/
    ARCHITECTURE.md
    INTEGRATION_MATRIX.md
    FINANCIAL_MODEL.md
    THREAT_MODEL.md
    DEMO_RUNBOOK.md
    LIMITATIONS.md
    HACKATHON_CONTRIBUTIONS.md
  .env.example
  README.md
  AGENTS.md
  LICENSE
```

Provide pinned lockfiles, Rust toolchain, CI and deterministic setup. Use actual event indexing with finality/replay-safe IDs; treat off-chain index as a cache, not a financial source of truth. A keeper may trigger eligible calls but may not control economics. It may be a script for MVP. Indexer/DB may start small; use PostgreSQL if justified. Docker Compose optional; don't force complex dependencies for judges.

Provide examples of env var names only: STELLAR_RPC_URL, STELLAR_NETWORK_PASSPHRASE, EVM_RPC_URL, STELLAR_ENDPOINT_ID, EVM_ENDPOINT_ID, deployment contract IDs, approved token config, database URL if used. Validate config at startup. Keep signer secrets out of repo, logs, browser bundle and example files.

README must state prerequisites, commands, actual working features, mocks, network addresses and one clear demo start command (e.g. `pnpm demo` if implemented). Provide scripts to install, test, build, deploy testnet and generate seeded demo offers. Do not document commands that do not exist. Use reproducible fixtures and test wallets only.

---

## 11. Tests and acceptance criteria

No production readiness claim without independent review. All funds-moving logic needs positive/negative tests.

| Scenario | Acceptance condition |
|---|---|
| ML-DSA account | Actual valid signature accepted; invalid/modified/replayed/expired signatures rejected; no weaker bypass |
| Spot/limit order | Real local or testnet swap/settlement; exact price bounds, min-out, expiry and cancellation enforced |
| Cross-chain | Actual source tx + verified destination receipt and acknowledgment; peer spoof and replay rejected |
| Funding | Message alone cannot unlock trade; destination funding verified; double-credit impossible |
| Writer offer | Insufficient collateral rejected; successful offer locks max payout; cancel only unfilled portion |
| Fill | Premium/fees transparent; option cannot be filled twice beyond quantity; collateral remains locked |
| Put and spread settlement | All boundary prices exact, payout capped, writer remainder conserved |
| Protected order | Both legs succeed locally or both revert; no partial buy on failed option and no orphaned premium |
| Oracle safety | Wrong/stale/mismatched feed, disagreement, missing expiry observation fail safely |
| Withdrawals | Only authorized recipients/destinations; solvent accounting; no duplicate claim |
| Cancel/timeout | Cross-chain cancel race addressed and no source refund plus destination execution |
| Upgrades/pauses | No admin drain; existing option economics unchanged; legitimate mature claims recoverable |
| UI | Actual status/events; no hidden simulation, clear error/recovery and real wallet authorization |
| Reproducibility | Fresh clone can build, run tests and start demo with documented steps |

Add property/fuzz tests for conservation, payout bounds, arithmetic overflow, nonnegative balances and state-machine safety. Integration tests should simulate failing DEX subcalls and atomic rollback. Validate tests against real Soroban runtime semantics and execute an independent testnet smoke path. Use reproducible shortened option maturities for live testnet demo and time-control only in local tests. Never pretend a 30-day live option has actually matured if it has not.

---

## 12. Demo, submission and business model

### Judge demo narrative (3–5 minutes)

1. Open SIDERIQ with clear testnet status; create/connect ML-DSA smart account and show a successful signed on-chain action.
2. Connect Arbitrum Sepolia and submit a protected gold/RWA purchase intent. Show source transaction and actual destination LayerZero message receipt. Clearly explain funding method.
3. Demonstrate a writer's already collateralized option offer and execute spot purchase + option fill atomically on Stellar. Show asset delivery, premium, locked collateral, position and tx hash.
4. Demonstrate invalid max-premium or insufficient collateral case rejected.
5. Show short-maturity option settlement using real supported expiry price observation, or clearly labeled deterministic local fixture if a live feed is unavailable; show exact payout and writer remainder.
6. Show withdrawal and return acknowledgment where implemented. Show code/test results, run command and externally verifiable evidence.

If live token liquidity or oracle is unavailable, demonstrate adapter logic with explicit sandbox fixtures plus independently verified LayerZero and ML-DSA flows. Do not mix fixture output and mainnet data to imply a real financial trade. The mainnet demo, if any, is only a separately approved transfer proof.

### Market and revenue assumptions

Target active crypto users who want accessible RWA exposure and risk controls, and counterparties that willingly quote contracts with transparent bounded risk. Validate why they would pay for protection instead of placing a stop-loss or using existing instruments. Interview prospective buyers and writers, record evidence honestly; don't fabricate validation.

Potential charges: spot execution fee, disclosed percentage of actual option premium, separately identified service fee for composed orders. Model assumptions (illustrative only): 0.15% spot fee and 2% of premium volume. Do not double count composed trades or claim net profit from gross revenue. Account for gas, bridge fees, oracle fees, liquidity incentives, audits, infrastructure, legal/compliance and support. Avoid unnecessary platform fees in MVP; make fee logic capped and auditable. No financial product live launch without appropriate security and legal review.

### Submission checklist

- Public GitHub repo, full eligible source, license, clean commit history.
- What it does, target users and actual scope; prominent working/planned/mocked table.
- Public Stellar testnet contract IDs and successful transaction hashes.
- LayerZero send AND receive / acknowledgment evidence; token transfer evidence separate.
- Reproducible local tests and exact start command, .env.example without secrets.
- Document financial math, oracle policies, ML-DSA threat boundary and operational limitations.
- Explain novel development during hackathon and any existing dependencies.
- Optional short demo video with actual flows and explorer evidence.
- No invented metrics, inflated user count or claimed integrations.

### Judging alignment

- **Working product (30):** independently verifiable complete happy path and failure path.
- **Innovation (25):** atomic local protected RWA order via authenticated cross-chain intent with bounded risk and verified post-quantum account authorization.
- **Market fit (25):** evidence of buyer need and willingness of funded writers to quote reasonably priced protection; not merely RWA market size.
- **Code quality (20):** secure accounting, explicit state machine, reproducible builds, tests, maintainability and documentation.

Do not predict a guaranteed score or award. Focus on evidence.

---

## 13. Official resource starting points

Use these links from the Full Orbit resources and verify their current versions before coding:

- Protocol 30: https://stellar.org/blog/developers/bell-protocol-30-upgrade-guide
- Software versions: https://developers.stellar.org/docs/networks/software-versions
- ML-DSA roadmap: https://stellar.org/quantum-readiness
- Delegated auth: https://developers.stellar.org/docs/build/smart-contracts/example-contracts/delegate-auth
- Smart accounts: https://developers.stellar.org/docs/build/guides/contract-accounts/smart-wallets
- Smart Account Kit: https://github.com/stellar/smart-account-kit
- USDT0: https://developers.stellar.org/launch/usdt0
- USDT0 transfers: https://developers.stellar.org/docs/tokens/usdt0-layerzero
- LayerZero Stellar: https://docs.layerzero.network/v2/developers/stellar/overview
- Circle CCTP (optional): https://developers.stellar.org/docs/tokens/cross-chain-transfers
- Oracle providers: https://developers.stellar.org/docs/data/oracles/oracle-providers
- Token issuance: https://developers.stellar.org/docs/tokens/asset-issuance-stack
- Matrixdock: https://www.matrixdock.com/
- AXIS: https://axis.markets/docs/developers/overview/
- Soroswap: https://soroswap.finance/
- Aquarius: https://aqua.network/
- OpenZeppelin: https://developers.stellar.org/docs/tools/openzeppelin-contracts
- Fuzz testing: https://developers.stellar.org/docs/build/guides/testing/fuzzing
- DeFi security: https://stellar.org/blog/ecosystem/stellar-defi-security-standards-and-best-practices
- Stellar Wallets Kit: https://stellarwalletskit.dev/
- Stellar Skills: https://skills.stellar.org/
- Raven MCP: https://raven.stellar.org/
- Stellar Lab: https://lab.stellar.org/

---

## 14. Execution instructions for the coding agent

1. Inspect the actual repository and its AGENTS.md. If empty, initialize a new repo only after confirming the target directory. Do not modify unrelated projects.
2. Complete the integration matrix and write a concise implementation plan with actual dependencies, state/financial invariants and blockers.
3. Build/test payout math and local options lifecycle first, then ML-DSA account and the Protected Order composition.
4. Build a verified swap adapter and oracle guard with fixture-based tests followed by real integration probes.
5. Implement the real LayerZero gateway and authenticated state machine; verify both source and destination.
6. Wire actual contract clients into the frontend. Seed testnet offers and produce a demo runbook.
7. Run all tests, inspect receipt/events, correct failures, verify fresh-clone run instructions and document omissions.
8. Before any mainnet operation, pause for explicit authorization and cost/route review. Do not launch an unaudited derivatives product with real funds.
9. Finish with a truthful status report: files created, build/test commands and outcomes, deployed IDs, links/hashes, implemented vs unimplemented integrations, known security gaps and next steps.

When requirements conflict, prioritize **funds safety, real working functionality, explicit financial risk and honest evidence**. Ask about material ambiguities that could expose funds or require access; otherwise make documented, reversible engineering decisions. Never invent a result.

**Success definition:** a reviewer can create an authenticated cross-chain RWA order, observe real delivery to Stellar, use available and correctly identified test funding, execute an atomically paired RWA purchase and fully collateralized protection, verify expiry settlement, and understand exactly where ML-DSA protects authorization and where external trust assumptions remain.
