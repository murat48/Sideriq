//! Shared gain: protection against a fall, paid for with a part of the rise.
//!
//! * `create`  the seller locks dollars, the most they can lose, and publishes the terms.
//! * `accept`  the owner locks the asset itself. No fee is paid by either side.
//! * `cancel`  the seller takes an offer back that nobody accepted.
//! * `settle`  anyone, after the date. Below the floor the owner receives the difference in dollars. Above
//!             `gain_from` the seller receives `share_bps` of the rise, never more than `max_gain`, in the asset
//!             at the settlement price. Everything else goes back to where it came from. If no valid price
//!             exists by `expiry + void_after`, both sides get exactly what they locked.
//! * `claim`   credited amounts are paid out; a failed transfer can be tried again and never pays twice.
//!
//! Safety properties
//! * No admin, no fee, not upgradeable: nobody can move or freeze locked funds or change terms.
//! * Both sides are fully collateralised. The seller owes at most `locked`; the owner owes at most
//!   share * (S - gain_from) / S of the asset, which is always less than the locked quantity.
//! * A fall and a rise exclude each other (`gain_from >= floor`).
//! * Only real-world assets, with the oracle rules snapshotted into the deal.
//! * Rounding is against the side that receives; solvency is asserted per token after every transfer.
#![no_std]

use sideriq_math::{mul_div_floor, required_collateral, settle_split, Payoff};
use sideriq_types::oracle::observe_at;
use sideriq_types::{AssetClass, OraclePolicy, RegistryClient, PRICE_DECIMALS};
use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, Address, Env, Symbol, Vec,
};

#[contracttype]
enum Key {
    Registry,
    Settlement,
    VoidAfter,
    Next,
    Deal(u64),
    /// Everything owed in this token: locked amounts and unclaimed credits.
    Owed(Address),
    /// (account, token)
    Credit(Address, Address),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    NotFound = 1,
    NotRwa = 2,
    OptionsDisabled = 3,
    InvalidTerms = 4,
    ExpiryTooFar = 5,
    CollateralCap = 6,
    MathError = 7,
    NotSeller = 8,
    NotOpen = 9,
    OfferExpired = 10,
    SelfDeal = 11,
    NotExpired = 12,
    AlreadyFinal = 13,
    AwaitingPrice = 14,
    NothingToClaim = 15,
    Insolvent = 16,
    TransferMismatch = 17,
}

/// What the seller offers. Prices are dollars per whole unit, 7 decimals.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Terms {
    pub instrument: Symbol,
    pub qty: i128,
    /// The seller pays for a fall below this price...
    pub floor: i128,
    /// ...down to this one; 0 covers the whole fall.
    pub low: i128,
    /// The seller shares in a rise above this price.
    pub gain_from: i128,
    pub share_bps: u32,
    /// The most the seller can earn, in dollars at the settlement price. The seller chooses it.
    pub max_gain: i128,
    pub expiry: u64,
    pub valid_until: u64,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Status {
    Open,
    Active,
    Settled,
    Voided,
    Cancelled,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Deal {
    pub id: u64,
    pub terms: Terms,
    pub seller: Address,
    pub owner: Option<Address>,
    pub token: Address,
    /// Dollars locked by the seller: the most they can lose.
    pub locked: i128,
    pub unit_scale: i128,
    pub oracle: OraclePolicy,
    pub void_after: u64,
    pub status: Status,
    pub created_at: u64,
    pub settle_price: i128,
    /// Dollars the owner received for a fall.
    pub to_owner: i128,
    /// Asset units the seller received for a rise.
    pub to_seller: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Created {
    #[topic]
    pub deal_id: u64,
    #[topic]
    pub seller: Address,
    pub terms: Terms,
    pub locked: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Accepted {
    #[topic]
    pub deal_id: u64,
    #[topic]
    pub owner: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Cancelled {
    #[topic]
    pub deal_id: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Settled {
    #[topic]
    pub deal_id: u64,
    pub settle_price: i128,
    pub to_owner: i128,
    pub to_seller: i128,
    pub voided: bool,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Claimed {
    #[topic]
    pub account: Address,
    #[topic]
    pub token: Address,
    pub to: Address,
    pub amount: i128,
}

const BUMP: u32 = 535_000;
const THRESHOLD: u32 = 100_000;
const MIN_TENOR_SECS: u64 = 300;
/// The owner always keeps at least half of a rise.
pub const MAX_SHARE_BPS: u32 = 5_000;

#[contract]
pub struct GainShare;

fn inst_get<V: soroban_sdk::TryFromVal<Env, soroban_sdk::Val>>(env: &Env, k: &Key) -> V {
    env.storage().instance().get(k).unwrap()
}

fn load(env: &Env, id: u64) -> Result<Deal, Error> {
    let k = Key::Deal(id);
    let s = env.storage().persistent();
    let d: Deal = s.get(&k).ok_or(Error::NotFound)?;
    s.extend_ttl(&k, THRESHOLD, BUMP);
    Ok(d)
}

fn persist<V: soroban_sdk::IntoVal<Env, soroban_sdk::Val>>(env: &Env, k: &Key, v: &V) {
    env.storage().persistent().set(k, v);
    env.storage().persistent().extend_ttl(k, THRESHOLD, BUMP);
}

fn save(env: &Env, d: &Deal) {
    persist(env, &Key::Deal(d.id), d);
}

fn owed(env: &Env, t: &Address) -> i128 {
    env.storage().persistent().get(&Key::Owed(t.clone())).unwrap_or(0)
}

fn assert_solvent(env: &Env, t: &Address) -> Result<(), Error> {
    if token::Client::new(env, t).balance(&env.current_contract_address()) < owed(env, t) {
        return Err(Error::Insolvent);
    }
    Ok(())
}

/// Takes exactly `amount` from `from` and counts it as owed.
fn pull(env: &Env, t: &Address, from: &Address, amount: i128) -> Result<(), Error> {
    let c = token::Client::new(env, t);
    let me = env.current_contract_address();
    let before = c.balance(&me);
    c.transfer(from, &me, &amount);
    if c.balance(&me) - before != amount {
        return Err(Error::TransferMismatch);
    }
    persist(env, &Key::Owed(t.clone()), &(owed(env, t) + amount));
    assert_solvent(env, t)
}

/// Pays out and stops owing it. State is written before the transfer; a failed transfer reverts everything.
fn push(env: &Env, t: &Address, to: &Address, amount: i128) -> Result<(), Error> {
    persist(env, &Key::Owed(t.clone()), &(owed(env, t) - amount));
    token::Client::new(env, t).transfer(&env.current_contract_address(), to, &amount);
    assert_solvent(env, t)
}

fn credit(env: &Env, who: &Address, t: &Address, amount: i128) {
    if amount > 0 {
        let k = Key::Credit(who.clone(), t.clone());
        let cur: i128 = env.storage().persistent().get(&k).unwrap_or(0);
        persist(env, &k, &(cur + amount));
    }
}

fn payoff(t: &Terms) -> Payoff {
    if t.low == 0 {
        Payoff::Put { strike: t.floor }
    } else {
        Payoff::PutSpread { strike_high: t.floor, strike_low: t.low }
    }
}

fn math<T>(r: Result<T, sideriq_math::MathError>) -> Result<T, Error> {
    r.map_err(|_| Error::MathError)
}

fn settle_from(d: &Deal) -> u64 {
    let slowest = d.oracle.feeds.iter().map(|f| f.resolution as u64).max().unwrap_or(0);
    d.terms.expiry + 2 * slowest
}

/// Asset units the seller earns at `price`: a share of the rise, capped, rounded down.
fn gain_units(d: &Deal, price: i128) -> Result<i128, Error> {
    let t = &d.terms;
    if price <= t.gain_from {
        return Ok(0);
    }
    let rise = math(mul_div_floor(t.qty, price - t.gain_from, d.unit_scale))?;
    let share = math(mul_div_floor(rise, t.share_bps as i128, 10_000))?.min(t.max_gain);
    Ok(math(mul_div_floor(share, d.unit_scale, price))?.min(t.qty))
}

#[contractimpl]
impl GainShare {
    pub fn __constructor(env: Env, registry: Address, void_after: u64) {
        let settlement = RegistryClient::new(&env, &registry).settlement_token();
        let s = env.storage().instance();
        s.set(&Key::Registry, &registry);
        s.set(&Key::Settlement, &settlement);
        s.set(&Key::VoidAfter, &void_after);
        s.set(&Key::Next, &1u64);
    }

    // ----- views -------------------------------------------------------------

    /// (registry, settlement token, void_after)
    pub fn config(env: Env) -> (Address, Address, u64) {
        (inst_get(&env, &Key::Registry), inst_get(&env, &Key::Settlement), inst_get(&env, &Key::VoidAfter))
    }

    pub fn count(env: Env) -> u64 {
        inst_get::<u64>(&env, &Key::Next) - 1
    }

    pub fn deal(env: Env, deal_id: u64) -> Result<Deal, Error> {
        load(&env, deal_id)
    }

    /// Existing deals with ids in [start, start + limit), at most 50.
    pub fn deals(env: Env, start: u64, limit: u32) -> Vec<Deal> {
        let next: u64 = inst_get(&env, &Key::Next);
        let start = start.max(1);
        let mut out = Vec::new(&env);
        for id in start..start.saturating_add(limit.min(50) as u64).min(next) {
            if let Some(d) = env.storage().persistent().get::<_, Deal>(&Key::Deal(id)) {
                out.push_back(d);
            }
        }
        out
    }

    pub fn credit(env: Env, account: Address, token: Address) -> i128 {
        env.storage().persistent().get(&Key::Credit(account, token)).unwrap_or(0)
    }

    /// (balance, owed) in one token. The balance must never be the smaller one.
    pub fn solvency(env: Env, token: Address) -> (i128, i128) {
        (token::Client::new(&env, &token).balance(&env.current_contract_address()), owed(&env, &token))
    }

    /// Earliest time `settle` may be called.
    pub fn settle_after(env: Env, deal_id: u64) -> Result<u64, Error> {
        Ok(settle_from(&load(&env, deal_id)?))
    }

    // ----- seller ------------------------------------------------------------

    pub fn create(env: Env, seller: Address, terms: Terms) -> Result<u64, Error> {
        seller.require_auth();
        let inst = RegistryClient::new(&env, &inst_get(&env, &Key::Registry)).instrument(&terms.instrument);
        if inst.class != AssetClass::Rwa {
            return Err(Error::NotRwa);
        }
        if !inst.options_enabled {
            return Err(Error::OptionsDisabled);
        }
        let now = env.ledger().timestamp();
        let t = &terms;
        if t.qty <= 0
            || t.low < 0
            || payoff(t).validate().is_err()
            || t.gain_from < t.floor
            || t.share_bps == 0
            || t.share_bps > MAX_SHARE_BPS
            || t.max_gain <= 0
            || t.valid_until <= now
            || t.valid_until > t.expiry
            || t.expiry < now + MIN_TENOR_SECS
        {
            return Err(Error::InvalidTerms);
        }
        if t.expiry - now > inst.max_expiry_secs {
            return Err(Error::ExpiryTooFar);
        }
        let unit_scale = inst.unit_scale();
        let locked = math(required_collateral(&payoff(t), t.qty, unit_scale))?;
        if locked > inst.max_option_collateral {
            return Err(Error::CollateralCap);
        }
        pull(&env, &inst_get(&env, &Key::Settlement), &seller, locked)?;
        let id: u64 = inst_get(&env, &Key::Next);
        env.storage().instance().set(&Key::Next, &(id + 1));
        env.storage().instance().extend_ttl(THRESHOLD, BUMP);
        save(
            &env,
            &Deal {
                id,
                terms: terms.clone(),
                seller: seller.clone(),
                owner: None,
                token: inst.token.clone(),
                locked,
                unit_scale,
                oracle: inst.oracle.clone(),
                void_after: inst_get(&env, &Key::VoidAfter),
                status: Status::Open,
                created_at: now,
                settle_price: 0,
                to_owner: 0,
                to_seller: 0,
            },
        );
        Created { deal_id: id, seller, terms, locked }.publish(&env);
        Ok(id)
    }

    /// The seller takes back an offer nobody accepted.
    pub fn cancel(env: Env, seller: Address, deal_id: u64) -> Result<i128, Error> {
        seller.require_auth();
        let mut d = load(&env, deal_id)?;
        if d.seller != seller {
            return Err(Error::NotSeller);
        }
        if d.status != Status::Open {
            return Err(Error::NotOpen);
        }
        d.status = Status::Cancelled;
        save(&env, &d);
        push(&env, &inst_get(&env, &Key::Settlement), &seller, d.locked)?;
        Cancelled { deal_id }.publish(&env);
        Ok(d.locked)
    }

    // ----- owner of the asset --------------------------------------------------

    /// Accepts the whole offer at its published terms and locks the asset.
    pub fn accept(env: Env, owner: Address, deal_id: u64) -> Result<Deal, Error> {
        owner.require_auth();
        let mut d = load(&env, deal_id)?;
        if d.status != Status::Open {
            return Err(Error::NotOpen);
        }
        if env.ledger().timestamp() >= d.terms.valid_until {
            return Err(Error::OfferExpired);
        }
        if d.seller == owner {
            return Err(Error::SelfDeal);
        }
        if !RegistryClient::new(&env, &inst_get(&env, &Key::Registry)).instrument(&d.terms.instrument).options_enabled {
            return Err(Error::OptionsDisabled);
        }
        d.status = Status::Active;
        d.owner = Some(owner.clone());
        save(&env, &d);
        pull(&env, &d.token, &owner, d.terms.qty)?;
        Accepted { deal_id, owner }.publish(&env);
        Ok(d)
    }

    // ----- the end -------------------------------------------------------------

    /// Permissionless. The price is the oracle's record at the date; the caller cannot choose it.
    pub fn settle(env: Env, deal_id: u64) -> Result<Deal, Error> {
        let mut d = load(&env, deal_id)?;
        let owner = match (d.status, &d.owner) {
            (Status::Active, Some(o)) => o.clone(),
            (Status::Open, _) => return Err(Error::NotOpen),
            _ => return Err(Error::AlreadyFinal),
        };
        let now = env.ledger().timestamp();
        if now < settle_from(&d) {
            return Err(Error::NotExpired);
        }
        match observe_at(&env, &d.oracle, PRICE_DECIMALS, d.terms.expiry) {
            Ok(obs) => {
                let (fall, _) = math(settle_split(&payoff(&d.terms), d.terms.qty, obs.price, d.unit_scale, d.locked))?;
                d.settle_price = obs.price;
                d.to_owner = fall;
                d.to_seller = gain_units(&d, obs.price)?;
                d.status = Status::Settled;
            }
            Err(_) if now < d.terms.expiry.saturating_add(d.void_after) => return Err(Error::AwaitingPrice),
            Err(_) => d.status = Status::Voided,
        }
        save(&env, &d);
        let usd: Address = inst_get(&env, &Key::Settlement);
        credit(&env, &owner, &usd, d.to_owner);
        credit(&env, &d.seller, &usd, d.locked - d.to_owner);
        credit(&env, &d.seller, &d.token, d.to_seller);
        credit(&env, &owner, &d.token, d.terms.qty - d.to_seller);
        assert_solvent(&env, &usd)?;
        assert_solvent(&env, &d.token)?;
        Settled {
            deal_id,
            settle_price: d.settle_price,
            to_owner: d.to_owner,
            to_seller: d.to_seller,
            voided: d.status == Status::Voided,
        }
        .publish(&env);
        Ok(d)
    }

    /// Pays an account's credit to itself. Permissionless.
    pub fn claim(env: Env, account: Address, token: Address) -> Result<i128, Error> {
        Self::pay(&env, &account, &token, &account)
    }

    /// Pays an account's credit to another address.
    pub fn claim_to(env: Env, account: Address, token: Address, to: Address) -> Result<i128, Error> {
        account.require_auth();
        Self::pay(&env, &account, &token, &to)
    }
}

impl GainShare {
    fn pay(env: &Env, account: &Address, t: &Address, to: &Address) -> Result<i128, Error> {
        let k = Key::Credit(account.clone(), t.clone());
        let amount: i128 = env.storage().persistent().get(&k).unwrap_or(0);
        if amount == 0 {
            return Err(Error::NothingToClaim);
        }
        env.storage().persistent().remove(&k);
        push(env, t, to, amount)?;
        Claimed { account: account.clone(), token: t.clone(), to: to.clone(), amount }.publish(env);
        Ok(amount)
    }
}

#[cfg(test)]
mod test;
