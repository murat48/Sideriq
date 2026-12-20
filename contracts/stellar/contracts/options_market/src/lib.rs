//! SIDERIQ OptionsMarket + CollateralVault + Settlement.
//!
//! A two-sided, order-driven RWA options market implemented as firm,
//! fully pre-funded fixed-price offers (RFQ style). No order book, AMM or
//! margin engine. SIDERIQ is never the option writer.
//!
//! Lifecycle
//! * `create_offer`  writer locks max payout for the whole quantity.
//! * `fill_offer`    buyer pays premium (writer receives premium minus the
//!                   disclosed fee); a Position is created with a telescoping
//!                   collateral slice. Partial fills allowed up to quantity.
//! * `cancel_offer`  writer reclaims collateral of the *unfilled* part only.
//! * `settle`        anyone, after expiry + settle delay. Deterministic expiry
//!                   observation from the oracle policy snapshotted into the
//!                   offer. Payout and writer remainder are credited.
//!                   With no valid observation by `expiry + void_after` the
//!                   pre-agreed void rule applies: premium is refunded to the
//!                   buyer from the slice and the rest returns to the writer.
//! * `claim`         credited balances are paid out; failures are retryable
//!                   and can never double-pay.
//!
//! Safety properties
//! * No admin function can move collateral, credits or change filled terms.
//! * Pause blocks new offers and fills only; cancel, settle and claim keep
//!   working.
//! * The contract is intentionally NOT upgradeable.
//! * Per-token solvency is asserted after every funds-moving call.
#![no_std]

use sideriq_math::{collateral_slice, fee, premium_for, required_collateral, settle_split, MAX_FEE_BPS};
use sideriq_types::oracle::observe_at;
use sideriq_types::{
    AssetClass, Offer, OfferStatus, PayoffKind, Position, PositionStatus, RegistryClient,
    PRICE_DECIMALS,
};
use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, Address, Env, Symbol,
    Vec,
};

#[contracttype]
enum Key {
    Admin,
    Registry,
    Settlement,
    FeeBps,
    VoidAfter,
    Paused,
    NextOffer,
    NextPosition,
    Totals,
    Offer(u64),
    Position(u64),
    Credit(Address),
}

#[contracttype]
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct Totals {
    /// Collateral locked in open offers and not yet assigned to positions.
    pub offer_collateral: i128,
    /// Collateral backing open (unsettled) positions.
    pub position_collateral: i128,
    /// Settled/voided amounts awaiting claim.
    pub credits: i128,
    /// Protocol fees earned and not yet withdrawn.
    pub fees: i128,
}

impl Totals {
    pub fn liabilities(&self) -> i128 {
        self.offer_collateral + self.position_collateral + self.credits + self.fees
    }
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    Paused = 1,
    NotFound = 2,
    OptionsDisabled = 3,
    NotRwa = 4,
    InvalidTerms = 5,
    ExpiryTooFar = 6,
    CollateralCap = 7,
    MathError = 8,
    NotWriter = 9,
    OfferNotOpen = 10,
    OfferExpired = 11,
    NotDesignatedBuyer = 12,
    QtyExceedsRemaining = 13,
    PremiumAboveMax = 14,
    NotExpired = 15,
    AlreadyFinal = 16,
    AwaitingPrice = 17,
    NothingToClaim = 18,
    Insolvent = 19,
    FeeTooHigh = 20,
    TransferMismatch = 21,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OfferCreated {
    #[topic]
    pub offer_id: u64,
    #[topic]
    pub writer: Address,
    pub instrument: Symbol,
    pub payoff: PayoffKind,
    pub qty: i128,
    pub premium_per_unit: i128,
    pub expiry: u64,
    pub collateral: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OfferCancelled {
    #[topic]
    pub offer_id: u64,
    pub refunded: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OfferFilled {
    #[topic]
    pub offer_id: u64,
    #[topic]
    pub position_id: u64,
    pub owner: Address,
    pub qty: i128,
    pub premium: i128,
    pub fee: i128,
    pub collateral: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PositionSettled {
    #[topic]
    pub position_id: u64,
    pub settle_price: i128,
    pub buyer_payout: i128,
    pub writer_payout: i128,
    pub voided: bool,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Claimed {
    #[topic]
    pub account: Address,
    pub to: Address,
    pub amount: i128,
}

const BUMP: u32 = 535_000;
const THRESHOLD: u32 = 100_000;
/// Shortest allowed tenor; lets testnet demos use short maturities.
pub const MIN_TENOR_SECS: u64 = 300;

#[contract]
pub struct OptionsMarket;

// ----- storage helpers ------------------------------------------------------

fn inst_get<V: soroban_sdk::TryFromVal<Env, soroban_sdk::Val>>(env: &Env, k: &Key) -> V {
    env.storage().instance().get(k).unwrap()
}

fn totals(env: &Env) -> Totals {
    env.storage().instance().get(&Key::Totals).unwrap_or_default()
}

fn put_totals(env: &Env, t: &Totals) {
    env.storage().instance().set(&Key::Totals, t);
}

fn settlement(env: &Env) -> token::Client<'_> {
    let a: Address = inst_get(env, &Key::Settlement);
    token::Client::new(env, &a)
}

fn load_offer(env: &Env, id: u64) -> Result<Offer, Error> {
    let k = Key::Offer(id);
    let s = env.storage().persistent();
    let o: Offer = s.get(&k).ok_or(Error::NotFound)?;
    s.extend_ttl(&k, THRESHOLD, BUMP);
    Ok(o)
}

fn save_offer(env: &Env, o: &Offer) {
    let k = Key::Offer(o.id);
    env.storage().persistent().set(&k, o);
    env.storage().persistent().extend_ttl(&k, THRESHOLD, BUMP);
}

fn load_position(env: &Env, id: u64) -> Result<Position, Error> {
    let k = Key::Position(id);
    let s = env.storage().persistent();
    let p: Position = s.get(&k).ok_or(Error::NotFound)?;
    s.extend_ttl(&k, THRESHOLD, BUMP);
    Ok(p)
}

fn save_position(env: &Env, p: &Position) {
    let k = Key::Position(p.id);
    env.storage().persistent().set(&k, p);
    env.storage().persistent().extend_ttl(&k, THRESHOLD, BUMP);
}

fn add_credit(env: &Env, who: &Address, amount: i128) {
    if amount == 0 {
        return;
    }
    let k = Key::Credit(who.clone());
    let s = env.storage().persistent();
    let cur: i128 = s.get(&k).unwrap_or(0);
    s.set(&k, &(cur + amount));
    s.extend_ttl(&k, THRESHOLD, BUMP);
}

fn not_paused(env: &Env) -> Result<(), Error> {
    if env.storage().instance().get(&Key::Paused).unwrap_or(false) {
        Err(Error::Paused)
    } else {
        Ok(())
    }
}

fn assert_solvent(env: &Env) -> Result<(), Error> {
    let bal = settlement(env).balance(&env.current_contract_address());
    if bal < totals(env).liabilities() {
        return Err(Error::Insolvent);
    }
    Ok(())
}

/// Pull exactly `amount` from `from` into the vault and verify receipt.
fn pull(env: &Env, from: &Address, amount: i128) -> Result<(), Error> {
    if amount == 0 {
        return Ok(());
    }
    let t = settlement(env);
    let me = env.current_contract_address();
    let before = t.balance(&me);
    t.transfer(from, &me, &amount);
    if t.balance(&me) - before != amount {
        return Err(Error::TransferMismatch);
    }
    Ok(())
}

fn settle_delay(o_policy: &sideriq_types::OraclePolicy) -> u64 {
    let mut max_res = 0u64;
    for f in o_policy.feeds.iter() {
        if f.resolution as u64 > max_res {
            max_res = f.resolution as u64;
        }
    }
    2 * max_res
}

fn math_err<T>(r: Result<T, sideriq_math::MathError>) -> Result<T, Error> {
    r.map_err(|_| Error::MathError)
}

#[contractimpl]
impl OptionsMarket {
    pub fn __constructor(env: Env, admin: Address, registry: Address, fee_bps: u32, void_after: u64) {
        if fee_bps > MAX_FEE_BPS {
            soroban_sdk::panic_with_error!(&env, Error::FeeTooHigh);
        }
        let settlement = RegistryClient::new(&env, &registry).settlement_token();
        let s = env.storage().instance();
        s.set(&Key::Admin, &admin);
        s.set(&Key::Registry, &registry);
        s.set(&Key::Settlement, &settlement);
        s.set(&Key::FeeBps, &fee_bps);
        s.set(&Key::VoidAfter, &void_after);
        s.set(&Key::NextOffer, &1u64);
        s.set(&Key::NextPosition, &1u64);
        s.set(&Key::Totals, &Totals::default());
    }

    // ----- views -------------------------------------------------------------

    pub fn config(env: Env) -> (Address, Address, Address, u32, u64, bool) {
        (
            inst_get(&env, &Key::Admin),
            inst_get(&env, &Key::Registry),
            inst_get(&env, &Key::Settlement),
            inst_get(&env, &Key::FeeBps),
            inst_get(&env, &Key::VoidAfter),
            env.storage().instance().get(&Key::Paused).unwrap_or(false),
        )
    }

    pub fn totals(env: Env) -> Totals {
        totals(&env)
    }

    /// (vault balance, total liabilities). Balance must be >= liabilities.
    pub fn solvency(env: Env) -> (i128, i128) {
        (
            settlement(&env).balance(&env.current_contract_address()),
            totals(&env).liabilities(),
        )
    }

    pub fn offer(env: Env, offer_id: u64) -> Result<Offer, Error> {
        load_offer(&env, offer_id)
    }

    pub fn position(env: Env, position_id: u64) -> Result<Position, Error> {
        load_position(&env, position_id)
    }

    /// Number of offers / positions ever created (ids are 1..=count).
    pub fn counts(env: Env) -> (u64, u64) {
        let o: u64 = inst_get(&env, &Key::NextOffer);
        let p: u64 = inst_get(&env, &Key::NextPosition);
        (o - 1, p - 1)
    }

    /// Page through offers by id. Returns existing offers in [start, start+limit).
    pub fn offers(env: Env, start: u64, limit: u32) -> Vec<Offer> {
        let next: u64 = inst_get(&env, &Key::NextOffer);
        let mut out = Vec::new(&env);
        let mut id = if start == 0 { 1 } else { start };
        let end = id.saturating_add(limit.min(50) as u64).min(next);
        while id < end {
            if let Some(o) = env.storage().persistent().get::<_, Offer>(&Key::Offer(id)) {
                out.push_back(o);
            }
            id += 1;
        }
        out
    }

    pub fn credit(env: Env, account: Address) -> i128 {
        env.storage().persistent().get(&Key::Credit(account)).unwrap_or(0)
    }

    /// Premium and fee for filling `qty` of an offer now.
    pub fn quote_fill(env: Env, offer_id: u64, qty: i128) -> Result<(i128, i128), Error> {
        let o = load_offer(&env, offer_id)?;
        let premium = math_err(premium_for(qty, o.premium_per_unit, o.unit_scale))?;
        let f = math_err(fee(premium, o.fee_bps))?;
        Ok((premium, f))
    }

    // ----- writer --------------------------------------------------------------

    #[allow(clippy::too_many_arguments)]
    pub fn create_offer(
        env: Env,
        writer: Address,
        instrument: Symbol,
        payoff: PayoffKind,
        qty: i128,
        premium_per_unit: i128,
        expiry: u64,
        valid_until: u64,
        designated_buyer: Option<Address>,
    ) -> Result<u64, Error> {
        writer.require_auth();
        not_paused(&env)?;
        let registry: Address = inst_get(&env, &Key::Registry);
        let inst = RegistryClient::new(&env, &registry).instrument(&instrument);
        if inst.class != AssetClass::Rwa {
            return Err(Error::NotRwa);
        }
        if !inst.options_enabled {
            return Err(Error::OptionsDisabled);
        }
        let now = env.ledger().timestamp();
        let m = payoff.to_math();
        if m.validate().is_err() || qty <= 0 || premium_per_unit <= 0 {
            return Err(Error::InvalidTerms);
        }
        if valid_until <= now || valid_until > expiry || expiry < now + MIN_TENOR_SECS {
            return Err(Error::InvalidTerms);
        }
        if expiry - now > inst.max_expiry_secs {
            return Err(Error::ExpiryTooFar);
        }
        let unit_scale = inst.unit_scale();
        let collateral = math_err(required_collateral(&m, qty, unit_scale))?;
        if collateral > inst.max_option_collateral {
            return Err(Error::CollateralCap);
        }
        // premium for the whole quantity must be representable
        math_err(premium_for(qty, premium_per_unit, unit_scale))?;

        pull(&env, &writer, collateral)?;

        let id: u64 = inst_get(&env, &Key::NextOffer);
        env.storage().instance().set(&Key::NextOffer, &(id + 1));
        let offer = Offer {
            id,
            writer: writer.clone(),
            instrument: instrument.clone(),
            payoff,
            qty_total: qty,
            qty_filled: 0,
            premium_per_unit,
            expiry,
            valid_until,
            designated_buyer,
            collateral_total: collateral,
            collateral_assigned: 0,
            unit_scale,
            fee_bps: inst_get(&env, &Key::FeeBps),
            oracle: inst.oracle.clone(),
            void_after: inst_get(&env, &Key::VoidAfter),
            status: OfferStatus::Open,
            created_at: now,
        };
        save_offer(&env, &offer);
        let mut t = totals(&env);
        t.offer_collateral += collateral;
        put_totals(&env, &t);
        assert_solvent(&env)?;
        env.storage().instance().extend_ttl(THRESHOLD, BUMP);
        OfferCreated {
            offer_id: id,
            writer,
            instrument,
            payoff,
            qty,
            premium_per_unit,
            expiry,
            collateral,
        }
        .publish(&env);
        Ok(id)
    }

    /// Cancel the unfilled remainder of an offer. Works while paused.
    pub fn cancel_offer(env: Env, writer: Address, offer_id: u64) -> Result<i128, Error> {
        writer.require_auth();
        let mut o = load_offer(&env, offer_id)?;
        if o.writer != writer {
            return Err(Error::NotWriter);
        }
        if o.status != OfferStatus::Open {
            return Err(Error::OfferNotOpen);
        }
        let refund = o.collateral_total - o.collateral_assigned;
        o.status = OfferStatus::Cancelled;
        o.collateral_total = o.collateral_assigned;
        save_offer(&env, &o);
        let mut t = totals(&env);
        t.offer_collateral -= refund;
        put_totals(&env, &t);
        if refund > 0 {
            settlement(&env).transfer(&env.current_contract_address(), &writer, &refund);
        }
        assert_solvent(&env)?;
        OfferCancelled { offer_id, refunded: refund }.publish(&env);
        Ok(refund)
    }

    // ----- buyer ---------------------------------------------------------------

    /// Buy `qty` of an offer at its exact quoted terms. `payer` pays the
    /// premium (e.g. the order engine on a user's behalf); `owner` receives
    /// the position and any payout.
    pub fn fill_offer(
        env: Env,
        payer: Address,
        owner: Address,
        offer_id: u64,
        qty: i128,
        max_premium: i128,
    ) -> Result<Position, Error> {
        payer.require_auth();
        not_paused(&env)?;
        let mut o = load_offer(&env, offer_id)?;
        if o.status != OfferStatus::Open {
            return Err(Error::OfferNotOpen);
        }
        let now = env.ledger().timestamp();
        if now >= o.valid_until || now >= o.expiry {
            return Err(Error::OfferExpired);
        }
        if let Some(b) = &o.designated_buyer {
            if *b != owner {
                return Err(Error::NotDesignatedBuyer);
            }
        }
        if qty <= 0 {
            return Err(Error::InvalidTerms);
        }
        if qty > o.qty_total - o.qty_filled {
            return Err(Error::QtyExceedsRemaining);
        }
        let premium = math_err(premium_for(qty, o.premium_per_unit, o.unit_scale))?;
        if premium > max_premium {
            return Err(Error::PremiumAboveMax);
        }
        let protocol_fee = math_err(fee(premium, o.fee_bps))?;
        let m = o.payoff.to_math();
        let slice = math_err(collateral_slice(&m, o.qty_filled, qty, o.unit_scale))?;

        pull(&env, &payer, premium)?;
        let to_writer = premium - protocol_fee;
        if to_writer > 0 {
            settlement(&env).transfer(&env.current_contract_address(), &o.writer, &to_writer);
        }

        o.qty_filled += qty;
        o.collateral_assigned += slice;
        if o.qty_filled == o.qty_total {
            o.status = OfferStatus::Filled;
        }
        save_offer(&env, &o);

        let pid: u64 = inst_get(&env, &Key::NextPosition);
        env.storage().instance().set(&Key::NextPosition, &(pid + 1));
        let pos = Position {
            id: pid,
            offer_id,
            owner: owner.clone(),
            writer: o.writer.clone(),
            instrument: o.instrument.clone(),
            payoff: o.payoff,
            qty,
            premium_paid: premium,
            fee_paid: protocol_fee,
            collateral: slice,
            expiry: o.expiry,
            status: PositionStatus::Open,
            settle_price: 0,
            buyer_payout: 0,
            writer_payout: 0,
        };
        save_position(&env, &pos);

        let mut t = totals(&env);
        t.offer_collateral -= slice;
        t.position_collateral += slice;
        t.fees += protocol_fee;
        put_totals(&env, &t);
        assert_solvent(&env)?;
        OfferFilled {
            offer_id,
            position_id: pid,
            owner,
            qty,
            premium,
            fee: protocol_fee,
            collateral: slice,
        }
        .publish(&env);
        Ok(pos)
    }

    // ----- settlement ----------------------------------------------------------

    /// Earliest time `settle` may be called for a position.
    pub fn settle_after(env: Env, position_id: u64) -> Result<u64, Error> {
        let p = load_position(&env, position_id)?;
        let o = load_offer(&env, p.offer_id)?;
        Ok(p.expiry + settle_delay(&o.oracle))
    }

    /// Permissionless. Uses the offer's snapshotted oracle policy and the
    /// deterministic expiry observation rule; the caller cannot pick a price.
    pub fn settle(env: Env, position_id: u64) -> Result<Position, Error> {
        let mut p = load_position(&env, position_id)?;
        if p.status != PositionStatus::Open {
            return Err(Error::AlreadyFinal);
        }
        let o = load_offer(&env, p.offer_id)?;
        let now = env.ledger().timestamp();
        if now < p.expiry + settle_delay(&o.oracle) {
            return Err(Error::NotExpired);
        }
        let (buyer, writer, price, voided) =
            match observe_at(&env, &o.oracle, PRICE_DECIMALS, p.expiry) {
                Ok(obs) => {
                    let (b, w) = math_err(settle_split(
                        &p.payoff.to_math(),
                        p.qty,
                        obs.price,
                        o.unit_scale,
                        p.collateral,
                    ))?;
                    (b, w, obs.price, false)
                }
                Err(_) => {
                    if now < p.expiry.saturating_add(o.void_after) {
                        return Err(Error::AwaitingPrice);
                    }
                    // Pre-agreed void: premium refunded from the slice.
                    let refund = if p.premium_paid < p.collateral { p.premium_paid } else { p.collateral };
                    (refund, p.collateral - refund, 0, true)
                }
            };
        add_credit(&env, &p.owner, buyer);
        add_credit(&env, &p.writer, writer);
        p.status = if voided { PositionStatus::Voided } else { PositionStatus::Settled };
        p.settle_price = price;
        p.buyer_payout = buyer;
        p.writer_payout = writer;
        save_position(&env, &p);
        let mut t = totals(&env);
        t.position_collateral -= p.collateral;
        t.credits += p.collateral;
        put_totals(&env, &t);
        assert_solvent(&env)?;
        PositionSettled {
            position_id,
            settle_price: price,
            buyer_payout: buyer,
            writer_payout: writer,
            voided,
        }
        .publish(&env);
        Ok(p)
    }

    /// Pay out an account's credited balance to itself. Permissionless (funds
    /// can only go to the credited account). Works while paused.
    pub fn claim(env: Env, account: Address) -> Result<i128, Error> {
        Self::pay_credit(&env, &account, &account)
    }

    /// Pay out an account's credited balance to another address.
    pub fn claim_to(env: Env, account: Address, to: Address) -> Result<i128, Error> {
        account.require_auth();
        Self::pay_credit(&env, &account, &to)
    }

    // ----- admin (cannot touch user funds) ---------------------------------------

    pub fn withdraw_fees(env: Env, to: Address) -> Result<i128, Error> {
        let admin: Address = inst_get(&env, &Key::Admin);
        admin.require_auth();
        let mut t = totals(&env);
        let amount = t.fees;
        if amount == 0 {
            return Err(Error::NothingToClaim);
        }
        t.fees = 0;
        put_totals(&env, &t);
        settlement(&env).transfer(&env.current_contract_address(), &to, &amount);
        assert_solvent(&env)?;
        Ok(amount)
    }

    /// Applies to offers created afterwards only (fee is snapshotted).
    pub fn set_fee_bps(env: Env, fee_bps: u32) -> Result<(), Error> {
        let admin: Address = inst_get(&env, &Key::Admin);
        admin.require_auth();
        if fee_bps > MAX_FEE_BPS {
            return Err(Error::FeeTooHigh);
        }
        env.storage().instance().set(&Key::FeeBps, &fee_bps);
        Ok(())
    }

    pub fn set_paused(env: Env, paused: bool) {
        let admin: Address = inst_get(&env, &Key::Admin);
        admin.require_auth();
        env.storage().instance().set(&Key::Paused, &paused);
    }
}

impl OptionsMarket {
    fn pay_credit(env: &Env, account: &Address, to: &Address) -> Result<i128, Error> {
        let k = Key::Credit(account.clone());
        let amount: i128 = env.storage().persistent().get(&k).unwrap_or(0);
        if amount == 0 {
            return Err(Error::NothingToClaim);
        }
        // effects before interaction; a failed transfer reverts the whole call
        env.storage().persistent().remove(&k);
        let mut t = totals(env);
        t.credits -= amount;
        put_totals(env, &t);
        settlement(env).transfer(&env.current_contract_address(), to, &amount);
        assert_solvent(env)?;
        Claimed { account: account.clone(), to: to.clone(), amount }.publish(env);
        Ok(amount)
    }
}

#[cfg(test)]
mod test;
