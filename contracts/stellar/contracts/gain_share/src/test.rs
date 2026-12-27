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

/// What the seller is ready to lock; the unused part comes back.
const ALL: i128 = 5_000 * S7;

/// 1 oz: the owner carries the first 10% of a fall, keeps the first 10% of a rise and halves the rest.
fn terms(c: &Ctx) -> Terms {
    Terms {
        instrument: Symbol::new(&c.env, "TGOLD"),
        qty: S7,
        loss_bps: 1_000,
        cover_bps: 10_000,
        keep_bps: 1_000,
        share_bps: 5_000,
        expiry: EXPIRY,
        valid_until: EXPIRY - 60,
    }
}

fn price_at(c: &Ctx, price: i128, t: u64) {
    c.o1.set(&gold_asset(), price, t);
    c.o2.set(&gold_asset(), price, t);
}

/// Listed, and accepted while the price is `start`.
fn active(c: &Ctx, t: &Terms, start: i128) -> u64 {
    let id = c.c.create(&c.owner, t);
    price_at(c, start, T0);
    c.c.accept(&c.seller, &id, &c.usd.balance(&c.seller)); // everything they have; the unused part comes back
    id
}

fn end_at(c: &Ctx, price: i128) {
    set_time(&c.env, EXPIRY + 600);
    price_at(c, price, EXPIRY);
}

fn conserved(c: &Ctx) {
    for t in [&c.usd.id, &c.gold.id] {
        let (bal, owed) = c.c.solvency(t);
        assert_eq!(bal, owed);
    }
}

#[test]
fn every_outcome() {
    // from 3600: floor 3240, sharing above 3960. (price, dollars to the owner, dollar value of the seller's half)
    for (price, fall, gain) in [
        (1, 3_239, 0), // almost all of what the seller locked
        (2_000, 1_240, 0),
        (3_240, 0, 0),
        (3_400, 0, 0),
        (3_600, 0, 0),
        (3_960, 0, 0),
        (4_360, 0, 200),
        (12_000, 0, 4_020),
    ] {
        let c = setup();
        let id = c.c.create(&c.owner, &terms(&c));
        assert_eq!(c.gold.balance(&c.owner), 9 * S7);
        assert_eq!(c.usd.balance(&c.seller), u(10_000));
        price_at(&c, 3_600, T0);
        let d = c.c.accept(&c.seller, &id, &u(3_240));
        assert_eq!((d.start_price, d.floor, d.gain_from, d.locked), (u(3_600), u(3_240), u(3_960), u(3_240)));
        assert_eq!(c.usd.balance(&c.seller), u(10_000 - 3_240));
        conserved(&c);
        end_at(&c, price);
        let d = c.c.settle(&id);
        assert_eq!((d.status, d.settle_price, d.to_owner), (Status::Settled, u(price), u(fall)));
        assert_eq!(d.to_seller, u(gain) * S7 / u(price), "paid in gold at the settlement price, rounded down");
        conserved(&c);
        // the owner never ends more than 10% below the start, counted at the settlement price
        assert!((S7 - d.to_seller) * u(price) / S7 + d.to_owner >= u(3_240));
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

/// "Half and half, always": every gain and every loss is shared equally, whatever its size.
#[test]
fn half_and_half_always() {
    // (price, dollars to the owner, dollar value of the seller's half), from 3600
    for (price, fall, gain) in [(1_000, 1_300, 0), (3_400, 100, 0), (3_600, 0, 0), (3_800, 0, 100), (7_200, 0, 1_800)] {
        let c = setup();
        let mut t = terms(&c);
        (t.loss_bps, t.cover_bps, t.keep_bps) = (0, 5_000, 0);
        let id = active(&c, &t, 3_600);
        let d = c.c.deal(&id);
        assert_eq!((d.floor, d.gain_from, d.locked), (u(3_600), u(3_600), u(1_800)), "half of the value covers half of any fall");
        end_at(&c, price);
        let d = c.c.settle(&id);
        assert_eq!((d.to_owner, d.to_seller), (u(fall), u(gain) * S7 / u(price)));
        // the owner ends with the start value plus half of the change
        let value = (S7 - d.to_seller) * u(price) / S7 + d.to_owner;
        assert!((value - (u(3_600) + u(price)) / 2).abs() <= price + 2, "but for one unit of gold");
        conserved(&c);
    }
}

#[test]
fn the_deal_starts_at_the_price_of_the_moment() {
    let c = setup();
    let id = c.c.create(&c.owner, &terms(&c));
    price_at(&c, 3_600, T0);
    set_time(&c.env, T0 + 900);
    price_at(&c, 4_000, T0 + 900); // moved while the listing was waiting
    assert_eq!(c.c.try_accept(&c.seller, &id, &u(3_240)), Err(Ok(Error::LockAboveMax)));
    let d = c.c.accept(&c.seller, &id, &u(3_700)); // 100 too many: they come straight back
    assert_eq!(c.usd.balance(&c.seller), u(10_000 - 3_600));
    conserved(&c);
    assert_eq!((d.start_price, d.floor, d.gain_from, d.locked), (u(4_000), u(3_600), u(4_400), u(3_600)));
}

#[test]
fn no_deal_without_a_valid_price_now() {
    let c = setup();
    let id = c.c.create(&c.owner, &terms(&c));
    assert_eq!(c.c.try_accept(&c.seller, &id, &ALL), Err(Ok(Error::NoPrice)));
    c.o1.set(&gold_asset(), 3_000, T0);
    c.o2.set(&gold_asset(), 4_000, T0); // the sources disagree
    assert_eq!(c.c.try_accept(&c.seller, &id, &ALL), Err(Ok(Error::NoPrice)));
    price_at(&c, 3_600, T0);
    set_time(&c.env, T0 + 3_000); // the records are too old
    assert_eq!(c.c.try_accept(&c.seller, &id, &ALL), Err(Ok(Error::NoPrice)));
    assert_eq!(c.usd.balance(&c.seller), u(10_000));
    c.c.cancel(&c.owner, &id);
}

#[test]
fn the_part_kept_alone_can_differ_from_the_part_carried_alone() {
    let c = setup();
    let mut t = terms(&c);
    t.keep_bps = 0;
    t.share_bps = 2_000;
    let id = active(&c, &t, 3_600);
    end_at(&c, 4_000);
    assert_eq!(c.c.settle(&id).to_seller, u(80) * S7 / u(4_000));
}

#[test]
fn no_valid_price_at_the_end_returns_what_each_side_locked() {
    let c = setup();
    let id = active(&c, &terms(&c), 3_600);
    set_time(&c.env, EXPIRY + 600);
    c.o1.set(&gold_asset(), 3_000, EXPIRY);
    c.o2.set(&gold_asset(), 4_000, EXPIRY);
    assert_eq!(c.c.try_settle(&id), Err(Ok(Error::AwaitingPrice)));
    set_time(&c.env, EXPIRY + VOID_AFTER);
    assert_eq!(c.c.settle(&id).status, Status::Voided);
    c.c.claim(&c.seller, &c.usd.id);
    c.c.claim(&c.owner, &c.gold.id);
    assert_eq!((c.usd.balance(&c.seller), c.gold.balance(&c.owner)), (u(10_000), 10 * S7));
    conserved(&c);
}

#[test]
fn cancel_only_by_the_owner_and_only_before_acceptance() {
    let c = setup();
    let id = c.c.create(&c.owner, &terms(&c));
    assert_eq!(c.c.try_cancel(&c.seller, &id), Err(Ok(Error::NotOwner)));
    assert_eq!(c.c.cancel(&c.owner, &id), S7);
    assert_eq!(c.gold.balance(&c.owner), 10 * S7);
    assert_eq!(c.c.try_cancel(&c.owner, &id), Err(Ok(Error::NotOpen)));
    price_at(&c, 3_600, T0);
    assert_eq!(c.c.try_accept(&c.seller, &id, &ALL), Err(Ok(Error::NotOpen)));
    let id = active(&c, &terms(&c), 3_600);
    assert_eq!(c.c.try_cancel(&c.owner, &id), Err(Ok(Error::NotOpen)));
    conserved(&c);
}

#[test]
fn accept_rules() {
    let c = setup();
    let id = c.c.create(&c.owner, &terms(&c));
    price_at(&c, 3_600, T0);
    c.usd.mint(&c.owner, u(5_000));
    assert_eq!(c.c.try_accept(&c.owner, &id, &ALL), Err(Ok(Error::SelfDeal)));
    assert!(c.c.try_accept(&Address::generate(&c.env), &id, &ALL).is_err(), "without the dollars");
    assert_eq!(c.c.deal(&id).status, Status::Open);
    c.c.accept(&c.seller, &id, &ALL);
    assert_eq!(c.c.try_accept(&c.seller, &id, &ALL), Err(Ok(Error::NotOpen)));
    let id = c.c.create(&c.owner, &terms(&c));
    set_time(&c.env, EXPIRY - 60);
    assert_eq!(c.c.try_accept(&c.seller, &id, &ALL), Err(Ok(Error::OfferExpired)));
}

#[test]
fn settle_and_claim_happen_once() {
    let c = setup();
    let id = c.c.create(&c.owner, &terms(&c));
    assert_eq!(c.c.try_settle(&id), Err(Ok(Error::NotOpen)));
    price_at(&c, 3_600, T0);
    c.c.accept(&c.seller, &id, &ALL);
    set_time(&c.env, EXPIRY + 599);
    assert_eq!(c.c.try_settle(&id), Err(Ok(Error::NotExpired)));
    end_at(&c, 3_040);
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
    let id = active(&c, &terms(&c), 3_600);
    end_at(&c, 3_600);
    set_time(&c.env, EXPIRY + 900);
    price_at(&c, 1_000, EXPIRY + 300);
    assert_eq!(c.c.settle(&id).to_owner, 0);
}

#[test]
fn a_registry_change_does_not_alter_a_listing_or_a_deal() {
    let c = setup();
    let (waiting, running) = (c.c.create(&c.owner, &terms(&c)), active(&c, &terms(&c), 3_600));
    let (n1, n2) = (Oracle::new(&c.env), Oracle::new(&c.env));
    let other = Token::new(&c.env);
    let mut inst = gold_instrument(&c.env, &other.id, policy(&c.env, &n1, &n2, &gold_asset()));
    c.reg.set_instrument(&inst);
    for o in [&n1, &n2] {
        o.set(&gold_asset(), 1_000, T0);
    }
    assert_eq!(c.c.accept(&c.seller, &waiting, &ALL).start_price, u(3_600), "priced by its own oracle rules");
    inst.options_enabled = false;
    c.reg.set_instrument(&inst);
    end_at(&c, 3_600);
    for o in [&n1, &n2] {
        o.set(&gold_asset(), 1_000, EXPIRY);
    }
    let d = c.c.settle(&running);
    assert_eq!((d.to_owner, d.settle_price, d.token), (0, u(3_600), c.gold.id.clone()));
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
    assert_eq!(c.c.try_create(&c.owner, &t), Err(Ok(Error::NotRwa)));

    let id = c.c.create(&c.owner, &terms(&c));
    price_at(&c, 3_600, T0);
    let mut gold = gold_instrument(&c.env, &c.gold.id, policy(&c.env, &c.o1, &c.o2, &gold_asset()));
    gold.options_enabled = false;
    c.reg.set_instrument(&gold);
    assert_eq!(c.c.try_create(&c.owner, &terms(&c)), Err(Ok(Error::OptionsDisabled)));
    assert_eq!(c.c.try_accept(&c.seller, &id, &ALL), Err(Ok(Error::OptionsDisabled)));
    c.c.cancel(&c.owner, &id);
}

#[test]
fn bad_terms() {
    let c = setup();
    let edits: [fn(&mut Terms); 11] = [
        |t| t.qty = 0,
        |t| t.qty = -S7,
        |t| t.cover_bps = 0,
        |t| t.cover_bps = 10_001,
        |t| t.loss_bps = MAX_LOSS_BPS + 1,
        |t| t.keep_bps = MAX_KEEP_BPS + 1,
        |t| t.share_bps = 0,
        |t| t.share_bps = MAX_SHARE_BPS + 1,
        |t| t.valid_until = T0,
        |t| t.valid_until = t.expiry + 1,
        |t| t.expiry = T0 + 299,
    ];
    for f in edits {
        let mut t = terms(&c);
        f(&mut t);
        assert_eq!(c.c.try_create(&c.owner, &t), Err(Ok(Error::InvalidTerms)));
    }
    let mut t = terms(&c);
    t.expiry = T0 + 400 * 86_400;
    assert_eq!(c.c.try_create(&c.owner, &t), Err(Ok(Error::ExpiryTooFar)));
    assert_eq!(c.gold.balance(&c.owner), 10 * S7);
    // too large for one deal: the registry's cap on locked dollars
    c.gold.mint(&c.owner, 1_000_000 * S7);
    let mut t = terms(&c);
    t.qty = 1_000_000 * S7;
    let id = c.c.create(&c.owner, &t);
    price_at(&c, 3_600, T0);
    assert_eq!(c.c.try_accept(&c.seller, &id, &ALL), Err(Ok(Error::CollateralCap)));
}

#[test]
fn both_sides_must_sign() {
    let c = setup();
    let id = c.c.create(&c.owner, &terms(&c));
    price_at(&c, 3_600, T0);
    c.env.set_auths(&[]);
    assert!(c.c.try_create(&c.owner, &terms(&c)).is_err());
    assert!(c.c.try_accept(&c.seller, &id, &ALL).is_err());
    assert!(c.c.try_cancel(&c.owner, &id).is_err());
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
            qty in 1i128..2 * S7, start in 1i128..5_000, loss in 0u32..=MAX_LOSS_BPS, cover in 1u32..=10_000, keep in 0u32..=MAX_KEEP_BPS,
            share in 1u32..=MAX_SHARE_BPS, price in 1i128..20_000,
        ) {
            let c = setup();
            let mut t = terms(&c);
            t.qty = qty; t.loss_bps = loss; t.cover_bps = cover; t.keep_bps = keep; t.share_bps = share;
            let id = active(&c, &t, start);
            let locked = c.c.deal(&id).locked;
            end_at(&c, price);
            let d = c.c.settle(&id);
            prop_assert!(d.to_owner <= locked && d.to_seller <= qty / 2);
            prop_assert!(d.to_owner == 0 || d.to_seller == 0);
            // "at most": what the owner has at the end is worth the floor or more, but for one rounding step per division
            if cover == 10_000 {
                prop_assert!((qty - d.to_seller) * u(price) / S7 + d.to_owner + 2 >= qty * d.floor / S7);
            }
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
