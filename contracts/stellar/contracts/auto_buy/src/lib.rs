//! SIDERIQ auto-buy plans.
//!
//! "Every day, buy gold for 50, and sell it if it rises 5%." The owner signs once and deposits `daily * runs`. After that
//! anyone may call `run`, at most once per interval. One run, in one Stellar
//! transaction, all or nothing:
//!
//!   1. swaps part of the daily amount through an allowlisted adapter;
//!   2. only if the owner asked for a price floor: buys a put for exactly the
//!      quantity received from whoever sells one, owned by the plan owner;
//!   3. delivers the asset to the owner, or places it in an order that belongs
//!      to the owner: a take-profit sale in the order engine, or, when the plan
//!      names a second asset, a switch order that sells at the target and buys
//!      that asset with the money.
//!
//! The two legs and the fee together never cost more than the daily amount. `run` picks
//! nothing the owner did not sign: it fails, and nothing is spent, when the
//! reference price is stale, the venue is more expensive than the reference
//! price allows, the premium is above its cap, or the put does not guarantee
//! enough. This contract sells no guarantees itself. The owner can stop at any time and gets the rest of the deposit
//! back. The admin can pause new runs, manage the venue allowlist and withdraw
//! collected fees, but has no way to move a deposit.
//!
//! Fee: a fixed share of the money that goes to the swap, inside the daily
//! amount. The rate is set at deployment and cannot be changed.
#![no_std]

use sideriq_math::{buy_within_limit, mul_div_ceil, mul_div_floor, premium_for, BPS_DENOMINATOR};
use sideriq_types::{AssetClass, OptionsClient, PayoffKind, RegistryClient, SwapAdapterClient};
use soroban_sdk::auth::{ContractContext, InvokerContractAuthEntry, SubContractInvocation};
use soroban_sdk::{
    contract, contractclient, contracterror, contractevent, contractimpl, contracttype, token, vec,
    Address, Env, IntoVal, Map, Symbol, Val, Vec,
};

#[cfg(test)]
mod test;

/// The one order kind this contract creates, encoded like the order engine's
/// `OrderKind::Sell(amount_in, limit_price, min_out)`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum SellOrder {
    Sell(i128, i128, i128),
}

#[contractclient(name = "EngineClient")]
pub trait Engine {
    fn create_order(
        env: Env,
        payer: Address,
        owner: Address,
        instrument: Symbol,
        kind: SellOrder,
        deadline: u64,
    ) -> u64;
}

/// The auto-switch contract's `Terms`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SwitchTerms {
    pub from: Symbol,
    pub to: Symbol,
    pub amount: i128,
    pub trigger: i128,
    pub above: bool,
    pub max_slip_bps: u32,
    pub deadline: u64,
}

#[contractclient(name = "SwitchClient")]
pub trait Switch {
    fn create_for(env: Env, payer: Address, owner: Address, terms: SwitchTerms) -> u64;
}

#[contracttype]
enum Key {
    Admin,
    Registry,
    Options,
    Engine,
    Switch,
    Settlement,
    Adapters,
    Paused,
    NextPlan,
    Held,
    FeeBps,
    Fees,
    Plan(u64),
    Run(u64, u32),
}

/// What the owner signs.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Terms {
    /// Most one run may spend, premium and fee included (settlement units).
    pub daily: i128,
    /// How many times to buy.
    pub runs: u32,
    /// Least seconds between two buys: 86,400 for a daily plan.
    pub interval: u64,
    /// Buy a put with every purchase. false: only the asset; then the two
    /// limits below and `term_min` must be 0.
    pub with_put: bool,
    /// The put's strike must be at least this share of the reference price.
    pub min_strike_bps: u32,
    /// The premium may take at most this share of the daily amount.
    pub max_premium_bps: u32,
    /// The put must run at least / at most this long after the buy, and an
    /// order placed with it waits as long. Without a put, `term_max` is how long
    /// the order waits.
    pub term_min: u64,
    pub term_max: u64,
    /// The price paid may exceed the reference price by at most this much.
    pub max_dev_bps: u32,
    /// Do not buy above this price per whole unit. 0: no limit.
    pub max_price: i128,
    /// Sell again once the price is this far above the price paid. 0: never.
    pub take_profit_bps: u32,
    /// Buy this instrument with the money of that sale, in the same
    /// transaction. None: the owner gets the money.
    pub then_buy: Option<Symbol>,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PlanStatus {
    Active,
    Done,
    Stopped,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Plan {
    pub id: u64,
    pub owner: Address,
    pub instrument: Symbol,
    pub terms: Terms,
    /// Deposit not spent yet. Belongs to the owner.
    pub remaining: i128,
    pub runs_done: u32,
    /// Earliest time of the next buy.
    pub next_run: u64,
    pub status: PlanStatus,
    pub created_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Run {
    pub at: u64,
    /// Swap, premium and fee together.
    pub spent: i128,
    pub received: i128,
    pub premium: i128,
    pub fee: i128,
    /// Option position owned by the plan owner, its strike and expiry. All 0
    /// for a plan without a put.
    pub position: u64,
    pub strike: i128,
    pub expiry: u64,
    /// Order owned by the plan owner: in the auto-switch contract when the plan
    /// has `then_buy`, else in the order engine. 0: none.
    pub order: u64,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    Paused = 1,
    NotFound = 2,
    NotActive = 3,
    TooEarly = 4,
    InvalidTerms = 5,
    NotRwa = 6,
    Disabled = 7,
    AdapterNotAllowed = 8,
    PriceTooHigh = 9,
    PremiumTooHigh = 10,
    OfferMismatch = 11,
    BadSplit = 12,
    DeliveryMismatch = 13,
    MathError = 14,
    Insolvent = 15,
    FeeTooHigh = 16,
    NoFees = 17,
}

impl From<sideriq_math::MathError> for Error {
    fn from(_: sideriq_math::MathError) -> Self {
        Error::MathError
    }
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PlanCreated {
    #[topic]
    pub plan_id: u64,
    #[topic]
    pub owner: Address,
    pub instrument: Symbol,
    pub deposit: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PlanRun {
    #[topic]
    pub plan_id: u64,
    #[topic]
    pub owner: Address,
    pub spent: i128,
    pub received: i128,
    pub premium: i128,
    pub fee: i128,
    pub position: u64,
    pub order: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PlanEnded {
    #[topic]
    pub plan_id: u64,
    pub status: PlanStatus,
    pub refunded: i128,
}

/// Renewed when less than about a day is left, to about a week: every run
/// touches the plan, and a short renewal keeps testnet rent small.
const THRESHOLD: u32 = 17_280;
const BUMP: u32 = 120_960;

pub const MAX_RUNS: u32 = 90;
pub const MIN_INTERVAL: u64 = 60;
const MAX_INTERVAL: u64 = 31 * 86_400;
/// Hard bounds on what an owner can sign, so that a mistake in a client
/// cannot create a plan that accepts any price.
const MAX_DEV_BPS: u32 = 300;
const MAX_PREMIUM_BPS: u32 = 1_000;
const MIN_STRIKE_BPS: u32 = 5_000;

/// In a switch order each trade may be this much worse than the reference price.
pub const SWITCH_SLIP_BPS: u32 = 150;

/// Longest an order can wait (the auto-switch contract allows no more).
const MAX_TERM: u64 = 90 * 86_400;

/// Highest fee this contract can be deployed with: 0.5%.
pub const MAX_FEE_BPS: u32 = 50;

#[contract]
pub struct AutoBuy;

fn get<V: soroban_sdk::TryFromVal<Env, Val>>(env: &Env, k: &Key) -> V {
    env.storage().instance().get(k).unwrap()
}

fn load(env: &Env, id: u64) -> Result<Plan, Error> {
    env.storage().persistent().get(&Key::Plan(id)).ok_or(Error::NotFound)
}

fn save<V: IntoVal<Env, Val>>(env: &Env, k: &Key, v: &V) {
    env.storage().persistent().set(k, v);
    env.storage().persistent().extend_ttl(k, THRESHOLD, BUMP);
}

fn held(env: &Env) -> i128 {
    env.storage().instance().get(&Key::Held).unwrap_or(0)
}

fn add_held(env: &Env, delta: i128) {
    env.storage().instance().set(&Key::Held, &(held(env) + delta));
}

fn fees(env: &Env) -> i128 {
    env.storage().instance().get(&Key::Fees).unwrap_or(0)
}

fn not_paused(env: &Env) -> Result<(), Error> {
    if env.storage().instance().get(&Key::Paused).unwrap_or(false) {
        return Err(Error::Paused);
    }
    Ok(())
}

fn bal(env: &Env, t: &Address) -> i128 {
    token::Client::new(env, t).balance(&env.current_contract_address())
}

fn check_solvent(env: &Env) -> Result<(), Error> {
    if bal(env, &get(env, &Key::Settlement)) < held(env) + fees(env) {
        return Err(Error::Insolvent);
    }
    Ok(())
}

/// Pre-authorise `token.transfer(this, to, amount)` for the next sub-call.
fn authorize_transfer(env: &Env, token: &Address, to: &Address, amount: i128) {
    let me = env.current_contract_address();
    let args: Vec<Val> = vec![env, me.into_val(env), to.into_val(env), amount.into_val(env)];
    env.authorize_as_current_contract(vec![
        env,
        InvokerContractAuthEntry::Contract(SubContractInvocation {
            context: ContractContext { contract: token.clone(), fn_name: Symbol::new(env, "transfer"), args },
            sub_invocations: vec![env],
        }),
    ]);
}

fn share_floor(amount: i128, bps: u32) -> Result<i128, Error> {
    Ok(mul_div_floor(amount, bps as i128, BPS_DENOMINATOR)?)
}

fn validate(t: &Terms) -> Result<(), Error> {
    let ok = t.daily > 0
        && t.runs > 0
        && t.runs <= MAX_RUNS
        && t.interval >= MIN_INTERVAL
        && t.interval <= MAX_INTERVAL
        && if t.with_put {
            t.min_strike_bps >= MIN_STRIKE_BPS
                && t.min_strike_bps as i128 <= BPS_DENOMINATOR
                && t.max_premium_bps > 0
                && t.max_premium_bps <= MAX_PREMIUM_BPS
                && t.term_min > 0
        } else {
            t.min_strike_bps == 0 && t.max_premium_bps == 0 && t.term_min == 0 && t.term_max > 0
        }
        && t.term_min <= t.term_max
        && t.term_max <= MAX_TERM
        && t.max_dev_bps <= MAX_DEV_BPS
        && t.max_price >= 0
        && t.take_profit_bps as i128 <= BPS_DENOMINATOR
        && (t.then_buy.is_none() || t.take_profit_bps > 0);
    if ok {
        Ok(())
    } else {
        Err(Error::InvalidTerms)
    }
}

#[contractimpl]
impl AutoBuy {
    pub fn __constructor(
        env: Env,
        admin: Address,
        registry: Address,
        options: Address,
        engine: Address,
        switch: Address,
        adapters: Vec<Address>,
        fee_bps: u32,
    ) {
        if fee_bps > MAX_FEE_BPS {
            soroban_sdk::panic_with_error!(&env, Error::FeeTooHigh);
        }
        let settlement = RegistryClient::new(&env, &registry).settlement_token();
        let mut m: Map<Address, bool> = Map::new(&env);
        for a in adapters.iter() {
            m.set(a, true);
        }
        let s = env.storage().instance();
        s.set(&Key::Admin, &admin);
        s.set(&Key::Registry, &registry);
        s.set(&Key::Options, &options);
        s.set(&Key::Engine, &engine);
        s.set(&Key::Switch, &switch);
        s.set(&Key::Settlement, &settlement);
        s.set(&Key::Adapters, &m);
        s.set(&Key::NextPlan, &1u64);
        s.set(&Key::FeeBps, &fee_bps);
    }

    // ----- admin: venue allowlist, pause, fees (cannot touch deposits) --------

    pub fn set_adapter(env: Env, adapter: Address, allowed: bool) {
        get::<Address>(&env, &Key::Admin).require_auth();
        let mut m: Map<Address, bool> = get(&env, &Key::Adapters);
        m.set(adapter, allowed);
        env.storage().instance().set(&Key::Adapters, &m);
    }

    /// Blocks new plans and runs. `stop` always works.
    pub fn set_paused(env: Env, paused: bool) {
        get::<Address>(&env, &Key::Admin).require_auth();
        env.storage().instance().set(&Key::Paused, &paused);
    }

    /// Send the fees collected so far. Deposits are counted separately and
    /// cannot leave this way.
    pub fn withdraw_fees(env: Env, to: Address) -> Result<i128, Error> {
        get::<Address>(&env, &Key::Admin).require_auth();
        let amount = fees(&env);
        if amount == 0 {
            return Err(Error::NoFees);
        }
        env.storage().instance().set(&Key::Fees, &0i128);
        token::Client::new(&env, &get(&env, &Key::Settlement)).transfer(&env.current_contract_address(), &to, &amount);
        check_solvent(&env)?;
        Ok(amount)
    }

    // ----- views ---------------------------------------------------------------

    pub fn plan(env: Env, id: u64) -> Result<Plan, Error> {
        load(&env, id)
    }

    pub fn plan_count(env: Env) -> u64 {
        get::<u64>(&env, &Key::NextPlan) - 1
    }

    /// The buys of a plan, numbered from 0.
    pub fn runs(env: Env, id: u64, start: u32, limit: u32) -> Result<Vec<Run>, Error> {
        let p = load(&env, id)?;
        let mut out = Vec::new(&env);
        for n in start..p.runs_done.min(start.saturating_add(limit.min(50))) {
            if let Some(r) = env.storage().persistent().get(&Key::Run(id, n)) {
                out.push_back(r);
            }
        }
        Ok(out)
    }

    /// (admin, registry, options market, order engine, settlement token, paused)
    pub fn config(env: Env) -> (Address, Address, Address, Address, Address, bool) {
        (
            get(&env, &Key::Admin),
            get(&env, &Key::Registry),
            get(&env, &Key::Options),
            get(&env, &Key::Engine),
            get(&env, &Key::Settlement),
            env.storage().instance().get(&Key::Paused).unwrap_or(false),
        )
    }

    /// The auto-switch contract that takes the orders of plans with `then_buy`.
    pub fn switch_contract(env: Env) -> Address {
        get(&env, &Key::Switch)
    }

    /// (fee in bps of the money that buys, fees collected and not withdrawn).
    /// The rate is set at deployment and cannot be changed.
    pub fn fee_info(env: Env) -> (u32, i128) {
        (get(&env, &Key::FeeBps), fees(&env))
    }

    /// (settlement balance, deposits owed to plan owners plus fees not
    /// withdrawn). Balance >= owed.
    pub fn solvency(env: Env) -> (i128, i128) {
        (bal(&env, &get(&env, &Key::Settlement)), held(&env) + fees(&env))
    }

    // ----- owner -----------------------------------------------------------------

    /// Create a plan and deposit `daily * runs`. The first buy is due at once.
    pub fn create(env: Env, owner: Address, instrument: Symbol, terms: Terms) -> Result<u64, Error> {
        owner.require_auth();
        not_paused(&env)?;
        validate(&terms)?;
        let registry = RegistryClient::new(&env, &get(&env, &Key::Registry));
        let inst = registry.instrument(&instrument);
        if inst.class != AssetClass::Rwa {
            return Err(Error::NotRwa);
        }
        if !inst.spot_enabled || (terms.with_put && !inst.options_enabled) {
            return Err(Error::Disabled);
        }
        if let Some(to) = &terms.then_buy {
            if *to == instrument {
                return Err(Error::InvalidTerms);
            }
            let other = registry.instrument(to);
            if other.class != AssetClass::Rwa {
                return Err(Error::NotRwa);
            }
            if !other.spot_enabled {
                return Err(Error::Disabled);
            }
        }
        let deposit = terms.daily.checked_mul(terms.runs as i128).ok_or(Error::MathError)?;
        let usd: Address = get(&env, &Key::Settlement);
        let before = bal(&env, &usd);
        token::Client::new(&env, &usd).transfer(&owner, &env.current_contract_address(), &deposit);
        if bal(&env, &usd) - before != deposit {
            return Err(Error::DeliveryMismatch);
        }
        add_held(&env, deposit);

        let id: u64 = get(&env, &Key::NextPlan);
        env.storage().instance().set(&Key::NextPlan, &(id + 1));
        env.storage().instance().extend_ttl(THRESHOLD, BUMP);
        let now = env.ledger().timestamp();
        let p = Plan {
            id,
            owner: owner.clone(),
            instrument: instrument.clone(),
            terms,
            remaining: deposit,
            runs_done: 0,
            next_run: now,
            status: PlanStatus::Active,
            created_at: now,
        };
        save(&env, &Key::Plan(id), &p);
        check_solvent(&env)?;
        PlanCreated { plan_id: id, owner, instrument, deposit }.publish(&env);
        Ok(id)
    }

    /// End a plan and return the unspent deposit. Works while paused.
    pub fn stop(env: Env, id: u64) -> Result<i128, Error> {
        let p = load(&env, id)?;
        p.owner.require_auth();
        if p.status != PlanStatus::Active {
            return Err(Error::NotActive);
        }
        Self::end(&env, p, PlanStatus::Stopped)
    }

    // ----- anyone ----------------------------------------------------------------

    /// Make a plan's next buy. `spot_in` is the part of the daily amount that
    /// goes to the swap; the rest must cover the fee and, in a plan with a put,
    /// the premium of `offer_id` for the whole quantity received. Without a
    /// put `offer_id` must be 0. The caller chooses only within the owner's
    /// terms and receives nothing.
    pub fn run(env: Env, id: u64, adapter: Address, offer_id: u64, spot_in: i128) -> Result<Run, Error> {
        not_paused(&env)?;
        let mut p = load(&env, id)?;
        if p.status != PlanStatus::Active {
            return Err(Error::NotActive);
        }
        let now = env.ledger().timestamp();
        if now < p.next_run {
            return Err(Error::TooEarly);
        }
        if !get::<Map<Address, bool>>(&env, &Key::Adapters).get(adapter.clone()).unwrap_or(false) {
            return Err(Error::AdapterNotAllowed);
        }
        let t = p.terms.clone();
        let registry = RegistryClient::new(&env, &get(&env, &Key::Registry));
        let inst = registry.instrument(&p.instrument);
        if inst.class != AssetClass::Rwa {
            return Err(Error::NotRwa);
        }
        if !inst.spot_enabled || (t.with_put && !inst.options_enabled) {
            return Err(Error::Disabled);
        }
        let scale = inst.unit_scale();
        let usd: Address = get(&env, &Key::Settlement);
        let me = env.current_contract_address();

        // at least everything the premium and the fee cannot need goes into the asset
        let max_premium = share_floor(t.daily, t.max_premium_bps)?;
        let fee_bps: u32 = get(&env, &Key::FeeBps);
        if spot_in < t.daily - max_premium - share_floor(t.daily, fee_bps)? || spot_in >= t.daily {
            return Err(Error::BadSplit);
        }
        let fee = share_floor(spot_in, fee_bps)?;
        if spot_in + fee > t.daily {
            return Err(Error::BadSplit);
        }
        // fails on a stale or disputed price: then there is no buy
        let reference = registry.spot_price(&p.instrument).price;

        // the put must be what the owner signed for
        let options_addr: Address = get(&env, &Key::Options);
        let options = OptionsClient::new(&env, &options_addr);
        let put = if t.with_put {
            let offer = options.offer(&offer_id);
            let strike = match offer.payoff {
                PayoffKind::Put(s) => s,
                _ => return Err(Error::OfferMismatch),
            };
            Some((offer, strike))
        } else if offer_id == 0 {
            None
        } else {
            return Err(Error::OfferMismatch);
        };
        if let Some((offer, strike)) = &put {
            let strike = *strike;
            if offer.instrument != p.instrument
                || strike < mul_div_ceil(reference, t.min_strike_bps as i128, BPS_DENOMINATOR)?
                || offer.expiry < now.checked_add(t.term_min).ok_or(Error::MathError)?
                || offer.expiry > now.checked_add(t.term_max).ok_or(Error::MathError)?
            {
                return Err(Error::OfferMismatch);
            }
        }

        // leg 1: the asset, at a price close to the reference
        let before = (bal(&env, &usd), bal(&env, &inst.token));
        authorize_transfer(&env, &usd, &adapter, spot_in);
        SwapAdapterClient::new(&env, &adapter).swap_exact_in(&me, &usd, &inst.token, &spot_in, &1, &me);
        let received = bal(&env, &inst.token) - before.1;
        if before.0 - bal(&env, &usd) != spot_in || received <= 0 {
            return Err(Error::DeliveryMismatch);
        }
        let cap = share_floor(reference, BPS_DENOMINATOR as u32 + t.max_dev_bps)?;
        let cap = if t.max_price > 0 { cap.min(t.max_price) } else { cap };
        if !buy_within_limit(spot_in, received, cap, scale)? {
            return Err(Error::PriceTooHigh);
        }

        // leg 2, if asked for: the put, for exactly the quantity received
        let (premium, position, strike, expiry) = if let Some((offer, strike)) = put {
            let premium = premium_for(received, offer.premium_per_unit, offer.unit_scale)?;
            if premium > max_premium || premium > t.daily - spot_in - fee {
                return Err(Error::PremiumTooHigh);
            }
            if premium > 0 {
                authorize_transfer(&env, &usd, &options_addr, premium);
            }
            let pos = options.fill_offer(&me, &p.owner, &offer_id, &received, &premium);
            if pos.owner != p.owner || pos.qty != received {
                return Err(Error::DeliveryMismatch);
            }
            (premium, pos.id, strike, offer.expiry)
        } else {
            (0, 0, 0, 0)
        };
        if before.0 - bal(&env, &usd) != spot_in + premium {
            return Err(Error::DeliveryMismatch);
        }
        // an order waits as long as the put runs, or as long as the owner signed
        let deadline = if t.with_put { expiry } else { now.checked_add(t.term_max).ok_or(Error::MathError)? };
        // the fee stays here, but no longer belongs to the owner's deposit
        let spent = spot_in + premium + fee;
        env.storage().instance().set(&Key::Fees, &(fees(&env) + fee));

        // leg 3: to the owner, or into an order of the owner's at the target price
        let order = if t.take_profit_bps > 0 {
            let paid = mul_div_ceil(spot_in, scale, received)?;
            let limit = mul_div_ceil(paid, BPS_DENOMINATOR + t.take_profit_bps as i128, BPS_DENOMINATOR)?;
            // after the deadline the asset goes back to the owner
            if let Some(to) = &t.then_buy {
                let switch: Address = get(&env, &Key::Switch);
                authorize_transfer(&env, &inst.token, &switch, received);
                SwitchClient::new(&env, &switch).create_for(
                    &me,
                    &p.owner,
                    &SwitchTerms {
                        from: p.instrument.clone(),
                        to: to.clone(),
                        amount: received,
                        trigger: limit,
                        above: true,
                        max_slip_bps: SWITCH_SLIP_BPS,
                        deadline,
                    },
                )
            } else {
                let min_out = mul_div_floor(received, limit, scale)?.max(1);
                let engine: Address = get(&env, &Key::Engine);
                authorize_transfer(&env, &inst.token, &engine, received);
                EngineClient::new(&env, &engine).create_order(
                    &me,
                    &p.owner,
                    &p.instrument,
                    &SellOrder::Sell(received, limit, min_out),
                    &deadline,
                )
            }
        } else {
            token::Client::new(&env, &inst.token).transfer(&me, &p.owner, &received);
            0
        };
        if bal(&env, &inst.token) != before.1 {
            return Err(Error::DeliveryMismatch);
        }

        add_held(&env, -spent);
        let r = Run {
            at: now,
            spent,
            received,
            premium,
            fee,
            position,
            strike,
            expiry,
            order,
        };
        save(&env, &Key::Run(id, p.runs_done), &r);
        p.remaining -= spent;
        p.runs_done += 1;
        p.next_run = now + t.interval;
        PlanRun {
            plan_id: id,
            owner: p.owner.clone(),
            spent,
            received,
            premium,
            fee,
            position,
            order,
        }
        .publish(&env);
        env.storage().instance().extend_ttl(THRESHOLD, BUMP);
        if p.runs_done == t.runs {
            Self::end(&env, p, PlanStatus::Done)?;
        } else {
            save(&env, &Key::Plan(id), &p);
            check_solvent(&env)?;
        }
        Ok(r)
    }
}

impl AutoBuy {
    fn end(env: &Env, mut p: Plan, status: PlanStatus) -> Result<i128, Error> {
        let refund = p.remaining;
        p.remaining = 0;
        p.status = status;
        save(env, &Key::Plan(p.id), &p);
        add_held(env, -refund);
        if refund > 0 {
            token::Client::new(env, &get(env, &Key::Settlement)).transfer(
                &env.current_contract_address(),
                &p.owner,
                &refund,
            );
        }
        check_solvent(env)?;
        PlanEnded { plan_id: p.id, status, refunded: refund }.publish(env);
        Ok(refund)
    }
}
