//! SIDERIQ financial math.
//!
//! Integer-only (no floating point), `no_std`, dependency-free. Every function
//! is total: invalid input or overflow returns an error instead of panicking or
//! wrapping. Contracts convert these errors into their own error codes.
//!
//! ## Units
//!
//! * **Quantity** (`qty`) is expressed in the underlying token's base units.
//!   `unit_scale` is `10^decimals` of that token (e.g. `10_000_000` for 7 dp).
//! * **Prices / strikes / premium-per-unit** are expressed in settlement-token
//!   base units per **one whole unit** of the underlying.
//! * Amounts returned are settlement-token base units.
//!
//! ## Rounding policy (conservative, documented in docs/FINANCIAL_MODEL.md)
//!
//! * Collateral obligations: rounded **up** (writer locks at least the max payout).
//! * Payouts: rounded **down** (never exceed locked collateral).
//! * Premium owed by buyer: rounded **up** (writer never receives less than quoted).
//! * Protocol fee: rounded **down** (protocol never takes more than the quoted rate).
//! * Partial fills use telescoping collateral slices so the sum of position
//!   slices equals the collateral locked for the filled quantity exactly; no
//!   dust is created or lost.
#![no_std]

pub const BPS_DENOMINATOR: i128 = 10_000;
/// Hard ceiling on any protocol fee rate, enforced in contracts as well.
pub const MAX_FEE_BPS: u32 = 500;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MathError {
    Overflow,
    InvalidInput,
}

pub type MathResult<T> = Result<T, MathError>;

/// Option payoff shapes supported in P0. All are cash-settled, European,
/// fully collateralised, and have a finite maximum payout per unit.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Payoff {
    /// payout/unit = max(K - S, 0); max payout/unit = K
    Put { strike: i128 },
    /// payout/unit = min(max(Kh - S, 0), Kh - Kl); max payout/unit = Kh - Kl
    PutSpread { strike_high: i128, strike_low: i128 },
}

impl Payoff {
    pub fn validate(&self) -> MathResult<()> {
        match *self {
            Payoff::Put { strike } => {
                if strike <= 0 {
                    return Err(MathError::InvalidInput);
                }
            }
            Payoff::PutSpread { strike_high, strike_low } => {
                if strike_low < 0 || strike_high <= strike_low {
                    return Err(MathError::InvalidInput);
                }
            }
        }
        Ok(())
    }

    /// Maximum payout per whole unit of underlying.
    pub fn max_payout_per_unit(&self) -> MathResult<i128> {
        self.validate()?;
        Ok(match *self {
            Payoff::Put { strike } => strike,
            Payoff::PutSpread { strike_high, strike_low } => strike_high - strike_low,
        })
    }

    /// Intrinsic value per whole unit at expiry price `spot`.
    pub fn intrinsic_per_unit(&self, spot: i128) -> MathResult<i128> {
        self.validate()?;
        if spot < 0 {
            return Err(MathError::InvalidInput);
        }
        Ok(match *self {
            Payoff::Put { strike } => sat_sub_floor0(strike, spot),
            Payoff::PutSpread { strike_high, strike_low } => {
                let raw = sat_sub_floor0(strike_high, spot);
                let cap = strike_high - strike_low;
                if raw > cap {
                    cap
                } else {
                    raw
                }
            }
        })
    }
}

fn sat_sub_floor0(a: i128, b: i128) -> i128 {
    if a > b {
        a - b
    } else {
        0
    }
}

fn check_nonneg(v: i128) -> MathResult<()> {
    if v < 0 {
        Err(MathError::InvalidInput)
    } else {
        Ok(())
    }
}

/// floor(a * b / d) for non-negative a, b and positive d.
pub fn mul_div_floor(a: i128, b: i128, d: i128) -> MathResult<i128> {
    check_nonneg(a)?;
    check_nonneg(b)?;
    if d <= 0 {
        return Err(MathError::InvalidInput);
    }
    let p = a.checked_mul(b).ok_or(MathError::Overflow)?;
    Ok(p / d)
}

/// ceil(a * b / d) for non-negative a, b and positive d.
pub fn mul_div_ceil(a: i128, b: i128, d: i128) -> MathResult<i128> {
    check_nonneg(a)?;
    check_nonneg(b)?;
    if d <= 0 {
        return Err(MathError::InvalidInput);
    }
    let p = a.checked_mul(b).ok_or(MathError::Overflow)?;
    let q = p / d;
    if p % d == 0 {
        Ok(q)
    } else {
        q.checked_add(1).ok_or(MathError::Overflow)
    }
}

fn check_scale(unit_scale: i128) -> MathResult<()> {
    if unit_scale <= 0 {
        Err(MathError::InvalidInput)
    } else {
        Ok(())
    }
}

/// Collateral a writer must lock for `qty` (rounded up).
pub fn required_collateral(payoff: &Payoff, qty: i128, unit_scale: i128) -> MathResult<i128> {
    check_scale(unit_scale)?;
    if qty <= 0 {
        return Err(MathError::InvalidInput);
    }
    mul_div_ceil(qty, payoff.max_payout_per_unit()?, unit_scale)
}

/// Collateral slice attributable to a fill of `qty` when `filled_before` of the
/// same offer was already filled. Telescoping: summing slices over all fills
/// equals `required_collateral(total_filled)` exactly.
pub fn collateral_slice(
    payoff: &Payoff,
    filled_before: i128,
    qty: i128,
    unit_scale: i128,
) -> MathResult<i128> {
    check_scale(unit_scale)?;
    if filled_before < 0 || qty <= 0 {
        return Err(MathError::InvalidInput);
    }
    let m = payoff.max_payout_per_unit()?;
    let after = filled_before.checked_add(qty).ok_or(MathError::Overflow)?;
    let c_after = mul_div_ceil(after, m, unit_scale)?;
    let c_before = mul_div_ceil(filled_before, m, unit_scale)?;
    Ok(c_after - c_before)
}

/// Cash payout to the buyer for `qty` at expiry price `spot` (rounded down).
pub fn payout(payoff: &Payoff, qty: i128, spot: i128, unit_scale: i128) -> MathResult<i128> {
    check_scale(unit_scale)?;
    if qty <= 0 {
        return Err(MathError::InvalidInput);
    }
    mul_div_floor(qty, payoff.intrinsic_per_unit(spot)?, unit_scale)
}

/// Settlement split of one position's collateral: (buyer_payout, writer_remainder).
/// Payout is additionally clamped to the slice so the split always conserves.
pub fn settle_split(
    payoff: &Payoff,
    qty: i128,
    spot: i128,
    unit_scale: i128,
    collateral: i128,
) -> MathResult<(i128, i128)> {
    check_nonneg(collateral)?;
    let p = payout(payoff, qty, spot, unit_scale)?;
    let p = if p > collateral { collateral } else { p };
    Ok((p, collateral - p))
}

/// Premium owed by a buyer for `qty` at `premium_per_unit` (rounded up).
pub fn premium_for(qty: i128, premium_per_unit: i128, unit_scale: i128) -> MathResult<i128> {
    check_scale(unit_scale)?;
    if qty <= 0 {
        return Err(MathError::InvalidInput);
    }
    mul_div_ceil(qty, premium_per_unit, unit_scale)
}

/// Protocol fee on `amount` at `bps` (rounded down). Rejects rates above MAX_FEE_BPS.
pub fn fee(amount: i128, bps: u32) -> MathResult<i128> {
    if bps > MAX_FEE_BPS {
        return Err(MathError::InvalidInput);
    }
    mul_div_floor(amount, bps as i128, BPS_DENOMINATOR)
}

/// Notional value (settlement units) of `qty` at `price` (rounded up: used for
/// cost/limit checks where we must not under-state what the user pays).
pub fn notional_ceil(qty: i128, price: i128, unit_scale: i128) -> MathResult<i128> {
    check_scale(unit_scale)?;
    mul_div_ceil(qty, price, unit_scale)
}

/// A buy that paid `paid` settlement units for `received` underlying base units
/// satisfies limit price `limit` iff paid <= limit * received / scale, i.e.
/// paid * scale <= limit * received. Exact integer comparison, no rounding.
pub fn buy_within_limit(
    paid: i128,
    received: i128,
    limit: i128,
    unit_scale: i128,
) -> MathResult<bool> {
    check_scale(unit_scale)?;
    check_nonneg(paid)?;
    check_nonneg(limit)?;
    if received <= 0 {
        return Ok(false);
    }
    let lhs = paid.checked_mul(unit_scale).ok_or(MathError::Overflow)?;
    let rhs = limit.checked_mul(received).ok_or(MathError::Overflow)?;
    Ok(lhs <= rhs)
}

/// A sell of `sold` underlying base units that received `received` settlement
/// units satisfies limit `limit` iff received * scale >= limit * sold.
pub fn sell_within_limit(
    sold: i128,
    received: i128,
    limit: i128,
    unit_scale: i128,
) -> MathResult<bool> {
    check_scale(unit_scale)?;
    check_nonneg(received)?;
    check_nonneg(limit)?;
    if sold <= 0 {
        return Err(MathError::InvalidInput);
    }
    let lhs = received.checked_mul(unit_scale).ok_or(MathError::Overflow)?;
    let rhs = limit.checked_mul(sold).ok_or(MathError::Overflow)?;
    Ok(lhs >= rhs)
}

// ---------------------------------------------------------------------------
// Oracle normalisation and aggregation
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OracleError {
    InvalidPrice,
    InsufficientQuorum,
    Disagreement,
    Overflow,
}

/// Re-express `price` given with `from_dp` decimals using `to_dp` decimals.
/// Rounds down when precision is reduced. Rejects non-positive prices.
pub fn normalize_price(price: i128, from_dp: u32, to_dp: u32) -> Result<i128, OracleError> {
    if price <= 0 || from_dp > 38 || to_dp > 38 {
        return Err(OracleError::InvalidPrice);
    }
    if from_dp == to_dp {
        return Ok(price);
    }
    if from_dp > to_dp {
        let f = 10i128
            .checked_pow(from_dp - to_dp)
            .ok_or(OracleError::Overflow)?;
        let v = price / f;
        if v <= 0 {
            return Err(OracleError::InvalidPrice);
        }
        Ok(v)
    } else {
        let f = 10i128
            .checked_pow(to_dp - from_dp)
            .ok_or(OracleError::Overflow)?;
        price.checked_mul(f).ok_or(OracleError::Overflow)
    }
}

fn sort(values: &mut [i128]) {
    // insertion sort: n is tiny (<= 5 feeds) and this keeps us alloc-free
    for i in 1..values.len() {
        let mut j = i;
        while j > 0 && values[j - 1] > values[j] {
            values.swap(j - 1, j);
            j -= 1;
        }
    }
}

fn median_sorted(v: &[i128]) -> Result<i128, OracleError> {
    let n = v.len();
    if n == 0 {
        return Err(OracleError::InsufficientQuorum);
    }
    if n % 2 == 1 {
        Ok(v[n / 2])
    } else {
        let a = v[n / 2 - 1];
        let b = v[n / 2];
        // floor((a+b)/2) without overflow for positive values
        Ok(a / 2 + b / 2 + (a % 2 + b % 2) / 2)
    }
}

fn within(v: i128, reference: i128, max_dev_bps: u32) -> Result<bool, OracleError> {
    let diff = if v > reference { v - reference } else { reference - v };
    let lhs = diff.checked_mul(BPS_DENOMINATOR).ok_or(OracleError::Overflow)?;
    let rhs = reference
        .checked_mul(max_dev_bps as i128)
        .ok_or(OracleError::Overflow)?;
    Ok(lhs <= rhs)
}

/// Aggregate already-validated (fresh, correct pair, normalised) readings.
///
/// Policy: take the median of all readings; every reading must lie within
/// `max_dev_bps` of that median, otherwise readings outside are discarded;
/// at least `min_sources` must remain, and the result is the median of the
/// remaining readings. With two sources and `min_sources = 2` this is a strict
/// 2-of-2 agreement check returning the (floored) mean.
///
/// `values` is sorted in place.
pub fn aggregate(
    values: &mut [i128],
    min_sources: u32,
    max_dev_bps: u32,
) -> Result<i128, OracleError> {
    if min_sources == 0 {
        return Err(OracleError::InsufficientQuorum);
    }
    for v in values.iter() {
        if *v <= 0 {
            return Err(OracleError::InvalidPrice);
        }
    }
    if (values.len() as u32) < min_sources {
        return Err(OracleError::InsufficientQuorum);
    }
    sort(values);
    let m = median_sorted(values)?;
    // compact inliers to the front (order preserved, so still sorted)
    let mut k = 0usize;
    for i in 0..values.len() {
        if within(values[i], m, max_dev_bps)? {
            values[k] = values[i];
            k += 1;
        }
    }
    if (k as u32) < min_sources {
        return Err(OracleError::Disagreement);
    }
    median_sorted(&values[..k])
}

#[cfg(test)]
mod tests;
