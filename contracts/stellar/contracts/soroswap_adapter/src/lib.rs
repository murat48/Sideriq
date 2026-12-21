//! SIDERIQ SwapAdapter for Soroswap (Uniswap-V2-style router on Soroban).
//!
//! The order engine pre-authorises exactly `token_in.transfer(engine,
//! adapter, amount_in)`. This adapter then:
//!
//! 1. pulls `amount_in` from `from`;
//! 2. authorises the router's `token_in.transfer(adapter, pair, amount_in)`
//!    and calls `swap_exact_tokens_for_tokens` with itself as recipient and
//!    `min_out` passed through;
//! 3. measures what actually arrived and forwards it to `to`.
//!
//! The adapter is stateless apart from the router address fixed at deploy
//! time. It has no admin, holds no funds between calls, and the engine
//! re-checks balances on its side as well.
#![no_std]

use soroban_sdk::auth::{ContractContext, InvokerContractAuthEntry, SubContractInvocation};
use soroban_sdk::{
    contract, contractclient, contracterror, contractimpl, contracttype, token, vec, Address, Env,
    IntoVal, String, Symbol, Val, Vec,
};

/// The subset of the Soroswap router interface used here. Signatures match
/// `soroswap/core` `contracts/router/src/lib.rs`.
#[contractclient(name = "SoroswapRouterClient")]
pub trait SoroswapRouter {
    fn swap_exact_tokens_for_tokens(
        env: Env,
        amount_in: i128,
        amount_out_min: i128,
        path: Vec<Address>,
        to: Address,
        deadline: u64,
    ) -> Vec<i128>;
    fn router_get_amounts_out(env: Env, amount_in: i128, path: Vec<Address>) -> Vec<i128>;
    fn router_pair_for(env: Env, token_a: Address, token_b: Address) -> Address;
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
}

const BUMP: u32 = 535_000;
const THRESHOLD: u32 = 100_000;

#[contract]
pub struct SoroswapAdapter;

fn router(env: &Env) -> Address {
    env.storage().instance().extend_ttl(THRESHOLD, BUMP);
    env.storage().instance().get(&Key::Router).unwrap()
}

fn bal(env: &Env, t: &Address, who: &Address) -> i128 {
    token::Client::new(env, t).balance(who)
}

#[contractimpl]
impl SoroswapAdapter {
    pub fn __constructor(env: Env, router: Address) {
        env.storage().instance().set(&Key::Router, &router);
    }

    pub fn name(env: Env) -> String {
        String::from_str(&env, "Soroswap (via SIDERIQ adapter)")
    }

    pub fn router(env: Env) -> Address {
        router(&env)
    }

    pub fn quote_exact_in(env: Env, token_in: Address, token_out: Address, amount_in: i128) -> Result<i128, Error> {
        if amount_in <= 0 {
            return Err(Error::BadAmount);
        }
        if token_in == token_out {
            return Err(Error::BadToken);
        }
        let amounts = SoroswapRouterClient::new(&env, &router(&env))
            .router_get_amounts_out(&amount_in, &vec![&env, token_in, token_out]);
        amounts.last().ok_or(Error::BadToken)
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
        if amount_in <= 0 || min_out < 0 {
            return Err(Error::BadAmount);
        }
        if token_in == token_out {
            return Err(Error::BadToken);
        }
        let r = SoroswapRouterClient::new(&env, &router(&env));
        let me = env.current_contract_address();
        let in_before = bal(&env, &token_in, &me);
        let out_before = bal(&env, &token_out, &me);

        token::Client::new(&env, &token_in).transfer(&from, &me, &amount_in);

        // The router moves the input from us to the pair; authorise exactly that.
        let pair = r.router_pair_for(&token_in, &token_out);
        let args: Vec<Val> = vec![&env, me.into_val(&env), pair.into_val(&env), amount_in.into_val(&env)];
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
        let deadline = env.ledger().timestamp() + 1;
        r.swap_exact_tokens_for_tokens(
            &amount_in,
            &min_out,
            &vec![&env, token_in.clone(), token_out.clone()],
            &me,
            &deadline,
        );

        // Every unit pulled must have gone to the pool, and the output is what we measure.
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
