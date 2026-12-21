# Integration matrix

Verification date: **2026-12-21** (UTC). "Probe" means a call we actually made, either a contract call or a simulation against the live network. Anything not probed is marked **not verified**, and the build does not depend on it.

## Networks and runtimes

| Item | Source | Version / ID | Probe result |
|---|---|---|---|
| Stellar testnet | RPC `https://soroban-testnet.stellar.org` | protocol **30**, RPC 30.0.1, core 30.0.0 | `getVersionInfo`/`getLatestLedger`: protocol 30 ✅ |
| Soroban Rust SDK | crates.io | 30.0.0 (engine, market, registry, account), 25.1.1 (LZ gateway, pinned by LZ libs) | builds and tests ✅ |
| ML-DSA host function | soroban-sdk 30 `env.crypto().ml_dsa_65_verify(pk: BytesN<1952>, msg, sig: BytesN<3309>, ctx)`; 44/87 variants also present | FIPS 204 ML-DSA-65 | On-chain: valid signature accepted; tampered or wrong-key signatures rejected ✅. Cost about **2.63M CPU** per `__check_auth` |
| ML-DSA signer (JS) | `@noble/post-quantum` 0.8.0 `ml_dsa65.sign(msg, sk, {context})` | — | Cross-implementation vector shared by the Rust contract tests and the TS SDK ✅ |
| Stellar JS SDK | `@stellar/stellar-sdk` | 17.4.0 | `authorizeEntry` handles Protocol 30 `SorobanCredentials AddressV2` (CAP-71) ✅ |
| Stellar CLI | — | 30.0.1 | deploy, invoke ✅. Note: the CLI passes `None` for `Option<BytesN<32>>`, so `set_peer` goes through the JS SDK |
| Arbitrum Sepolia | `https://sepolia-rollup.arbitrum.io/rpc`, chain 421614 | — | `eth_call` works ✅ |

## LayerZero V2

| Item | Value | Probe result |
|---|---|---|
| Stellar testnet EID | **40600** | `EndpointV2.eid()` = 40600 ✅ |
| Stellar testnet EndpointV2 | `CALTBA5S6GRJEHAXFP45LGGLKWWAF7HTZCPNUBUJF2HWWRRLQNV35AIV` | Gateway constructor's `set_delegate` succeeded against it ✅ |
| Stellar testnet native token (LZ fee) | `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` | — |
| Stellar mainnet EID | 30600 | not probed (no mainnet use) |
| Arbitrum Sepolia EID | **40231** | `eid()` = 0x9d27 = 40231 ✅ |
| Arbitrum Sepolia EndpointV2 | `0x6EDCE65403992e310A62460808c4b910D972f10f` | `isSupportedEid(40600)` = true ✅ |
| Pathway 40600 → 40231 | — | Stellar endpoint `is_supported_eid(40231)` = true ✅ |
| Peer encoding | EVM address left-padded to bytes32; Stellar C-address = 32-byte contract ID | Implemented in `contracts/evm/scripts/deploy.ts` and `scripts/ts/lz-wire.ts` |
| Options | Type 3: `0003 01 0011 01 <u128 gas>` | Encoded in the EVM `setEnforcedOptions` and the Stellar `set_enforced_options` |
| Executor gas for Stellar `lz_receive` | **400 000** (env `LZ_STELLAR_GAS`) | **Measured.** Stellar's `lz_receive` "gas" option acts as a fee budget in stroops. With 200 000 the executor's simulation needed 2 148 220 stroops against a profiled 2 005 947 and reverted; the enforced option is now 400 000 (tx `0x917a00f7…`). Our gateway's `lz_receive` cost 1 303 150 stroops resource fee when delivered manually |
| DVN / executor config for 40231↔40600 | defaults | Works with defaults ✅: the DVN verified on Stellar in about 10 s; the Stellar → Arbitrum ACK was executed by the default executor |
| OApp libraries (Stellar) | LayerZero `monorepo-external` @ `02ccabdc1a9b011a42777fa94a54460ddf0fb445`, vendored (MIT) | builds and tests ✅ |
| OApp libraries (EVM) | `@layerzerolabs/oapp-evm` 0.4.1 | 6 Hardhat tests with an endpoint mock ✅ |
| SIDERIQ Stellar gateway | `CDV7TJXIF6GD5VWOIPSJH4LDSVTN4EMQ7YWPD7PUQWRUHWG6D2YVQRPG` | deployed, `endpoint()` returns the address above ✅ |
| SIDERIQ EVM gateway | `0x0d9754Ae90395A2D878ed84389D233275cCa25D6` (Arbitrum Sepolia) | deployed; `setPeer(40600, 0xebf9a6e8…b158)` ✅ |
| End-to-end message delivery | src tx `0x735a4a03…2057` → Stellar `lz_receive` `90a019f8…9f24` → ACK `bd479ba1…952d` → Arbitrum `0x1f4d9c08…eca2` | **Demonstrated** ✅. Run 2 (src `0xe7372f42…a310` → Stellar `7ff4d909…05c9`) was delivered automatically by the default executor at gas 400 000 (see `deployments/crosschain-evidence.json`) |

## Assets

| Asset | Status in SIDERIQ | Notes |
|---|---|---|
| USDT0 | **Not integrated** | The event resources describe USDT0 as mainnet-only. We did not find or assume a testnet deployment. No token is named or styled USDT0. Mainnet routes, fees and minimums were **not verified**, because mainnet use requires explicit authorization |
| TESTUSD | Used | Classic asset `TESTUSD:GBGVGMO6HFI777ZAFFHWB4BZETECQ6AGRVWH5EMWE7RBKB2I756FGACT`, SAC `CCK4KJGL…N664`, 7 dp; test issuer key; no value |
| Matrixdock XAUm | **Not verified** | Issuer identity, flags (auth required, clawback), precision, eligible holders, liquidity and testnet availability were not confirmed. The asset code alone is not identity, so it is not used |
| TGOLD | Used (stand-in) | Classic asset `TGOLD:GAKPX7ZGHUFTKKZTJG2XBK34T6ETVPH727JTJHFJF63PC7QG6Q2ARE2S`, SAC `CCMP2RXF…4IBM`, 7 dp. Registry metadata: "testnet stand-in, not Matrixdock XAUm" |

## Oracles

| Feed | Status | Notes |
|---|---|---|
| Real XAU/USD feeds on Stellar (e.g. Reflector, other providers listed in the Stellar docs) | **Not verified** | We did not confirm two independent XAU feeds with known units, sessions and freshness semantics on testnet, and no feed ID was invented |
| FIXTURE oracle A | `CDJSVVHEXGN6PZ5UEN5DR77SSLOHNR3SXDYUBN7UWPBMWBTQDCAZNWM5` | SEP-40 interface, 14 dp, 300 s resolution, deployer-set prices |
| FIXTURE oracle B | `CDAVEYN67YMISWN4YEPU4EVAQPYZ44D22CDSWOF7B5ISWWBTNBQ5XGKR` | same; the keeper posts it $1.50 apart from A to exercise the deviation logic |
| Guard policy (TGOLD) | `min_sources = 2`, `max_dev_bps = 100`, `max_age = 900 s`, `obs_window = 3600 s` | Live probe: stale feeds rejected with `InsufficientQuorum` (#10); fresh feeds give the median ✅ |

## Venues

| Venue | Status |
|---|---|
| TEST AMM (SIDERIQ, constant product, 30 bps) | Used. Seeded 3.9M TESTUSD / 1 000 TGOLD by the deployer |
| AXIS API / order routing | **Not integrated or verified** |
| Soroswap, Aquarius, SDEX path payments | **Not integrated**. The adapter interface (`swap_exact_in`, `quote_exact_in`) is ready for them |

## Issuer permissions and legal

The issuer restrictions, eligible holders and redemption terms of any real RWA were **not assessed**. TGOLD's registry entry records: "Testnet test asset. No redemption, no physical delivery, no value." SIDERIQ makes no claim of retail eligibility.

## Comparable products

A survey was **not completed**. SIDERIQ does not claim to be a first. What it combines is atomic spot + fully collateralized protection in one Soroban transaction, ML-DSA-65 policy-bound account authorization, and LayerZero-delivered intents executed on Stellar. Whether others offer the same combination is not established here.
