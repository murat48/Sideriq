# AGENTS.md: working on SIDERIQ

Instructions for coding agents and contributors. The product specification is `docs/SPEC.md`.

## Layout and toolchains

- `contracts/stellar`: soroban-sdk **30.0.0**, Rust 1.96.0, target `wasm32v1-none`. `cargo test --workspace`.
- `contracts/stellar-lz`: soroban-sdk **25.1.1**, pinned by the vendored LayerZero crates. Do **not** bump it. Keep `soroban-sdk-macros` at 25.1.1 (`cargo update -p soroban-sdk-macros --precise 25.1.1`) and keep the copied `Cargo.lock`.
- The gateway mirrors engine types in `gateway/src/engine.rs`. After changing any engine type, run `./scripts/check-abi.sh`.
- `contracts/evm`: Hardhat 2.30, solc 0.8.24 (viaIR, cancun). `npm -w @sideriq/evm test`.
- `packages/sdk`, `apps/web`: npm workspaces (no pnpm). Root `.npmrc` sets `legacy-peer-deps`.
- The payload v1 format is defined three times (Rust, Solidity, TS). Any change must update all three and `vector_order_v1.hex`, and the tests must still agree.

## Non-negotiables

- No crypto options (XLM, BTC, ETH). Options only for `AssetClass::Rwa`, enforced in the registry, market and engine.
- No platform token, leverage, margin, fake volume or TVL, and no claims of regulatory approval.
- Never describe the system as quantum-safe. ML-DSA covers smart-account authorization only.
- Never mint or label a token as USDT0. Test assets stay `TEST*`, and fixtures stay labelled FIXTURE in code, UI and docs.
- Admin keys must never be able to move user collateral, escrow or credits. Keep the solvency assertion after every funds-moving call.
- Integer math only, with rounding against the party withdrawing (see `docs/FINANCIAL_MODEL.md`).
- **No mainnet operations** without explicit human authorization, and no mainnet derivatives.

## Secrets

- Stellar keys live in the Stellar CLI keystore (`stellar keys …`). Scripts read them on demand and never print them.
- `EVM_DEPLOYER_KEY` comes from the environment only. `.env*` (except `.env.example`) and `.secrets/` are gitignored.
- Never use `NEXT_PUBLIC_*` for anything secret.
- Do not use keys or code from unrelated local projects.

## Before you commit

```bash
npm test                 # all Rust, SDK and EVM tests
npm -w @sideriq/web run build
./scripts/check-abi.sh
```

Record any new testnet evidence through `evidence()` in `scripts/ts/lib.ts`, and keep `README.md` / `docs/LIMITATIONS.md` truthful about what works.
