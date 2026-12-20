//! Test-only helpers shared by SIDERIQ contract tests. Never linked into wasm.
#![no_std]
extern crate std;

use sideriq_fixture_oracle::{FixtureOracle, FixtureOracleClient};
use sideriq_types::{AssetClass, Feed, Instrument, OraclePolicy, Sep40Asset};
use soroban_sdk::testutils::{Address as _, Ledger};
use soroban_sdk::{symbol_short, token, vec, Address, Env, String, Symbol};

pub const S7: i128 = 10_000_000;
pub const RESOLUTION: u32 = 300;
pub const T0: u64 = 1_800_000_000; // aligned to RESOLUTION

pub fn u(x: i128) -> i128 {
    x * S7
}

pub struct Token<'a> {
    pub id: Address,
    pub client: token::Client<'a>,
    pub admin: token::StellarAssetClient<'a>,
}

impl<'a> Token<'a> {
    pub fn new(env: &Env) -> Self {
        let issuer = Address::generate(env);
        let sac = env.register_stellar_asset_contract_v2(issuer);
        let id = sac.address();
        Token {
            client: token::Client::new(env, &id),
            admin: token::StellarAssetClient::new(env, &id),
            id,
        }
    }
    pub fn mint(&self, to: &Address, amount: i128) {
        self.admin.mint(to, &amount);
    }
    pub fn balance(&self, a: &Address) -> i128 {
        self.client.balance(a)
    }
}

pub fn env() -> Env {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|l| {
        l.timestamp = T0;
        l.protocol_version = 30;
        l.sequence_number = 1_000;
        l.min_persistent_entry_ttl = 10_000_000;
        l.min_temp_entry_ttl = 10_000_000;
        l.max_entry_ttl = 20_000_000;
    });
    env
}

pub fn set_time(env: &Env, t: u64) {
    env.ledger().with_mut(|l| l.timestamp = t);
}

pub fn gold_asset() -> Sep40Asset {
    Sep40Asset::Other(symbol_short!("XAU"))
}

pub struct Oracle<'a> {
    pub id: Address,
    pub client: FixtureOracleClient<'a>,
}

impl<'a> Oracle<'a> {
    /// Fixture oracle quoting in USD with 14 decimals (Reflector-like).
    pub fn new(env: &Env) -> Self {
        let admin = Address::generate(env);
        let id = env.register(
            FixtureOracle,
            (admin, Sep40Asset::Other(symbol_short!("USD")), 14u32, RESOLUTION),
        );
        Oracle { client: FixtureOracleClient::new(env, &id), id }
    }
    /// Set a whole-unit price (e.g. 4000 = $4000/oz) at timestamp `t`.
    pub fn set(&self, asset: &Sep40Asset, whole: i128, t: u64) {
        self.client.set_price(asset, &(whole * 100_000_000_000_000), &t);
    }
    pub fn set_raw(&self, asset: &Sep40Asset, raw14: i128, t: u64) {
        self.client.set_price(asset, &raw14, &t);
    }
    pub fn feed(&self, env: &Env, asset: &Sep40Asset) -> Feed {
        Feed {
            oracle: self.id.clone(),
            asset: asset.clone(),
            decimals: 14,
            resolution: RESOLUTION,
            max_age: 900,
            label: String::from_str(env, "FIXTURE"),
        }
    }
}

pub fn policy(env: &Env, a: &Oracle, b: &Oracle, asset: &Sep40Asset) -> OraclePolicy {
    OraclePolicy {
        feeds: vec![env, a.feed(env, asset), b.feed(env, asset)],
        min_sources: 2,
        max_dev_bps: 100,
        obs_window: 3_600,
        max_future_skew: 60,
    }
}

pub fn gold_instrument(env: &Env, token: &Address, oracle: OraclePolicy) -> Instrument {
    Instrument {
        id: Symbol::new(env, "TGOLD"),
        token: token.clone(),
        decimals: 7,
        class: AssetClass::Rwa,
        issuer: String::from_str(env, "SIDERIQ TEST ISSUER (testnet stand-in, not Matrixdock)"),
        underlying: String::from_str(env, "1 troy oz gold reference (test token)"),
        restrictions: String::from_str(env, "Test asset. No redemption."),
        oracle,
        spot_enabled: true,
        options_enabled: true,
        max_option_collateral: u(1_000_000),
        max_expiry_secs: 90 * 86_400,
        is_test_asset: true,
    }
}
