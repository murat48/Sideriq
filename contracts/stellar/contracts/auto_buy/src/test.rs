extern crate std;

use super::*;
use sideriq_auto_switch::{AutoSwitch, AutoSwitchClient, Status as SwitchStatus};
use sideriq_options_market::{OptionsMarket, OptionsMarketClient};
use sideriq_order_engine::{OrderEngine, OrderEngineClient, OrderKind, OrderStatus};
use sideriq_registry::{Registry, RegistryClient as RegClient};
use sideriq_test_amm::{TestAmm, TestAmmClient};
use sideriq_testkit::*;
use soroban_sdk::testutils::Address as _;
use sideriq_types::{Instrument, Sep40Asset};
use soroban_sdk::{contract, contractimpl, symbol_short};

const DAY: u64 = 86_400;
const WEEK: u64 = 7 * DAY;

/// Takes the input and delivers half of what the test pool would.
#[contract]
pub struct ShortAdapter;

#[contractimpl]
impl ShortAdapter {
    pub fn swap_exact_in(env: Env, from: Address, token_in: Address, token_out: Address, amount_in: i128, _min_out: i128, to: Address) -> i128 {
        from.require_auth();
        let me = env.current_contract_address();
        token::Client::new(&env, &token_in).transfer(&from, &me, &amount_in);
        let out = amount_in / 3_900 / 2;
        token::Client::new(&env, &token_out).transfer(&me, &to, &out);
        out * 2
    }
}

struct Ctx<'a> {
    env: Env,
    auto: AutoBuyClient<'a>,
    eng: OrderEngineClient<'a>,
    mkt: OptionsMarketClient<'a>,
    sw: AutoSwitchClient<'a>,
    amm: TestAmmClient<'a>,
    bond_amm: TestAmmClient<'a>,
    reg: RegClient<'a>,
    usd: Token<'a>,
    gold: Token<'a>,
    bond: Token<'a>,
    o1: Oracle<'a>,
    o2: Oracle<'a>,
    user: Address,
    writer: Address,
    admin: Address,
}

fn sym(env: &Env) -> Symbol {
    Symbol::new(env, "TGOLD")
}

fn bond_sym(env: &Env) -> Symbol {
    Symbol::new(env, "TBOND")
}
fn bond_asset() -> Sep40Asset {
    Sep40Asset::Other(symbol_short!("USTRY"))
}

/// Registry, options market, engine, switch orders, a gold pool at 3,900 and a
/// bond pool at 1; reference prices the same.
fn setup<'a>() -> Ctx<'a> {
    let env = env();
    // The host's diagnostic ("shadow") memory budget fills up in native debug runs of this many
    // nested calls. It does not exist on the network; the metered use is asserted in the
    // take-profit test and was checked by simulation on testnet.
    env.cost_estimate().budget().reset_unlimited();
    let usd = Token::new(&env);
    let gold = Token::new(&env);
    let bond = Token::new(&env);
    let admin = Address::generate(&env);
    let reg_id = env.register(Registry, (admin.clone(), usd.id.clone()));
    let reg = RegClient::new(&env, &reg_id);
    let (o1, o2) = (Oracle::new(&env), Oracle::new(&env));
    let g = gold_instrument(&env, &gold.id, policy(&env, &o1, &o2, &gold_asset()));
    reg.set_instrument(&g);
    reg.set_instrument(&Instrument { id: bond_sym(&env), token: bond.id.clone(), oracle: policy(&env, &o1, &o2, &bond_asset()), ..g });
    let mkt_id = env.register(OptionsMarket, (admin.clone(), reg_id.clone(), 100u32, WEEK));
    let amm_id = env.register(TestAmm, (admin.clone(), usd.id.clone(), gold.id.clone(), 30u32));
    let amm = TestAmmClient::new(&env, &amm_id);
    usd.mint(&admin, u(39_000_000));
    gold.mint(&admin, u(10_000));
    amm.add_liquidity(&u(39_000_000), &u(10_000));
    let bond_amm_id = env.register(TestAmm, (admin.clone(), usd.id.clone(), bond.id.clone(), 30u32));
    let bond_amm = TestAmmClient::new(&env, &bond_amm_id);
    usd.mint(&admin, u(10_000_000));
    bond.mint(&admin, u(10_000_000));
    bond_amm.add_liquidity(&u(10_000_000), &u(10_000_000));
    let sw_id = env.register(AutoSwitch, (admin.clone(), reg_id.clone(), vec![&env, amm_id.clone(), bond_amm_id], 20u32));
    let eng_id = env.register(OrderEngine, (admin.clone(), reg_id.clone(), mkt_id.clone(), vec![&env, amm_id.clone()]));
    let auto_id = env.register(AutoBuy, (admin.clone(), reg_id, mkt_id.clone(), eng_id.clone(), sw_id.clone(), vec![&env, amm_id], 20u32));
    let (user, writer) = (Address::generate(&env), Address::generate(&env));
    usd.mint(&user, u(1_000));
    usd.mint(&writer, u(100_000));
    let c = Ctx {
        auto: AutoBuyClient::new(&env, &auto_id),
        eng: OrderEngineClient::new(&env, &eng_id),
        mkt: OptionsMarketClient::new(&env, &mkt_id),
        sw: AutoSwitchClient::new(&env, &sw_id),
        env, amm, bond_amm, reg, usd, gold, bond, o1, o2, user, writer, admin,
    };
    price(&c, 3_900);
    c
}

/// (balance, owed) without the collected fees: what belongs to plan owners.
fn books(c: &Ctx) -> (i128, i128) {
    let ((have, owed), (_, fees)) = (c.auto.solvency(), c.auto.fee_info());
    (have - fees, owed - fees)
}

fn price(c: &Ctx, whole: i128) {
    let t = c.env.ledger().timestamp() / 300 * 300;
    for o in [&c.o1, &c.o2] {
        o.set(&gold_asset(), whole, t);
        o.set(&bond_asset(), 1, t);
    }
}

/// 50 a day for 7 days, at least 95% guaranteed, premium at most 4%.
fn terms() -> Terms {
    Terms {
        daily: u(50),
        runs: 7,
        interval: DAY,
        with_put: true,
        min_strike_bps: 9_500,
        max_premium_bps: 400,
        term_min: 5 * DAY,
        term_max: 9 * DAY,
        max_dev_bps: 100,
        max_price: 0,
        take_profit_bps: 0,
        then_buy: None,
    }
}

fn put(c: &Ctx, strike: i128, premium: i128, days: u64) -> u64 {
    let now = c.env.ledger().timestamp();
    c.mkt.create_offer(
        &c.writer, &sym(&c.env), &PayoffKind::Put(strike), &S7, &premium, &(now + days * DAY), &(now + (days - 1) * DAY), &None,
    )
}

fn plan(c: &Ctx, t: &Terms) -> u64 {
    c.auto.create(&c.user, &sym(&c.env), t)
}

/// `run` with no signatures at all: anyone can call it.
fn run(c: &Ctx, id: u64, offer: u64, spot_in: i128) -> Result<Run, Error> {
    c.env.set_auths(&[]);
    let r = c.auto.try_run(&id, &c.amm.address, &offer, &spot_in);
    c.env.mock_all_auths();
    match r {
        Ok(v) => Ok(v.unwrap()),
        Err(e) => Err(e.unwrap()),
    }
}

fn fails_untouched(c: &Ctx, id: u64, offer: u64, spot_in: i128, want: Error) {
    let state = |c: &Ctx| (c.auto.plan(&id), c.auto.solvency(), c.usd.balance(&c.user), c.gold.balance(&c.user), c.amm.reserves(), c.mkt.counts());
    let before = state(c);
    assert_eq!(run(c, id, offer, spot_in), Err(want));
    assert_eq!(state(c), before);
}

#[test]
fn one_signature_then_anyone_buys_gold_with_its_guarantee() {
    let c = setup();
    let offer = put(&c, u(3_800), u(39), 7);
    let id = plan(&c, &terms());
    assert_eq!(c.usd.balance(&c.user), u(650));
    assert_eq!(books(&c), (u(350), u(350)));

    let r = run(&c, id, offer, u(49)).unwrap();
    // the asset and an equal guarantee, both the user's
    assert_eq!(c.gold.balance(&c.user), r.received);
    let pos = c.mkt.position(&r.position);
    assert_eq!((pos.owner, pos.qty, pos.payoff), (c.user.clone(), r.received, PayoffKind::Put(u(3_800))));
    assert_eq!((r.fee, r.spent), (u(49) * 20 / 10_000, u(49) + r.premium + r.fee));
    assert!(r.spent <= u(50));
    // worth at least ~47 whatever happens
    assert!(r.received * 3_800 / S7 >= 47);
    let p = c.auto.plan(&id);
    assert_eq!((p.remaining, p.runs_done, p.next_run), (u(350) - r.spent, 1, T0 + DAY));
    assert_eq!(books(&c), (p.remaining, p.remaining));
    assert_eq!(c.gold.balance(&c.auto.address), 0);
    assert_eq!(c.auto.runs(&id, &0, &10), vec![&c.env, r]);
}

#[test]
fn buys_once_per_interval_and_returns_what_is_left_at_the_end() {
    let c = setup();
    let id = plan(&c, &Terms { runs: 3, ..terms() });
    let mut spent = 0;
    for day in 0..3u64 {
        set_time(&c.env, T0 + day * DAY);
        price(&c, 3_900);
        let offer = put(&c, u(3_800), u(39), 7);
        spent += run(&c, id, offer, u(49)).unwrap().spent;
        if day < 2 {
            set_time(&c.env, T0 + (day + 1) * DAY - 1);
            fails_untouched(&c, id, offer, u(49), Error::TooEarly);
        } else {
            fails_untouched(&c, id, offer, u(49), Error::NotActive);
        }
    }
    let p = c.auto.plan(&id);
    assert_eq!((p.status, p.remaining, p.runs_done), (PlanStatus::Done, 0, 3));
    assert_eq!(c.usd.balance(&c.user), u(1_000) - spent);
    assert_eq!(books(&c), (0, 0));
    assert_eq!(c.auto.runs(&id, &1, &10).len(), 2);
    assert_eq!(c.auto.try_stop(&id), Err(Ok(Error::NotActive)));
}

#[test]
fn a_missed_day_is_not_made_up_for() {
    let c = setup();
    let id = plan(&c, &terms());
    set_time(&c.env, T0 + 3 * DAY);
    price(&c, 3_900);
    let offer = put(&c, u(3_800), u(39), 7);
    run(&c, id, offer, u(49)).unwrap();
    fails_untouched(&c, id, offer, u(49), Error::TooEarly);
    assert_eq!(c.auto.plan(&id).next_run, T0 + 4 * DAY);
}

#[test]
fn does_not_buy_when_the_price_is_wrong() {
    let c = setup();
    let id = plan(&c, &terms());
    let offer = put(&c, u(3_800), u(39), 7);
    // the pool asks 3,900 plus its fee; the market says 3,800
    price(&c, 3_800);
    fails_untouched(&c, id, offer, u(49), Error::PriceTooHigh);
    price(&c, 3_900);
    // stale reference: the registry refuses, so the whole call fails
    set_time(&c.env, T0 + 1_000);
    c.env.set_auths(&[]);
    assert!(c.auto.try_run(&id, &c.amm.address, &offer, &u(49)).is_err());
    c.env.mock_all_auths();
    assert_eq!(c.auto.plan(&id).runs_done, 0);
    price(&c, 3_900);
    run(&c, id, offer, u(49)).unwrap();
}

#[test]
fn respects_the_owners_price_limit() {
    let c = setup();
    let offer = put(&c, u(3_800), u(39), 7);
    let id = plan(&c, &Terms { max_price: u(3_900), ..terms() });
    fails_untouched(&c, id, offer, u(49), Error::PriceTooHigh); // 3,900 plus the pool fee
    let id = plan(&c, &Terms { max_price: u(3_920), ..terms() });
    run(&c, id, offer, u(49)).unwrap();
}

#[test]
fn only_a_guarantee_the_owner_signed_for() {
    let c = setup();
    let id = plan(&c, &terms());
    fails_untouched(&c, id, put(&c, u(3_704), u(10), 7), u(49), Error::OfferMismatch); // below 95%
    fails_untouched(&c, id, put(&c, u(3_800), u(10), 3), u(49), Error::OfferMismatch); // too short
    fails_untouched(&c, id, put(&c, u(3_800), u(10), 10), u(49), Error::OfferMismatch); // too long
    fails_untouched(&c, id, put(&c, u(3_800), u(170), 7), u(48), Error::PremiumTooHigh); // above 4%
    fails_untouched(&c, id, put(&c, u(3_800), u(120), 7), u(49), Error::PremiumTooHigh); // above the day's money
    let now = c.env.ledger().timestamp();
    let spread = c.mkt.create_offer(
        &c.writer, &sym(&c.env), &PayoffKind::PutSpread(u(3_800), u(3_000)), &S7, &u(10), &(now + 7 * DAY), &(now + 6 * DAY), &None,
    );
    fails_untouched(&c, id, spread, u(49), Error::OfferMismatch); // a limited guarantee
    run(&c, id, put(&c, u(3_705), u(10), 7), u(49)).unwrap();
}

#[test]
fn the_caller_cannot_shift_money_away_from_the_asset() {
    let c = setup();
    let id = plan(&c, &terms());
    let offer = put(&c, u(3_800), u(39), 7);
    fails_untouched(&c, id, offer, u(48) - u(1) / 10 - 1, Error::BadSplit); // 50 less 4% and 0.2%
    fails_untouched(&c, id, offer, u(50), Error::BadSplit);
    fails_untouched(&c, id, offer, -1, Error::BadSplit);
    run(&c, id, offer, u(48)).unwrap();
}

#[test]
fn unlisted_and_dishonest_venues_are_refused() {
    let c = setup();
    let id = plan(&c, &terms());
    let offer = put(&c, u(3_800), u(39), 7);
    let bad = c.env.register(ShortAdapter, ());
    c.gold.mint(&bad, u(1));
    assert_eq!(c.auto.try_run(&id, &bad, &offer, &u(49)), Err(Ok(Error::AdapterNotAllowed)));
    // even allowlisted, a venue that delivers half cannot be used
    c.auto.set_adapter(&bad, &true);
    assert_eq!(c.auto.try_run(&id, &bad, &offer, &u(49)), Err(Ok(Error::PriceTooHigh)));
    assert_eq!(books(&c), (u(350), u(350)));
}

#[test]
fn take_profit_order_belongs_to_the_owner_and_sells_at_the_target() {
    let c = setup();
    let id = plan(&c, &Terms { take_profit_bps: 500, ..terms() });
    let offer = put(&c, u(3_800), u(39), 7);
    c.env.set_auths(&[]);
    let r = c.auto.run(&id, &c.amm.address, &offer, &u(49));
    let used = c.env.cost_estimate().resources();
    assert!(used.instructions < 10_000_000 && used.mem_bytes < 5_000_000 && used.write_entries < 30);
    c.env.mock_all_auths();
    let o = c.eng.order(&r.order);
    assert_eq!((o.owner.clone(), o.escrow_amount, o.deadline, o.status), (c.user.clone(), r.received, r.expiry, OrderStatus::Open));
    let OrderKind::Sell(qty, limit, _) = o.kind else { panic!("not a sell order") };
    assert_eq!(qty, r.received);
    assert!(limit > u(4_100) && limit < u(4_120)); // 3,911.7 plus 5%
    assert_eq!((c.gold.balance(&c.user), c.gold.balance(&c.auto.address)), (0, 0));
    assert!(c.eng.try_execute(&r.order, &c.amm.address, &None).is_err());

    // gold rises about 6%: the sale pays the user, the guarantee stays
    c.usd.mint(&c.admin, u(2_500_000));
    c.amm.swap_exact_in(&c.admin, &c.usd.id, &c.gold.id, &u(1_200_000), &1, &c.admin);
    let before = c.usd.balance(&c.user);
    c.eng.execute(&r.order, &c.amm.address, &None);
    let got = c.usd.balance(&c.user) - before;
    assert!(got > u(51), "{got}");
    assert_eq!(c.mkt.position(&r.position).owner, c.user);
}

#[test]
fn the_owner_can_take_the_asset_out_of_the_sell_order() {
    let c = setup();
    let id = plan(&c, &Terms { take_profit_bps: 1_000, ..terms() });
    let r = run(&c, id, put(&c, u(3_800), u(39), 7), u(49)).unwrap();
    c.eng.cancel(&c.user, &r.order);
    assert_eq!(c.gold.balance(&c.user), r.received);
}

#[test]
fn stop_returns_the_rest_even_while_paused_and_only_to_the_owner() {
    let c = setup();
    let id = plan(&c, &terms());
    let offer = put(&c, u(3_800), u(39), 7);
    let r = run(&c, id, offer, u(49)).unwrap();
    c.auto.set_paused(&true);
    set_time(&c.env, T0 + DAY);
    price(&c, 3_900);
    fails_untouched(&c, id, offer, u(49), Error::Paused);
    assert_eq!(c.auto.try_create(&c.user, &sym(&c.env), &terms()), Err(Ok(Error::Paused)));
    c.env.set_auths(&[]);
    assert!(c.auto.try_stop(&id).is_err()); // nobody but the owner
    c.env.mock_all_auths();
    assert_eq!(c.auto.stop(&id), u(350) - r.spent);
    assert_eq!(c.env.auths()[0].0, c.user);
    assert_eq!(c.usd.balance(&c.user), u(1_000) - r.spent);
    assert_eq!(books(&c), (0, 0));
    c.auto.set_paused(&false);
    fails_untouched(&c, id, offer, u(49), Error::NotActive);
}

#[test]
fn plans_do_not_share_money() {
    let c = setup();
    let other = Address::generate(&c.env);
    c.usd.mint(&other, u(100));
    let a = plan(&c, &terms());
    let b = c.auto.create(&other, &sym(&c.env), &Terms { runs: 1, ..terms() });
    let offer = put(&c, u(3_800), u(39), 7);
    run(&c, b, offer, u(49)).unwrap();
    fails_untouched(&c, b, offer, u(49), Error::NotActive);
    assert_eq!(c.auto.plan(&a).remaining, u(350));
    assert_eq!(c.auto.stop(&a), u(350));
    assert_eq!(c.usd.balance(&c.user), u(1_000));
}

#[test]
fn bad_terms_and_other_asset_classes_are_refused() {
    let c = setup();
    let t = terms();
    for bad in [
        Terms { daily: 0, ..t.clone() },
        Terms { runs: 0, ..t.clone() },
        Terms { runs: MAX_RUNS + 1, ..t.clone() },
        Terms { interval: MIN_INTERVAL - 1, ..t.clone() },
        Terms { min_strike_bps: 4_999, ..t.clone() },
        Terms { min_strike_bps: 10_001, ..t.clone() },
        Terms { max_premium_bps: 0, ..t.clone() },
        Terms { max_premium_bps: 1_001, ..t.clone() },
        Terms { term_min: 0, ..t.clone() },
        Terms { term_min: 10 * DAY, ..t.clone() },
        Terms { term_max: MAX_TERM + 1, ..t.clone() },
        Terms { with_put: false, ..t.clone() }, // limits of a put that is never bought
        Terms { term_max: 0, ..no_put() },
        Terms { max_premium_bps: 100, ..no_put() },
        Terms { max_dev_bps: 301, ..t.clone() },
        Terms { max_price: -1, ..t.clone() },
        Terms { take_profit_bps: 10_001, ..t.clone() },
        Terms { then_buy: Some(bond_sym(&c.env)), ..t.clone() }, // no target to sell at
        Terms { take_profit_bps: 500, then_buy: Some(sym(&c.env)), ..t.clone() },
    ] {
        assert_eq!(c.auto.try_create(&c.user, &sym(&c.env), &bad), Err(Ok(Error::InvalidTerms)));
    }
    let mut inst = c.reg.instrument(&sym(&c.env));
    inst.id = Symbol::new(&c.env, "XLM");
    inst.token = Token::new(&c.env).id;
    inst.class = AssetClass::Crypto;
    inst.options_enabled = false;
    c.reg.set_instrument(&inst);
    assert_eq!(c.auto.try_create(&c.user, &inst.id, &t), Err(Ok(Error::NotRwa)));
    let into_crypto = Terms { take_profit_bps: 500, then_buy: Some(inst.id.clone()), ..t.clone() };
    assert_eq!(c.auto.try_create(&c.user, &sym(&c.env), &into_crypto), Err(Ok(Error::NotRwa)));
    let mut bond = c.reg.instrument(&bond_sym(&c.env));
    bond.spot_enabled = false;
    c.reg.set_instrument(&bond);
    let into_bond = Terms { then_buy: Some(bond.id), ..into_crypto };
    assert_eq!(c.auto.try_create(&c.user, &sym(&c.env), &into_bond), Err(Ok(Error::Disabled)));
    assert_eq!(c.usd.balance(&c.user), u(1_000));
}

/// Pseudo-random plans, splits and premiums: nothing is lost, nothing is
/// overspent, and the contract always holds exactly what it owes.
#[test]
fn money_is_conserved_over_many_random_plans() {
    let c = setup();
    let mut x: u64 = 0x9E37_79B9_7F4A_7C15;
    let mut rnd = |n: u64| {
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        x % n
    };
    c.usd.mint(&c.user, u(100_000));
    let (mut bought, mut plain, mut now) = (0, 0, T0);
    for _ in 0..60 {
        let t = Terms {
            daily: 1 + rnd(150 * S7 as u64) as i128,
            runs: 1 + rnd(3) as u32,
            take_profit_bps: 500,
            then_buy: if rnd(2) == 0 { Some(bond_sym(&c.env)) } else { None },
            ..if rnd(3) == 0 { no_put() } else { terms() }
        };
        let start = c.usd.balance(&c.user);
        let id = plan(&c, &t);
        let mut spent = 0;
        for _ in 0..t.runs {
            let offer = put(&c, u(3_720), 1 + rnd(150 * S7 as u64) as i128, 7);
            let spot_in = if t.with_put { t.daily - rnd((t.daily / 25 + 2) as u64) as i128 } else { t.daily * 10_000 / 10_020 };
            if let Ok(r) = run(&c, id, if t.with_put { offer } else { 0 }, spot_in) {
                assert!(r.spent <= t.daily && r.premium <= t.daily / 25);
                if t.with_put {
                    assert_eq!(c.mkt.position(&r.position).qty, r.received);
                } else {
                    plain += 1;
                }
                spent += r.spent;
                bought += 1;
            }
            let (have, owed) = books(&c);
            assert_eq!(have, owed);
            c.mkt.cancel_offer(&c.writer, &offer);
            now += DAY;
            set_time(&c.env, now);
            price(&c, 3_900);
        }
        if c.auto.plan(&id).status == PlanStatus::Active {
            c.auto.stop(&id);
        }
        assert_eq!(c.usd.balance(&c.user), start - spent);
        assert_eq!(books(&c), (0, 0));
        assert_eq!(c.gold.balance(&c.auto.address), 0);
        let (have, owed) = c.sw.solvency(&c.gold.id);
        assert_eq!(have, owed);
    }
    assert!(bought > 20 && plain > 5, "only {bought} buys, {plain} without a put");
}

#[test]
fn the_fee_is_fixed_small_and_all_the_admin_can_take() {
    let c = setup();
    let id = plan(&c, &terms());
    assert_eq!(c.auto.try_withdraw_fees(&c.admin), Err(Ok(Error::NoFees)));
    let r = run(&c, id, put(&c, u(3_800), u(39), 7), u(49)).unwrap();
    assert_eq!(c.auto.fee_info(), (20, r.fee));
    let left = c.auto.plan(&id).remaining;
    assert_eq!(c.auto.solvency(), (left + r.fee, left + r.fee));
    c.env.set_auths(&[]);
    assert!(c.auto.try_withdraw_fees(&c.user).is_err());
    c.env.mock_all_auths();
    let to = Address::generate(&c.env);
    assert_eq!(c.auto.withdraw_fees(&to), r.fee);
    assert_eq!(c.env.auths()[0].0, c.admin);
    assert_eq!((c.usd.balance(&to), c.auto.solvency()), (r.fee, (left, left)));
    assert_eq!(c.auto.try_withdraw_fees(&to), Err(Ok(Error::NoFees)));
    assert_eq!(c.auto.stop(&id), left);
}

#[test]
fn the_day_covers_the_fee_or_nothing_happens() {
    let c = setup();
    let id = plan(&c, &terms());
    // swap and premium fit into 50, but not together with the fee
    let spot = u(4_950) / 100;
    let offer = put(&c, u(3_800), u(37), 7);
    fails_untouched(&c, id, offer, spot, Error::PremiumTooHigh);
    run(&c, id, offer, spot - u(1) / 10).unwrap();
}

#[test]
#[should_panic(expected = "Error(Contract, #16)")]
fn cannot_be_deployed_with_a_high_fee() {
    let c = setup();
    let (admin, reg, opt, eng, _, _) = c.auto.config();
    let sw = c.auto.switch_contract();
    c.env.register(AutoBuy, (admin, reg, opt, eng, sw, Vec::<Address>::new(&c.env), 51u32));
}

fn into_bonds(c: &Ctx) -> Terms {
    Terms { take_profit_bps: 500, then_buy: Some(bond_sym(&c.env)), ..terms() }
}

#[test]
fn one_signature_buys_gold_then_sells_it_at_the_target_and_buys_bonds() {
    let c = setup();
    let id = plan(&c, &into_bonds(&c));
    let offer = put(&c, u(3_800), u(39), 7);
    // from here on nobody signs anything
    c.env.set_auths(&[]);
    let r = c.auto.run(&id, &c.amm.address, &offer, &u(49));
    let used = c.env.cost_estimate().resources();
    assert!(used.instructions < 12_000_000 && used.mem_bytes < 6_000_000 && used.write_entries < 30, "{used:?}");
    let o = c.sw.order(&r.order);
    assert_eq!((o.owner.clone(), o.terms.amount, o.terms.deadline, o.status), (c.user.clone(), r.received, r.expiry, SwitchStatus::Open));
    assert_eq!((o.terms.from, o.terms.to, o.terms.above, o.terms.max_slip_bps), (sym(&c.env), bond_sym(&c.env), true, SWITCH_SLIP_BPS));
    assert!(o.terms.trigger > u(4_100) && o.terms.trigger < u(4_120)); // 3,911.7 plus 5%
    assert_eq!((c.gold.balance(&c.user), c.gold.balance(&c.auto.address)), (0, 0));
    assert_eq!(c.sw.solvency(&c.gold.id), (r.received, r.received));
    assert!(c.sw.try_execute(&r.order, &c.amm.address, &c.bond_amm.address).is_err()); // not up yet

    // gold rises about 6%
    c.env.mock_all_auths();
    c.usd.mint(&c.admin, u(2_500_000));
    c.amm.swap_exact_in(&c.admin, &c.usd.id, &c.gold.id, &u(1_200_000), &1, &c.admin);
    price(&c, 4_140);
    let usd = c.usd.balance(&c.user);
    c.env.set_auths(&[]);
    let done = c.sw.execute(&r.order, &c.amm.address, &c.bond_amm.address);
    assert_eq!((c.bond.balance(&c.user), c.usd.balance(&c.user)), (done.received, usd));
    assert!(done.received > u(51), "{}", done.received); // a bond costs 1
    assert_eq!(c.mkt.position(&r.position).owner, c.user); // the guarantee stays
}

#[test]
fn only_the_owner_can_cancel_a_plans_switch_and_the_gold_returns_after_the_deadline() {
    let c = setup();
    let id = plan(&c, &into_bonds(&c));
    let a = run(&c, id, put(&c, u(3_800), u(39), 7), u(49)).unwrap();
    c.env.set_auths(&[]);
    assert!(c.sw.try_cancel(&a.order).is_err());
    c.env.mock_all_auths();
    c.sw.cancel(&a.order);
    assert_eq!(c.env.auths()[0].0, c.user);
    assert_eq!(c.gold.balance(&c.user), a.received);

    set_time(&c.env, T0 + DAY);
    price(&c, 3_900);
    let b = run(&c, id, put(&c, u(3_800), u(39), 7), u(49)).unwrap();
    set_time(&c.env, b.expiry);
    c.env.set_auths(&[]);
    c.sw.expire(&b.order);
    assert_eq!(c.gold.balance(&c.user), a.received + b.received);
    assert_eq!(c.sw.solvency(&c.gold.id), (0, 0));
}

#[test]
fn when_the_switch_contract_refuses_nothing_is_bought() {
    let c = setup();
    let id = plan(&c, &into_bonds(&c));
    let offer = put(&c, u(3_800), u(39), 7);
    c.sw.set_paused(&true);
    c.env.set_auths(&[]);
    assert!(c.auto.try_run(&id, &c.amm.address, &offer, &u(49)).is_err());
    assert_eq!((c.auto.plan(&id).runs_done, books(&c)), (0, (u(350), u(350))));
    c.env.mock_all_auths();
    assert_eq!(c.auto.stop(&id), u(350));
}

/// 50 a day for 7 days, only the asset; an order waits up to 30 days.
fn no_put() -> Terms {
    Terms { with_put: false, min_strike_bps: 0, max_premium_bps: 0, term_min: 0, term_max: 30 * DAY, ..terms() }
}
/// All of the day's money but the 0.2% fee.
const ALL: i128 = 50 * S7 * 10_000 / 10_020;

#[test]
fn a_plan_without_a_put_buys_when_nobody_sells_one() {
    let c = setup();
    let id = plan(&c, &no_put());
    let r = run(&c, id, 0, ALL).unwrap();
    assert_eq!((r.premium, r.position, r.strike, r.expiry, r.order), (0, 0, 0, 0, 0));
    assert_eq!(r.spent, ALL + r.fee);
    assert!(u(50) - r.spent <= 2); // nothing is left over but rounding
    assert_eq!(c.gold.balance(&c.user), r.received);
    assert_eq!(c.mkt.counts(), (0, 0));
    let left = c.auto.plan(&id).remaining;
    assert_eq!((left, books(&c)), (u(350) - r.spent, (left, left)));
    fails_untouched(&c, id, 0, ALL, Error::TooEarly);
}

#[test]
fn without_a_put_every_other_limit_still_holds() {
    let c = setup();
    let id = plan(&c, &no_put());
    let offer = put(&c, u(3_800), u(39), 7);
    fails_untouched(&c, id, offer, ALL, Error::OfferMismatch); // nobody can add a put the owner did not ask for
    fails_untouched(&c, id, 0, u(49), Error::BadSplit); // nor leave money unused
    fails_untouched(&c, id, 0, u(50) - 1, Error::BadSplit); // nor skip the fee
    price(&c, 3_800);
    fails_untouched(&c, id, 0, ALL, Error::PriceTooHigh);
    price(&c, 3_900);
    // and a plan with a put never buys without one
    let with = plan(&c, &terms());
    c.env.set_auths(&[]);
    assert!(c.auto.try_run(&with, &c.amm.address, &0, &u(49)).is_err());
    c.env.mock_all_auths();
    run(&c, id, 0, ALL).unwrap();
}

#[test]
fn without_a_put_the_orders_wait_as_long_as_the_owner_signed() {
    let c = setup();
    let now = c.env.ledger().timestamp();
    let id = plan(&c, &Terms { take_profit_bps: 500, ..no_put() });
    let r = run(&c, id, 0, ALL).unwrap();
    let o = c.eng.order(&r.order);
    assert_eq!((o.owner, o.escrow_amount, o.deadline), (c.user.clone(), r.received, now + 30 * DAY));
    let id = plan(&c, &Terms { take_profit_bps: 500, then_buy: Some(bond_sym(&c.env)), ..no_put() });
    let r = run(&c, id, 0, ALL).unwrap();
    let o = c.sw.order(&r.order);
    assert_eq!((o.owner, o.terms.amount, o.terms.deadline), (c.user.clone(), r.received, now + 30 * DAY));
}

#[test]
fn without_a_put_options_may_be_disabled() {
    let c = setup();
    let mut inst = c.reg.instrument(&sym(&c.env));
    inst.options_enabled = false;
    c.reg.set_instrument(&inst);
    assert_eq!(c.auto.try_create(&c.user, &sym(&c.env), &terms()), Err(Ok(Error::Disabled)));
    let id = plan(&c, &no_put());
    run(&c, id, 0, ALL).unwrap();
}
