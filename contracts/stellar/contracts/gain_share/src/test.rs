extern crate std;

use super::*;
use sideriq_registry::{Registry, RegistryClient as RegClient};
use sideriq_testkit::*;
use soroban_sdk::testutils::Address as _;

struct Ctx<'a> {
    env: Env,
    c: GainShareClient<'a>,
    reg: RegClient<'a>,
    usd: Token<'a>,
    gold: Token<'a>,
    o1: Oracle<'a>,
    o2: Oracle<'a>,
    seller: Address,
    owner: Address,
}

const EXPIRY: u64 = T0 + 3_600;
const VOID_AFTER: u64 = 86_400;

fn setup<'a>() -> Ctx<'a> {
    let env = env();
    let (usd, gold) = (Token::new(&env), Token::new(&env));
    let reg_id = env.register(Registry, (Address::generate(&env), usd.id.clone()));
    let reg = RegClient::new(&env, &reg_id);
    let (o1, o2) = (Oracle::new(&env), Oracle::new(&env));
    reg.set_instrument(&gold_instrument(&env, &gold.id, policy(&env, &o1, &o2, &gold_asset())));
    let id = env.register(GainShare, (reg_id, VOID_AFTER));
    let c = GainShareClient::new(&env, &id);
    let (seller, owner) = (Address::generate(&env), Address::generate(&env));
    usd.mint(&seller, u(10_000));
    gold.mint(&owner, 10 * S7);
    Ctx { env, c, reg, usd, gold, o1, o2, seller, owner }
}

/// 1 oz, floor 3600 down to 3240 (360 locked), 20% of a rise above 3600, at most 720.
fn terms(c: &Ctx) -> Terms {
    Terms {
        instrument: Symbol::new(&c.env, "TGOLD"),
        qty: S7,
        floor: u(3_600),
        low: u(3_240),
        gain_from: u(3_600),
        share_bps: 2_000,
        max_gain: u(720),
        expiry: EXPIRY,
        valid_until: EXPIRY - 60,
    }
}

fn end_at(c: &Ctx, price: i128) {
    set_time(&c.env, EXPIRY + 600);
    c.o1.set(&gold_asset(), price, EXPIRY);
    c.o2.set(&gold_asset(), price, EXPIRY);
}

fn conserved(c: &Ctx) {
    for t in [&c.usd.id, &c.gold.id] {
        let (bal, owed) = c.c.solvency(t);
        assert_eq!(bal, owed);
    }
}

#[test]
fn every_outcome() {
    // (price, dollars to the owner, dollar value of the seller's share)
    for (price, fall, gain) in [
        (3_000, 360, 0),   // below the covered part: the seller loses all they locked, no more
        (3_240, 360, 0),
        (3_400, 200, 0),
        (3_600, 0, 0),
        (4_000, 0, 80),    // 20% of 400
        (7_200, 0, 720),   // 20% of 3600 is exactly the limit
        (12_000, 0, 720),  // the limit the seller chose; the rest of the rise is the owner's
    ] {
        let c = setup();
        let id = c.c.create(&c.seller, &terms(&c));
        assert_eq!(c.usd.balance(&c.seller), u(10_000 - 360));
        c.c.accept(&c.owner, &id);
        assert_eq!(c.gold.balance(&c.owner), 9 * S7);
        conserved(&c);
        end_at(&c, price);
        let d = c.c.settle(&id);
        assert_eq!((d.status, d.settle_price, d.to_owner), (Status::Settled, u(price), u(fall)));
        assert_eq!(d.to_seller, u(gain) * S7 / u(price), "paid in gold at the settlement price, rounded down");
        conserved(&c);
        for (who, t) in [(&c.seller, &c.usd), (&c.owner, &c.usd), (&c.seller, &c.gold), (&c.owner, &c.gold)] {
            if c.c.credit(who, &t.id) > 0 {
                c.c.claim(who, &t.id);
            }
        }
        assert_eq!(c.usd.balance(&c.seller), u(10_000 - fall));
        assert_eq!(c.usd.balance(&c.owner), u(fall));
        assert_eq!(c.gold.balance(&c.seller), d.to_seller);
        assert_eq!(c.gold.balance(&c.owner), 10 * S7 - d.to_seller);
        assert_eq!(c.c.solvency(&c.usd.id), (0, 0));
        assert_eq!(c.c.solvency(&c.gold.id), (0, 0));
    }
}

#[test]
fn the_seller_chooses_the_limit() {
    for (max, paid) in [(1, 1), (100, 100), (50_000, 1_800)] {
        let c = setup();
        let mut t = terms(&c);
        t.max_gain = u(max);
        t.share_bps = MAX_SHARE_BPS;
        let id = c.c.create(&c.seller, &t);
        c.c.accept(&c.owner, &id);
        end_at(&c, 7_200);
        assert_eq!(c.c.settle(&id).to_seller, u(paid) * S7 / u(7_200));
    }
}

#[test]
fn covering_the_whole_fall_locks_the_floor() {
    let c = setup();
    let mut t = terms(&c);
    t.low = 0;
    let id = c.c.create(&c.seller, &t);
    assert_eq!(c.c.deal(&id).locked, u(3_600));
    c.c.accept(&c.owner, &id);
    end_at(&c, 1_000);
    assert_eq!(c.c.settle(&id).to_owner, u(2_600));
}

#[test]
fn no_valid_price_returns_what_each_side_locked() {
    let c = setup();
    let id = c.c.create(&c.seller, &terms(&c));
    c.c.accept(&c.owner, &id);
    set_time(&c.env, EXPIRY + 600);
    c.o1.set(&gold_asset(), 3_000, EXPIRY);
    c.o2.set(&gold_asset(), 4_000, EXPIRY); // the sources disagree
    assert_eq!(c.c.try_settle(&id), Err(Ok(Error::AwaitingPrice)));
    set_time(&c.env, EXPIRY + VOID_AFTER);
    assert_eq!(c.c.settle(&id).status, Status::Voided);
    c.c.claim(&c.seller, &c.usd.id);
    c.c.claim(&c.owner, &c.gold.id);
    assert_eq!((c.usd.balance(&c.seller), c.gold.balance(&c.owner)), (u(10_000), 10 * S7));
    conserved(&c);
}

#[test]
fn cancel_only_by_the_seller_and_only_before_acceptance() {
    let c = setup();
    let id = c.c.create(&c.seller, &terms(&c));
    assert_eq!(c.c.try_cancel(&c.owner, &id), Err(Ok(Error::NotSeller)));
    assert_eq!(c.c.cancel(&c.seller, &id), u(360));
    assert_eq!(c.usd.balance(&c.seller), u(10_000));
    assert_eq!(c.c.try_cancel(&c.seller, &id), Err(Ok(Error::NotOpen)));
    assert_eq!(c.c.try_accept(&c.owner, &id), Err(Ok(Error::NotOpen)));
    let id = c.c.create(&c.seller, &terms(&c));
    c.c.accept(&c.owner, &id);
    assert_eq!(c.c.try_cancel(&c.seller, &id), Err(Ok(Error::NotOpen)));
    conserved(&c);
}

#[test]
fn accept_rules() {
    let c = setup();
    let id = c.c.create(&c.seller, &terms(&c));
    c.gold.mint(&c.seller, S7);
    assert_eq!(c.c.try_accept(&c.seller, &id), Err(Ok(Error::SelfDeal)));
    assert!(c.c.try_accept(&Address::generate(&c.env), &id).is_err(), "without the gold");
    assert_eq!(c.c.deal(&id).status, Status::Open);
    c.c.accept(&c.owner, &id);
    assert_eq!(c.c.try_accept(&c.owner, &id), Err(Ok(Error::NotOpen)));
    let id = c.c.create(&c.seller, &terms(&c));
    set_time(&c.env, EXPIRY - 60);
    assert_eq!(c.c.try_accept(&c.owner, &id), Err(Ok(Error::OfferExpired)));
}

#[test]
fn settle_and_claim_happen_once() {
    let c = setup();
    let id = c.c.create(&c.seller, &terms(&c));
    assert_eq!(c.c.try_settle(&id), Err(Ok(Error::NotOpen)));
    c.c.accept(&c.owner, &id);
    set_time(&c.env, EXPIRY + 599);
    assert_eq!(c.c.try_settle(&id), Err(Ok(Error::NotExpired)));
    end_at(&c, 3_400);
    c.c.settle(&id);
    assert_eq!(c.c.try_settle(&id), Err(Ok(Error::AlreadyFinal)));
    assert_eq!(c.c.claim(&c.owner, &c.usd.id), u(200));
    assert_eq!(c.c.try_claim(&c.owner, &c.usd.id), Err(Ok(Error::NothingToClaim)));
    let to = Address::generate(&c.env);
    assert_eq!(c.c.claim_to(&c.owner, &c.gold.id, &to), S7);
    assert_eq!(c.gold.balance(&to), S7);
}

#[test]
fn a_price_after_the_date_is_not_used() {
    let c = setup();
    let id = c.c.create(&c.seller, &terms(&c));
    c.c.accept(&c.owner, &id);
    end_at(&c, 3_600);
    set_time(&c.env, EXPIRY + 900);
    c.o1.set(&gold_asset(), 1_000, EXPIRY + 300);
    c.o2.set(&gold_asset(), 1_000, EXPIRY + 300);
    assert_eq!(c.c.settle(&id).to_owner, 0);
}

#[test]
fn a_registry_change_does_not_alter_a_deal() {
    let c = setup();
    let id = c.c.create(&c.seller, &terms(&c));
    c.c.accept(&c.owner, &id);
    let (n1, n2) = (Oracle::new(&c.env), Oracle::new(&c.env));
    let other = Token::new(&c.env);
    let mut inst = gold_instrument(&c.env, &other.id, policy(&c.env, &n1, &n2, &gold_asset()));
    inst.options_enabled = false;
    c.reg.set_instrument(&inst);
    end_at(&c, 4_000);
    n1.set(&gold_asset(), 1_000, EXPIRY);
    n2.set(&gold_asset(), 1_000, EXPIRY);
    let d = c.c.settle(&id);
    assert_eq!((d.to_owner, d.settle_price, d.token), (0, u(4_000), c.gold.id.clone()));
}

#[test]
fn only_real_world_assets_with_options_on() {
    let c = setup();
    let mut inst = gold_instrument(&c.env, &c.gold.id, policy(&c.env, &c.o1, &c.o2, &gold_asset()));
    inst.id = Symbol::new(&c.env, "XLM");
    inst.class = AssetClass::Crypto;
    inst.options_enabled = false;
    c.reg.set_instrument(&inst);
    let mut t = terms(&c);
    t.instrument = inst.id.clone();
    assert_eq!(c.c.try_create(&c.seller, &t), Err(Ok(Error::NotRwa)));

    let id = c.c.create(&c.seller, &terms(&c));
    let mut gold = gold_instrument(&c.env, &c.gold.id, policy(&c.env, &c.o1, &c.o2, &gold_asset()));
    gold.options_enabled = false;
    c.reg.set_instrument(&gold);
    assert_eq!(c.c.try_create(&c.seller, &terms(&c)), Err(Ok(Error::OptionsDisabled)));
    assert_eq!(c.c.try_accept(&c.owner, &id), Err(Ok(Error::OptionsDisabled)));
    c.c.cancel(&c.seller, &id);
}

#[test]
fn bad_terms() {
    let c = setup();
    let edits: [fn(&mut Terms); 12] = [
        |t| t.qty = 0,
        |t| t.floor = 0,
        |t| t.low = -1,
        |t| t.low = t.floor,
        |t| t.gain_from = t.floor - 1,
        |t| t.share_bps = 0,
        |t| t.share_bps = MAX_SHARE_BPS + 1,
        |t| t.max_gain = 0,
        |t| t.valid_until = T0,
        |t| t.valid_until = t.expiry + 1,
        |t| t.expiry = T0 + 299,
        |t| t.qty = -S7,
    ];
    for f in edits {
        let mut t = terms(&c);
        f(&mut t);
        assert_eq!(c.c.try_create(&c.seller, &t), Err(Ok(Error::InvalidTerms)));
    }
    let mut t = terms(&c);
    t.expiry = T0 + 400 * 86_400;
    assert_eq!(c.c.try_create(&c.seller, &t), Err(Ok(Error::ExpiryTooFar)));
    let mut t = terms(&c);
    t.qty = 1_000_000 * S7;
    assert_eq!(c.c.try_create(&c.seller, &t), Err(Ok(Error::CollateralCap)));
    assert_eq!(c.usd.balance(&c.seller), u(10_000));
}

#[test]
fn both_sides_must_sign() {
    let c = setup();
    let id = c.c.create(&c.seller, &terms(&c));
    c.env.set_auths(&[]);
    assert!(c.c.try_create(&c.seller, &terms(&c)).is_err());
    assert!(c.c.try_accept(&c.owner, &id).is_err());
    assert!(c.c.try_cancel(&c.seller, &id).is_err());
    assert!(c.c.try_claim_to(&c.owner, &c.usd.id, &c.seller).is_err());
}

mod prop {
    use super::*;
    use proptest::prelude::*;

    proptest! {
        #![proptest_config(ProptestConfig { cases: 64, .. ProptestConfig::default() })]
        /// Any valid deal at any price can be settled, stays within what each side locked, and leaves nothing behind.
        #[test]
        fn always_solvent(
            qty in 1i128..2 * S7, floor in 1i128..u(5_000), low_pct in 0i128..100, above in 0i128..u(1_000),
            share in 1u32..=MAX_SHARE_BPS, max_gain in 1i128..u(100_000), price in 1i128..20_000,
        ) {
            let c = setup();
            let mut t = terms(&c);
            t.qty = qty; t.floor = floor; t.low = floor * low_pct / 100; t.gain_from = floor + above;
            t.share_bps = share; t.max_gain = max_gain;
            let id = c.c.create(&c.seller, &t);
            let locked = c.c.deal(&id).locked;
            c.c.accept(&c.owner, &id);
            end_at(&c, price);
            let d = c.c.settle(&id);
            prop_assert!(d.to_owner <= locked && d.to_seller <= qty / 2);
            prop_assert!(d.to_owner == 0 || d.to_seller == 0);
            prop_assert!(d.to_seller * u(price) / S7 <= max_gain);
            conserved(&c);
            for (who, tk) in [(&c.seller, &c.usd), (&c.owner, &c.usd), (&c.seller, &c.gold), (&c.owner, &c.gold)] {
                let _ = c.c.try_claim(who, &tk.id);
            }
            prop_assert_eq!(c.c.solvency(&c.usd.id), (0, 0));
            prop_assert_eq!(c.c.solvency(&c.gold.id), (0, 0));
            prop_assert_eq!(c.usd.balance(&c.seller) + c.usd.balance(&c.owner), u(10_000));
            prop_assert_eq!(c.gold.balance(&c.seller) + c.gold.balance(&c.owner), 10 * S7);
        }
    }
}
