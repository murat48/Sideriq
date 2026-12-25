//! SIDERIQ switch orders.
//!
//! "When gold rises 5%, sell it and buy bonds with the money." The owner signs
//! once and deposits the asset. When the registry's reference price reaches the
//! owner's price, anyone may call `execute`: it sells the whole amount and buys
//! the other asset with the money, less the fee, in one Stellar transaction. Either
//! both trades happen or neither does, so the owner never ends up in between.
//!
//! Both trades must come within `max_slip_bps` of the reference prices. A stale
//! or disputed price of either asset means no trade. The owner can cancel at any
//! time; after the deadline anyone can send the deposit back to the owner. The
//! admin can pause new orders and executions, manage the venue allowlist and
//! withdraw collected fees, but has no way to move a deposit.
//!
//! Fee: a fixed share of the money the sale brings, taken before the purchase.
//! Nothing is charged for an order that is cancelled or expires. The rate is set
//! at deployment and cannot be changed.
#![no_std]

use sideriq_math::{mul_div_ceil, mul_div_floor, BPS_DENOMINATOR};
use sideriq_types::{AssetClass, Instrument, RegistryClient, SwapAdapterClient};
use soroban_sdk::auth::{ContractContext, InvokerContractAuthEntry, SubContractInvocation};
use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, vec, Address, Env, IntoVal,
    Map, Symbol, Val, Vec,
};

#[cfg(test)]
mod test;

#[contracttype]
enum Key {
    Admin,
    Registry,
    Settlement,
    Adapters,
    Paused,
    Next,
    /// Deposits owed to owners, per token.
    Held,
    FeeBps,
    Fees,
    Order(u64),
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Status {
    Open,
    Done,
    Cancelled,
    Expired,
}

/// What the owner signs.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Terms {
    /// Instrument sold, and the one bought with the money.
    pub from: Symbol,
    pub to: Symbol,
    /// Quantity of `from`, deposited now.
    pub amount: i128,
    /// Reference price of `from` per whole unit that starts the switch.
    pub trigger: i128,
    /// true: at or above the trigger. false: at or below it.
    pub above: bool,
    /// Each trade may be at most this much worse than the reference price.
    pub max_slip_bps: u32,
    pub deadline: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Order {
    pub id: u64,
    pub owner: Address,
    /// The token deposited. Kept here so that a later registry change can
    /// neither block nor redirect the way back to the owner.
    pub token: Address,
    pub terms: Terms,
    pub status: Status,
    pub created_at: u64,
    /// Filled in by `execute`: what the sale brought, the fee taken from it,
    /// and the quantity bought with the rest.
    pub usd: i128,
    pub fee: i128,
    pub received: i128,
    pub executed_at: u64,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    Paused = 1,
    NotFound = 2,
    NotOpen = 3,
    InvalidTerms = 4,
    NotRwa = 5,
    Disabled = 6,
    AdapterNotAllowed = 7,
    TriggerNotMet = 8,
    DeadlinePassed = 9,
    DeadlineNotPassed = 10,
    PriceTooFar = 11,
    DeliveryMismatch = 12,
    MathError = 13,
    Insolvent = 14,
    FeeTooHigh = 15,
    NoFees = 16,
}

impl From<sideriq_math::MathError> for Error {
    fn from(_: sideriq_math::MathError) -> Self {
        Error::MathError
    }
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SwitchCreated {
    #[topic]
    pub order_id: u64,
    #[topic]
    pub owner: Address,
    pub from: Symbol,
    pub to: Symbol,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SwitchDone {
    #[topic]
    pub order_id: u64,
    #[topic]
    pub owner: Address,
    pub usd: i128,
    pub fee: i128,
    pub received: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SwitchReturned {
    #[topic]
    pub order_id: u64,
    pub status: Status,
    pub amount: i128,
}

const THRESHOLD: u32 = 17_280;
const BUMP: u32 = 120_960;
const LEDGER_SECS: u64 = 5;
pub const MAX_SECS: u64 = 90 * 86_400;
/// Hard bound on what an owner can sign, so that a mistake in a client cannot
/// create an order that accepts any price.
const MAX_SLIP_BPS: u32 = 500;

/// Highest fee this contract can be deployed with: 0.5%.
pub const MAX_FEE_BPS: u32 = 50;

#[contract]
pub struct AutoSwitch;

fn get<V: soroban_sdk::TryFromVal<Env, Val>>(env: &Env, k: &Key) -> V {
    env.storage().instance().get(k).unwrap()
}

fn load_open(env: &Env, id: u64) -> Result<Order, Error> {
    let o: Order = env.storage().persistent().get(&Key::Order(id)).ok_or(Error::NotFound)?;
    if o.status != Status::Open {
        return Err(Error::NotOpen);
    }
    Ok(o)
}

/// Kept for as long as the order can wait, plus about a week.
fn save(env: &Env, o: &Order) {
    let k = Key::Order(o.id);
    let left = o.terms.deadline.saturating_sub(env.ledger().timestamp()) / LEDGER_SECS;
    let ttl = (left as u32).saturating_add(BUMP).min(env.storage().max_ttl());
    env.storage().persistent().set(&k, o);
    env.storage().persistent().extend_ttl(&k, ttl, ttl);
}

fn held(env: &Env, t: &Address) -> i128 {
    let m: Map<Address, i128> = get(env, &Key::Held);
    m.get(t.clone()).unwrap_or(0)
}

fn add_held(env: &Env, t: &Address, delta: i128) {
    let mut m: Map<Address, i128> = get(env, &Key::Held);
    m.set(t.clone(), m.get(t.clone()).unwrap_or(0) + delta);
    env.storage().instance().set(&Key::Held, &m);
}

fn fees(env: &Env) -> i128 {
    env.storage().instance().get(&Key::Fees).unwrap_or(0)
}

/// Everything this contract owes in one token.
fn owed(env: &Env, t: &Address) -> i128 {
    held(env, t) + if *t == get::<Address>(env, &Key::Settlement) { fees(env) } else { 0 }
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

fn check_solvent(env: &Env, t: &Address) -> Result<(), Error> {
    if bal(env, t) < owed(env, t) {
        return Err(Error::Insolvent);
    }
    Ok(())
}

fn tradable(env: &Env, id: &Symbol) -> Result<Instrument, Error> {
    let inst = RegistryClient::new(env, &get(env, &Key::Registry)).instrument(id);
    if inst.class != AssetClass::Rwa {
        return Err(Error::NotRwa);
    }
    if !inst.spot_enabled {
        return Err(Error::Disabled);
    }
    Ok(inst)
}

/// Swap `amount` through `adapter` and return what really arrived. Fails when
/// it is less than `least`, or when more than `amount` was taken.
fn swap(env: &Env, adapter: &Address, sell: &Address, buy: &Address, amount: i128, least: i128) -> Result<i128, Error> {
    let me = env.current_contract_address();
    let before = (bal(env, sell), bal(env, buy));
    let args: Vec<Val> = vec![env, me.into_val(env), adapter.into_val(env), amount.into_val(env)];
    env.authorize_as_current_contract(vec![
        env,
        InvokerContractAuthEntry::Contract(SubContractInvocation {
            context: ContractContext { contract: sell.clone(), fn_name: Symbol::new(env, "transfer"), args },
            sub_invocations: vec![env],
        }),
    ]);
    SwapAdapterClient::new(env, adapter).swap_exact_in(&me, sell, buy, &amount, &1, &me);
    let got = bal(env, buy) - before.1;
    if before.0 - bal(env, sell) != amount || got <= 0 {
        return Err(Error::DeliveryMismatch);
    }
    if got < least {
        return Err(Error::PriceTooFar);
    }
    Ok(got)
}

#[contractimpl]
impl AutoSwitch {
    pub fn __constructor(env: Env, admin: Address, registry: Address, adapters: Vec<Address>, fee_bps: u32) {
        if fee_bps > MAX_FEE_BPS {
            soroban_sdk::panic_with_error!(&env, Error::FeeTooHigh);
        }
        let mut m: Map<Address, bool> = Map::new(&env);
        for a in adapters.iter() {
            m.set(a, true);
        }
        let s = env.storage().instance();
        s.set(&Key::Settlement, &RegistryClient::new(&env, &registry).settlement_token());
        s.set(&Key::Admin, &admin);
        s.set(&Key::Registry, &registry);
        s.set(&Key::Adapters, &m);
        s.set(&Key::Held, &Map::<Address, i128>::new(&env));
        s.set(&Key::Next, &1u64);
        s.set(&Key::FeeBps, &fee_bps);
    }

    // ----- admin: venue allowlist, pause, fees (cannot touch deposits) --------

    pub fn set_adapter(env: Env, adapter: Address, allowed: bool) {
        get::<Address>(&env, &Key::Admin).require_auth();
        let mut m: Map<Address, bool> = get(&env, &Key::Adapters);
        m.set(adapter, allowed);
        env.storage().instance().set(&Key::Adapters, &m);
    }

    /// Blocks new orders and executions. `cancel` and `expire` always work.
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
        check_solvent(&env, &get(&env, &Key::Settlement))?;
        Ok(amount)
    }

    // ----- views ---------------------------------------------------------------

    pub fn order(env: Env, id: u64) -> Result<Order, Error> {
        env.storage().persistent().get(&Key::Order(id)).ok_or(Error::NotFound)
    }

    pub fn order_count(env: Env) -> u64 {
        get::<u64>(&env, &Key::Next) - 1
    }

    /// (admin, registry, settlement token, paused)
    pub fn config(env: Env) -> (Address, Address, Address, bool) {
        (
            get(&env, &Key::Admin),
            get(&env, &Key::Registry),
            get(&env, &Key::Settlement),
            env.storage().instance().get(&Key::Paused).unwrap_or(false),
        )
    }

    /// (fee in bps of the money that buys, fees collected and not withdrawn).
    /// The rate is set at deployment and cannot be changed.
    pub fn fee_info(env: Env) -> (u32, i128) {
        (get(&env, &Key::FeeBps), fees(&env))
    }

    /// (balance, deposits owed to owners plus fees not withdrawn) in one token.
    /// Balance >= owed.
    pub fn solvency(env: Env, token: Address) -> (i128, i128) {
        (bal(&env, &token), owed(&env, &token))
    }

    // ----- owner -----------------------------------------------------------------

    pub fn create(env: Env, owner: Address, terms: Terms) -> Result<u64, Error> {
        Self::create_for(env, owner.clone(), owner, terms)
    }

    /// Like `create`, with `payer` depositing the asset (an auto-buy plan, for
    /// what it just bought). The order is the owner's alone: only the owner can
    /// cancel it, and everything it returns or buys goes to the owner.
    pub fn create_for(env: Env, payer: Address, owner: Address, terms: Terms) -> Result<u64, Error> {
        payer.require_auth();
        not_paused(&env)?;
        let now = env.ledger().timestamp();
        if terms.from == terms.to
            || terms.amount <= 0
            || terms.trigger <= 0
            || terms.max_slip_bps == 0
            || terms.max_slip_bps > MAX_SLIP_BPS
            || terms.deadline <= now
            || terms.deadline > now + MAX_SECS
        {
            return Err(Error::InvalidTerms);
        }
        let from = tradable(&env, &terms.from)?;
        tradable(&env, &terms.to)?;
        let before = bal(&env, &from.token);
        token::Client::new(&env, &from.token).transfer(&payer, &env.current_contract_address(), &terms.amount);
        if bal(&env, &from.token) - before != terms.amount {
            return Err(Error::DeliveryMismatch);
        }
        add_held(&env, &from.token, terms.amount);

        let id: u64 = get(&env, &Key::Next);
        env.storage().instance().set(&Key::Next, &(id + 1));
        env.storage().instance().extend_ttl(THRESHOLD, BUMP);
        SwitchCreated {
            order_id: id,
            owner: owner.clone(),
            from: terms.from.clone(),
            to: terms.to.clone(),
            amount: terms.amount,
        }
        .publish(&env);
        save(&env, &Order { id, owner, token: from.token.clone(), terms, status: Status::Open, created_at: now, usd: 0, fee: 0, received: 0, executed_at: 0 });
        check_solvent(&env, &from.token)?;
        Ok(id)
    }

    /// Take the deposit back. Works while paused.
    pub fn cancel(env: Env, id: u64) -> Result<i128, Error> {
        let o = load_open(&env, id)?;
        o.owner.require_auth();
        Self::give_back(&env, o, Status::Cancelled)
    }

    // ----- anyone ----------------------------------------------------------------

    /// After the deadline: send the deposit back to its owner. Works while paused.
    pub fn expire(env: Env, id: u64) -> Result<i128, Error> {
        let o = load_open(&env, id)?;
        if env.ledger().timestamp() < o.terms.deadline {
            return Err(Error::DeadlineNotPassed);
        }
        Self::give_back(&env, o, Status::Expired)
    }

    /// Make the switch. The caller picks only the venues and receives nothing.
    pub fn execute(env: Env, id: u64, sell_on: Address, buy_on: Address) -> Result<Order, Error> {
        not_paused(&env)?;
        let mut o = load_open(&env, id)?;
        let t = o.terms.clone();
        let now = env.ledger().timestamp();
        if now >= t.deadline {
            return Err(Error::DeadlinePassed);
        }
        let allowed: Map<Address, bool> = get(&env, &Key::Adapters);
        if !allowed.get(sell_on.clone()).unwrap_or(false) || !allowed.get(buy_on.clone()).unwrap_or(false) {
            return Err(Error::AdapterNotAllowed);
        }
        let (from, to) = (tradable(&env, &t.from)?, tradable(&env, &t.to)?);
        if from.token != o.token {
            return Err(Error::Disabled);
        }
        let registry = RegistryClient::new(&env, &get(&env, &Key::Registry));
        // both fail on a stale or disputed price: then nothing is traded
        let price = registry.spot_price(&t.from).price;
        let price_to = registry.spot_price(&t.to).price;
        if (t.above && price < t.trigger) || (!t.above && price > t.trigger) {
            return Err(Error::TriggerNotMet);
        }
        let usd: Address = get(&env, &Key::Settlement);
        let keep = BPS_DENOMINATOR - t.max_slip_bps as i128;
        let start = (bal(&env, &usd), bal(&env, &to.token));

        let worth = mul_div_ceil(t.amount, price, from.unit_scale())?;
        let money = swap(&env, &sell_on, &from.token, &usd, t.amount, mul_div_ceil(worth, keep, BPS_DENOMINATOR)?)?;
        let fee = mul_div_floor(money, get::<u32>(&env, &Key::FeeBps) as i128, BPS_DENOMINATOR)?;
        let money_in = money - fee;
        let fair = mul_div_ceil(money_in, to.unit_scale(), price_to)?;
        let out = swap(&env, &buy_on, &usd, &to.token, money_in, mul_div_ceil(fair, keep, BPS_DENOMINATOR)?)?;

        add_held(&env, &from.token, -t.amount);
        env.storage().instance().set(&Key::Fees, &(fees(&env) + fee));
        token::Client::new(&env, &to.token).transfer(&env.current_contract_address(), &o.owner, &out);
        if bal(&env, &usd) != start.0 + fee || bal(&env, &to.token) != start.1 {
            return Err(Error::DeliveryMismatch);
        }
        o.status = Status::Done;
        o.usd = money;
        o.fee = fee;
        o.received = out;
        o.executed_at = now;
        save(&env, &o);
        env.storage().instance().extend_ttl(THRESHOLD, BUMP);
        check_solvent(&env, &from.token)?;
        check_solvent(&env, &to.token)?;
        check_solvent(&env, &usd)?;
        SwitchDone { order_id: id, owner: o.owner.clone(), usd: money, fee, received: out }.publish(&env);
        Ok(o)
    }
}

impl AutoSwitch {
    fn give_back(env: &Env, mut o: Order, status: Status) -> Result<i128, Error> {
        let token = o.token.clone();
        o.status = status;
        save(env, &o);
        add_held(env, &token, -o.terms.amount);
        token::Client::new(env, &token).transfer(&env.current_contract_address(), &o.owner, &o.terms.amount);
        check_solvent(env, &token)?;
        SwitchReturned { order_id: o.id, status, amount: o.terms.amount }.publish(env);
        Ok(o.terms.amount)
    }
}
