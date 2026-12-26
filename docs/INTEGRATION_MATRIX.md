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
| Executor gas for Stellar gateway `lz_receive` | **400 000** (env `LZ_STELLAR_GAS`) | **Measured.** Stellar's `lz_receive` "gas" option acts as a fee budget in stroops. With 200 000 the executor's simulation needed 2 148 220 stroops against a profiled 2 005 947 and reverted; the enforced option is now 400 000 (tx `0x917a00f7…`). Our gateway's `lz_receive` cost 1 303 150 stroops resource fee when delivered manually |
| DVN / executor config for 40231↔40600 | defaults | Works with defaults ✅: the DVN verified on Stellar in about 10 s; the Stellar → Arbitrum ACK was executed by the default executor |
| Executor budgets for the OFT path | OFT `lz_receive` **3 000 000**, `lz_compose` **4 000 000** (env `LZ_STELLAR_OFT_GAS`, `LZ_STELLAR_COMPOSE_GAS`) | **Measured.** At 400 000 / 1 000 000 the executor's simulations needed 2 750 021 (profiled 2 207 315) and 2 992 100 (profiled 2 007 087) and reverted; both were executed through the permissionless entrypoints. Raised options (txs `0x18d323c3…`, `0x2e614cfa…`); the next funded run was delivered automatically |
| Compose on Stellar | Pull model: the composer calls `endpoint.clear_compose(composer, from, guid, index, message)`; Stellar `OFTComposeMsg` = `nonce u64 ‖ src_eid u32 ‖ amount_ld i128 ‖ compose_from bytes32 ‖ compose_msg` (big-endian) | Implemented in the gateway and exercised on testnet ✅ |
| Compose option (type 3) | `01 0013 03 <u16 index> <u128 gas>` | Encoded in the EVM OFT `send_and_call` enforced option ✅ |
| OApp/OFT libraries (Stellar) | LayerZero `monorepo-external` @ `02ccabdc1a9b011a42777fa94a54460ddf0fb445`, vendored (MIT): oapp, endpoint-v2, oft-core, oft | builds and tests ✅ |
| OApp/OFT libraries (EVM) | `@layerzerolabs/oapp-evm` 0.4.1, `@layerzerolabs/oft-evm` 4.0.1 | 10 Hardhat tests with an endpoint mock ✅ |
| SIDERIQ Stellar gateway (v2) | `CD2B4G224XACK3BGK7XP4W2I35M6JWDNJQV7NWM5BUZVQXD5SXFQ2MMC` (v1 `CDV7TJXI…QRPG` superseded) | deployed; `set_oft(testusd_oft)`; engine `set_gateway` points to it ✅ |
| SIDERIQ EVM gateway (v2) | `0xE704faBAE0cCBf7321FB58084883dE1E5BF77d9c` (Arbitrum Sepolia; v1 `0x0d9754Ae…25D6` superseded) | deployed; `setPeer(40600, gateway v2)` (tx `0x4c5d1978…`) ✅ |
| TESTUSD OFT, Stellar | `CACYSTAUYYSD6KNIQS2NL2AY2GIMTNWVRMBGF3U23YIQHPLZ4D6S2XYL`: vendored LZ OFT, `LockUnlock` over the TESTUSD SAC, shared decimals 6 | peer set to the EVM OFT, enforced option 100 000 for EVM `lzReceive` ✅ |
| TESTUSD OFT, Arbitrum Sepolia | `0xD9f9a4C447D3e15DA97d1B8f2D512d376dAfeDFe`: `SideriqTestUSD` (mint/burn OFT, 7 dp, no mint function) | `setPeer(40600, Stellar OFT)` (tx `0xa8ea6d18…`) ✅ |
| OFT bridge Stellar → Arbitrum | 1 100 TESTUSD, src `a185b69f…`, dst `0xbd0152a1…` | **Demonstrated**, delivered automatically ✅ |
| End-to-end message delivery (v1, message only) | src tx `0x735a4a03…2057` → Stellar `lz_receive` `90a019f8…9f24` → ACK `bd479ba1…952d` → Arbitrum `0x1f4d9c08…eca2` | **Demonstrated** ✅. Run 2 (src `0xe7372f42…a310` → Stellar `7ff4d909…05c9`) was delivered automatically by the default executor at gas 400 000 (see `deployments/crosschain-evidence.json`) |
| End-to-end OFT-funded order (v2), run 1 | `submitFundedIntent` `0x5f3249d4…` → OFT `lz_receive` `e5cbb92a…` (manual) → `lz_compose` `ea93313d…` (manual) → Soroswap execute `d82ea13f…` → ACK `fdef8d2d…` → Arbitrum `0xaabac5b5…`, status `Executed` | **Demonstrated** ✅. Before it succeeded, one execute was rejected with `LimitNotMet` (#10): the pool had moved above the order's limit, no funds moved |
| End-to-end OFT-funded order (v2), run 2 | `submitFundedIntent` `0x27560f70…` → OFT `lz_receive` `aef7d13f…` and `lz_compose` (both by the executor) → Aquarius execute `5d1a2dd2…` → ACK `45e04079…` → Arbitrum `0x3cd0aab0…`, status `Executed` | **Demonstrated, fully automatic** ✅ |

## Assets

| Asset | Status in SIDERIQ | Notes |
|---|---|---|
| USDT0 | **Not integrated** | The event resources describe USDT0 as mainnet-only. We did not find or assume a testnet deployment. No token is named or styled USDT0. Mainnet routes, fees and minimums were **not verified**, because mainnet use requires explicit authorization |
| TESTUSD | Used | Classic asset `TESTUSD:GBGVGMO6HFI777ZAFFHWB4BZETECQ6AGRVWH5EMWE7RBKB2I756FGACT`, SAC `CCK4KJGL…N664`, 7 dp; test issuer key; no value. Bridged to Arbitrum Sepolia as a LayerZero OFT ("SIDERIQ TESTUSD (test token, no value)"), not USDT0 |
| Matrixdock XAUm | **Not verified** | Issuer identity, flags (auth required, clawback), precision, eligible holders, liquidity and testnet availability were not confirmed. The asset code alone is not identity, so it is not used |
| TGOLD | Used (stand-in) | Classic asset `TGOLD:GAKPX7ZGHUFTKKZTJG2XBK34T6ETVPH727JTJHFJF63PC7QG6Q2ARE2S`, SAC `CCMP2RXF…4IBM`, 7 dp. Registry metadata: "testnet stand-in, not Matrixdock XAUm" |
| TSILVER | Used (stand-in) | Classic asset `TSILVER:GDQSAXFZNDFKIPVD5LDRXQCWIYECV7JRKQOXQZ7F3JBLIDA4LZVKTI3D`, SAC `CALWPNDI…IJIX`, 7 dp. Priced by the SIDERIQ price relay `CD325S55WOZUGVIIFN7UTRIQMKA7CABEEWV2WSY7ED62W66KSZJ5J3AQ` (`min_sources = 1`, label "SIDERIQ relay: gold-api.com XAG/USD (single operator)"): Reflector testnet `assets()` lists no XAG, XPT or XPD and DIA's testnet oracle only BTC/USDC/DIA (probed 2026-12-22). `registry.spot_price(TSILVER)` = 41.19 on 2026-12-22 ✅. Until then it used FIXTURE-A/B |
| gold-api.com | Used (off-chain source) | `GET https://api.gold-api.com/price/XAG` and `/XAU`, no API key. Read by `scripts/ts/price-relay.ts` only; the web app never calls it. Pyth Hermes needs an API key (HTTP 401) so it was not used |
| TEUR | Used (stand-in) | Classic asset `TEUR:GDTZCYRATR5Y4DAO44PZJA3ZF74YB5ZIEGOTCIQRM7CAG7BPB77AYZCA`, SAC `CBR6ITZQ…A5EY`, 7 dp. Euro money-market fund stand-in, priced by Reflector EUR/USD (`registry.spot_price(TEUR)` = 1.0692901 on 2026-12-22 ✅). Not a fund share |
| TBOND | Used (stand-in) | Classic asset `TBOND:GBGWIULOR35BNPZ4GEKWZXDSOPYTJKQZNVGH3BRMUDRYHGHN65ETPATA`, SAC `CBOCSNRNNK6Q3UJRN4ANPHARGQ7AUWITCODBQBBAG3WXCRXIN2XNFRVP`, 7 dp. Follows Etherfuse USTRY's mainnet price through relay `CBDVLNCFGEQVZCHMHV6ASCJQKDE32AYZEMSQBXYSZOQQ5SQITQO7TANG`. Not a bond, not USTRY |

## Oracles

| Feed | Status | Notes |
|---|---|---|
| Reflector FX (testnet) | `CCSSOHTBL3LEWUCBBEB5NJFC2OKFRC74OWEIJIZLRJBGAAU4VMU5NV4W` | SEP-40, base USD, **14 dp**, resolution **300 s**, lists `Other(XAU)` and FX (EUR, GBP, CHF, CAD, MXN, ARS, BRL, THB); no XAG/XPT/XPD. Probes: `decimals`, `resolution`, `assets`, `lastprice(XAU)` ✅. **No XAU prices on weekends**; history retention **86 400 s** |
| Reflector FX and DEX (**mainnet**, read-only) | `CBKGPWGKSKZF52CFHMTRR23TBWTPMRDIYZ4O2P5VS65BMHYH4DXMCJZC` / `CALI2BYU2JE6WVRUFYTS6MSBNEHGJ35P4AVCZYF3B6QOE3QKOB2PLE6M` | Reads only: unsigned simulations by the price relay, stored ledger records by the web app's price display and charts. FX: XAU, EUR in USD. DEX: USTRY (`CBLV4ATSIWU67CFSQU2NVRKINQIKUZ2ODSZBUJTJ43VJVRSBTZYOPNUR`) in USDC. 14 dp, 300 s, about a day of history |
| Guard policy (TGOLD, since 2026-12-24) | Relays of Reflector mainnet and gold-api.com XAU/USD: `min_sources = 2`, `max_dev_bps = 50` | `registry.spot_price(TGOLD)` = 3634.70 from 3632.41 and 3636.99 ✅ |
| Guard policy (TGOLD, until 2026-12-24) | Reflector only: `min_sources = 1`, `max_dev_bps = 100`, `max_age = 900 s`, `obs_window = 3600 s`, label "Reflector FX (testnet) XAU/USD" | `registry.spot_price(TGOLD)` = 3652.7716687 on 2026-12-21 ✅ |
| Second independent XAU feed on Stellar testnet | **Not verified** | No Chainlink or Band XAU feed could be confirmed on Stellar testnet, and no feed ID was invented. The second source is therefore relayed from gold-api.com |
| FIXTURE oracle A / B | `CDJSVVHEXGN6PZ5UEN5DR77SSLOHNR3SXDYUBN7UWPBMWBTQDCAZNWM5` / `CDAVEYN67YMISWN4YEPU4EVAQPYZ44D22CDSWOF7B5ISWWBTNBQ5XGKR` | SEP-40, 14 dp, 300 s, deployer-set prices. Used only by offers #1–#2, which snapshotted the earlier two-feed FIXTURE policy (`min_sources = 2`; live probe rejected stale feeds with `InsufficientQuorum` #10) |

## Venues

| Venue | Status |
|---|---|
| TEST AMM (SIDERIQ, constant product, 30 bps) | Allow-listed. Seeded 3.9M TESTUSD / 1 000 TGOLD by the deployer |
| Soroswap (testnet) | **Integrated.** Router `CCJUD55AG6W5HAI5LRVNKAE5WDP5XGZBUDS5WNTIVDU7O264UZZE7BRD`; adapter `CDE7H4DS7HV6TD5PYH3QDQQJBAG74G2SF3ASRPQM3TDQCYSQDUR5R7AN`. TESTUSD/TGOLD pair `CCYM7I4S…ZMXG` created and seeded by the deployer (73 055 TESTUSD / 20 TGOLD). Protected Order tx `d7c9390f…fa49` ✅ |
| Aquarius (testnet) | **Integrated.** Router `CBCFTQSPDBAIZ6R6PJQKSQWKNKWH2QIV3I4J72SHWBIK3ADRRAM5A6GD`; adapter `CBSHKYPGJSAAIG2KVFYTFRDNBNRZZ3RFLIEPOZEALBCNQSWFTSXVHYW5` (best of up to 4 pools from `get_pools`, swaps on the pool). Standard pool `CCTENFQR…V3OB` created by the deployer (1 AQUA fee) and seeded like Soroswap. Protected Order tx `7049debf…8d16` ✅ |
| SDEX path payments | **Not integrable atomically.** Classic operations cannot be called from Soroban, so SDEX cannot be a leg inside the single Protected Order transaction |
| AXIS API / order routing | **Not integrated or verified** |

## Issuer permissions and legal

The issuer restrictions, eligible holders and redemption terms of any real RWA were **not assessed**. TGOLD's registry entry records: "Testnet test asset. No redemption, no physical delivery, no value." SIDERIQ makes no claim of retail eligibility.

## Comparable products

A survey was **not completed**. SIDERIQ does not claim to be a first. What it combines is atomic spot + fully collateralized protection in one Soroban transaction, ML-DSA-65 policy-bound account authorization, and LayerZero-delivered intents executed on Stellar. Whether others offer the same combination is not established here.
