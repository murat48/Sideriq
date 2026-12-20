//! SIDERIQ Order & Execution Engine (TradingEngine + ProtectedOrderEngine).
//!
//! Orders are escrowed in this contract and can be executed by anyone (a
//! keeper, the owner, the gateway) but only when every constraint the owner
//! signed is satisfied on-chain at execution time. A keeper chooses *which*
//! allowlisted adapter and *which* option offer to use; it cannot change the
//! economics: limit price, min-out, max premium, payoff, expiry window and
//! deadline are enforced here.
//!
//! Universal Protected Order: the spot purchase (via an allowlisted adapter)
//! and the option fill (via the OptionsMarket) run inside one contract
//! invocation, so they are one Stellar transaction. If either leg fails the
//! whole invocation reverts: no partial buy, no orphaned premium.
//!
//! Refunds always go to the order owner on Stellar (the canonical execution
//! chain). Cross-chain withdrawal is a separate, separately-quoted action.
//! The engine is intentionally NOT upgradeable and has no admin withdrawal.
#![no_std]

use sideriq_math::{buy_within_limit, sell_within_limit};
use sideriq_types::{
    AssetClass, OptionsClient, PayoffKind, RegistryClient, SwapAdapterClient,
};
use soroban_sdk::auth::{ContractContext, InvokerContractAuthEntry, SubContractInvocation};
use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, vec, Address,
    BytesN, Env, IntoVal, Map, Symbol, Val, Vec,
};

#[contracttype]
enum Key {
    Admin,
    Registry,
    Options,
    Settlement,
    Adapters,
    Gateway,
    Paused,
    NextOrder,
    Order(u64),
    Result(u64),
    Escrowed(Address),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProtectedTerms {
    /// Settlement units spent on the spot leg (exact-in).
    pub spot_amount_in: i128,
    /// Minimum underlying base units received from the spot leg.
    pub min_qty_out: i128,
    /// Maximum effective price per whole unit (settlement units).
    pub limit_price: i128,
    /// Exact payoff the protection must have (put or capped put spread).
    pub payoff: PayoffKind,
    /// Underlying base units to protect (<= min_qty_out).
    pub protect_qty: i128,
    /// Maximum all-in premium for the option leg (settlement units).
    pub max_premium: i128,
    /// Acceptable option expiry window.
    pub expiry_min: u64,
    pub expiry_max: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum OrderKind {
    /// Spend `amount` settlement on the instrument.
    Buy(i128, i128, i128), // (amount_in, limit_price, min_out)
    /// Sell `amount` of the instrument for settlement.
    Sell(i128, i128, i128), // (amount_in, limit_price, min_out)
    /// Sell `amount` when the reference price is at or below trigger.
    /// A trigger, not a guaranteed exit price: min_out still applies.
    StopLoss(i128, i128, i128), // (amount_in, trigger_price, min_out)
    Protected(ProtectedTerms),
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum OrderStatus {
    Open,
    Executed,
    Cancelled,
    Expired,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ExecResult {
    pub adapter: Address,
    pub spent: i128,
    pub received: i128,
    pub option_position: u64,
    pub premium: i128,
    pub refunded: i128,
    pub executed_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Order {
    pub id: u64,
    pub owner: Address,
    pub instrument: Symbol,
    pub kind: OrderKind,
    pub escrow_token: Address,
    pub escrow_amount: i128,
    pub deadline: u64,
    pub status: OrderStatus,
    pub created_at: u64,
    /// Cross-chain origin (gateway order id) if any.
    pub remote_ref: Option<BytesN<32>>,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    Paused = 1,
    NotFound = 2,
    NotOwner = 3,
    NotOpen = 4,
    DeadlinePassed = 5,
    DeadlineNotPassed = 6,
    InvalidTerms = 7,
    SpotDisabled = 8,
    AdapterNotAllowed = 9,
    LimitNotMet = 10,
    MinOutNotMet = 11,
    TriggerNotMet = 12,
    OfferMismatch = 13,
    PremiumAboveMax = 14,
    DeliveryMismatch = 15,
    NotRwa = 16,
    MathError = 17,
    NotGateway = 18,
    EscrowMismatch = 19,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OrderCreated {
    #[topic]
    pub order_id: u64,
    #[topic]
    pub owner: Address,
    pub instrument: Symbol,
    pub escrow_token: Address,
    pub escrow_amount: i128,
    pub deadline: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OrderExecuted {
    #[topic]
    pub order_id: u64,
    #[topic]
    pub owner: Address,
    pub spent: i128,
    pub received: i128,
    pub option_position: u64,
    pub premium: i128,
    pub refunded: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OrderClosed {
    #[topic]
    pub order_id: u64,
    pub status: OrderStatus,
    pub refunded: i128,
}

const BUMP: u32 = 535_000;
const THRESHOLD: u32 = 100_000;

#[contract]
pub struct OrderEngine;

fn get<V: soroban_sdk::TryFromVal<Env, Val>>(env: &Env, k: &Key) -> V {
    env.storage().instance().get(k).unwrap()
}

fn load(env: &Env, id: u64) -> Result<Order, Error> {
    let k = Key::Order(id);
    let s = env.storage().persistent();
    let o: Order = s.get(&k).ok_or(Error::NotFound)?;
    s.extend_ttl(&k, THRESHOLD, BUMP);
    Ok(o)
}

fn save(env: &Env, o: &Order) {
    let k = Key::Order(o.id);
    env.storage().persistent().set(&k, o);
    env.storage().persistent().extend_ttl(&k, THRESHOLD, BUMP);
}

fn escrowed(env: &Env, t: &Address) -> i128 {
    env.storage().instance().get(&Key::Escrowed(t.clone())).unwrap_or(0)
}

fn set_escrowed(env: &Env, t: &Address, v: i128) {
    env.storage().instance().set(&Key::Escrowed(t.clone()), &v);
}

fn not_paused(env: &Env) -> Result<(), Error> {
    if env.storage().instance().get(&Key::Paused).unwrap_or(false) {
        Err(Error::Paused)
    } else {
        Ok(())
    }
}

/// Pre-authorise `token.transfer(this, to, amount)` for the next sub-call.
fn authorize_transfer(env: &Env, token: &Address, to: &Address, amount: i128) {
    let me = env.current_contract_address();
    let args: Vec<Val> = vec![env, me.into_val(env), to.into_val(env), amount.into_val(env)];
    env.authorize_as_current_contract(vec![
        env,
        InvokerContractAuthEntry::Contract(SubContractInvocation {
            context: ContractContext {
                contract: token.clone(),
                fn_name: Symbol::new(env, "transfer"),
                args,
            },
            sub_invocations: vec![env],
        }),
    ]);
}

fn bal(env: &Env, t: &Address, who: &Address) -> i128 {
    token::Client::new(env, t).balance(who)
}

/// Spot leg through an allowlisted adapter; returns (spent, received) as
/// measured by this contract's balance changes, not as claimed by the adapter.
fn swap(
    env: &Env,
    adapter: &Address,
    token_in: &Address,
    token_out: &Address,
    amount_in: i128,
    min_out: i128,
) -> Result<(i128, i128), Error> {
    let adapters: Map<Address, bool> = get(env, &Key::Adapters);
    if !adapters.get(adapter.clone()).unwrap_or(false) {
        return Err(Error::AdapterNotAllowed);
    }
    let me = env.current_contract_address();
    let in_before = bal(env, token_in, &me);
    let out_before = bal(env, token_out, &me);
    authorize_transfer(env, token_in, adapter, amount_in);
    SwapAdapterClient::new(env, adapter).swap_exact_in(&me, token_in, token_out, &amount_in, &min_out, &me);
    let spent = in_before - bal(env, token_in, &me);
    let received = bal(env, token_out, &me) - out_before;
    if spent != amount_in {
        return Err(Error::DeliveryMismatch);
    }
    if received < min_out || received <= 0 {
        return Err(Error::MinOutNotMet);
    }
    Ok((spent, received))
}

fn validate_kind(kind: &OrderKind) -> Result<(), Error> {
    match kind {
        OrderKind::Buy(a, l, m) | OrderKind::Sell(a, l, m) | OrderKind::StopLoss(a, l, m) => {
            if *a <= 0 || *l <= 0 || *m <= 0 {
                return Err(Error::InvalidTerms);
            }
        }
        OrderKind::Protected(t) => {
            if t.spot_amount_in <= 0
                || t.min_qty_out <= 0
                || t.limit_price <= 0
                || t.protect_qty <= 0
                || t.protect_qty > t.min_qty_out
                || t.max_premium <= 0
                || t.expiry_min > t.expiry_max
                || t.payoff.to_math().validate().is_err()
            {
                return Err(Error::InvalidTerms);
            }
        }
    }
    Ok(())
}

#[contractimpl]
impl OrderEngine {
    pub fn __constructor(env: Env, admin: Address, registry: Address, options: Address, adapters: Vec<Address>) {
        let settlement = RegistryClient::new(&env, &registry).settlement_token();
        let mut m: Map<Address, bool> = Map::new(&env);
        for a in adapters.iter() {
            m.set(a, true);
        }
        let s = env.storage().instance();
        s.set(&Key::Admin, &admin);
        s.set(&Key::Registry, &registry);
        s.set(&Key::Options, &options);
        s.set(&Key::Settlement, &settlement);
        s.set(&Key::Adapters, &m);
        s.set(&Key::NextOrder, &1u64);
    }

    // ----- admin: venue allowlist and pause (cannot touch escrow) -------------

    pub fn set_adapter(env: Env, adapter: Address, allowed: bool) {
        get::<Address>(&env, &Key::Admin).require_auth();
        let mut m: Map<Address, bool> = get(&env, &Key::Adapters);
        m.set(adapter, allowed);
        env.storage().instance().set(&Key::Adapters, &m);
    }

    pub fn set_gateway(env: Env, gateway: Address) {
        get::<Address>(&env, &Key::Admin).require_auth();
        env.storage().instance().set(&Key::Gateway, &gateway);
    }

    pub fn set_paused(env: Env, paused: bool) {
        get::<Address>(&env, &Key::Admin).require_auth();
        env.storage().instance().set(&Key::Paused, &paused);
    }

    // ----- views ----------------------------------------------------------------

    pub fn order(env: Env, id: u64) -> Result<Order, Error> {
        load(&env, id)
    }

    pub fn order_result(env: Env, id: u64) -> Option<ExecResult> {
        env.storage().persistent().get(&Key::Result(id))
    }

    pub fn order_count(env: Env) -> u64 {
        get::<u64>(&env, &Key::NextOrder) - 1
    }

    pub fn adapters(env: Env) -> Map<Address, bool> {
        get(&env, &Key::Adapters)
    }

    pub fn config(env: Env) -> (Address, Address, Address, Address, Option<Address>, bool) {
        (
            get(&env, &Key::Admin),
            get(&env, &Key::Registry),
            get(&env, &Key::Options),
            get(&env, &Key::Settlement),
            env.storage().instance().get(&Key::Gateway),
            env.storage().instance().get(&Key::Paused).unwrap_or(false),
        )
    }

    /// (engine balance, total escrow owed) for a token. Balance >= escrow.
    pub fn solvency(env: Env, token: Address) -> (i128, i128) {
        (bal(&env, &token, &env.current_contract_address()), escrowed(&env, &token))
    }

    // ----- order lifecycle -----------------------------------------------------

    /// Escrow funds for an order. `payer` funds it, `owner` controls it and
    /// receives every output and refund.
    pub fn create_order(
        env: Env,
        payer: Address,
        owner: Address,
        instrument: Symbol,
        kind: OrderKind,
        deadline: u64,
    ) -> Result<u64, Error> {
        payer.require_auth();
        Self::create(&env, &payer, &owner, instrument, kind, deadline, None)
    }

    /// Used by the gateway after it has verified destination funding for an
    /// authenticated cross-chain intent. The gateway pays the escrow.
    pub fn create_remote_order(
        env: Env,
        owner: Address,
        instrument: Symbol,
        kind: OrderKind,
        deadline: u64,
        remote_ref: BytesN<32>,
    ) -> Result<u64, Error> {
        let gw: Address = env.storage().instance().get(&Key::Gateway).ok_or(Error::NotGateway)?;
        gw.require_auth();
        Self::create(&env, &gw, &owner, instrument, kind, deadline, Some(remote_ref))
    }

    /// Execute an open order if, and only if, all its constraints hold now.
    /// `offer_id` is required for Protected orders and ignored otherwise.
    pub fn execute(env: Env, order_id: u64, adapter: Address, offer_id: Option<u64>) -> Result<ExecResult, Error> {
        not_paused(&env)?;
        let mut o = load(&env, order_id)?;
        if o.status != OrderStatus::Open {
            return Err(Error::NotOpen);
        }
        let now = env.ledger().timestamp();
        if now > o.deadline {
            return Err(Error::DeadlinePassed);
        }
        let registry = RegistryClient::new(&env, &get(&env, &Key::Registry));
        let inst = registry.instrument(&o.instrument);
        if !inst.spot_enabled {
            return Err(Error::SpotDisabled);
        }
        let usd: Address = get(&env, &Key::Settlement);
        let scale = inst.unit_scale();
        let me = env.current_contract_address();

        let mut res = ExecResult {
            adapter: adapter.clone(),
            spent: 0,
            received: 0,
            option_position: 0,
            premium: 0,
            refunded: 0,
            executed_at: now,
        };

        // release escrow accounting first; every path below pays out all of it
        set_escrowed(&env, &o.escrow_token, escrowed(&env, &o.escrow_token) - o.escrow_amount);

        match o.kind.clone() {
            OrderKind::Buy(amount_in, limit, min_out) => {
                let (spent, got) = swap(&env, &adapter, &usd, &inst.token, amount_in, min_out)?;
                if !buy_within_limit(spent, got, limit, scale).map_err(|_| Error::MathError)? {
                    return Err(Error::LimitNotMet);
                }
                token::Client::new(&env, &inst.token).transfer(&me, &o.owner, &got);
                res.spent = spent;
                res.received = got;
            }
            OrderKind::Sell(amount_in, limit, min_out) => {
                let (spent, got) = swap(&env, &adapter, &inst.token, &usd, amount_in, min_out)?;
                if !sell_within_limit(spent, got, limit, scale).map_err(|_| Error::MathError)? {
                    return Err(Error::LimitNotMet);
                }
                token::Client::new(&env, &usd).transfer(&me, &o.owner, &got);
                res.spent = spent;
                res.received = got;
            }
            OrderKind::StopLoss(amount_in, trigger, min_out) => {
                let p = registry.spot_price(&o.instrument);
                if p.price > trigger {
                    return Err(Error::TriggerNotMet);
                }
                let (spent, got) = swap(&env, &adapter, &inst.token, &usd, amount_in, min_out)?;
                token::Client::new(&env, &usd).transfer(&me, &o.owner, &got);
                res.spent = spent;
                res.received = got;
            }
            OrderKind::Protected(t) => {
                if inst.class != AssetClass::Rwa {
                    return Err(Error::NotRwa);
                }
                let offer_id = offer_id.ok_or(Error::OfferMismatch)?;
                let options_addr: Address = get(&env, &Key::Options);
                let options = OptionsClient::new(&env, &options_addr);
                let offer = options.offer(&offer_id);
                if offer.instrument != o.instrument
                    || offer.payoff != t.payoff
                    || offer.expiry < t.expiry_min
                    || offer.expiry > t.expiry_max
                {
                    return Err(Error::OfferMismatch);
                }
                // leg 1: spot purchase
                let (spent, got) = swap(&env, &adapter, &usd, &inst.token, t.spot_amount_in, t.min_qty_out)?;
                if !buy_within_limit(spent, got, t.limit_price, scale).map_err(|_| Error::MathError)? {
                    return Err(Error::LimitNotMet);
                }
                // leg 2: protection, paid from the same escrow
                let (premium, _fee) = options.quote_fill(&offer_id, &t.protect_qty);
                if premium > t.max_premium {
                    return Err(Error::PremiumAboveMax);
                }
                let usd_before = bal(&env, &usd, &me);
                authorize_transfer(&env, &usd, &options_addr, premium);
                let pos = options.fill_offer(&me, &o.owner, &offer_id, &t.protect_qty, &t.max_premium);
                if usd_before - bal(&env, &usd, &me) != pos.premium_paid || pos.premium_paid != premium {
                    return Err(Error::DeliveryMismatch);
                }
                // deliver the underlying and refund the unused premium budget
                token::Client::new(&env, &inst.token).transfer(&me, &o.owner, &got);
                let refund = o.escrow_amount - spent - premium;
                if refund > 0 {
                    token::Client::new(&env, &usd).transfer(&me, &o.owner, &refund);
                }
                res.spent = spent;
                res.received = got;
                res.option_position = pos.id;
                res.premium = premium;
                res.refunded = refund;
            }
        }

        // Buy/Sell/Stop escrow exactly amount_in, so nothing is left over.
        o.status = OrderStatus::Executed;
        save(&env, &o);
        let rk = Key::Result(order_id);
        env.storage().persistent().set(&rk, &res);
        env.storage().persistent().extend_ttl(&rk, THRESHOLD, BUMP);
        Self::check_solvent(&env, &o.escrow_token)?;
        OrderExecuted {
            order_id,
            owner: o.owner.clone(),
            spent: res.spent,
            received: res.received,
            option_position: res.option_position,
            premium: res.premium,
            refunded: res.refunded,
        }
        .publish(&env);
        Ok(res)
    }

    /// One-call Universal Protected Order for a user already funded on
    /// Stellar: escrow + spot + option, atomically.
    pub fn protected_buy(
        env: Env,
        owner: Address,
        instrument: Symbol,
        terms: ProtectedTerms,
        adapter: Address,
        offer_id: u64,
        deadline: u64,
    ) -> Result<ExecResult, Error> {
        owner.require_auth();
        let id = Self::create(&env, &owner, &owner, instrument, OrderKind::Protected(terms), deadline, None)?;
        Self::execute(env, id, adapter, Some(offer_id))
    }

    /// Owner cancels an open order; escrow returns to the owner. Works while paused.
    pub fn cancel(env: Env, owner: Address, order_id: u64) -> Result<i128, Error> {
        owner.require_auth();
        let o = load(&env, order_id)?;
        if o.owner != owner {
            return Err(Error::NotOwner);
        }
        Self::close(&env, o, OrderStatus::Cancelled)
    }

    /// The gateway relays an authenticated cross-chain cancel request for a
    /// remote order. Escrow still returns to the Stellar owner, never to the
    /// gateway, so a spoofed cancel can at most return the owner's funds.
    /// Whichever of cancel/execute lands first on Stellar wins; the source
    /// chain learns the outcome from an acknowledgement and never refunds on
    /// a timeout.
    pub fn gateway_cancel(env: Env, order_id: u64) -> Result<i128, Error> {
        let gw: Address = env.storage().instance().get(&Key::Gateway).ok_or(Error::NotGateway)?;
        gw.require_auth();
        let o = load(&env, order_id)?;
        if o.remote_ref.is_none() {
            return Err(Error::NotGateway);
        }
        Self::close(&env, o, OrderStatus::Cancelled)
    }

    /// Anyone may close an order past its deadline; escrow returns to owner.
    pub fn expire(env: Env, order_id: u64) -> Result<i128, Error> {
        let o = load(&env, order_id)?;
        if env.ledger().timestamp() <= o.deadline {
            return Err(Error::DeadlineNotPassed);
        }
        Self::close(&env, o, OrderStatus::Expired)
    }
}

impl OrderEngine {
    fn create(
        env: &Env,
        payer: &Address,
        owner: &Address,
        instrument: Symbol,
        kind: OrderKind,
        deadline: u64,
        remote_ref: Option<BytesN<32>>,
    ) -> Result<u64, Error> {
        not_paused(env)?;
        validate_kind(&kind)?;
        let now = env.ledger().timestamp();
        if deadline <= now {
            return Err(Error::DeadlinePassed);
        }
        let registry = RegistryClient::new(env, &get(env, &Key::Registry));
        let inst = registry.instrument(&instrument);
        if !inst.spot_enabled {
            return Err(Error::SpotDisabled);
        }
        let usd: Address = get(env, &Key::Settlement);
        let (escrow_token, amount) = match &kind {
            OrderKind::Buy(a, _, _) => (usd, *a),
            OrderKind::Sell(a, _, _) | OrderKind::StopLoss(a, _, _) => (inst.token.clone(), *a),
            OrderKind::Protected(t) => {
                if inst.class != AssetClass::Rwa {
                    return Err(Error::NotRwa);
                }
                (usd, t.spot_amount_in.checked_add(t.max_premium).ok_or(Error::MathError)?)
            }
        };
        let me = env.current_contract_address();
        let before = bal(env, &escrow_token, &me);
        token::Client::new(env, &escrow_token).transfer(payer, &me, &amount);
        if bal(env, &escrow_token, &me) - before != amount {
            return Err(Error::EscrowMismatch);
        }
        set_escrowed(env, &escrow_token, escrowed(env, &escrow_token) + amount);

        let id: u64 = get(env, &Key::NextOrder);
        env.storage().instance().set(&Key::NextOrder, &(id + 1));
        env.storage().instance().extend_ttl(THRESHOLD, BUMP);
        let o = Order {
            id,
            owner: owner.clone(),
            instrument: instrument.clone(),
            kind,
            escrow_token: escrow_token.clone(),
            escrow_amount: amount,
            deadline,
            status: OrderStatus::Open,
            created_at: now,
            remote_ref,
        };
        save(env, &o);
        OrderCreated {
            order_id: id,
            owner: owner.clone(),
            instrument,
            escrow_token,
            escrow_amount: amount,
            deadline,
        }
        .publish(env);
        Ok(id)
    }

    fn close(env: &Env, mut o: Order, status: OrderStatus) -> Result<i128, Error> {
        if o.status != OrderStatus::Open {
            return Err(Error::NotOpen);
        }
        o.status = status;
        save(env, &o);
        set_escrowed(env, &o.escrow_token, escrowed(env, &o.escrow_token) - o.escrow_amount);
        token::Client::new(env, &o.escrow_token).transfer(&env.current_contract_address(), &o.owner, &o.escrow_amount);
        Self::check_solvent(env, &o.escrow_token)?;
        OrderClosed { order_id: o.id, status, refunded: o.escrow_amount }.publish(env);
        Ok(o.escrow_amount)
    }

    fn check_solvent(env: &Env, t: &Address) -> Result<(), Error> {
        if bal(env, t, &env.current_contract_address()) < escrowed(env, t) {
            return Err(Error::EscrowMismatch);
        }
        Ok(())
    }
}

#[cfg(test)]
mod test;
