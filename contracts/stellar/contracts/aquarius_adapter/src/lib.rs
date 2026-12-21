//! SIDERIQ SwapAdapter for the Aquarius AMM.
//!
//! Pools are discovered through the Aquarius router (`get_pools` for the
//! sorted token pair); the adapter picks the pool with the best estimate and
//! swaps on it directly:
//!
//! 1. pulls `amount_in` from `from` (pre-authorised by the order engine);
//! 2. authorises the pool's `token_in.transfer(adapter, pool, amount_in)` and
//!    calls `pool.swap(adapter, in_idx, out_idx, amount_in, min_out)`;
//! 3. measures what actually arrived and forwards it to `to`.
//!
//! Stateless apart from the router address fixed at deploy time. No admin,
//! no funds held between calls.
#![no_std]

use soroban_sdk::auth::{ContractContext, InvokerContractAuthEntry, SubContractInvocation};
use soroban_sdk::{
    contract, contractclient, contracterror, contractimpl, contracttype, token, vec, Address, BytesN,
    Env, IntoVal, Map, String, Symbol, Val, Vec,
};

/// Subset of the Aquarius liquidity-pool router used here.
#[contractclient(name = "AquaRouterClient")]
pub trait AquaRouter {
    fn get_pools(env: Env, tokens: Vec<Address>) -> Map<BytesN<32>, Address>;
}

/// Subset of an Aquarius pool (standard or stableswap).
#[contractclient(name = "AquaPoolClient")]
pub trait AquaPool {
    fn get_tokens(env: Env) -> Vec<Address>;
    fn estimate_swap(env: Env, in_idx: u32, out_idx: u32, in_amount: u128) -> u128;
    fn swap(env: Env, user: Address, in_idx: u32, out_idx: u32, in_amount: u128, out_min: u128) -> u128;
}

#[contracttype]
enum Key {
    Router,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    BadAmount = 1,
    BadToken = 2,
    Slippage = 3,
    DeliveryMismatch = 4,
    NoPool = 5,
}

/// Upper bound on pools inspected per pair, to keep the cost bounded.
const MAX_POOLS: u32 = 4;
const BUMP: u32 = 535_000;
const THRESHOLD: u32 = 100_000;

#[contract]
pub struct AquariusAdapter;

fn router(env: &Env) -> Address {
    env.storage().instance().extend_ttl(THRESHOLD, BUMP);
    env.storage().instance().get(&Key::Router).unwrap()
}

fn bal(env: &Env, t: &Address, who: &Address) -> i128 {
    token::Client::new(env, t).balance(who)
}

/// Best pool for `token_in -> token_out`: (pool, in_idx, out_idx, estimate).
fn best_pool(
    env: &Env,
    token_in: &Address,
    token_out: &Address,
    amount_in: i128,
) -> Result<(Address, u32, u32, u128), Error> {
    if amount_in <= 0 {
        return Err(Error::BadAmount);
    }
    if token_in == token_out {
        return Err(Error::BadToken);
    }
    let tokens = if token_in < token_out {
        vec![env, token_in.clone(), token_out.clone()]
    } else {
        vec![env, token_out.clone(), token_in.clone()]
    };
    let pools = AquaRouterClient::new(env, &router(env)).get_pools(&tokens);
    let mut best: Option<(Address, u32, u32, u128)> = None;
    for (i, (_, pool)) in pools.iter().enumerate() {
        if i as u32 >= MAX_POOLS {
            break;
        }
        let p = AquaPoolClient::new(env, &pool);
        let Ok(Ok(pt)) = p.try_get_tokens() else { continue };
        let (Some(ii), Some(oi)) = (pt.first_index_of(token_in), pt.first_index_of(token_out)) else { continue };
        let Ok(Ok(est)) = p.try_estimate_swap(&ii, &oi, &(amount_in as u128)) else { continue };
        if best.as_ref().map_or(true, |b| est > b.3) {
            best = Some((pool, ii, oi, est));
        }
    }
    best.ok_or(Error::NoPool)
}

#[contractimpl]
impl AquariusAdapter {
    pub fn __constructor(env: Env, router: Address) {
        env.storage().instance().set(&Key::Router, &router);
    }

    pub fn name(env: Env) -> String {
        String::from_str(&env, "Aquarius (via SIDERIQ adapter)")
    }

    pub fn router(env: Env) -> Address {
        router(&env)
    }

    pub fn quote_exact_in(env: Env, token_in: Address, token_out: Address, amount_in: i128) -> Result<i128, Error> {
        let (_, _, _, est) = best_pool(&env, &token_in, &token_out, amount_in)?;
        i128::try_from(est).map_err(|_| Error::BadAmount)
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
        if min_out < 0 {
            return Err(Error::BadAmount);
        }
        let (pool, ii, oi, _) = best_pool(&env, &token_in, &token_out, amount_in)?;
        let me = env.current_contract_address();
        let in_before = bal(&env, &token_in, &me);
        let out_before = bal(&env, &token_out, &me);

        token::Client::new(&env, &token_in).transfer(&from, &me, &amount_in);

        // The pool pulls the input from us; authorise exactly that transfer.
        let args: Vec<Val> = vec![&env, me.into_val(&env), pool.into_val(&env), amount_in.into_val(&env)];
        env.authorize_as_current_contract(vec![
            &env,
            InvokerContractAuthEntry::Contract(SubContractInvocation {
                context: ContractContext {
                    contract: token_in.clone(),
                    fn_name: Symbol::new(&env, "transfer"),
                    args,
                },
                sub_invocations: vec![&env],
            }),
        ]);
        AquaPoolClient::new(&env, &pool).swap(&me, &ii, &oi, &(amount_in as u128), &(min_out as u128));

        if bal(&env, &token_in, &me) != in_before {
            return Err(Error::DeliveryMismatch);
        }
        let got = bal(&env, &token_out, &me) - out_before;
        if got < min_out || got <= 0 {
            return Err(Error::Slippage);
        }
        token::Client::new(&env, &token_out).transfer(&me, &to, &got);
        Ok(got)
    }
}

#[cfg(test)]
mod test;
