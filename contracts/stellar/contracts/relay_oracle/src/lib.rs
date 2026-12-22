//! SIDERIQ PRICE RELAY: a single-operator SEP-40 feed.
//!
//! For instruments that no on-chain oracle on Stellar testnet covers (silver:
//! Reflector, DIA and others list no XAG), an operator fetches the price from
//! an off-chain market source and posts it here. The source is recorded on
//! chain (`source()`), and the UI and docs label every value "relayed by the
//! SIDERIQ operator". It is market data, but its integrity rests on the
//! operator key: this is not a decentralized oracle.
//!
//! Guards, so a buggy relayer cannot write obvious garbage:
//!   * timestamps must be resolution-aligned, not in the future, and newer
//!     than the last record for the asset;
//!   * the price must be positive and move at most `max_step_bps` from the
//!     previous record (the first record is free).
#![no_std]

use sideriq_types::{PriceData, Sep40Asset};
use soroban_sdk::{contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error, Address, Env, String};

#[contracttype]
enum Key {
    Admin,
    Base,
    Decimals,
    Resolution,
    Source,
    MaxStep,
    Last(Sep40Asset),
    At(Sep40Asset, u64),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    BadConfig = 1,
    BadTimestamp = 2,
    BadPrice = 3,
    StepTooLarge = 4,
}

#[contractevent]
pub struct PriceRelayed {
    #[topic]
    pub asset: Sep40Asset,
    pub price: i128,
    pub timestamp: u64,
}

const TTL_BUMP: u32 = 535_000; // ~30 days at 5s ledgers
const TTL_THRESHOLD: u32 = 100_000;

#[contract]
pub struct RelayOracle;

#[contractimpl]
impl RelayOracle {
    pub fn __constructor(env: Env, admin: Address, base: Sep40Asset, decimals: u32, resolution: u32, source: String, max_step_bps: u32) {
        if resolution == 0 || max_step_bps == 0 || max_step_bps > 10_000 {
            panic_with_error!(&env, Error::BadConfig);
        }
        let s = env.storage().instance();
        s.set(&Key::Admin, &admin);
        s.set(&Key::Base, &base);
        s.set(&Key::Decimals, &decimals);
        s.set(&Key::Resolution, &resolution);
        s.set(&Key::Source, &source);
        s.set(&Key::MaxStep, &max_step_bps);
    }

    pub fn name(env: Env) -> String {
        String::from_str(&env, "SIDERIQ PRICE RELAY (single operator; off-chain source in source())")
    }

    /// The off-chain market source the operator relays, e.g. "gold-api.com XAG/USD".
    pub fn source(env: Env) -> String {
        env.storage().instance().get(&Key::Source).unwrap()
    }

    pub fn max_step_bps(env: Env) -> u32 {
        env.storage().instance().get(&Key::MaxStep).unwrap()
    }

    /// Record a relayed price at a resolution-aligned timestamp, newer than the last one and not in the future.
    pub fn set_price(env: Env, asset: Sep40Asset, price: i128, timestamp: u64) {
        let s = env.storage().instance();
        let admin: Address = s.get(&Key::Admin).unwrap();
        admin.require_auth();
        let res: u32 = s.get(&Key::Resolution).unwrap();
        if timestamp % (res as u64) != 0 || timestamp > env.ledger().timestamp() {
            panic_with_error!(&env, Error::BadTimestamp);
        }
        if price <= 0 {
            panic_with_error!(&env, Error::BadPrice);
        }
        let p = env.storage().persistent();
        let last_key = Key::Last(asset.clone());
        if let Some(old) = p.get::<_, PriceData>(&last_key) {
            if timestamp <= old.timestamp {
                panic_with_error!(&env, Error::BadTimestamp);
            }
            let max: u32 = s.get(&Key::MaxStep).unwrap();
            // |price - old| * 10_000 <= old * max, in i128 (prices are far below the overflow range)
            let diff = if price > old.price { price - old.price } else { old.price - price };
            if diff.checked_mul(10_000).map_or(true, |d| d > old.price * max as i128) {
                panic_with_error!(&env, Error::StepTooLarge);
            }
        }
        s.extend_ttl(TTL_THRESHOLD, TTL_BUMP);
        let pd = PriceData { price, timestamp };
        let at = Key::At(asset.clone(), timestamp);
        p.set(&at, &pd);
        p.extend_ttl(&at, TTL_THRESHOLD, TTL_BUMP);
        p.set(&last_key, &pd);
        p.extend_ttl(&last_key, TTL_THRESHOLD, TTL_BUMP);
        PriceRelayed { asset, price, timestamp }.publish(&env);
    }

    pub fn base(env: Env) -> Sep40Asset {
        env.storage().instance().get(&Key::Base).unwrap()
    }

    pub fn decimals(env: Env) -> u32 {
        env.storage().instance().get(&Key::Decimals).unwrap()
    }

    pub fn resolution(env: Env) -> u32 {
        env.storage().instance().get(&Key::Resolution).unwrap()
    }

    pub fn lastprice(env: Env, asset: Sep40Asset) -> Option<PriceData> {
        env.storage().persistent().get(&Key::Last(asset))
    }

    pub fn price(env: Env, asset: Sep40Asset, timestamp: u64) -> Option<PriceData> {
        env.storage().persistent().get(&Key::At(asset, timestamp))
    }
}

#[cfg(test)]
mod test;
