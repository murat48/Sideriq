//! Shared gain: protection against a fall, paid for with a part of the rise.
//!
//! * `create`  the owner locks an asset and publishes four percentages: the first part of a fall they carry alone
//!             (`loss_bps`), the part of the rest of a fall the other side pays (`cover_bps`), the first part of a rise
//!             they keep alone (`keep_bps`) and the part of the rest of a rise the other side gets (`share_bps`).
//!             "At most 10% lost" is cover 100%; "half and half, always" is loss 0, cover 50%, keep 0, share 50%.
//! * `accept`  somebody else takes the risk. The guarded reference price of that moment becomes the start price,
//!             and they lock enough dollars to pay their part of any fall, down to a price of zero. No fee on either side.
//! * `cancel`  the owner takes back a listing nobody accepted.
//! * `settle`  anyone, after the date. Below the floor the owner receives the difference in dollars. Above
//!             `gain_from` the seller receives `share_bps` of the rise, in the asset at the settlement price.
//!             Everything else goes back to where it came from. If no valid price exists by
//!             `expiry + void_after`, both sides get exactly what they locked.
//! * `claim`   credited amounts are paid out; a failed transfer can be tried again and never pays twice.
//!
//! Safety properties
//! * No admin, no fee, not upgradeable: nobody can move or freeze locked funds or change terms.
//! * A listing is in percent, so it cannot go stale: nobody gains by waiting for the price to move first.
//! * Both sides are fully collateralised. The seller owes at most `locked`; the owner owes at most
//!   share * (S - gain_from) / S of the asset, which is always less than the locked quantity.
//! * A fall and a rise exclude each other (`gain_from >= start >= floor`).
//! * Only real-world assets, with the oracle rules snapshotted into the listing.
//! * Rounding is against the side that receives; solvency is asserted per token after every transfer.
#![no_std]

use sideriq_math::{mul_div_ceil, mul_div_floor, payout, required_collateral, Payoff};
use sideriq_types::oracle::{observe_at, observe_spot};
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
    NotOwner = 8,
    NotOpen = 9,
    OfferExpired = 10,
    SelfDeal = 11,
    NotExpired = 12,
    AlreadyFinal = 13,
    AwaitingPrice = 14,
    NothingToClaim = 15,
    Insolvent = 16,
    TransferMismatch = 17,
    /// The seller would have to lock more than they agreed to.
    LockAboveMax = 18,
    /// The oracle guard has no valid price now, so a deal cannot start.
    NoPrice = 19,
}

/// What the owner asks for, relative to the price at which somebody accepts.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Terms {
    pub instrument: Symbol,
    pub qty: i128,
    /// The first part of a fall, which the owner carries alone.
    pub loss_bps: u32,
    /// The other side's part of a fall beyond that; 10 000 limits the owner's loss.
    pub cover_bps: u32,
    /// The first part of a rise, which the owner keeps alone.
    pub keep_bps: u32,
    /// The seller's part of a rise beyond that.
    pub share_bps: u32,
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
    pub owner: Address,
    pub seller: Option<Address>,
    pub token: Address,
    pub unit_scale: i128,
    pub oracle: OraclePolicy,
    pub void_after: u64,
    pub status: Status,
    pub created_at: u64,
    /// Set when somebody accepts: the reference price then, and what follows from it.
    pub start_price: i128,
    pub floor: i128,
    pub gain_from: i128,
    /// Dollars locked by the seller: the most they can lose.
    pub locked: i128,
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
    pub owner: Address,
    pub terms: Terms,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Accepted {
    #[topic]
    pub deal_id: u64,
    #[topic]
    pub seller: Address,
    pub start_price: i128,
    pub locked: i128,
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
/// A fall of more than half cannot be left to the owner, nor can a rise of more than all be kept back.
pub const MAX_LOSS_BPS: u32 = 5_000;
pub const MAX_KEEP_BPS: u32 = 10_000;
const BPS: i128 = 10_000;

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

fn math<T>(r: Result<T, sideriq_math::MathError>) -> Result<T, Error> {
    r.map_err(|_| Error::MathError)
}

fn settle_from(d: &Deal) -> u64 {
    let slowest = d.oracle.feeds.iter().map(|f| f.resolution as u64).max().unwrap_or(0);
    d.terms.expiry + 2 * slowest
}

/// Dollars the owner receives at `price`: the seller's part of the fall below the floor, rounded down.
fn fall_dollars(d: &Deal, price: i128) -> Result<i128, Error> {
    let fall = math(payout(&Payoff::Put { strike: d.floor }, d.terms.qty, price, d.unit_scale))?;
    Ok(math(mul_div_floor(fall, d.terms.cover_bps as i128, BPS))?.min(d.locked))
}

/// Asset units the seller earns at `price`: a share of the rise, rounded down.
fn gain_units(d: &Deal, price: i128) -> Result<i128, Error> {
    if price <= d.gain_from {
        return Ok(0);
    }
    let rise = math(mul_div_floor(d.terms.qty, price - d.gain_from, d.unit_scale))?;
    let share = math(mul_div_floor(rise, d.terms.share_bps as i128, BPS))?;
    Ok(math(mul_div_floor(share, d.unit_scale, price))?.min(d.terms.qty))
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

    // ----- owner of the asset --------------------------------------------------

    pub fn create(env: Env, owner: Address, terms: Terms) -> Result<u64, Error> {
        owner.require_auth();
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
            || t.loss_bps > MAX_LOSS_BPS
            || t.cover_bps == 0
            || t.cover_bps as i128 > BPS
            || t.keep_bps > MAX_KEEP_BPS
            || t.share_bps == 0
            || t.share_bps > MAX_SHARE_BPS
            || t.valid_until <= now
            || t.valid_until > t.expiry
            || t.expiry < now + MIN_TENOR_SECS
        {
            return Err(Error::InvalidTerms);
        }
        if t.expiry - now > inst.max_expiry_secs {
            return Err(Error::ExpiryTooFar);
        }
        pull(&env, &inst.token, &owner, t.qty)?;
        let id: u64 = inst_get(&env, &Key::Next);
        env.storage().instance().set(&Key::Next, &(id + 1));
        env.storage().instance().extend_ttl(THRESHOLD, BUMP);
        save(
            &env,
            &Deal {
                id,
                terms: terms.clone(),
                owner: owner.clone(),
                seller: None,
                token: inst.token.clone(),
                unit_scale: inst.unit_scale(),
                oracle: inst.oracle.clone(),
                void_after: inst_get(&env, &Key::VoidAfter),
                status: Status::Open,
                created_at: now,
                start_price: 0,
                floor: 0,
                gain_from: 0,
                locked: 0,
                settle_price: 0,
                to_owner: 0,
                to_seller: 0,
            },
        );
        Created { deal_id: id, owner, terms }.publish(&env);
        Ok(id)
    }

    /// The owner takes back a listing nobody accepted.
    pub fn cancel(env: Env, owner: Address, deal_id: u64) -> Result<i128, Error> {
        owner.require_auth();
        let mut d = load(&env, deal_id)?;
        if d.owner != owner {
            return Err(Error::NotOwner);
        }
        if d.status != Status::Open {
            return Err(Error::NotOpen);
        }
        d.status = Status::Cancelled;
        save(&env, &d);
        push(&env, &d.token, &owner, d.terms.qty)?;
        Cancelled { deal_id }.publish(&env);
        Ok(d.terms.qty)
    }

    // ----- seller: takes the risk ----------------------------------------------

    /// Protects the owner from the reference price of this moment on, and locks the dollars that takes.
    /// `max_lock` is transferred, and the part that is not needed goes back in the same transaction.
    pub fn accept(env: Env, seller: Address, deal_id: u64, max_lock: i128) -> Result<Deal, Error> {
        seller.require_auth();
        let mut d = load(&env, deal_id)?;
        if d.status != Status::Open {
            return Err(Error::NotOpen);
        }
        if env.ledger().timestamp() >= d.terms.valid_until {
            return Err(Error::OfferExpired);
        }
        if d.owner == seller {
            return Err(Error::SelfDeal);
        }
        let inst = RegistryClient::new(&env, &inst_get(&env, &Key::Registry)).instrument(&d.terms.instrument);
        if !inst.options_enabled {
            return Err(Error::OptionsDisabled);
        }
        let start = observe_spot(&env, &d.oracle, PRICE_DECIMALS).map_err(|_| Error::NoPrice)?.price;
        d.start_price = start;
        d.floor = math(mul_div_floor(start, BPS - d.terms.loss_bps as i128, BPS))?;
        d.gain_from = math(mul_div_ceil(start, BPS + d.terms.keep_bps as i128, BPS))?;
        if d.floor <= 0 {
            return Err(Error::NoPrice);
        }
        let whole = math(required_collateral(&Payoff::Put { strike: d.floor }, d.terms.qty, d.unit_scale))?;
        d.locked = math(mul_div_ceil(whole, d.terms.cover_bps as i128, BPS))?;
        if d.locked > inst.max_option_collateral {
            return Err(Error::CollateralCap);
        }
        if d.locked > max_lock {
            return Err(Error::LockAboveMax);
        }
        d.status = Status::Active;
        d.seller = Some(seller.clone());
        save(&env, &d);
        // the transfer is the signed amount, not one that depends on the price: a smart account signs it beforehand
        let usd: Address = inst_get(&env, &Key::Settlement);
        pull(&env, &usd, &seller, max_lock)?;
        if max_lock > d.locked {
            push(&env, &usd, &seller, max_lock - d.locked)?;
        }
        Accepted { deal_id, seller, start_price: start, locked: d.locked }.publish(&env);
        Ok(d)
    }

    // ----- the end -------------------------------------------------------------

    /// Permissionless. The price is the oracle's record at the date; the caller cannot choose it.
    pub fn settle(env: Env, deal_id: u64) -> Result<Deal, Error> {
        let mut d = load(&env, deal_id)?;
        let seller = match (d.status, &d.seller) {
            (Status::Active, Some(s)) => s.clone(),
            (Status::Open, _) => return Err(Error::NotOpen),
            _ => return Err(Error::AlreadyFinal),
        };
        let now = env.ledger().timestamp();
        if now < settle_from(&d) {
            return Err(Error::NotExpired);
        }
        match observe_at(&env, &d.oracle, PRICE_DECIMALS, d.terms.expiry) {
            Ok(obs) => {
                d.settle_price = obs.price;
                d.to_owner = fall_dollars(&d, obs.price)?;
                d.to_seller = gain_units(&d, obs.price)?;
                d.status = Status::Settled;
            }
            Err(_) if now < d.terms.expiry.saturating_add(d.void_after) => return Err(Error::AwaitingPrice),
            Err(_) => d.status = Status::Voided,
        }
        save(&env, &d);
        let usd: Address = inst_get(&env, &Key::Settlement);
        credit(&env, &d.owner, &usd, d.to_owner);
        credit(&env, &seller, &usd, d.locked - d.to_owner);
        credit(&env, &seller, &d.token, d.to_seller);
        credit(&env, &d.owner, &d.token, d.terms.qty - d.to_seller);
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
