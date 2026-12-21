extern crate std;

use super::*;
use soroban_sdk::testutils::{Address as _, Ledger};
use soroban_sdk::{contract, contractimpl, token::StellarAssetClient};

// ---------------------------------------------------------------------------
// Mocks that reproduce the Soroswap router's auth pattern: the router calls
// `to.require_auth()` and then `token.transfer(to, pair, amount_in)` itself,
// so the recipient must pre-authorise that nested transfer.
// ---------------------------------------------------------------------------

#[contract]
pub struct MockPair;

#[contractimpl]
impl MockPair {
    pub fn pay(env: Env, token: Address, to: Address, amount: i128) {
        token::Client::new(&env, &token).transfer(&env.current_contract_address(), &to, &amount);
    }
}

#[contracttype]
enum MKey {
    Pair,
    Num,
    Short,
}

#[contract]
pub struct MockRouter;

#[contractimpl]
impl MockRouter {
    /// Fixed price `out = in * num / 1e7`. `short` makes the pair deliver
    /// one unit less than the router reports.
    pub fn __constructor(env: Env, pair: Address, num: i128, short: bool) {
        env.storage().instance().set(&MKey::Pair, &pair);
        env.storage().instance().set(&MKey::Num, &num);
        env.storage().instance().set(&MKey::Short, &short);
    }
    pub fn router_pair_for(env: Env, _a: Address, _b: Address) -> Address {
        env.storage().instance().get(&MKey::Pair).unwrap()
    }
    pub fn router_get_amounts_out(env: Env, amount_in: i128, _path: Vec<Address>) -> Vec<i128> {
        let num: i128 = env.storage().instance().get(&MKey::Num).unwrap();
        vec![&env, amount_in, amount_in * num / 10_000_000]
    }
    pub fn swap_exact_tokens_for_tokens(
        env: Env,
        amount_in: i128,
        amount_out_min: i128,
        path: Vec<Address>,
        to: Address,
        deadline: u64,
    ) -> Vec<i128> {
        to.require_auth();
        assert!(env.ledger().timestamp() < deadline, "deadline");
        let amounts = Self::router_get_amounts_out(env.clone(), amount_in, path.clone());
        let out = amounts.get(1).unwrap();
        assert!(out >= amount_out_min, "insufficient output");
        let pair: Address = env.storage().instance().get(&MKey::Pair).unwrap();
        token::Client::new(&env, &path.get(0).unwrap()).transfer(&to, &pair, &amount_in);
        let short: bool = env.storage().instance().get(&MKey::Short).unwrap();
        let paid = if short { out - 1 } else { out };
        MockPairClient::new(&env, &pair).pay(&path.get(1).unwrap(), &to, &paid);
        amounts
    }
}

/// Calls the adapter the way the order engine does: pre-authorise exactly
/// `token_in.transfer(me, adapter, amount_in)`, then `swap_exact_in`.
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
        SoroswapAdapterClient::new(&env, &adapter).swap_exact_in(&me, &token_in, &token_out, &amount_in, &min_out, &me)
    }
}

struct Ctx<'a> {
    env: Env,
    usd: token::Client<'a>,
    gold: token::Client<'a>,
    adapter: Address,
    engine: EngineLikeClient<'a>,
    pair: Address,
}

const S7: i128 = 10_000_000;
// 1 TESTUSD (7dp) buys 1/3650 TGOLD: num = 1e7 / 3650
const NUM: i128 = 2_739;

fn setup<'a>(short: bool) -> Ctx<'a> {
    let env = Env::default();
    env.ledger().with_mut(|l| {
        l.timestamp = 1_800_000_000;
        l.protocol_version = 30;
    });
    env.mock_all_auths();
    let mk = |env: &Env| env.register_stellar_asset_contract_v2(Address::generate(env)).address();
    let usd_id = mk(&env);
    let gold_id = mk(&env);
    let pair = env.register(MockPair, ());
    let router = env.register(MockRouter, (pair.clone(), NUM, short));
    let adapter = env.register(SoroswapAdapter, (router,));
    let engine_id = env.register(EngineLike, ());
    StellarAssetClient::new(&env, &usd_id).mint(&engine_id, &(10_000 * S7));
    StellarAssetClient::new(&env, &gold_id).mint(&pair, &(1_000 * S7));
    // From here on every require_auth is enforced for real.
    env.set_auths(&[]);
    Ctx {
        usd: token::Client::new(&env, &usd_id),
        gold: token::Client::new(&env, &gold_id),
        engine: EngineLikeClient::new(&env, &engine_id),
        adapter,
        pair,
        env,
    }
}

#[test]
fn swaps_with_exactly_the_engine_preauth() {
    let c = setup(false);
    let amount = 3_650 * S7;
    let expect = amount * NUM / S7;
    let got = c.engine.run(&c.adapter, &c.usd.address, &c.gold.address, &amount, &expect, &true);
    assert_eq!(got, expect);
    assert_eq!(c.gold.balance(&c.engine.address), expect);
    assert_eq!(c.usd.balance(&c.engine.address), 10_000 * S7 - amount);
    assert_eq!(c.usd.balance(&c.pair), amount);
    // the adapter keeps nothing
    assert_eq!(c.usd.balance(&c.adapter), 0);
    assert_eq!(c.gold.balance(&c.adapter), 0);
}

#[test]
fn quote_matches_router() {
    let c = setup(false);
    let q = SoroswapAdapterClient::new(&c.env, &c.adapter).quote_exact_in(&c.usd.address, &c.gold.address, &(100 * S7));
    assert_eq!(q, 100 * S7 * NUM / S7);
}

#[test]
fn rejects_without_engine_preauth() {
    let c = setup(false);
    let r = c.engine.try_run(&c.adapter, &c.usd.address, &c.gold.address, &(10 * S7), &1, &false);
    assert!(r.is_err());
    assert_eq!(c.usd.balance(&c.engine.address), 10_000 * S7);
}

#[test]
fn slippage_bound_passed_to_router() {
    let c = setup(false);
    let amount = 100 * S7;
    let too_much = amount * NUM / S7 + 1;
    assert!(c.engine.try_run(&c.adapter, &c.usd.address, &c.gold.address, &amount, &too_much, &true).is_err());
    assert_eq!(c.usd.balance(&c.engine.address), 10_000 * S7);
}

#[test]
fn short_delivery_is_caught_by_measurement() {
    let c = setup(true);
    let amount = 100 * S7;
    let reported = amount * NUM / S7;
    // router says `reported`, pair pays reported - 1: min_out = reported must fail
    assert!(c.engine.try_run(&c.adapter, &c.usd.address, &c.gold.address, &amount, &reported, &true).is_err());
    // with a looser bound it succeeds and returns what actually arrived
    let got = c.engine.run(&c.adapter, &c.usd.address, &c.gold.address, &amount, &(reported - 1), &true);
    assert_eq!(got, reported - 1);
}

#[test]
fn rejects_bad_inputs() {
    let c = setup(false);
    assert!(c.engine.try_run(&c.adapter, &c.usd.address, &c.gold.address, &0, &0, &true).is_err());
    assert!(c.engine.try_run(&c.adapter, &c.usd.address, &c.usd.address, &(1 * S7), &0, &true).is_err());
}
