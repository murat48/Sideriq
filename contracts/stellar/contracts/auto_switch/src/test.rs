extern crate std;

use super::*;
use sideriq_registry::{Registry, RegistryClient as RegClient};
use sideriq_test_amm::{TestAmm, TestAmmClient};
use sideriq_testkit::*;
use sideriq_types::Sep40Asset;
use soroban_sdk::testutils::Address as _;
use soroban_sdk::{contract, contractimpl, symbol_short};

const DAY: u64 = 86_400;

/// Takes the input and delivers half of what the reference price says.
#[contract]
pub struct ShortAdapter;

#[contractimpl]
impl ShortAdapter {
    pub fn swap_exact_in(env: Env, from: Address, token_in: Address, token_out: Address, amount_in: i128, _min_out: i128, to: Address) -> i128 {
        from.require_auth();
        let me = env.current_contract_address();
        token::Client::new(&env, &token_in).transfer(&from, &me, &amount_in);
        token::Client::new(&env, &token_out).transfer(&me, &to, &(amount_in / 2));
        amount_in
    }
}

struct Ctx<'a> {
    env: Env,
    sw: AutoSwitchClient<'a>,
    reg: RegClient<'a>,
    gold_amm: TestAmmClient<'a>,
    bond_amm: TestAmmClient<'a>,
    usd: Token<'a>,
    gold: Token<'a>,
    bond: Token<'a>,
    o1: Oracle<'a>,
    o2: Oracle<'a>,
    user: Address,
}

fn bond_asset() -> Sep40Asset {
    Sep40Asset::Other(symbol_short!("USTRY"))
}

fn prices(c: &Ctx, gold: i128, bond: i128) {
    let t = c.env.ledger().timestamp() / 300 * 300;
    for o in [&c.o1, &c.o2] {
        o.set(&gold_asset(), gold, t);
        o.set(&bond_asset(), bond, t);
    }
}

/// Gold at 4,000 and a bond at 1; one pool each at those prices, 0.3% fee.
fn setup<'a>() -> Ctx<'a> {
    let env = env();
    env.cost_estimate().budget().reset_unlimited();
    let (usd, gold, bond) = (Token::new(&env), Token::new(&env), Token::new(&env));
    let (admin, user) = (Address::generate(&env), Address::generate(&env));
    let reg_id = env.register(Registry, (admin.clone(), usd.id.clone()));
    let reg = RegClient::new(&env, &reg_id);
    let (o1, o2) = (Oracle::new(&env), Oracle::new(&env));
    let g = gold_instrument(&env, &gold.id, policy(&env, &o1, &o2, &gold_asset()));
    reg.set_instrument(&g);
    reg.set_instrument(&Instrument { id: Symbol::new(&env, "TBOND"), token: bond.id.clone(), oracle: policy(&env, &o1, &o2, &bond_asset()), ..g });
    let pool = |t: &Token, usd_in: i128, t_in: i128| {
        let id = env.register(TestAmm, (admin.clone(), usd.id.clone(), t.id.clone(), 30u32));
        usd.mint(&admin, usd_in);
        t.mint(&admin, t_in);
        TestAmmClient::new(&env, &id).add_liquidity(&usd_in, &t_in);
        id
    };
    let (a, b) = (pool(&gold, u(40_000_000), u(10_000)), pool(&bond, u(40_000_000), u(40_000_000)));
    let id = env.register(AutoSwitch, (admin, reg_id, vec![&env, a.clone(), b.clone()], 20u32));
    gold.mint(&user, u(2));
    let c = Ctx {
        sw: AutoSwitchClient::new(&env, &id),
        gold_amm: TestAmmClient::new(&env, &a),
        bond_amm: TestAmmClient::new(&env, &b),
        env, reg, usd, gold, bond, o1, o2, user,
    };
    prices(&c, 4_000, 1);
    c
}

/// One ounce of gold into bonds when gold is at 4,000 or more.
fn terms(c: &Ctx) -> Terms {
    Terms {
        from: Symbol::new(&c.env, "TGOLD"),
        to: Symbol::new(&c.env, "TBOND"),
        amount: u(1),
        trigger: u(4_000),
        above: true,
        max_slip_bps: 100,
        deadline: T0 + 30 * DAY,
    }
}

/// `execute` with no signatures at all: anyone can call it.
fn execute_on(c: &Ctx, id: u64, sell: &Address, buy: &Address) -> Result<Order, Error> {
    c.env.set_auths(&[]);
    let r = c.sw.try_execute(&id, sell, buy);
    c.env.mock_all_auths();
    match r {
        Ok(v) => Ok(v.unwrap()),
        Err(e) => Err(e.unwrap()),
    }
}
fn execute(c: &Ctx, id: u64) -> Result<Order, Error> {
    execute_on(c, id, &c.gold_amm.address, &c.bond_amm.address)
}

type State = (Order, (i128, i128), i128, i128, i128, (i128, i128), (i128, i128));
fn state(c: &Ctx, id: u64) -> State {
    (
        c.sw.order(&id), c.sw.solvency(&c.gold.id), c.usd.balance(&c.user), c.gold.balance(&c.user), c.bond.balance(&c.user),
        c.gold_amm.reserves(), c.bond_amm.reserves(),
    )
}

#[test]
fn one_signature_then_anyone_switches_gold_into_bonds() {
    let c = setup();
    let id = c.sw.create(&c.user, &terms(&c));
    assert_eq!((c.gold.balance(&c.user), c.sw.solvency(&c.gold.id)), (u(1), (u(1), u(1))));
    let o = execute(&c, id).unwrap();
    // two pool fees of 0.3% and a little price impact
    assert!(o.usd > u(3_985) && o.usd < u(3_989), "{}", o.usd);
    assert_eq!(o.fee, o.usd * 20 / 10_000); // 0.2% of what the sale brought
    assert!(o.received > u(3_964) && o.received < u(3_970), "{}", o.received);
    assert_eq!((c.bond.balance(&c.user), o.status, o.executed_at), (o.received, Status::Done, T0));
    for t in [&c.gold, &c.bond] {
        assert_eq!(c.sw.solvency(&t.id), (0, 0));
    }
    assert_eq!(c.sw.solvency(&c.usd.id), (o.fee, o.fee));
    assert_eq!(execute(&c, id), Err(Error::NotOpen));
    assert_eq!(c.sw.try_cancel(&id), Err(Ok(Error::NotOpen)));
}

#[test]
fn waits_for_its_price_in_both_directions() {
    let c = setup();
    let up = c.sw.create(&c.user, &Terms { trigger: u(4_000) + 1, ..terms(&c) });
    let before = state(&c, up);
    assert_eq!(execute(&c, up), Err(Error::TriggerNotMet));
    assert_eq!(state(&c, up), before);
    let down = c.sw.create(&c.user, &Terms { trigger: u(3_999), above: false, ..terms(&c) });
    assert_eq!(execute(&c, down), Err(Error::TriggerNotMet));
    c.sw.cancel(&down);
    let down = c.sw.create(&c.user, &Terms { above: false, ..terms(&c) });
    execute(&c, down).unwrap();
}

#[test]
fn a_bad_price_on_either_trade_undoes_both() {
    let c = setup();
    let id = c.sw.create(&c.user, &terms(&c));
    // the gold pool pays 4,000 while gold is worth 4,100
    prices(&c, 4_100, 1);
    let before = state(&c, id);
    assert_eq!(execute(&c, id), Err(Error::PriceTooFar));
    assert_eq!(state(&c, id), before);
    // gold is fine, but the second trade would buy too few bonds
    prices(&c, 4_000, 1);
    let short = c.env.register(ShortAdapter, ());
    c.bond.mint(&short, u(100_000));
    assert_eq!(execute_on(&c, id, &c.gold_amm.address, &short), Err(Error::AdapterNotAllowed));
    c.sw.set_adapter(&short, &true);
    assert_eq!(execute_on(&c, id, &c.gold_amm.address, &short), Err(Error::PriceTooFar));
    assert_eq!(state(&c, id), before);
    execute(&c, id).unwrap();
}

#[test]
fn stale_prices_mean_no_trade() {
    let c = setup();
    let id = c.sw.create(&c.user, &terms(&c));
    set_time(&c.env, T0 + 1_200);
    let t = T0 + 1_200;
    for o in [&c.o1, &c.o2] {
        o.set(&gold_asset(), 4_000, t); // the bond's price stays old
    }
    c.env.set_auths(&[]);
    assert!(c.sw.try_execute(&id, &c.gold_amm.address, &c.bond_amm.address).is_err());
    c.env.mock_all_auths();
    assert_eq!(c.sw.order(&id).status, Status::Open);
    prices(&c, 4_000, 1);
    execute(&c, id).unwrap();
}

#[test]
fn only_the_owner_cancels_and_gets_everything_back() {
    let c = setup();
    let id = c.sw.create(&c.user, &terms(&c));
    c.env.set_auths(&[]);
    assert!(c.sw.try_cancel(&id).is_err());
    c.env.mock_all_auths();
    assert_eq!(c.sw.cancel(&id), u(1));
    assert_eq!((c.gold.balance(&c.user), c.sw.solvency(&c.gold.id)), (u(2), (0, 0)));
    assert_eq!(execute(&c, id), Err(Error::NotOpen));
}

#[test]
fn after_the_deadline_anyone_returns_it_and_nobody_trades_it() {
    let c = setup();
    let id = c.sw.create(&c.user, &terms(&c));
    assert_eq!(c.sw.try_expire(&id), Err(Ok(Error::DeadlineNotPassed)));
    set_time(&c.env, T0 + 30 * DAY);
    prices(&c, 4_000, 1);
    assert_eq!(execute(&c, id), Err(Error::DeadlinePassed));
    c.env.set_auths(&[]);
    assert_eq!(c.sw.expire(&id), u(1));
    assert_eq!((c.gold.balance(&c.user), c.sw.order(&id).status), (u(2), Status::Expired));
}

#[test]
fn a_pause_never_locks_a_deposit() {
    let c = setup();
    let (a, b) = (c.sw.create(&c.user, &terms(&c)), c.sw.create(&c.user, &Terms { deadline: T0 + DAY, ..terms(&c) }));
    c.sw.set_paused(&true);
    assert_eq!(execute(&c, a), Err(Error::Paused));
    assert_eq!(c.sw.try_create(&c.user, &terms(&c)), Err(Ok(Error::Paused)));
    c.sw.cancel(&a);
    set_time(&c.env, T0 + DAY);
    c.sw.expire(&b);
    assert_eq!(c.gold.balance(&c.user), u(2));
}

#[test]
fn a_registry_change_cannot_redirect_a_deposit() {
    let c = setup();
    let id = c.sw.create(&c.user, &terms(&c));
    let other = Token::new(&c.env);
    other.mint(&c.sw.address, u(5));
    c.reg.set_instrument(&gold_instrument(&c.env, &other.id, policy(&c.env, &c.o1, &c.o2, &gold_asset())));
    assert_eq!(execute(&c, id), Err(Error::Disabled));
    c.sw.cancel(&id);
    assert_eq!((c.gold.balance(&c.user), other.balance(&c.user)), (u(2), 0));
}

#[test]
fn one_owner_cannot_touch_anothers_deposit() {
    let c = setup();
    let other = Address::generate(&c.env);
    c.gold.mint(&other, u(1));
    let (a, b) = (c.sw.create(&c.user, &terms(&c)), c.sw.create(&other, &terms(&c)));
    c.sw.cancel(&a);
    assert_eq!(c.sw.solvency(&c.gold.id), (u(1), u(1)));
    let o = execute(&c, b).unwrap();
    assert_eq!((c.bond.balance(&other), c.bond.balance(&c.user)), (o.received, 0));
}

#[test]
fn rejects_terms_nobody_should_sign() {
    let c = setup();
    let t = terms(&c);
    for bad in [
        Terms { to: t.from.clone(), ..t.clone() },
        Terms { amount: 0, ..t.clone() },
        Terms { trigger: 0, ..t.clone() },
        Terms { max_slip_bps: 0, ..t.clone() },
        Terms { max_slip_bps: 501, ..t.clone() },
        Terms { deadline: T0, ..t.clone() },
        Terms { deadline: T0 + MAX_SECS + 1, ..t.clone() },
    ] {
        assert_eq!(c.sw.try_create(&c.user, &bad), Err(Ok(Error::InvalidTerms)));
    }
    let mut g = c.reg.instrument(&Symbol::new(&c.env, "TBOND"));
    g.class = AssetClass::Crypto;
    g.options_enabled = false;
    c.reg.set_instrument(&g);
    assert_eq!(c.sw.try_create(&c.user, &t), Err(Ok(Error::NotRwa)));
    assert_eq!(c.gold.balance(&c.user), u(2));
}

#[test]
fn the_admin_can_take_fees_and_nothing_else() {
    let c = setup();
    let (a, b) = (c.sw.create(&c.user, &terms(&c)), c.sw.create(&c.user, &terms(&c)));
    let to = Address::generate(&c.env);
    assert_eq!(c.sw.try_withdraw_fees(&to), Err(Ok(Error::NoFees)));
    let o = execute(&c, a).unwrap();
    assert_eq!(c.sw.fee_info(), (20, o.fee));
    c.env.set_auths(&[]);
    assert!(c.sw.try_withdraw_fees(&to).is_err());
    c.env.mock_all_auths();
    assert_eq!(c.sw.withdraw_fees(&to), o.fee);
    assert_eq!((c.usd.balance(&to), c.sw.solvency(&c.usd.id)), (o.fee, (0, 0)));
    // the waiting deposit is untouched, and cancelling costs nothing
    assert_eq!(c.sw.solvency(&c.gold.id), (u(1), u(1)));
    assert_eq!(c.sw.cancel(&b), u(1));
    assert_eq!(c.sw.try_withdraw_fees(&to), Err(Ok(Error::NoFees)));
}

#[test]
#[should_panic(expected = "Error(Contract, #15)")]
fn cannot_be_deployed_with_a_high_fee() {
    let c = setup();
    c.env.register(AutoSwitch, (c.user.clone(), c.reg.address.clone(), Vec::<Address>::new(&c.env), 51u32));
}

#[test]
fn a_payer_can_fund_an_order_but_it_belongs_to_the_owner() {
    let c = setup();
    let payer = Address::generate(&c.env);
    c.gold.mint(&payer, u(1));
    c.env.set_auths(&[]);
    assert!(c.sw.try_create_for(&payer, &c.user, &terms(&c)).is_err()); // not without the payer
    c.env.mock_all_auths();
    let id = c.sw.create_for(&payer, &c.user, &terms(&c));
    assert_eq!(c.env.auths().len(), 1);
    assert_eq!(c.env.auths()[0].0, payer);
    assert_eq!((c.gold.balance(&payer), c.gold.balance(&c.user), c.sw.order(&id).owner), (0, u(2), c.user.clone()));
    c.sw.cancel(&id);
    assert_eq!(c.env.auths()[0].0, c.user);
    assert_eq!((c.gold.balance(&payer), c.gold.balance(&c.user)), (0, u(3)));
}
