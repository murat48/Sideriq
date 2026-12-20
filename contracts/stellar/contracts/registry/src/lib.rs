//! SIDERIQ AssetRegistry + OracleGuard.
//!
//! * Canonical instrument identities: the instrument id maps to an exact token
//!   contract address. Asset code alone is never treated as identity.
//! * Per-instrument risk settings. Options may only be enabled for RWA
//!   instruments: crypto options (XLM/BTC/ETH, ...) are rejected on-chain.
//! * Oracle policy validation at registration time (feed decimals/resolution
//!   are read from the live feed and must match the configured snapshot).
//! * `spot_price` returns a fresh, quorum-checked reference price or fails.
//!
//! The registry is upgradeable by its admin; the options market snapshots the
//! oracle policy into each offer so registry changes cannot alter existing
//! obligations.
#![no_std]

use sideriq_types::oracle::{observe_spot, validate_policy, ObserveError};
use sideriq_types::{AssetClass, Instrument, PriceData, Sep40Client, PRICE_DECIMALS};
use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error, token,
    Address, BytesN, Env, Symbol, Vec,
};

#[contracttype]
enum Key {
    Admin,
    PendingAdmin,
    Settlement,
    Ids,
    Inst(Symbol),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    NotFound = 1,
    CryptoOptionsForbidden = 2,
    BadOraclePolicy = 3,
    FeedMetadataMismatch = 4,
    TokenDecimalsMismatch = 5,
    BadRiskSettings = 6,
    SettlementDecimals = 7,
    NoPendingAdmin = 8,
    InsufficientQuorum = 10,
    Disagreement = 11,
    InvalidPrice = 12,
    Overflow = 13,
    Disabled = 14,
}

impl From<ObserveError> for Error {
    fn from(e: ObserveError) -> Self {
        match e {
            ObserveError::BadPolicy => Error::BadOraclePolicy,
            ObserveError::InsufficientQuorum => Error::InsufficientQuorum,
            ObserveError::Disagreement => Error::Disagreement,
            ObserveError::InvalidPrice => Error::InvalidPrice,
            ObserveError::Overflow => Error::Overflow,
        }
    }
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct InstrumentSet {
    #[topic]
    pub id: Symbol,
    pub token: Address,
    pub spot_enabled: bool,
    pub options_enabled: bool,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AdminChanged {
    pub admin: Address,
}

const INSTANCE_BUMP: u32 = 535_000;
const INSTANCE_THRESHOLD: u32 = 100_000;

#[contract]
pub struct Registry;

fn admin(env: &Env) -> Address {
    env.storage().instance().get(&Key::Admin).unwrap()
}

fn bump(env: &Env) {
    env.storage().instance().extend_ttl(INSTANCE_THRESHOLD, INSTANCE_BUMP);
}

#[contractimpl]
impl Registry {
    pub fn __constructor(env: Env, admin: Address, settlement_token: Address) {
        let dec = token::Client::new(&env, &settlement_token).decimals();
        if dec != PRICE_DECIMALS {
            panic_with_error!(&env, Error::SettlementDecimals);
        }
        let s = env.storage().instance();
        s.set(&Key::Admin, &admin);
        s.set(&Key::Settlement, &settlement_token);
        s.set(&Key::Ids, &Vec::<Symbol>::new(&env));
    }

    pub fn admin(env: Env) -> Address {
        admin(&env)
    }

    pub fn settlement_token(env: Env) -> Address {
        env.storage().instance().get(&Key::Settlement).unwrap()
    }

    /// Register or update an instrument. Validates everything that can be
    /// validated on-chain; issuer/legal facts are verified off-chain and
    /// recorded in docs/INTEGRATION_MATRIX.md.
    pub fn set_instrument(env: Env, inst: Instrument) -> Result<(), Error> {
        admin(&env).require_auth();
        bump(&env);
        if inst.options_enabled && inst.class != AssetClass::Rwa {
            return Err(Error::CryptoOptionsForbidden);
        }
        if inst.decimals > 18
            || inst.max_option_collateral < 0
            || (inst.options_enabled && (inst.max_option_collateral == 0 || inst.max_expiry_secs == 0))
        {
            return Err(Error::BadRiskSettings);
        }
        validate_policy(&inst.oracle).map_err(Error::from)?;
        for f in inst.oracle.feeds.iter() {
            let c = Sep40Client::new(&env, &f.oracle);
            if c.decimals() != f.decimals || c.resolution() != f.resolution {
                return Err(Error::FeedMetadataMismatch);
            }
        }
        if token::Client::new(&env, &inst.token).decimals() != inst.decimals {
            return Err(Error::TokenDecimalsMismatch);
        }
        let s = env.storage().persistent();
        let key = Key::Inst(inst.id.clone());
        if !s.has(&key) {
            let mut ids: Vec<Symbol> = env.storage().instance().get(&Key::Ids).unwrap();
            ids.push_back(inst.id.clone());
            env.storage().instance().set(&Key::Ids, &ids);
        }
        s.set(&key, &inst);
        s.extend_ttl(&key, INSTANCE_THRESHOLD, INSTANCE_BUMP);
        InstrumentSet {
            id: inst.id.clone(),
            token: inst.token.clone(),
            spot_enabled: inst.spot_enabled,
            options_enabled: inst.options_enabled,
        }
        .publish(&env);
        Ok(())
    }

    /// Disable trading of an instrument without deleting its record. Existing
    /// option positions keep settling under their snapshotted policy.
    pub fn disable(env: Env, id: Symbol) -> Result<(), Error> {
        admin(&env).require_auth();
        let mut inst = Self::instrument(env.clone(), id)?;
        inst.spot_enabled = false;
        inst.options_enabled = false;
        let key = Key::Inst(inst.id.clone());
        env.storage().persistent().set(&key, &inst);
        InstrumentSet {
            id: inst.id.clone(),
            token: inst.token.clone(),
            spot_enabled: false,
            options_enabled: false,
        }
        .publish(&env);
        Ok(())
    }

    pub fn instrument(env: Env, id: Symbol) -> Result<Instrument, Error> {
        let key = Key::Inst(id);
        let s = env.storage().persistent();
        match s.get::<_, Instrument>(&key) {
            Some(i) => {
                s.extend_ttl(&key, INSTANCE_THRESHOLD, INSTANCE_BUMP);
                Ok(i)
            }
            None => Err(Error::NotFound),
        }
    }

    pub fn instruments(env: Env) -> Vec<Symbol> {
        env.storage().instance().get(&Key::Ids).unwrap()
    }

    /// Fresh, quorum-checked reference price in PRICE_DECIMALS. Fails rather
    /// than returning stale, disagreeing or partial data.
    pub fn spot_price(env: Env, id: Symbol) -> Result<PriceData, Error> {
        let inst = Self::instrument(env.clone(), id)?;
        let o = observe_spot(&env, &inst.oracle, PRICE_DECIMALS)?;
        Ok(PriceData { price: o.price, timestamp: o.oldest_ts })
    }

    pub fn propose_admin(env: Env, new_admin: Address) {
        admin(&env).require_auth();
        env.storage().instance().set(&Key::PendingAdmin, &new_admin);
    }

    pub fn accept_admin(env: Env) -> Result<(), Error> {
        let pending: Address = env
            .storage()
            .instance()
            .get(&Key::PendingAdmin)
            .ok_or(Error::NoPendingAdmin)?;
        pending.require_auth();
        env.storage().instance().set(&Key::Admin, &pending);
        env.storage().instance().remove(&Key::PendingAdmin);
        AdminChanged { admin: pending }.publish(&env);
        Ok(())
    }

    pub fn upgrade(env: Env, wasm_hash: BytesN<32>) {
        admin(&env).require_auth();
        env.deployer()
            .update_current_contract(soroban_sdk::ContractExecutable::Wasm(wasm_hash));
    }
}

#[cfg(test)]
mod test;
