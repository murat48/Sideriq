extern crate std;

use super::*;
use sideriq_types::Sep40Asset;
use sideriq_testkit::*;
use soroban_sdk::testutils::Address as _;
use soroban_sdk::{symbol_short, Address, Env};

struct Ctx<'a> {
    env: Env,
    reg: RegistryClient<'a>,
    gold: Token<'a>,
    o1: Oracle<'a>,
    o2: Oracle<'a>,
}

fn setup<'a>() -> Ctx<'a> {
    let env = env();
    let usd = Token::new(&env);
    let gold = Token::new(&env);
    let admin = Address::generate(&env);
    let reg_id = env.register(Registry, (admin, usd.id.clone()));
    let reg = RegistryClient::new(&env, &reg_id);
    let o1 = Oracle::new(&env);
    let o2 = Oracle::new(&env);
    let p = policy(&env, &o1, &o2, &gold_asset());
    reg.set_instrument(&gold_instrument(&env, &gold.id, p));
    Ctx { env, reg, gold, o1, o2 }
}

#[test]
fn spot_price_two_of_two() {
    let c = setup();
    c.o1.set(&gold_asset(), 4_000, T0);
    c.o2.set(&gold_asset(), 4_002, T0);
    let p = c.reg.spot_price(&Symbol::new(&c.env, "TGOLD"));
    assert_eq!(p.price, u(4_001));
    assert_eq!(p.timestamp, T0);
}

#[test]
fn stale_reading_fails_quorum() {
    let c = setup();
    c.o1.set(&gold_asset(), 4_000, T0);
    c.o2.set(&gold_asset(), 4_000, T0);
    set_time(&c.env, T0 + 901);
    let r = c.reg.try_spot_price(&Symbol::new(&c.env, "TGOLD"));
    assert_eq!(r, Err(Ok(Error::InsufficientQuorum)));
}

#[test]
fn disagreement_fails() {
    let c = setup();
    c.o1.set(&gold_asset(), 4_000, T0);
    c.o2.set(&gold_asset(), 4_200, T0);
    let r = c.reg.try_spot_price(&Symbol::new(&c.env, "TGOLD"));
    assert_eq!(r, Err(Ok(Error::Disagreement)));
}

#[test]
fn wrong_asset_reading_is_ignored() {
    let c = setup();
    // o2 only has a price for a different asset -> gold quorum fails
    c.o1.set(&gold_asset(), 4_000, T0);
    c.o2.set(&Sep40Asset::Other(symbol_short!("XAG")), 4_000, T0);
    let r = c.reg.try_spot_price(&Symbol::new(&c.env, "TGOLD"));
    assert_eq!(r, Err(Ok(Error::InsufficientQuorum)));
}

#[test]
fn crypto_options_rejected() {
    let c = setup();
    let xlm = Token::new(&c.env);
    let mut inst = gold_instrument(&c.env, &xlm.id, policy(&c.env, &c.o1, &c.o2, &gold_asset()));
    inst.id = Symbol::new(&c.env, "XLM");
    inst.class = AssetClass::Crypto;
    assert_eq!(c.reg.try_set_instrument(&inst), Err(Ok(Error::CryptoOptionsForbidden)));
    inst.options_enabled = false;
    c.reg.set_instrument(&inst);
    assert_eq!(c.reg.instruments().len(), 2);
}

#[test]
fn duplicate_feed_rejected() {
    let c = setup();
    let mut p = policy(&c.env, &c.o1, &c.o1, &gold_asset());
    p.min_sources = 2;
    let inst = gold_instrument(&c.env, &c.gold.id, p);
    assert_eq!(c.reg.try_set_instrument(&inst), Err(Ok(Error::BadOraclePolicy)));
}

#[test]
fn feed_metadata_must_match() {
    let c = setup();
    let mut p = policy(&c.env, &c.o1, &c.o2, &gold_asset());
    let mut f = p.feeds.get(0).unwrap();
    f.decimals = 8;
    p.feeds.set(0, f);
    let inst = gold_instrument(&c.env, &c.gold.id, p);
    assert_eq!(c.reg.try_set_instrument(&inst), Err(Ok(Error::FeedMetadataMismatch)));
}

#[test]
fn token_decimals_must_match() {
    let c = setup();
    let mut inst = gold_instrument(&c.env, &c.gold.id, policy(&c.env, &c.o1, &c.o2, &gold_asset()));
    inst.decimals = 6;
    assert_eq!(c.reg.try_set_instrument(&inst), Err(Ok(Error::TokenDecimalsMismatch)));
}

#[test]
fn unknown_instrument() {
    let c = setup();
    assert_eq!(c.reg.try_instrument(&symbol_short!("NOPE")), Err(Ok(Error::NotFound)));
}
