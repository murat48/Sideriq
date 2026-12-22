//! Shared SIDERIQ contract types and cross-contract interfaces.
#![no_std]

use soroban_sdk::{contractclient, contracttype, Address, Env, String, Symbol, Vec};

pub mod account;
pub mod oracle;

/// Decimals used for every price, strike and premium-per-unit inside SIDERIQ:
/// settlement-token base units per one whole unit of the underlying. Equal to
/// the settlement token's decimals (7 for Stellar asset contracts).
pub const PRICE_DECIMALS: u32 = 7;

// ---------------------------------------------------------------------------
// SEP-40 price feed interface (implemented by e.g. Reflector and by the
// clearly labelled SIDERIQ fixture oracle used in local tests).
// ---------------------------------------------------------------------------

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Sep40Asset {
    Stellar(Address),
    Other(Symbol),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PriceData {
    pub price: i128,
    pub timestamp: u64,
}

#[contractclient(name = "Sep40Client")]
pub trait Sep40 {
    fn base(env: Env) -> Sep40Asset;
    fn decimals(env: Env) -> u32;
    fn resolution(env: Env) -> u32;
    fn lastprice(env: Env, asset: Sep40Asset) -> Option<PriceData>;
    fn price(env: Env, asset: Sep40Asset, timestamp: u64) -> Option<PriceData>;
}

/// One configured price source for an instrument. `decimals` and
/// `resolution` are snapshotted when the feed is registered and re-checked
/// on every read: a feed that changes them is treated as unavailable.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Feed {
    pub oracle: Address,
    pub asset: Sep40Asset,
    pub decimals: u32,
    pub resolution: u32,
    /// Maximum age (seconds) of a spot reading.
    pub max_age: u64,
    /// Human-readable provenance, e.g. "reflector-forex:XAU" or "FIXTURE".
    pub label: String,
}

/// How an instrument's reference price is derived. Snapshotted into every
/// option offer at creation, so later registry changes cannot alter the
/// settlement rule of an existing position.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OraclePolicy {
    pub feeds: Vec<Feed>,
    pub min_sources: u32,
    pub max_dev_bps: u32,
    /// Expiry observation: the latest record at or before expiry, no older
    /// than `obs_window` seconds before expiry.
    pub obs_window: u64,
    /// Tolerated clock skew for readings stamped slightly in the future.
    pub max_future_skew: u64,
}

pub const MAX_FEEDS: u32 = 5;
pub const MAX_OBS_STEPS: u32 = 16;

// ---------------------------------------------------------------------------
// Instruments
// ---------------------------------------------------------------------------

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum AssetClass {
    Crypto,
    Rwa,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Instrument {
    pub id: Symbol,
    pub token: Address,
    pub decimals: u32,
    pub class: AssetClass,
    /// Issuer identity as verified in docs/INTEGRATION_MATRIX.md.
    pub issuer: String,
    /// What the token represents, e.g. "1 troy oz gold (test)".
    pub underlying: String,
    pub restrictions: String,
    pub oracle: OraclePolicy,
    pub spot_enabled: bool,
    /// Options are only ever enabled for RWA instruments (enforced).
    pub options_enabled: bool,
    /// Cap on collateral per option offer, settlement base units.
    pub max_option_collateral: i128,
    pub max_expiry_secs: u64,
    /// True for SIDERIQ-issued testnet stand-ins. Always shown in the UI.
    pub is_test_asset: bool,
}

impl Instrument {
    pub fn unit_scale(&self) -> i128 {
        10i128.pow(self.decimals)
    }
}

#[contractclient(name = "RegistryClient")]
pub trait RegistryInterface {
    fn instrument(env: Env, id: Symbol) -> Instrument;
    fn settlement_token(env: Env) -> Address;
    fn spot_price(env: Env, id: Symbol) -> PriceData;
}

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PayoffKind {
    /// strike
    Put(i128),
    /// (strike_high, strike_low)
    PutSpread(i128, i128),
}

impl PayoffKind {
    pub fn to_math(&self) -> sideriq_math::Payoff {
        match *self {
            PayoffKind::Put(strike) => sideriq_math::Payoff::Put { strike },
            PayoffKind::PutSpread(strike_high, strike_low) => {
                sideriq_math::Payoff::PutSpread { strike_high, strike_low }
            }
        }
    }
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum OfferStatus {
    Open,
    Filled,
    Cancelled,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Offer {
    pub id: u64,
    pub writer: Address,
    pub instrument: Symbol,
    pub payoff: PayoffKind,
    pub qty_total: i128,
    pub qty_filled: i128,
    pub premium_per_unit: i128,
    pub expiry: u64,
    pub valid_until: u64,
    pub designated_buyer: Option<Address>,
    /// Collateral locked for qty_total (rounded up).
    pub collateral_total: i128,
    /// Collateral already assigned to filled positions.
    pub collateral_assigned: i128,
    pub unit_scale: i128,
    pub fee_bps: u32,
    pub oracle: OraclePolicy,
    /// Seconds after expiry with no valid observation before the pre-agreed
    /// void resolution becomes available.
    pub void_after: u64,
    pub status: OfferStatus,
    pub created_at: u64,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PositionStatus {
    Open,
    Settled,
    Voided,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Position {
    pub id: u64,
    pub offer_id: u64,
    pub owner: Address,
    pub writer: Address,
    pub instrument: Symbol,
    pub payoff: PayoffKind,
    pub qty: i128,
    pub premium_paid: i128,
    pub fee_paid: i128,
    pub collateral: i128,
    pub expiry: u64,
    pub status: PositionStatus,
    pub settle_price: i128,
    pub buyer_payout: i128,
    pub writer_payout: i128,
}

#[contractclient(name = "OptionsClient")]
pub trait OptionsInterface {
    fn offer(env: Env, offer_id: u64) -> Offer;
    fn fill_offer(
        env: Env,
        payer: Address,
        owner: Address,
        offer_id: u64,
        qty: i128,
        max_premium: i128,
    ) -> Position;
    fn quote_fill(env: Env, offer_id: u64, qty: i128) -> (i128, i128);
}

// ---------------------------------------------------------------------------
// Spot execution adapters
// ---------------------------------------------------------------------------

/// Every spot venue is reached through an allowlisted adapter implementing
/// this interface. The adapter must pull exactly `amount_in` of `token_in`
/// from `from` (which authorises it) and deliver at least `min_out` of
/// `token_out` to `to`, returning the amount delivered. The caller re-checks
/// balances; the adapter's return value is not trusted on its own.
#[contractclient(name = "SwapAdapterClient")]
pub trait SwapAdapter {
    fn swap_exact_in(
        env: Env,
        from: Address,
        token_in: Address,
        token_out: Address,
        amount_in: i128,
        min_out: i128,
        to: Address,
    ) -> i128;
    fn quote_exact_in(env: Env, token_in: Address, token_out: Address, amount_in: i128) -> i128;
}
