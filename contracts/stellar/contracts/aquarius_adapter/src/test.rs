extern crate std;

use super::*;
use soroban_sdk::testutils::{Address as _, Ledger};
use soroban_sdk::{contract, contractimpl, token::StellarAssetClient, BytesN};

// ---------------------------------------------------------------------------
// Mocks that reproduce the Aquarius pool's auth pattern: `swap` calls
// `user.require_auth()` and then `token_in.transfer(user, pool, in_amount)`
// itself, so a contract user must pre-authorise that nested transfer.
// ---------------------------------------------------------------------------

#[contracttype]
enum MKey {
    Tokens,
    Num,
    Short,
    Pools,
}

#[contract]
pub struct MockPool;

#[contractimpl]
impl MockPool {
    /// Fixed price: tokens[0] -> tokens[1] gives `in * num / 1e7`,
    /// tokens[1] -> tokens[0] gives `in * 1e7 / num`.
    pub fn __constructor(env: Env, tokens: Vec<Address>, num: i128, short: bool) {
        env.storage().instance().set(&MKey::Tokens, &tokens);
        env.storage().instance().set(&MKey::Num, &num);
        env.storage().instance().set(&MKey::Short, &short);
    }
    pub fn get_tokens(env: Env) -> Vec<Address> {
        env.storage().instance().get(&MKey::Tokens).unwrap()
    }
    pub fn estimate_swap(env: Env, in_idx: u32, out_idx: u32, in_amount: u128) -> u128 {
        assert!(in_idx != out_idx && in_idx < 2 && out_idx < 2);
        let num: i128 = env.storage().instance().get(&MKey::Num).unwrap();
        let a = in_amount as i128;
        (if in_idx == 0 { a * num / 10_000_000 } else { a * 10_000_000 / num }) as u128
    }
    pub fn swap(env: Env, user: Address, in_idx: u32, out_idx: u32, in_amount: u128, out_min: u128) -> u128 {
        user.require_auth();
        let out = Self::estimate_swap(env.clone(), in_idx, out_idx, in_amount);
        assert!(out >= out_min, "out_min");
        let tokens = Self::get_tokens(env.clone());
        let me = env.current_contract_address();
        token::Client::new(&env, &tokens.get(in_idx).unwrap()).transfer(&user, &me, &(in_amount as i128));
        let short: bool = env.storage().instance().get(&MKey::Short).unwrap();
        let paid = if short { out - 1 } else { out };
        token::Client::new(&env, &tokens.get(out_idx).unwrap()).transfer(&me, &user, &(paid as i128));
        out
    }
}

#[contract]
pub struct MockRouter;

#[contractimpl]
impl MockRouter {
    pub fn __constructor(env: Env, pools: Map<BytesN<32>, Address>) {
        env.storage().instance().set(&MKey::Pools, &pools);
    }
    pub fn get_pools(env: Env, tokens: Vec<Address>) -> Map<BytesN<32>, Address> {
        let a = tokens.get(0).unwrap();
        let b = tokens.get(1).unwrap();
        assert!(a < b, "tokens must be sorted");
        env.storage().instance().get(&MKey::Pools).unwrap()
    }
}

#[contract]
pub struct EngineLike;

#[contractimpl]
impl EngineLike {
    pub fn run(
        env: Env,
        adapter: Address,
        token_in: Address,
        token_out: Address,
        amount_in: i128,
        min_out: i128,
        preauth: bool,
    ) -> i128 {
        let me = env.current_contract_address();
        if preauth {
            let args: Vec<Val> = vec![&env, me.into_val(&env), adapter.into_val(&env), amount_in.into_val(&env)];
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
        }
        AquariusAdapterClient::new(&env, &adapter).swap_exact_in(&me, &token_in, &token_out, &amount_in, &min_out, &me)
    }
}

const S7: i128 = 10_000_000;
const NUM: i128 = 2_739; // tokens[0] -> tokens[1] rate (x 1e-7)

struct Ctx<'a> {
    env: Env,
    t0: token::Client<'a>,
    t1: token::Client<'a>,
    adapter: Address,
    engine: EngineLikeClient<'a>,
    good: Address,
}

/// Two pools for the pair: a worse one (rate NUM/2) and a better one (NUM).
fn setup<'a>(short_best: bool) -> Ctx<'a> {
    let env = Env::default();
    env.ledger().with_mut(|l| {
        l.timestamp = 1_800_000_000;
        l.protocol_version = 30;
    });
    env.mock_all_auths();
    let mk = |env: &Env| env.register_stellar_asset_contract_v2(Address::generate(env)).address();
    let (x, y) = (mk(&env), mk(&env));
    let (a, b) = if x < y { (x, y) } else { (y, x) };
    let tokens = vec![&env, a.clone(), b.clone()];
    let worse = env.register(MockPool, (tokens.clone(), NUM / 2, false));
    let good = env.register(MockPool, (tokens.clone(), NUM, short_best));
    let mut pools: Map<BytesN<32>, Address> = Map::new(&env);
    pools.set(BytesN::from_array(&env, &[1; 32]), worse.clone());
    pools.set(BytesN::from_array(&env, &[2; 32]), good.clone());
    let router = env.register(MockRouter, (pools,));
    let adapter = env.register(AquariusAdapter, (router,));
    let engine_id = env.register(EngineLike, ());
    for p in [&worse, &good] {
        StellarAssetClient::new(&env, &a).mint(p, &(1_000_000 * S7));
        StellarAssetClient::new(&env, &b).mint(p, &(1_000 * S7));
    }
    StellarAssetClient::new(&env, &a).mint(&engine_id, &(10_000 * S7));
    StellarAssetClient::new(&env, &b).mint(&engine_id, &(10 * S7));
    env.set_auths(&[]);
    Ctx {
        t0: token::Client::new(&env, &a),
        t1: token::Client::new(&env, &b),
        engine: EngineLikeClient::new(&env, &engine_id),
        adapter,
        good,
        env,
    }
}

#[test]
fn routes_to_best_pool_with_engine_preauth() {
    let c = setup(false);
    let amount = 3_650 * S7;
    let expect = amount * NUM / S7;
    let got = c.engine.run(&c.adapter, &c.t0.address, &c.t1.address, &amount, &expect, &true);
    assert_eq!(got, expect);
    assert_eq!(c.t1.balance(&c.engine.address), 10 * S7 + expect);
    assert_eq!(c.t0.balance(&c.good), 1_000_000 * S7 + amount);
    assert_eq!(c.t0.balance(&c.adapter), 0);
    assert_eq!(c.t1.balance(&c.adapter), 0);
}

#[test]
fn reverse_direction_and_quote() {
    let c = setup(false);
    let a = AquariusAdapterClient::new(&c.env, &c.adapter);
    let q = a.quote_exact_in(&c.t1.address, &c.t0.address, &S7);
    // best pool for t1 -> t0 is the one with the *lower* NUM (more t0 per t1)
    assert_eq!(q, S7 * S7 / (NUM / 2));
    let got = c.engine.run(&c.adapter, &c.t1.address, &c.t0.address, &S7, &q, &true);
    assert_eq!(got, q);
}

#[test]
fn rejects_without_engine_preauth() {
    let c = setup(false);
    assert!(c.engine.try_run(&c.adapter, &c.t0.address, &c.t1.address, &(10 * S7), &1, &false).is_err());
    assert_eq!(c.t0.balance(&c.engine.address), 10_000 * S7);
}

#[test]
fn slippage_bound_enforced() {
    let c = setup(false);
    let amount = 100 * S7;
    let too_much = amount * NUM / S7 + 1;
    assert!(c.engine.try_run(&c.adapter, &c.t0.address, &c.t1.address, &amount, &too_much, &true).is_err());
}

#[test]
fn short_delivery_is_caught_by_measurement() {
    let c = setup(true);
    let amount = 100 * S7;
    let reported = amount * NUM / S7;
    assert!(c.engine.try_run(&c.adapter, &c.t0.address, &c.t1.address, &amount, &reported, &true).is_err());
}

#[test]
fn no_pool_for_unknown_token() {
    let c = setup(false);
    let other = c.env.register_stellar_asset_contract_v2(Address::generate(&c.env)).address();
    let a = AquariusAdapterClient::new(&c.env, &c.adapter);
    assert!(a.try_quote_exact_in(&c.t0.address, &other, &S7).is_err());
}
