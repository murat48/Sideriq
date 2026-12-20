//! SIDERIQ TEST AMM — test liquidity only, not a production DEX.
//!
//! A minimal two-token constant-product pool implementing the SIDERIQ
//! `SwapAdapter` interface. It exists so the order engine and the atomic
//! Protected Order can be exercised locally and on testnet against an
//! executable venue whose state is fully on-chain. Reserves are tracked
//! internally (donations do not move the price). Liquidity is provided by
//! the pool admin; there are no LP shares. The UI labels every quote from
//! this pool as TEST LIQUIDITY.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error, token,
    Address, Env, String,
};

#[contracttype]
enum Key {
    Admin,
    A,
    B,
    Fee,
    Reserves,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    BadToken = 1,
    BadAmount = 2,
    Slippage = 3,
    NoLiquidity = 4,
    Overflow = 5,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Swap {
    #[topic]
    pub from: Address,
    pub token_in: Address,
    pub amount_in: i128,
    pub amount_out: i128,
    pub to: Address,
}

const BUMP: u32 = 535_000;
const THRESHOLD: u32 = 100_000;

#[contract]
pub struct TestAmm;

fn reserves(env: &Env) -> (i128, i128) {
    env.storage().instance().get(&Key::Reserves).unwrap_or((0, 0))
}

fn tokens(env: &Env) -> (Address, Address) {
    let s = env.storage().instance();
    (s.get(&Key::A).unwrap(), s.get(&Key::B).unwrap())
}

fn out_for(env: &Env, r_in: i128, r_out: i128, amount_in: i128) -> Result<i128, Error> {
    if amount_in <= 0 {
        return Err(Error::BadAmount);
    }
    if r_in <= 0 || r_out <= 0 {
        return Err(Error::NoLiquidity);
    }
    let fee: u32 = env.storage().instance().get(&Key::Fee).unwrap();
    let in_after_fee = amount_in
        .checked_mul(10_000 - fee as i128)
        .ok_or(Error::Overflow)?;
    let num = in_after_fee.checked_mul(r_out).ok_or(Error::Overflow)?;
    let den = r_in
        .checked_mul(10_000)
        .and_then(|v| v.checked_add(in_after_fee))
        .ok_or(Error::Overflow)?;
    Ok(num / den)
}

#[contractimpl]
impl TestAmm {
    pub fn __constructor(env: Env, admin: Address, token_a: Address, token_b: Address, fee_bps: u32) {
        if token_a == token_b || fee_bps >= 1_000 {
            panic_with_error!(&env, Error::BadToken);
        }
        let s = env.storage().instance();
        s.set(&Key::Admin, &admin);
        s.set(&Key::A, &token_a);
        s.set(&Key::B, &token_b);
        s.set(&Key::Fee, &fee_bps);
    }

    pub fn name(env: Env) -> String {
        String::from_str(&env, "SIDERIQ TEST AMM (test liquidity)")
    }

    pub fn tokens(env: Env) -> (Address, Address) {
        tokens(&env)
    }

    pub fn reserves(env: Env) -> (i128, i128) {
        reserves(&env)
    }

    pub fn fee_bps(env: Env) -> u32 {
        env.storage().instance().get(&Key::Fee).unwrap()
    }

    /// Seed or top up liquidity (admin only; no LP shares are issued).
    pub fn add_liquidity(env: Env, amount_a: i128, amount_b: i128) {
        let admin: Address = env.storage().instance().get(&Key::Admin).unwrap();
        admin.require_auth();
        if amount_a < 0 || amount_b < 0 {
            panic_with_error!(&env, Error::BadAmount);
        }
        let (a, b) = tokens(&env);
        let me = env.current_contract_address();
        if amount_a > 0 {
            token::Client::new(&env, &a).transfer(&admin, &me, &amount_a);
        }
        if amount_b > 0 {
            token::Client::new(&env, &b).transfer(&admin, &me, &amount_b);
        }
        let (ra, rb) = reserves(&env);
        env.storage().instance().set(&Key::Reserves, &(ra + amount_a, rb + amount_b));
        env.storage().instance().extend_ttl(THRESHOLD, BUMP);
    }

    /// Withdraw pool liquidity (admin only). Pool liquidity belongs to the
    /// test-pool operator; no user funds are ever held between calls.
    pub fn remove_liquidity(env: Env, amount_a: i128, amount_b: i128) {
        let admin: Address = env.storage().instance().get(&Key::Admin).unwrap();
        admin.require_auth();
        let (ra, rb) = reserves(&env);
        if amount_a < 0 || amount_b < 0 || amount_a > ra || amount_b > rb {
            panic_with_error!(&env, Error::BadAmount);
        }
        let (a, b) = tokens(&env);
        let me = env.current_contract_address();
        if amount_a > 0 {
            token::Client::new(&env, &a).transfer(&me, &admin, &amount_a);
        }
        if amount_b > 0 {
            token::Client::new(&env, &b).transfer(&me, &admin, &amount_b);
        }
        env.storage().instance().set(&Key::Reserves, &(ra - amount_a, rb - amount_b));
    }

    pub fn quote_exact_in(env: Env, token_in: Address, token_out: Address, amount_in: i128) -> Result<i128, Error> {
        let (a, b) = tokens(&env);
        let (ra, rb) = reserves(&env);
        if token_in == a && token_out == b {
            out_for(&env, ra, rb, amount_in)
        } else if token_in == b && token_out == a {
            out_for(&env, rb, ra, amount_in)
        } else {
            Err(Error::BadToken)
        }
    }

    pub fn swap_exact_in(
        env: Env,
        from: Address,
        token_in: Address,
        token_out: Address,
        amount_in: i128,
        min_out: i128,
        to: Address,
    ) -> Result<i128, Error> {
        from.require_auth();
        let (a, b) = tokens(&env);
        let (ra, rb) = reserves(&env);
        let a_to_b = if token_in == a && token_out == b {
            true
        } else if token_in == b && token_out == a {
            false
        } else {
            return Err(Error::BadToken);
        };
        let out = if a_to_b { out_for(&env, ra, rb, amount_in)? } else { out_for(&env, rb, ra, amount_in)? };
        if out < min_out || out <= 0 {
            return Err(Error::Slippage);
        }
        let me = env.current_contract_address();
        token::Client::new(&env, &token_in).transfer(&from, &me, &amount_in);
        token::Client::new(&env, &token_out).transfer(&me, &to, &out);
        let new = if a_to_b { (ra + amount_in, rb - out) } else { (ra - out, rb + amount_in) };
        env.storage().instance().set(&Key::Reserves, &new);
        env.storage().instance().extend_ttl(THRESHOLD, BUMP);
        Swap { from, token_in, amount_in, amount_out: out, to }.publish(&env);
        Ok(out)
    }
}
