extern crate std;
use super::*;
use soroban_sdk::{testutils::{Address as _, Ledger}, Symbol};

fn setup() -> (Env, RelayOracleClient<'static>, Sep40Asset) {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(10_000);
    let admin = Address::generate(&env);
    let usd = Sep40Asset::Other(Symbol::new(&env, "USD"));
    let id = env.register(RelayOracle, (admin, usd, 14u32, 300u32, String::from_str(&env, "gold-api.com XAG/USD"), 1_000u32));
    let c = RelayOracleClient::new(&env, &id);
    (env.clone(), c, Sep40Asset::Other(Symbol::new(&env, "XAG")))
}

const P: i128 = 41_28 * 1_000_000_000_000; // 41.28 at 14 dp

#[test]
fn records_and_reads_back_with_source() {
    let (env, c, xag) = setup();
    assert_eq!(c.source(), String::from_str(&env, "gold-api.com XAG/USD"));
    assert_eq!(c.decimals(), 14);
    assert_eq!(c.resolution(), 300);
    c.set_price(&xag, &P, &9_900);
    assert_eq!(c.lastprice(&xag), Some(PriceData { price: P, timestamp: 9_900 }));
    assert_eq!(c.price(&xag, &9_900), Some(PriceData { price: P, timestamp: 9_900 }));
    assert_eq!(c.price(&xag, &9_600), None);
}

#[test]
fn rejects_misaligned_future_and_stale_timestamps() {
    let (_env, c, xag) = setup();
    assert!(c.try_set_price(&xag, &P, &9_901).is_err()); // not aligned
    assert!(c.try_set_price(&xag, &P, &10_200).is_err()); // future
    c.set_price(&xag, &P, &9_900);
    assert_eq!(c.try_set_price(&xag, &P, &9_900), Err(Ok(Error::BadTimestamp.into()))); // not newer
    assert_eq!(c.try_set_price(&xag, &P, &9_600), Err(Ok(Error::BadTimestamp.into()))); // older
}

#[test]
fn bounds_each_step_but_not_the_first_record() {
    let (env, c, xag) = setup();
    assert_eq!(c.try_set_price(&xag, &0, &9_600), Err(Ok(Error::BadPrice.into())));
    c.set_price(&xag, &P, &9_600); // first record: any positive price
    env.ledger().set_timestamp(10_000);
    // +10% is the limit (1_000 bps), +10.01% is rejected
    assert_eq!(c.try_set_price(&xag, &(P + P / 10 + P / 10_000), &9_900), Err(Ok(Error::StepTooLarge.into())));
    c.set_price(&xag, &(P + P / 10), &9_900);
    env.ledger().set_timestamp(10_500);
    assert_eq!(c.try_set_price(&xag, &(P / 2), &10_200), Err(Ok(Error::StepTooLarge.into())));
}

#[test]
fn only_the_admin_can_post() {
    let env = Env::default();
    env.ledger().set_timestamp(10_000);
    let admin = Address::generate(&env);
    let usd = Sep40Asset::Other(Symbol::new(&env, "USD"));
    let id = env.register(RelayOracle, (admin, usd, 14u32, 300u32, String::from_str(&env, "src"), 1_000u32));
    let c = RelayOracleClient::new(&env, &id);
    assert!(c.try_set_price(&Sep40Asset::Other(Symbol::new(&env, "XAG")), &P, &9_900).is_err());
}

#[test]
#[should_panic]
fn rejects_bad_config() {
    let env = Env::default();
    let usd = Sep40Asset::Other(Symbol::new(&env, "USD"));
    env.register(RelayOracle, (Address::generate(&env), usd, 14u32, 300u32, String::from_str(&env, "src"), 0u32));
}
