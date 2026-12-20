extern crate std;

use super::*;
use sideriq_registry::{Registry, RegistryClient as RegClient};
use sideriq_testkit::*;
use sideriq_types::Sep40Asset;
use soroban_sdk::testutils::Address as _;
use soroban_sdk::{Address, Env, Symbol};

pub struct Ctx<'a> {
    pub env: Env,
    pub mkt: OptionsMarketClient<'a>,
    pub reg: RegClient<'a>,
    pub usd: Token<'a>,
    pub gold: Token<'a>,
    pub o1: Oracle<'a>,
    pub o2: Oracle<'a>,
    pub writer: Address,
    pub buyer: Address,
    pub admin: Address,
}

const EXPIRY: u64 = T0 + 3_600;
const VOID_AFTER: u64 = 7 * 86_400;

fn sym(env: &Env) -> Symbol {
    Symbol::new(env, "TGOLD")
}

fn setup<'a>() -> Ctx<'a> {
    let env = env();
    let usd = Token::new(&env);
    let gold = Token::new(&env);
    let admin = Address::generate(&env);
    let reg_id = env.register(Registry, (admin.clone(), usd.id.clone()));
    let reg = RegClient::new(&env, &reg_id);
    let o1 = Oracle::new(&env);
    let o2 = Oracle::new(&env);
    reg.set_instrument(&gold_instrument(&env, &gold.id, policy(&env, &o1, &o2, &gold_asset())));
    let mkt_id = env.register(OptionsMarket, (admin.clone(), reg_id.clone(), 100u32, VOID_AFTER));
    let mkt = OptionsMarketClient::new(&env, &mkt_id);
    let writer = Address::generate(&env);
    let buyer = Address::generate(&env);
    usd.mint(&writer, u(10_000));
    usd.mint(&buyer, u(1_000));
    Ctx { env, mkt, reg, usd, gold, o1, o2, writer, buyer, admin }
}

fn spread() -> PayoffKind {
    PayoffKind::PutSpread(u(3_800), u(3_400))
}

/// §4.2 example: q = 0.25, premium 12 -> 48 per whole unit.
fn spec_offer(c: &Ctx) -> u64 {
    c.mkt.create_offer(
        &c.writer,
        &sym(&c.env),
        &spread(),
        &(S7 / 4),
        &u(48),
        &EXPIRY,
        &(EXPIRY - 600),
        &None,
    )
}

fn set_expiry_prices(c: &Ctx, a: i128, b: i128) {
    set_time(&c.env, EXPIRY + 600);
    c.o1.set(&gold_asset(), a, EXPIRY);
    c.o2.set(&gold_asset(), b, EXPIRY);
}

fn assert_conserved(c: &Ctx) {
    let (bal, liab) = c.mkt.solvency();
    assert_eq!(bal, liab, "vault balance must equal tracked liabilities");
}

#[test]
fn spec_lifecycle_each_table_row() {
    for (spot, buyer_payout, writer_back) in
        [(4_000i128, 0i128, 100i128), (3_600, 50, 50), (3_400, 100, 0), (3_000, 100, 0)]
    {
        let c = setup();
        let id = spec_offer(&c);
        assert_eq!(c.usd.balance(&c.writer), u(10_000) - u(100));
        assert_conserved(&c);

        let pos = c.mkt.fill_offer(&c.buyer, &c.buyer, &id, &(S7 / 4), &u(12));
        assert_eq!(pos.premium_paid, u(12));
        assert_eq!(pos.fee_paid, u(12) / 100); // 1% fee, disclosed
        assert_eq!(pos.collateral, u(100));
        assert_eq!(c.usd.balance(&c.buyer), u(1_000) - u(12));
        assert_eq!(c.usd.balance(&c.writer), u(10_000) - u(100) + u(12) - u(12) / 100);
        assert_eq!(c.mkt.offer(&id).status, OfferStatus::Filled);
        assert_conserved(&c);

        set_expiry_prices(&c, spot, spot);
        let s = c.mkt.settle(&pos.id);
        assert_eq!(s.status, PositionStatus::Settled);
        assert_eq!(s.settle_price, u(spot));
        assert_eq!(s.buyer_payout, u(buyer_payout));
        assert_eq!(s.writer_payout, u(writer_back));
        assert_conserved(&c);

        if buyer_payout > 0 {
            assert_eq!(c.mkt.claim(&c.buyer), u(buyer_payout));
        }
        if writer_back > 0 {
            assert_eq!(c.mkt.claim(&c.writer), u(writer_back));
        }
        // writer P&L before fees equals table: premium - payout
        let writer_final = c.usd.balance(&c.writer) + u(12) / 100 - u(10_000);
        assert_eq!(writer_final, u(12) - u(buyer_payout));
        assert_eq!(c.mkt.withdraw_fees(&c.admin), u(12) / 100);
        let (bal, liab) = c.mkt.solvency();
        assert_eq!((bal, liab), (0, 0));
    }
}

#[test]
fn insufficient_collateral_rejected() {
    let c = setup();
    let poor = Address::generate(&c.env);
    c.usd.mint(&poor, u(99));
    let r = c.mkt.try_create_offer(
        &poor, &sym(&c.env), &spread(), &(S7 / 4), &u(48), &EXPIRY, &(EXPIRY - 600), &None,
    );
    assert!(r.is_err());
    assert_eq!(c.usd.balance(&poor), u(99));
    assert_eq!(c.mkt.counts(), (0, 0));
}

#[test]
fn premium_above_max_rejected() {
    let c = setup();
    let id = spec_offer(&c);
    let r = c.mkt.try_fill_offer(&c.buyer, &c.buyer, &id, &(S7 / 4), &(u(12) - 1));
    assert_eq!(r, Err(Ok(Error::PremiumAboveMax)));
    assert_eq!(c.usd.balance(&c.buyer), u(1_000));
}

#[test]
fn cannot_overfill_and_partial_cancel_returns_only_unfilled() {
    let c = setup();
    let id = c.mkt.create_offer(
        &c.writer, &sym(&c.env), &spread(), &S7, &u(48), &EXPIRY, &(EXPIRY - 600), &None,
    );
    assert_eq!(c.usd.balance(&c.writer), u(10_000) - u(400));
    c.mkt.fill_offer(&c.buyer, &c.buyer, &id, &(S7 / 4), &u(12));
    assert_eq!(
        c.mkt.try_fill_offer(&c.buyer, &c.buyer, &id, &S7, &u(1_000)),
        Err(Ok(Error::QtyExceedsRemaining))
    );
    let refund = c.mkt.cancel_offer(&c.writer, &id);
    assert_eq!(refund, u(300));
    assert_eq!(
        c.mkt.try_fill_offer(&c.buyer, &c.buyer, &id, &1, &u(1)),
        Err(Ok(Error::OfferNotOpen))
    );
    assert_eq!(c.mkt.try_cancel_offer(&c.writer, &id), Err(Ok(Error::OfferNotOpen)));
    assert_conserved(&c);
    let t = c.mkt.totals();
    assert_eq!(t.position_collateral, u(100));
    assert_eq!(t.offer_collateral, 0);
}

#[test]
fn only_writer_cancels() {
    let c = setup();
    let id = spec_offer(&c);
    assert_eq!(c.mkt.try_cancel_offer(&c.buyer, &id), Err(Ok(Error::NotWriter)));
}

#[test]
fn designated_buyer_enforced() {
    let c = setup();
    let id = c.mkt.create_offer(
        &c.writer, &sym(&c.env), &spread(), &(S7 / 4), &u(48), &EXPIRY, &(EXPIRY - 600),
        &Some(c.buyer.clone()),
    );
    let other = Address::generate(&c.env);
    c.usd.mint(&other, u(100));
    assert_eq!(
        c.mkt.try_fill_offer(&other, &other, &id, &(S7 / 4), &u(12)),
        Err(Ok(Error::NotDesignatedBuyer))
    );
    c.mkt.fill_offer(&c.buyer, &c.buyer, &id, &(S7 / 4), &u(12));
}

#[test]
fn fill_after_validity_rejected() {
    let c = setup();
    let id = spec_offer(&c);
    set_time(&c.env, EXPIRY - 600);
    assert_eq!(
        c.mkt.try_fill_offer(&c.buyer, &c.buyer, &id, &(S7 / 4), &u(12)),
        Err(Ok(Error::OfferExpired))
    );
}

#[test]
fn settle_timing_and_double_settle() {
    let c = setup();
    let id = spec_offer(&c);
    let pos = c.mkt.fill_offer(&c.buyer, &c.buyer, &id, &(S7 / 4), &u(12));
    set_time(&c.env, EXPIRY);
    assert_eq!(c.mkt.try_settle(&pos.id), Err(Ok(Error::NotExpired)));
    assert_eq!(c.mkt.settle_after(&pos.id), EXPIRY + 600);
    set_expiry_prices(&c, 3_600, 3_600);
    c.mkt.settle(&pos.id);
    assert_eq!(c.mkt.try_settle(&pos.id), Err(Ok(Error::AlreadyFinal)));
    c.mkt.claim(&c.buyer);
    assert_eq!(c.mkt.try_claim(&c.buyer), Err(Ok(Error::NothingToClaim)));
    assert_conserved(&c);
}

#[test]
fn post_expiry_price_is_not_used() {
    // A favourable reading published *after* expiry must not be selected.
    let c = setup();
    let id = spec_offer(&c);
    let pos = c.mkt.fill_offer(&c.buyer, &c.buyer, &id, &(S7 / 4), &u(12));
    set_time(&c.env, EXPIRY + 900);
    c.o1.set(&gold_asset(), 4_000, EXPIRY - 300);
    c.o2.set(&gold_asset(), 4_000, EXPIRY - 300);
    c.o1.set(&gold_asset(), 3_000, EXPIRY + 300);
    c.o2.set(&gold_asset(), 3_000, EXPIRY + 300);
    let s = c.mkt.settle(&pos.id);
    assert_eq!(s.settle_price, u(4_000));
    assert_eq!(s.buyer_payout, 0);
}

#[test]
fn reading_older_than_window_not_used() {
    let c = setup();
    let id = spec_offer(&c);
    let pos = c.mkt.fill_offer(&c.buyer, &c.buyer, &id, &(S7 / 4), &u(12));
    set_time(&c.env, EXPIRY + 600);
    // only readings 2 hours before expiry (window is 1h)
    c.o1.set(&gold_asset(), 3_000, EXPIRY - 7_200);
    c.o2.set(&gold_asset(), 3_000, EXPIRY - 7_200);
    assert_eq!(c.mkt.try_settle(&pos.id), Err(Ok(Error::AwaitingPrice)));
}

#[test]
fn disagreement_awaits_then_voids_with_premium_refund() {
    let c = setup();
    let id = spec_offer(&c);
    let pos = c.mkt.fill_offer(&c.buyer, &c.buyer, &id, &(S7 / 4), &u(12));
    set_expiry_prices(&c, 3_000, 4_000);
    assert_eq!(c.mkt.try_settle(&pos.id), Err(Ok(Error::AwaitingPrice)));
    assert_eq!(c.mkt.position(&pos.id).status, PositionStatus::Open);
    set_time(&c.env, EXPIRY + VOID_AFTER);
    let s = c.mkt.settle(&pos.id);
    assert_eq!(s.status, PositionStatus::Voided);
    assert_eq!(s.buyer_payout, u(12));
    assert_eq!(s.writer_payout, u(88));
    assert_conserved(&c);
}

#[test]
fn single_feed_is_not_quorum() {
    let c = setup();
    let id = spec_offer(&c);
    let pos = c.mkt.fill_offer(&c.buyer, &c.buyer, &id, &(S7 / 4), &u(12));
    set_time(&c.env, EXPIRY + 600);
    c.o1.set(&gold_asset(), 3_000, EXPIRY);
    assert_eq!(c.mkt.try_settle(&pos.id), Err(Ok(Error::AwaitingPrice)));
}

#[test]
fn registry_change_does_not_alter_existing_offer() {
    let c = setup();
    let id = spec_offer(&c);
    let pos = c.mkt.fill_offer(&c.buyer, &c.buyer, &id, &(S7 / 4), &u(12));
    // admin swaps the instrument's feeds for two new ones quoting a crash
    let n1 = Oracle::new(&c.env);
    let n2 = Oracle::new(&c.env);
    c.reg.set_instrument(&gold_instrument(&c.env, &c.gold.id, policy(&c.env, &n1, &n2, &gold_asset())));
    set_time(&c.env, EXPIRY + 600);
    n1.set(&gold_asset(), 1_000, EXPIRY);
    n2.set(&gold_asset(), 1_000, EXPIRY);
    c.o1.set(&gold_asset(), 4_000, EXPIRY);
    c.o2.set(&gold_asset(), 4_000, EXPIRY);
    assert_eq!(c.mkt.settle(&pos.id).buyer_payout, 0);
}

#[test]
fn wrong_asset_feed_ignored_at_expiry() {
    let c = setup();
    let id = spec_offer(&c);
    let pos = c.mkt.fill_offer(&c.buyer, &c.buyer, &id, &(S7 / 4), &u(12));
    set_time(&c.env, EXPIRY + 600);
    c.o1.set(&gold_asset(), 3_000, EXPIRY);
    c.o2.set(&Sep40Asset::Other(soroban_sdk::symbol_short!("XAG")), 3_000, EXPIRY);
    assert_eq!(c.mkt.try_settle(&pos.id), Err(Ok(Error::AwaitingPrice)));
}

#[test]
fn pause_blocks_new_risk_only() {
    let c = setup();
    let id = spec_offer(&c);
    let id2 = spec_offer(&c);
    let pos = c.mkt.fill_offer(&c.buyer, &c.buyer, &id, &(S7 / 4), &u(12));
    c.mkt.set_paused(&true);
    assert_eq!(
        c.mkt.try_fill_offer(&c.buyer, &c.buyer, &id2, &(S7 / 4), &u(12)),
        Err(Ok(Error::Paused))
    );
    assert_eq!(
        c.mkt.try_create_offer(&c.writer, &sym(&c.env), &spread(), &S7, &u(48), &EXPIRY, &(EXPIRY - 600), &None),
        Err(Ok(Error::Paused))
    );
    c.mkt.cancel_offer(&c.writer, &id2);
    set_expiry_prices(&c, 3_600, 3_600);
    c.mkt.settle(&pos.id);
    c.mkt.claim(&c.buyer);
    assert_conserved(&c);
}

#[test]
fn crypto_instrument_cannot_have_options() {
    let c = setup();
    let xlm = Token::new(&c.env);
    let mut inst = gold_instrument(&c.env, &xlm.id, policy(&c.env, &c.o1, &c.o2, &gold_asset()));
    inst.id = Symbol::new(&c.env, "XLM");
    inst.class = sideriq_types::AssetClass::Crypto;
    inst.options_enabled = false;
    c.reg.set_instrument(&inst);
    assert_eq!(
        c.mkt.try_create_offer(&c.writer, &Symbol::new(&c.env, "XLM"), &spread(), &S7, &u(48), &EXPIRY, &(EXPIRY - 600), &None),
        Err(Ok(Error::NotRwa))
    );
}

#[test]
fn invalid_terms_rejected() {
    let c = setup();
    let s = sym(&c.env);
    let bad = [
        (PayoffKind::PutSpread(u(3_400), u(3_800)), S7, u(1), EXPIRY, EXPIRY - 600),
        (PayoffKind::Put(0), S7, u(1), EXPIRY, EXPIRY - 600),
        (spread(), 0, u(1), EXPIRY, EXPIRY - 600),
        (spread(), S7, 0, EXPIRY, EXPIRY - 600),
        (spread(), S7, u(1), T0 + 100, T0 + 50),
        (spread(), S7, u(1), EXPIRY, EXPIRY + 1),
    ];
    for (p, q, ppu, exp, valid) in bad {
        assert_eq!(
            c.mkt.try_create_offer(&c.writer, &s, &p, &q, &ppu, &exp, &valid, &None),
            Err(Ok(Error::InvalidTerms))
        );
    }
    assert_eq!(
        c.mkt.try_create_offer(&c.writer, &s, &spread(), &S7, &u(1), &(T0 + 91 * 86_400), &EXPIRY, &None),
        Err(Ok(Error::ExpiryTooFar))
    );
}

#[test]
fn fee_and_admin_limits() {
    let c = setup();
    assert_eq!(c.mkt.try_set_fee_bps(&501), Err(Ok(Error::FeeTooHigh)));
    assert_eq!(c.mkt.try_withdraw_fees(&c.admin), Err(Ok(Error::NothingToClaim)));
    // fee change does not alter existing offer
    let id = spec_offer(&c);
    c.mkt.set_fee_bps(&500);
    let pos = c.mkt.fill_offer(&c.buyer, &c.buyer, &id, &(S7 / 4), &u(12));
    assert_eq!(pos.fee_paid, u(12) / 100);
}

#[test]
fn claim_to_requires_account_auth_and_redirects() {
    let c = setup();
    let id = spec_offer(&c);
    let pos = c.mkt.fill_offer(&c.buyer, &c.buyer, &id, &(S7 / 4), &u(12));
    set_expiry_prices(&c, 3_000, 3_000);
    c.mkt.settle(&pos.id);
    let dest = Address::generate(&c.env);
    assert_eq!(c.mkt.claim_to(&c.buyer, &dest), u(100));
    let auths = c.env.auths();
    assert_eq!(auths[0].0, c.buyer);
    assert_eq!(c.usd.balance(&dest), u(100));
}

#[test]
fn unauthorised_fill_rejected_without_mock() {
    let c = setup();
    let id = spec_offer(&c);
    c.env.set_auths(&[]);
    assert!(c.mkt.try_fill_offer(&c.buyer, &c.buyer, &id, &(S7 / 4), &u(12)).is_err());
}

// ---------------------------------------------------------------------------
// Randomised conservation test across many writers, fills, cancels, settles.
// ---------------------------------------------------------------------------

mod prop {
    use super::*;
    use proptest::prelude::*;

    #[derive(Debug, Clone)]
    enum Op {
        Create { qty: i128, ppu: i128, spread: bool, k: i128 },
        Fill { offer: u64, qty: i128 },
        Cancel { offer: u64 },
    }

    fn op() -> impl Strategy<Value = Op> {
        prop_oneof![
            (1i128..3 * S7, 1i128..u(100), any::<bool>(), 3_000i128..5_000)
                .prop_map(|(qty, ppu, spread, k)| Op::Create { qty, ppu, spread, k }),
            (1u64..8, 1i128..2 * S7).prop_map(|(offer, qty)| Op::Fill { offer, qty }),
            (1u64..8).prop_map(|offer| Op::Cancel { offer }),
        ]
    }

    proptest! {
        #![proptest_config(ProptestConfig { cases: 24, .. ProptestConfig::default() })]
        #[test]
        fn vault_conserves(ops in proptest::collection::vec(op(), 1..14), spot in 2_500i128..5_500) {
            let c = setup();
            c.usd.mint(&c.writer, u(1_000_000));
            c.usd.mint(&c.buyer, u(1_000_000));
            let total_supply = c.usd.balance(&c.writer) + c.usd.balance(&c.buyer);
            for o in ops {
                match o {
                    Op::Create { qty, ppu, spread, k } => {
                        let p = if spread { PayoffKind::PutSpread(u(k), u(k - 400)) } else { PayoffKind::Put(u(k)) };
                        let _ = c.mkt.try_create_offer(&c.writer, &sym(&c.env), &p, &qty, &ppu, &EXPIRY, &(EXPIRY - 600), &None);
                    }
                    Op::Fill { offer, qty } => {
                        let _ = c.mkt.try_fill_offer(&c.buyer, &c.buyer, &offer, &qty, &i128::MAX);
                    }
                    Op::Cancel { offer } => {
                        let _ = c.mkt.try_cancel_offer(&c.writer, &offer);
                    }
                }
                let (bal, liab) = c.mkt.solvency();
                prop_assert_eq!(bal, liab);
            }
            set_expiry_prices(&c, spot, spot);
            let (_, npos) = c.mkt.counts();
            for pid in 1..=npos {
                let p = c.mkt.settle(&pid);
                prop_assert!(p.buyer_payout <= p.collateral);
                prop_assert_eq!(p.buyer_payout + p.writer_payout, p.collateral);
            }
            let _ = c.mkt.try_claim(&c.buyer);
            let _ = c.mkt.try_claim(&c.writer);
            let _ = c.mkt.try_withdraw_fees(&c.admin);
            let (n_off, _) = c.mkt.counts();
            for oid in 1..=n_off { let _ = c.mkt.try_cancel_offer(&c.writer, &oid); }
            let (bal, liab) = c.mkt.solvency();
            prop_assert_eq!(liab, 0);
            prop_assert_eq!(bal, 0);
            let end = c.usd.balance(&c.writer) + c.usd.balance(&c.buyer) + c.usd.balance(&c.admin);
            prop_assert_eq!(end, total_supply);
        }
    }
}
