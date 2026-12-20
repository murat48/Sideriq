extern crate std;

use super::*;
use sideriq_options_market::{OptionsMarket, OptionsMarketClient};
use sideriq_registry::{Registry, RegistryClient as RegClient};
use sideriq_test_amm::{TestAmm, TestAmmClient};
use sideriq_testkit::*;
use soroban_sdk::testutils::Address as _;
use soroban_sdk::{contract, contractimpl, Address, Env, Symbol};

// A malicious adapter: takes the input but delivers less than it reports.
#[contract]
pub struct LyingAdapter;

#[contractimpl]
impl LyingAdapter {
    pub fn swap_exact_in(
        env: Env,
        from: Address,
        token_in: Address,
        token_out: Address,
        amount_in: i128,
        min_out: i128,
        to: Address,
    ) -> i128 {
        from.require_auth();
        let me = env.current_contract_address();
        token::Client::new(&env, &token_in).transfer(&from, &me, &amount_in);
        token::Client::new(&env, &token_out).transfer(&me, &to, &(min_out - 1));
        min_out
    }
    pub fn quote_exact_in(_env: Env, _a: Address, _b: Address, amount_in: i128) -> i128 {
        amount_in
    }
}

struct Ctx<'a> {
    env: Env,
    eng: OrderEngineClient<'a>,
    mkt: OptionsMarketClient<'a>,
    amm: TestAmmClient<'a>,
    reg: RegClient<'a>,
    usd: Token<'a>,
    gold: Token<'a>,
    o1: Oracle<'a>,
    o2: Oracle<'a>,
    user: Address,
    writer: Address,
    admin: Address,
}

const EXPIRY: u64 = T0 + 30 * 86_400;

fn gold_sym(env: &Env) -> Symbol {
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
    let mkt_id = env.register(OptionsMarket, (admin.clone(), reg_id.clone(), 100u32, 7 * 86_400u64));
    let mkt = OptionsMarketClient::new(&env, &mkt_id);
    // pool at ~3,900 USD/oz with deep test liquidity
    let amm_id = env.register(TestAmm, (admin.clone(), usd.id.clone(), gold.id.clone(), 30u32));
    let amm = TestAmmClient::new(&env, &amm_id);
    usd.mint(&admin, u(39_000_000));
    gold.mint(&admin, u(10_000));
    amm.add_liquidity(&u(39_000_000), &u(10_000));
    let eng_id = env.register(
        OrderEngine,
        (admin.clone(), reg_id.clone(), mkt_id.clone(), soroban_sdk::vec![&env, amm_id.clone()]),
    );
    let eng = OrderEngineClient::new(&env, &eng_id);
    let user = Address::generate(&env);
    let writer = Address::generate(&env);
    usd.mint(&user, u(5_000));
    usd.mint(&writer, u(10_000));
    Ctx { env, eng, mkt, amm, reg, usd, gold, o1, o2, user, writer, admin }
}

fn spread() -> PayoffKind {
    PayoffKind::PutSpread(u(3_800), u(3_400))
}

fn offer(c: &Ctx, qty: i128) -> u64 {
    c.mkt.create_offer(
        &c.writer, &gold_sym(&c.env), &spread(), &qty, &u(48), &EXPIRY, &(EXPIRY - 86_400), &None,
    )
}

/// docs/SPEC.md Journey D example: buy 0.25 at <= 4,000, 3,800/3,400 spread,
/// max premium 12 (we allow 15 to show the refund), 30 days.
fn terms() -> ProtectedTerms {
    ProtectedTerms {
        spot_amount_in: u(1_000),
        min_qty_out: S7 / 4,
        limit_price: u(4_000),
        payoff: spread(),
        protect_qty: S7 / 4,
        max_premium: u(15),
        expiry_min: EXPIRY - 86_400,
        expiry_max: EXPIRY + 86_400,
    }
}

#[test]
fn protected_order_atomic_happy_path() {
    let c = setup();
    let oid = offer(&c, S7);
    let res = c.eng.protected_buy(&c.user, &gold_sym(&c.env), &terms(), &c.amm.address, &oid, &(T0 + 600));
    assert!(res.received >= S7 / 4);
    assert_eq!(res.spent, u(1_000));
    assert_eq!(res.premium, u(12));
    assert_eq!(res.refunded, u(3));
    assert_eq!(c.gold.balance(&c.user), res.received);
    assert_eq!(c.usd.balance(&c.user), u(5_000) - u(1_000) - u(12));
    let pos = c.mkt.position(&res.option_position);
    assert_eq!(pos.owner, c.user);
    assert_eq!(pos.qty, S7 / 4);
    assert_eq!(pos.collateral, u(100));
    // engine holds nothing afterwards
    assert_eq!(c.eng.solvency(&c.usd.id), (0, 0));
    assert_eq!(c.gold.balance(&c.eng.address), 0);
    let o = c.eng.order(&1);
    assert_eq!(o.status, OrderStatus::Executed);
}

fn snapshot(c: &Ctx) -> (i128, i128, (i128, i128), (u64, u64)) {
    (c.usd.balance(&c.user), c.gold.balance(&c.user), c.amm.reserves(), c.mkt.counts())
}

#[test]
fn option_leg_failure_reverts_spot_leg() {
    let c = setup();
    let oid = offer(&c, S7 / 10); // too small to protect 0.25
    let before = snapshot(&c);
    let r = c.eng.try_protected_buy(&c.user, &gold_sym(&c.env), &terms(), &c.amm.address, &oid, &(T0 + 600));
    assert!(r.is_err());
    assert_eq!(snapshot(&c), before, "no partial buy, no orphaned premium");
    assert_eq!(c.eng.order_count(), 0);
}

#[test]
fn premium_above_user_max_reverts_everything() {
    let c = setup();
    let oid = offer(&c, S7);
    let mut t = terms();
    t.max_premium = u(12) - 1;
    let before = snapshot(&c);
    let r = c.eng.try_protected_buy(&c.user, &gold_sym(&c.env), &t, &c.amm.address, &oid, &(T0 + 600));
    assert_eq!(r, Err(Ok(Error::PremiumAboveMax)));
    assert_eq!(snapshot(&c), before);
}

#[test]
fn spot_limit_failure_reverts_option_leg() {
    let c = setup();
    let oid = offer(&c, S7);
    let mut t = terms();
    t.limit_price = u(3_800); // market ~3,900
    t.min_qty_out = S7 / 5;
    t.protect_qty = S7 / 5;
    let before = snapshot(&c);
    let r = c.eng.try_protected_buy(&c.user, &gold_sym(&c.env), &t, &c.amm.address, &oid, &(T0 + 600));
    assert_eq!(r, Err(Ok(Error::LimitNotMet)));
    assert_eq!(snapshot(&c), before);
    assert_eq!(c.mkt.offer(&oid).qty_filled, 0);
}

#[test]
fn keeper_cannot_substitute_offer_terms() {
    let c = setup();
    // wrong payoff
    let other = c.mkt.create_offer(
        &c.writer, &gold_sym(&c.env), &PayoffKind::PutSpread(u(3_800), u(3_000)), &S7, &u(40),
        &EXPIRY, &(EXPIRY - 86_400), &None,
    );
    // expiry outside the user's window
    let late = c.mkt.create_offer(
        &c.writer, &gold_sym(&c.env), &spread(), &S7, &u(48), &(EXPIRY + 10 * 86_400), &EXPIRY, &None,
    );
    let id = c.eng.create_order(&c.user, &c.user, &gold_sym(&c.env), &OrderKind::Protected(terms()), &(T0 + 600));
    assert_eq!(c.eng.try_execute(&id, &c.amm.address, &Some(other)), Err(Ok(Error::OfferMismatch)));
    assert_eq!(c.eng.try_execute(&id, &c.amm.address, &Some(late)), Err(Ok(Error::OfferMismatch)));
    assert_eq!(c.eng.try_execute(&id, &c.amm.address, &None), Err(Ok(Error::OfferMismatch)));
    // pending, then the right offer appears and a keeper executes
    let good = offer(&c, S7);
    let res = c.eng.execute(&id, &c.amm.address, &Some(good));
    assert_eq!(res.premium, u(12));
}

#[test]
fn unlisted_and_lying_adapters_rejected() {
    let c = setup();
    let oid = offer(&c, S7);
    let rogue = Address::generate(&c.env);
    assert_eq!(
        c.eng.try_protected_buy(&c.user, &gold_sym(&c.env), &terms(), &rogue, &oid, &(T0 + 600)),
        Err(Ok(Error::AdapterNotAllowed))
    );
    let liar = c.env.register(LyingAdapter, ());
    c.gold.mint(&liar, u(1));
    c.eng.set_adapter(&liar, &true);
    let id = c.eng.create_order(&c.user, &c.user, &gold_sym(&c.env), &OrderKind::Buy(u(100), u(4_000), S7 / 100), &(T0 + 600));
    assert_eq!(c.eng.try_execute(&id, &liar, &None), Err(Ok(Error::MinOutNotMet)));
    assert_eq!(c.eng.order(&id).status, OrderStatus::Open);
}

#[test]
fn limit_buy_waits_then_cancel_refunds() {
    let c = setup();
    let id = c.eng.create_order(
        &c.user, &c.user, &gold_sym(&c.env), &OrderKind::Buy(u(1_000), u(3_500), 1), &(T0 + 3_600),
    );
    assert_eq!(c.usd.balance(&c.user), u(4_000));
    assert_eq!(c.eng.try_execute(&id, &c.amm.address, &None), Err(Ok(Error::LimitNotMet)));
    let other = Address::generate(&c.env);
    assert_eq!(c.eng.try_cancel(&other, &id), Err(Ok(Error::NotOwner)));
    assert_eq!(c.eng.cancel(&c.user, &id), u(1_000));
    assert_eq!(c.usd.balance(&c.user), u(5_000));
    assert_eq!(c.eng.try_cancel(&c.user, &id), Err(Ok(Error::NotOpen)));
    assert_eq!(c.eng.try_execute(&id, &c.amm.address, &None), Err(Ok(Error::NotOpen)));
}

#[test]
fn limit_buy_and_sell_execute_within_bounds() {
    let c = setup();
    let id = c.eng.create_order(
        &c.user, &c.user, &gold_sym(&c.env), &OrderKind::Buy(u(1_000), u(4_000), S7 / 4), &(T0 + 3_600),
    );
    let r = c.eng.execute(&id, &c.amm.address, &None);
    assert!(r.received >= S7 / 4);
    let got = c.gold.balance(&c.user);
    // sell it back with a limit of 3,850
    let id2 = c.eng.create_order(
        &c.user, &c.user, &gold_sym(&c.env), &OrderKind::Sell(got, u(3_850), 1), &(T0 + 3_600),
    );
    let r2 = c.eng.execute(&id2, &c.amm.address, &None);
    assert!(r2.received * S7 >= u(3_850) * got);
    assert_eq!(c.gold.balance(&c.user), 0);
    // unreachable sell limit
    c.gold.mint(&c.user, S7);
    let id3 = c.eng.create_order(&c.user, &c.user, &gold_sym(&c.env), &OrderKind::Sell(S7, u(5_000), 1), &(T0 + 3_600));
    assert_eq!(c.eng.try_execute(&id3, &c.amm.address, &None), Err(Ok(Error::LimitNotMet)));
}

#[test]
fn stop_loss_is_a_trigger() {
    let c = setup();
    c.gold.mint(&c.user, S7);
    let id = c.eng.create_order(
        &c.user, &c.user, &gold_sym(&c.env), &OrderKind::StopLoss(S7, u(3_700), u(3_000)), &(T0 + 86_400),
    );
    c.o1.set(&gold_asset(), 3_900, T0);
    c.o2.set(&gold_asset(), 3_900, T0);
    assert_eq!(c.eng.try_execute(&id, &c.amm.address, &None), Err(Ok(Error::TriggerNotMet)));
    set_time(&c.env, T0 + 300);
    c.o1.set(&gold_asset(), 3_650, T0 + 300);
    c.o2.set(&gold_asset(), 3_660, T0 + 300);
    // executes at the pool's price (~3,888), not the trigger
    let r = c.eng.execute(&id, &c.amm.address, &None);
    assert!(r.received > u(3_800));
    // stale oracle -> cannot trigger
    c.gold.mint(&c.user, S7);
    let id2 = c.eng.create_order(&c.user, &c.user, &gold_sym(&c.env), &OrderKind::StopLoss(S7, u(3_700), 1), &(T0 + 86_400));
    set_time(&c.env, T0 + 300 + 901);
    assert!(c.eng.try_execute(&id2, &c.amm.address, &None).is_err());
    assert_eq!(c.eng.order(&id2).status, OrderStatus::Open);
}

#[test]
fn deadline_and_expire() {
    let c = setup();
    let id = c.eng.create_order(&c.user, &c.user, &gold_sym(&c.env), &OrderKind::Buy(u(100), u(4_000), 1), &(T0 + 60));
    assert_eq!(c.eng.try_expire(&id), Err(Ok(Error::DeadlineNotPassed)));
    set_time(&c.env, T0 + 61);
    assert_eq!(c.eng.try_execute(&id, &c.amm.address, &None), Err(Ok(Error::DeadlinePassed)));
    assert_eq!(c.eng.expire(&id), u(100));
    assert_eq!(c.usd.balance(&c.user), u(5_000));
    assert_eq!(c.eng.order(&id).status, OrderStatus::Expired);
}

#[test]
fn pause_blocks_new_and_execution_not_cancel() {
    let c = setup();
    let id = c.eng.create_order(&c.user, &c.user, &gold_sym(&c.env), &OrderKind::Buy(u(100), u(4_000), 1), &(T0 + 600));
    c.eng.set_paused(&true);
    assert_eq!(c.eng.try_execute(&id, &c.amm.address, &None), Err(Ok(Error::Paused)));
    assert_eq!(
        c.eng.try_create_order(&c.user, &c.user, &gold_sym(&c.env), &OrderKind::Buy(u(100), u(4_000), 1), &(T0 + 600)),
        Err(Ok(Error::Paused))
    );
    c.eng.cancel(&c.user, &id);
}

#[test]
fn remote_orders_only_from_gateway() {
    let c = setup();
    let gw = Address::generate(&c.env);
    let r = soroban_sdk::BytesN::from_array(&c.env, &[7u8; 32]);
    assert_eq!(
        c.eng.try_create_remote_order(&c.user, &gold_sym(&c.env), &OrderKind::Buy(u(100), u(4_000), 1), &(T0 + 600), &r),
        Err(Ok(Error::NotGateway))
    );
    c.eng.set_gateway(&gw);
    c.usd.mint(&gw, u(100));
    let id = c.eng.create_remote_order(&c.user, &gold_sym(&c.env), &OrderKind::Buy(u(100), u(4_000), 1), &(T0 + 600), &r);
    let o = c.eng.order(&id);
    assert_eq!(o.owner, c.user);
    assert_eq!(o.remote_ref, Some(r));
    // refund goes to the Stellar owner, never back to the gateway
    c.eng.gateway_cancel(&id);
    assert_eq!(c.usd.balance(&c.user), u(5_100));
    assert_eq!(c.usd.balance(&gw), 0);
    assert_eq!(c.eng.try_gateway_cancel(&id), Err(Ok(Error::NotOpen)));
    // gateway cannot cancel a local order
    let local = c.eng.create_order(&c.user, &c.user, &gold_sym(&c.env), &OrderKind::Buy(u(100), u(4_000), 1), &(T0 + 600));
    assert_eq!(c.eng.try_gateway_cancel(&local), Err(Ok(Error::NotGateway)));
}

#[test]
fn protected_on_crypto_rejected_and_invalid_terms() {
    let c = setup();
    let xlm = Token::new(&c.env);
    let mut inst = gold_instrument(&c.env, &xlm.id, policy(&c.env, &c.o1, &c.o2, &gold_asset()));
    inst.id = Symbol::new(&c.env, "XLM");
    inst.class = AssetClass::Crypto;
    inst.options_enabled = false;
    c.reg.set_instrument(&inst);
    assert_eq!(
        c.eng.try_create_order(&c.user, &c.user, &Symbol::new(&c.env, "XLM"), &OrderKind::Protected(terms()), &(T0 + 600)),
        Err(Ok(Error::NotRwa))
    );
    let mut t = terms();
    t.protect_qty = t.min_qty_out + 1;
    assert_eq!(
        c.eng.try_create_order(&c.user, &c.user, &gold_sym(&c.env), &OrderKind::Protected(t), &(T0 + 600)),
        Err(Ok(Error::InvalidTerms))
    );
    let _ = c.admin.clone();
}

#[test]
fn protected_cost_report() {
    let c = setup();
    let oid = offer(&c, S7);
    c.env.cost_estimate().budget().reset_default();
    c.eng.protected_buy(&c.user, &gold_sym(&c.env), &terms(), &c.amm.address, &oid, &(T0 + 600));
    let b = c.env.cost_estimate().budget();
    std::println!("protected_buy cpu_insns={} mem_bytes={}", b.cpu_instruction_cost(), b.memory_bytes_cost());
}
