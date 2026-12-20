//! Reference-price observation shared by the registry (spot/stop triggers)
//! and the options market (expiry settlement).
//!
//! Every feed call uses the `try_` client so that one broken or malicious
//! feed is treated as *missing* rather than aborting the transaction; the
//! quorum rule then decides whether enough valid data remains. No cached or
//! default price is ever substituted.

use crate::{OraclePolicy, PriceData, Sep40Client, MAX_FEEDS, MAX_OBS_STEPS};
use sideriq_math::{aggregate, normalize_price, OracleError};
use soroban_sdk::Env;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ObserveError {
    BadPolicy,
    InsufficientQuorum,
    Disagreement,
    InvalidPrice,
    Overflow,
}

impl From<OracleError> for ObserveError {
    fn from(e: OracleError) -> Self {
        match e {
            OracleError::InvalidPrice => ObserveError::InvalidPrice,
            OracleError::InsufficientQuorum => ObserveError::InsufficientQuorum,
            OracleError::Disagreement => ObserveError::Disagreement,
            OracleError::Overflow => ObserveError::Overflow,
        }
    }
}

/// Result of an observation: aggregated price in `to_dp` decimals and the
/// oldest timestamp among the readings that contributed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Observation {
    pub price: i128,
    pub oldest_ts: u64,
    pub sources: u32,
}

pub fn validate_policy(policy: &OraclePolicy) -> Result<(), ObserveError> {
    let n = policy.feeds.len();
    if n == 0 || n > MAX_FEEDS || policy.min_sources == 0 || policy.min_sources > n {
        return Err(ObserveError::BadPolicy);
    }
    if policy.max_dev_bps > 2_000 {
        return Err(ObserveError::BadPolicy);
    }
    for f in policy.feeds.iter() {
        if f.resolution == 0 || f.max_age == 0 || f.decimals > 18 {
            return Err(ObserveError::BadPolicy);
        }
        if policy.obs_window / (f.resolution as u64) > MAX_OBS_STEPS as u64 {
            return Err(ObserveError::BadPolicy);
        }
    }
    // the same oracle contract + asset must not be counted twice
    for i in 0..n {
        for j in (i + 1)..n {
            let a = policy.feeds.get_unchecked(i);
            let b = policy.feeds.get_unchecked(j);
            if a.oracle == b.oracle && a.asset == b.asset {
                return Err(ObserveError::BadPolicy);
            }
        }
    }
    Ok(())
}

fn feed_meta_ok(client: &Sep40Client, decimals: u32, resolution: u32) -> bool {
    matches!(client.try_decimals(), Ok(Ok(d)) if d == decimals)
        && matches!(client.try_resolution(), Ok(Ok(r)) if r == resolution)
}

fn finish(
    values: &mut [i128; MAX_FEEDS as usize],
    n: usize,
    oldest: u64,
    policy: &OraclePolicy,
) -> Result<Observation, ObserveError> {
    let price = aggregate(&mut values[..n], policy.min_sources, policy.max_dev_bps)?;
    Ok(Observation { price, oldest_ts: oldest, sources: n as u32 })
}

/// Current reference price: each reading must be positive, no older than the
/// feed's `max_age` and not further in the future than `max_future_skew`.
pub fn observe_spot(env: &Env, policy: &OraclePolicy, to_dp: u32) -> Result<Observation, ObserveError> {
    validate_policy(policy)?;
    let now = env.ledger().timestamp();
    let mut values = [0i128; MAX_FEEDS as usize];
    let mut n = 0usize;
    let mut oldest = u64::MAX;
    for f in policy.feeds.iter() {
        let client = Sep40Client::new(env, &f.oracle);
        if !feed_meta_ok(&client, f.decimals, f.resolution) {
            continue;
        }
        let pd: PriceData = match client.try_lastprice(&f.asset) {
            Ok(Ok(Some(pd))) => pd,
            _ => continue,
        };
        if pd.timestamp > now.saturating_add(policy.max_future_skew) {
            continue;
        }
        if now.saturating_sub(pd.timestamp) > f.max_age {
            continue;
        }
        let Ok(p) = normalize_price(pd.price, f.decimals, to_dp) else { continue };
        values[n] = p;
        n += 1;
        if pd.timestamp < oldest {
            oldest = pd.timestamp;
        }
    }
    finish(&mut values, n, oldest, policy)
}

/// Deterministic expiry observation. For each feed, walk back from the
/// resolution-aligned timestamp at or before `at`, one resolution step at a
/// time, and take the first record whose timestamp lies in
/// `[at - obs_window, at]`. The caller cannot choose which record is used.
pub fn observe_at(
    env: &Env,
    policy: &OraclePolicy,
    to_dp: u32,
    at: u64,
) -> Result<Observation, ObserveError> {
    validate_policy(policy)?;
    let earliest = at.saturating_sub(policy.obs_window);
    let mut values = [0i128; MAX_FEEDS as usize];
    let mut n = 0usize;
    let mut oldest = u64::MAX;
    for f in policy.feeds.iter() {
        let client = Sep40Client::new(env, &f.oracle);
        if !feed_meta_ok(&client, f.decimals, f.resolution) {
            continue;
        }
        let r = f.resolution as u64;
        let mut t = at - at % r;
        let mut found: Option<PriceData> = None;
        let mut steps = 0u32;
        while t >= earliest && steps <= MAX_OBS_STEPS {
            if let Ok(Ok(Some(pd))) = client.try_price(&f.asset, &t) {
                if pd.timestamp <= at && pd.timestamp >= earliest {
                    found = Some(pd);
                    break;
                }
            }
            if t < r {
                break;
            }
            t -= r;
            steps += 1;
        }
        let Some(pd) = found else { continue };
        let Ok(p) = normalize_price(pd.price, f.decimals, to_dp) else { continue };
        values[n] = p;
        n += 1;
        if pd.timestamp < oldest {
            oldest = pd.timestamp;
        }
    }
    finish(&mut values, n, oldest, policy)
}
