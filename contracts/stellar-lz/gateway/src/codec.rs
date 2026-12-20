//! SIDERIQ cross-chain payload codec, version 1.
//!
//! Fixed-layout, big-endian, exact-length messages. Mirrors
//! `contracts/evm/src/SideriqCodec.sol`; the byte layout is the single source
//! of truth documented in docs/ARCHITECTURE.md §Cross-chain payloads.
//!
//! ORDER_INTENT (kind 1), 313 bytes:
//! ```text
//!   0  u8       version (=1)
//!   1  u8       kind (=1)
//!   2  [32]     order_id            unique per source OApp
//!  34  u8       owner_type          0 = G account (ed25519), 1 = C contract
//!  35  [32]     owner               Stellar account / contract id
//!  67  [12]     instrument          ASCII [A-Z0-9_], right-padded with 0x00
//!  79  u8       order_type          1 = spot buy, 2 = protected buy
//!  80  u128     amount_in           settlement base units (7 dp)
//!  96  u128     limit_price         settlement units per whole underlying unit
//! 112  u128     min_out             underlying base units
//! 128  u8       payoff_type         0 = none, 1 = put, 2 = put spread
//! 129  u128     strike_high
//! 145  u128     strike_low          0 for a put
//! 161  u128     protect_qty
//! 177  u128     max_premium
//! 193  u64      expiry_min
//! 201  u64      expiry_max
//! 209  u64      deadline            unix seconds
//! 217  [32]     funding_ref         source-side funding reference
//! 249  [32]     refund_to           source-chain withdrawal recipient
//! 281  [32]     policy_hash         hash of the user's signed constraints
//! 313
//! ```
//! CANCEL_REQUEST (kind 2), 34 bytes: version, kind, order_id.
//! ACK (kind 0x81), 67 bytes: version, kind, order_id, status u8,
//! stellar_order u64, amount u128, option_position u64.

pub const VERSION: u8 = 1;
pub const KIND_ORDER: u8 = 1;
pub const KIND_CANCEL: u8 = 2;
pub const KIND_ACK: u8 = 0x81;
pub const ORDER_LEN: usize = 313;
pub const CANCEL_LEN: usize = 34;
pub const ACK_LEN: usize = 67;

pub const ORDER_SPOT_BUY: u8 = 1;
pub const ORDER_PROTECTED: u8 = 2;
pub const PAYOFF_NONE: u8 = 0;
pub const PAYOFF_PUT: u8 = 1;
pub const PAYOFF_SPREAD: u8 = 2;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum DecodeError {
    Length = 1,
    Version = 2,
    Kind = 3,
    OwnerType = 4,
    OrderType = 5,
    PayoffType = 6,
    Instrument = 7,
    Range = 8,
    Terms = 9,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OrderIntent {
    pub order_id: [u8; 32],
    pub owner_type: u8,
    pub owner: [u8; 32],
    pub instrument: [u8; 12],
    pub instrument_len: usize,
    pub order_type: u8,
    pub amount_in: i128,
    pub limit_price: i128,
    pub min_out: i128,
    pub payoff_type: u8,
    pub strike_high: i128,
    pub strike_low: i128,
    pub protect_qty: i128,
    pub max_premium: i128,
    pub expiry_min: u64,
    pub expiry_max: u64,
    pub deadline: u64,
    pub funding_ref: [u8; 32],
    pub refund_to: [u8; 32],
    pub policy_hash: [u8; 32],
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Inbound {
    Order(OrderIntent),
    Cancel([u8; 32]),
}

struct R<'a> {
    b: &'a [u8],
    i: usize,
}

impl<'a> R<'a> {
    fn u8(&mut self) -> u8 {
        let v = self.b[self.i];
        self.i += 1;
        v
    }
    fn arr<const N: usize>(&mut self) -> [u8; N] {
        let mut a = [0u8; N];
        a.copy_from_slice(&self.b[self.i..self.i + N]);
        self.i += N;
        a
    }
    fn u64(&mut self) -> u64 {
        u64::from_be_bytes(self.arr::<8>())
    }
    /// u128 on the wire, must fit in a non-negative i128.
    fn amount(&mut self) -> Result<i128, DecodeError> {
        let v = u128::from_be_bytes(self.arr::<16>());
        if v > i128::MAX as u128 {
            return Err(DecodeError::Range);
        }
        Ok(v as i128)
    }
}

fn instrument_len(sym: &[u8; 12]) -> Result<usize, DecodeError> {
    let mut len = 0usize;
    let mut ended = false;
    for &c in sym.iter() {
        if c == 0 {
            ended = true;
            continue;
        }
        if ended {
            return Err(DecodeError::Instrument); // interior padding
        }
        if !(c.is_ascii_uppercase() || c.is_ascii_digit() || c == b'_') {
            return Err(DecodeError::Instrument);
        }
        len += 1;
    }
    if len == 0 {
        return Err(DecodeError::Instrument);
    }
    Ok(len)
}

pub fn decode(msg: &[u8]) -> Result<Inbound, DecodeError> {
    if msg.len() < 2 {
        return Err(DecodeError::Length);
    }
    if msg[0] != VERSION {
        return Err(DecodeError::Version);
    }
    match msg[1] {
        KIND_ORDER => {
            if msg.len() != ORDER_LEN {
                return Err(DecodeError::Length);
            }
        }
        KIND_CANCEL => {
            if msg.len() != CANCEL_LEN {
                return Err(DecodeError::Length);
            }
            let mut id = [0u8; 32];
            id.copy_from_slice(&msg[2..34]);
            return Ok(Inbound::Cancel(id));
        }
        _ => return Err(DecodeError::Kind),
    }
    let mut r = R { b: msg, i: 2 };
    let order_id = r.arr::<32>();
    let owner_type = r.u8();
    if owner_type > 1 {
        return Err(DecodeError::OwnerType);
    }
    let owner = r.arr::<32>();
    let instrument = r.arr::<12>();
    let instrument_len = instrument_len(&instrument)?;
    let order_type = r.u8();
    let amount_in = r.amount()?;
    let limit_price = r.amount()?;
    let min_out = r.amount()?;
    let payoff_type = r.u8();
    let strike_high = r.amount()?;
    let strike_low = r.amount()?;
    let protect_qty = r.amount()?;
    let max_premium = r.amount()?;
    let expiry_min = r.u64();
    let expiry_max = r.u64();
    let deadline = r.u64();
    let funding_ref = r.arr::<32>();
    let refund_to = r.arr::<32>();
    let policy_hash = r.arr::<32>();
    debug_assert_eq!(r.i, ORDER_LEN);

    if amount_in == 0 || limit_price == 0 || min_out == 0 || deadline == 0 {
        return Err(DecodeError::Terms);
    }
    match order_type {
        ORDER_SPOT_BUY => {
            if payoff_type != PAYOFF_NONE
                || strike_high != 0
                || strike_low != 0
                || protect_qty != 0
                || max_premium != 0
                || expiry_min != 0
                || expiry_max != 0
            {
                return Err(DecodeError::Terms);
            }
        }
        ORDER_PROTECTED => {
            match payoff_type {
                PAYOFF_PUT => {
                    if strike_high == 0 || strike_low != 0 {
                        return Err(DecodeError::Terms);
                    }
                }
                PAYOFF_SPREAD => {
                    if strike_high <= strike_low {
                        return Err(DecodeError::Terms);
                    }
                }
                _ => return Err(DecodeError::PayoffType),
            }
            if protect_qty == 0 || protect_qty > min_out || max_premium == 0 || expiry_min > expiry_max {
                return Err(DecodeError::Terms);
            }
            amount_in.checked_add(max_premium).ok_or(DecodeError::Range)?;
        }
        _ => return Err(DecodeError::OrderType),
    }
    Ok(Inbound::Order(OrderIntent {
        order_id,
        owner_type,
        owner,
        instrument,
        instrument_len,
        order_type,
        amount_in,
        limit_price,
        min_out,
        payoff_type,
        strike_high,
        strike_low,
        protect_qty,
        max_premium,
        expiry_min,
        expiry_max,
        deadline,
        funding_ref,
        refund_to,
        policy_hash,
    }))
}

pub fn encode_ack(
    order_id: &[u8; 32],
    status: u8,
    stellar_order: u64,
    amount: i128,
    option_position: u64,
) -> [u8; ACK_LEN] {
    let mut b = [0u8; ACK_LEN];
    b[0] = VERSION;
    b[1] = KIND_ACK;
    b[2..34].copy_from_slice(order_id);
    b[34] = status;
    b[35..43].copy_from_slice(&stellar_order.to_be_bytes());
    let amt = if amount < 0 { 0u128 } else { amount as u128 };
    b[43..59].copy_from_slice(&amt.to_be_bytes());
    b[59..67].copy_from_slice(&option_position.to_be_bytes());
    b
}

/// Test/tooling helper: encode an ORDER_INTENT exactly as the EVM side does.
#[allow(clippy::too_many_arguments)]
pub fn encode_order(o: &OrderIntent) -> [u8; ORDER_LEN] {
    let mut b = [0u8; ORDER_LEN];
    let mut i = 0usize;
    let mut put = |src: &[u8]| {
        b[i..i + src.len()].copy_from_slice(src);
        i += src.len();
    };
    put(&[VERSION, KIND_ORDER]);
    put(&o.order_id);
    put(&[o.owner_type]);
    put(&o.owner);
    put(&o.instrument);
    put(&[o.order_type]);
    put(&(o.amount_in as u128).to_be_bytes());
    put(&(o.limit_price as u128).to_be_bytes());
    put(&(o.min_out as u128).to_be_bytes());
    put(&[o.payoff_type]);
    put(&(o.strike_high as u128).to_be_bytes());
    put(&(o.strike_low as u128).to_be_bytes());
    put(&(o.protect_qty as u128).to_be_bytes());
    put(&(o.max_premium as u128).to_be_bytes());
    put(&o.expiry_min.to_be_bytes());
    put(&o.expiry_max.to_be_bytes());
    put(&o.deadline.to_be_bytes());
    put(&o.funding_ref);
    put(&o.refund_to);
    put(&o.policy_hash);
    b
}
