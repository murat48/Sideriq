extern crate std;

use super::*;
use proptest::prelude::*;

const S7: i128 = 10_000_000; // 7 decimals
fn u(x: i128) -> i128 {
    x * S7
}

fn spec_spread() -> Payoff {
    Payoff::PutSpread {
        strike_high: u(3_800),
        strike_low: u(3_400),
    }
}

/// docs/SPEC.md §4.2 worked example: q = 0.25, strikes 3800/3400, premium 12.
#[test]
fn spec_table_put_spread() {
    let q = S7 / 4;
    let p = spec_spread();
    let premium = u(12);
    assert_eq!(required_collateral(&p, q, S7).unwrap(), u(100));
    for (spot, exp_payout, exp_writer_pnl) in [
        (4_000, 0, 12),
        (3_600, 50, -38),
        (3_400, 100, -88),
        (3_000, 100, -88),
    ] {
        let pay = payout(&p, q, u(spot), S7).unwrap();
        assert_eq!(pay, u(exp_payout), "spot {spot}");
        assert_eq!(premium - pay, u(exp_writer_pnl), "spot {spot}");
        let (b, w) = settle_split(&p, q, u(spot), S7, u(100)).unwrap();
        assert_eq!(b + w, u(100));
    }
    // per-unit premium that yields exactly 12 for q = 0.25
    assert_eq!(premium_for(q, u(48), S7).unwrap(), u(12));
}

#[test]
fn plain_put() {
    let p = Payoff::Put { strike: u(3_800) };
    let q = S7 / 4;
    assert_eq!(required_collateral(&p, q, S7).unwrap(), u(950));
    assert_eq!(payout(&p, q, u(3_000), S7).unwrap(), u(200));
    assert_eq!(payout(&p, q, u(3_800), S7).unwrap(), 0);
    assert_eq!(payout(&p, q, 0, S7).unwrap(), u(950));
}

#[test]
fn boundaries_exact() {
    let p = spec_spread();
    let q = S7;
    assert_eq!(payout(&p, q, u(3_800), S7).unwrap(), 0);
    assert_eq!(payout(&p, q, u(3_800) - 1, S7).unwrap(), 1);
    assert_eq!(payout(&p, q, u(3_400), S7).unwrap(), u(400));
    assert_eq!(payout(&p, q, u(3_400) + 1, S7).unwrap(), u(400) - 1);
    assert_eq!(payout(&p, q, u(3_400) - 1, S7).unwrap(), u(400));
}

#[test]
fn invalid_inputs_rejected() {
    assert!(Payoff::Put { strike: 0 }.validate().is_err());
    assert!(Payoff::PutSpread { strike_high: 5, strike_low: 5 }.validate().is_err());
    assert!(Payoff::PutSpread { strike_high: 5, strike_low: -1 }.validate().is_err());
    assert!(required_collateral(&spec_spread(), 0, S7).is_err());
    assert!(required_collateral(&spec_spread(), -1, S7).is_err());
    assert!(required_collateral(&spec_spread(), 1, 0).is_err());
    assert!(payout(&spec_spread(), 1, -1, S7).is_err());
    assert!(fee(100, MAX_FEE_BPS + 1).is_err());
    assert_eq!(
        required_collateral(&Payoff::Put { strike: i128::MAX }, i128::MAX, 1),
        Err(MathError::Overflow)
    );
}

#[test]
fn rounding_directions() {
    // 1 base unit of an asset with strike gap 3 at scale 2: collateral ceil(1.5) = 2, payout floor = 1
    let p = Payoff::PutSpread { strike_high: 3, strike_low: 0 };
    assert_eq!(required_collateral(&p, 1, 2).unwrap(), 2);
    assert_eq!(payout(&p, 1, 0, 2).unwrap(), 1);
    assert_eq!(premium_for(1, 3, 2).unwrap(), 2);
    assert_eq!(fee(199, 100).unwrap(), 1);
}

#[test]
fn limits() {
    // paid 1000 for 0.25 units -> 4000/unit
    assert!(buy_within_limit(u(1_000), S7 / 4, u(4_000), S7).unwrap());
    assert!(!buy_within_limit(u(1_000) + 1, S7 / 4, u(4_000), S7).unwrap());
    assert!(!buy_within_limit(u(1_000), 0, u(4_000), S7).unwrap());
    assert!(sell_within_limit(S7 / 4, u(1_000), u(4_000), S7).unwrap());
    assert!(!sell_within_limit(S7 / 4, u(1_000) - 1, u(4_000), S7).unwrap());
}

#[test]
fn oracle_normalize() {
    assert_eq!(normalize_price(123_456_789, 8, 7).unwrap(), 12_345_678);
    assert_eq!(normalize_price(5, 7, 14).unwrap(), 5 * 10i128.pow(7));
    assert!(normalize_price(0, 7, 7).is_err());
    assert!(normalize_price(-1, 7, 7).is_err());
    assert!(normalize_price(9, 8, 7).is_err()); // collapses to zero
}

#[test]
fn oracle_two_of_two() {
    let mut v = [u(4_000), u(4_010)];
    assert_eq!(aggregate(&mut v, 2, 50).unwrap(), u(4_005));
    let mut v = [u(4_000), u(4_100)]; // ~1.2% from mean
    assert_eq!(aggregate(&mut v, 2, 50), Err(OracleError::Disagreement));
    let mut v = [u(4_000)];
    assert_eq!(aggregate(&mut v, 2, 50), Err(OracleError::InsufficientQuorum));
}

#[test]
fn oracle_two_of_three_outlier() {
    let mut v = [u(4_000), u(9_000), u(4_004)];
    assert_eq!(aggregate(&mut v, 2, 100).unwrap(), u(4_002));
    let mut v = [u(1_000), u(9_000), u(4_004)];
    assert_eq!(aggregate(&mut v, 2, 100), Err(OracleError::Disagreement));
    let mut v = [u(4_000), 0, u(4_004)];
    assert_eq!(aggregate(&mut v, 2, 100), Err(OracleError::InvalidPrice));
}

fn arb_payoff() -> impl Strategy<Value = Payoff> {
    prop_oneof![
        (1i128..1_000_000_000_000).prop_map(|k| Payoff::Put { strike: k }),
        (0i128..1_000_000_000_000, 1i128..1_000_000_000_000).prop_map(|(lo, gap)| {
            Payoff::PutSpread { strike_high: lo + gap, strike_low: lo }
        }),
    ]
}

proptest! {
    #[test]
    fn payout_bounded_by_collateral(p in arb_payoff(), q in 1i128..1_000_000_000_000, s in 0i128..2_000_000_000_000) {
        let c = required_collateral(&p, q, S7).unwrap();
        let pay = payout(&p, q, s, S7).unwrap();
        prop_assert!(pay >= 0);
        prop_assert!(pay <= c);
        let (b, w) = settle_split(&p, q, s, S7, c).unwrap();
        prop_assert_eq!(b + w, c);
        prop_assert!(w >= 0);
    }

    #[test]
    fn payout_monotone_non_increasing_in_spot(p in arb_payoff(), q in 1i128..1_000_000_000_000, s in 0i128..1_000_000_000_000, d in 0i128..1_000_000_000) {
        let a = payout(&p, q, s, S7).unwrap();
        let b = payout(&p, q, s + d, S7).unwrap();
        prop_assert!(b <= a);
    }

    #[test]
    fn telescoping_slices_conserve(p in arb_payoff(), fills in proptest::collection::vec(1i128..50_000_000, 1..8), s in 0i128..2_000_000_000_000) {
        let mut before = 0i128;
        let mut sum = 0i128;
        for q in fills.iter() {
            let slice = collateral_slice(&p, before, *q, S7).unwrap();
            // each slice still covers that fill's payout in every state
            prop_assert!(payout(&p, *q, s, S7).unwrap() <= slice);
            sum += slice;
            before += q;
        }
        prop_assert_eq!(sum, required_collateral(&p, before, S7).unwrap());
    }

    #[test]
    fn fee_never_exceeds_amount(a in 0i128..i128::MAX / 10_000, bps in 0u32..=MAX_FEE_BPS) {
        let f = fee(a, bps).unwrap();
        prop_assert!(f >= 0 && f <= a);
    }

    #[test]
    fn aggregate_within_input_range(mut v in proptest::collection::vec(1i128..1_000_000_000_000, 1..6), dev in 0u32..2_000) {
        let lo = *v.iter().min().unwrap();
        let hi = *v.iter().max().unwrap();
        if let Ok(x) = aggregate(&mut v, 1, dev) {
            prop_assert!(x >= lo && x <= hi);
        }
    }
}
