//! SIDERIQ FIXTURE ORACLE — not a market data feed.
//!
//! Implements the SEP-40 read interface so the oracle guard can be exercised
//! end to end in local tests and in explicitly labelled testnet demos when no
//! verified live feed exists for an instrument. Every price here is set by
//! the fixture admin; the UI and docs label any value from it as FIXTURE.
#![no_std]

use sideriq_types::{PriceData, Sep40Asset};
use soroban_sdk::{contract, contracterror, contractimpl, contracttype, panic_with_error, Address, Env, String};

#[contracttype]
enum Key {
    Admin,
    Base,
    Decimals,
    Resolution,
    Last(Sep40Asset),
    At(Sep40Asset, u64),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    AlreadyInitialized = 1,
    BadTimestamp = 2,
    BadPrice = 3,
}

const TTL_BUMP: u32 = 535_000; // ~30 days at 5s ledgers
const TTL_THRESHOLD: u32 = 100_000;

#[contract]
pub struct FixtureOracle;

#[contractimpl]
impl FixtureOracle {
    pub fn __constructor(env: Env, admin: Address, base: Sep40Asset, decimals: u32, resolution: u32) {
        if resolution == 0 {
            panic_with_error!(&env, Error::BadTimestamp);
        }
        let s = env.storage().instance();
        s.set(&Key::Admin, &admin);
        s.set(&Key::Base, &base);
        s.set(&Key::Decimals, &decimals);
        s.set(&Key::Resolution, &resolution);
    }

    pub fn name(env: Env) -> String {
        String::from_str(&env, "SIDERIQ FIXTURE ORACLE (not a market feed)")
    }

    /// Record a price at a resolution-aligned timestamp not in the future.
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
        s.extend_ttl(TTL_THRESHOLD, TTL_BUMP);
        let p = env.storage().persistent();
        let pd = PriceData { price, timestamp };
        let at = Key::At(asset.clone(), timestamp);
        p.set(&at, &pd);
        p.extend_ttl(&at, TTL_THRESHOLD, TTL_BUMP);
        let last_key = Key::Last(asset);
        let newer = match p.get::<_, PriceData>(&last_key) {
            Some(old) => old.timestamp <= timestamp,
            None => true,
        };
        if newer {
            p.set(&last_key, &pd);
            p.extend_ttl(&last_key, TTL_THRESHOLD, TTL_BUMP);
        }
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
