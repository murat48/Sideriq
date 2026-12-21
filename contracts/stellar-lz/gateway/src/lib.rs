//! SIDERIQ Stellar Gateway — LayerZero V2 OApp.
//!
//! Receives authenticated order intents from the SIDERIQ EVM intent gateway.
//! Authentication is the LayerZero OApp peer check (`clear_payload_and_transfer`
//! asserts `origin.sender == peer(src_eid)` and the endpoint verifies the
//! packet); the payload's own claims are never trusted for identity.
//!
//! Two ways an intent arrives:
//!
//! * **OFT-funded (`lz_compose`)**: the EVM gateway sends TESTUSD through the
//!   LayerZero OFT with the v1 order payload as the compose message. The OFT
//!   credits this contract, the endpoint queues the compose, and `lz_compose`
//!   binds exactly that credit to the order and opens it in the OrderEngine in
//!   the same call. The compose is accepted only from the configured OFT, is
//!   cleared at the endpoint (no replay), and an order is opened only when the
//!   OFT-level sender is this gateway's EVM peer. Anything that cannot become
//!   an order is refunded to the Stellar owner named in the payload.
//! * **Message only (`lz_receive`)**: the intent is recorded as Delivered and
//!   becomes executable after `fund_intent` pulls exactly the escrow amount
//!   from a funder (the labelled pre-funded test escrow path).
//!
//! Idempotency/replay: the endpoint's `clear` rejects re-delivery of a nonce;
//! additionally every guid and every order_id is processed at most once.
//! Malformed payloads are recorded as rejected (not panicked), so one bad
//! message cannot block the channel.
#![no_std]

pub mod codec;
pub mod engine;

use codec::{decode, encode_ack, DecodeError, Inbound, OrderIntent};
use common_macros::{contract_impl, lz_contract, only_auth};
use endpoint_v2::{MessagingComposerClient, MessagingFee, MessagingReceipt, Origin};
use engine::{EngineClient, EngineOrderStatus, OrderKind, PayoffKind, ProtectedTerms};
use oapp::oapp_core::{init_ownable_oapp, OAppCore};
use oft_core::oft_compose_msg_codec::OFTComposeMsg;
use oapp::oapp_options_type3::OAppOptionsType3;
use oapp::oapp_receiver::LzReceiveInternal;
use oapp::oapp_sender::{FeePayer, OAppSenderInternal};
use oapp_macros::oapp;
use soroban_sdk::address_payload::AddressPayload;
use soroban_sdk::auth::{ContractContext, InvokerContractAuthEntry, SubContractInvocation};
use soroban_sdk::{
    contracterror, contractevent, contracttype, token, vec, Address, Bytes, BytesN, Env, IntoVal,
    String, Symbol, Val, Vec,
};

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum IntentStatus {
    Delivered,
    Funded,
    Cancelled,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Intent {
    pub order_id: BytesN<32>,
    pub guid: BytesN<32>,
    pub src_eid: u32,
    pub sender: BytesN<32>,
    pub nonce: u64,
    pub owner: Address,
    pub instrument: Symbol,
    pub kind: OrderKind,
    pub escrow_amount: i128,
    pub deadline: u64,
    pub funding_ref: BytesN<32>,
    pub refund_to: BytesN<32>,
    pub policy_hash: BytesN<32>,
    pub status: IntentStatus,
    pub engine_order: u64,
    pub received_at: u64,
    pub cancel_requested: bool,
}

#[contracttype]
enum Key {
    Engine,
    Settlement,
    Intent(BytesN<32>),
    Guid(BytesN<32>),
    Rejected(BytesN<32>),
    Count,
    Oft,
    Stranded,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum GatewayError {
    UnknownIntent = 100,
    NotDelivered = 101,
    DeadlinePassed = 102,
    FundingMismatch = 103,
    NotOft = 104,
    NoOft = 105,
}

/// ACK status codes (mirrored in the EVM gateway).
pub const ACK_RECEIVED: u8 = 1;
pub const ACK_FUNDED: u8 = 2;
pub const ACK_EXECUTED: u8 = 3;
pub const ACK_CANCELLED: u8 = 4;
/// LayerZero msg_type for ACKs (enforced options are configured per type).
pub const MSG_ACK: u32 = 1;

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct IntentReceived {
    #[topic]
    pub order_id: BytesN<32>,
    pub guid: BytesN<32>,
    pub src_eid: u32,
    pub owner: Address,
    pub escrow_amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MessageRejected {
    #[topic]
    pub guid: BytesN<32>,
    pub reason: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct IntentFunded {
    #[topic]
    pub order_id: BytesN<32>,
    pub funder: Address,
    pub amount: i128,
    pub engine_order: u64,
    pub source: String,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct IntentCancelled {
    #[topic]
    pub order_id: BytesN<32>,
    pub refunded_on_stellar: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AckSent {
    #[topic]
    pub order_id: BytesN<32>,
    pub status: u32,
    pub guid: BytesN<32>,
    pub nonce: u64,
}

/// Reason codes recorded for rejected messages (DecodeError uses 1..=9).
pub const REJECT_DUPLICATE_ORDER: u32 = 20;
pub const REJECT_UNKNOWN_ORDER: u32 = 21;
pub const REJECT_WRONG_ORIGIN: u32 = 22;
/// OFT compose: the OFT credit is smaller than the order's escrow.
pub const REJECT_UNDERFUNDED: u32 = 23;
/// OFT compose: the order's deadline had passed when the compose ran.
pub const REJECT_DEADLINE: u32 = 24;
/// OFT compose: the OrderEngine refused the order (e.g. instrument disabled).
pub const REJECT_ENGINE: u32 = 25;
/// OFT compose: the payload is a cancel, not an order.
pub const REJECT_NOT_ORDER: u32 = 26;

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OftCredited {
    #[topic]
    pub guid: BytesN<32>,
    pub src_eid: u32,
    pub compose_from: BytesN<32>,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OftRefunded {
    #[topic]
    pub guid: BytesN<32>,
    pub to: Address,
    pub amount: i128,
    pub reason: u32,
}

/// An OFT credit whose compose payload names no Stellar owner (not produced
/// by SIDERIQ's EVM gateway). It stays in this contract; nobody, including
/// the owner, can move it.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OftStranded {
    #[topic]
    pub guid: BytesN<32>,
    pub amount: i128,
    pub reason: u32,
}

const BUMP: u32 = 535_000;
const THRESHOLD: u32 = 100_000;

#[lz_contract]
#[oapp]
pub struct SideriqGateway;

fn get_engine(env: &Env) -> Address {
    env.storage().instance().get(&Key::Engine).unwrap()
}

fn load(env: &Env, id: &BytesN<32>) -> Option<Intent> {
    let k = Key::Intent(id.clone());
    let v: Option<Intent> = env.storage().persistent().get(&k);
    if v.is_some() {
        env.storage().persistent().extend_ttl(&k, THRESHOLD, BUMP);
    }
    v
}

fn save(env: &Env, i: &Intent) {
    let k = Key::Intent(i.order_id.clone());
    env.storage().persistent().set(&k, i);
    env.storage().persistent().extend_ttl(&k, THRESHOLD, BUMP);
}

fn reject(env: &Env, guid: &BytesN<32>, reason: u32) {
    let k = Key::Rejected(guid.clone());
    env.storage().persistent().set(&k, &reason);
    env.storage().persistent().extend_ttl(&k, THRESHOLD, BUMP);
    MessageRejected { guid: guid.clone(), reason }.publish(env);
}

fn to_kind(o: &OrderIntent) -> (OrderKind, i128) {
    if o.order_type == codec::ORDER_SPOT_BUY {
        (OrderKind::Buy(o.amount_in, o.limit_price, o.min_out), o.amount_in)
    } else {
        let payoff = if o.payoff_type == codec::PAYOFF_PUT {
            PayoffKind::Put(o.strike_high)
        } else {
            PayoffKind::PutSpread(o.strike_high, o.strike_low)
        };
        (
            OrderKind::Protected(ProtectedTerms {
                spot_amount_in: o.amount_in,
                min_qty_out: o.min_out,
                limit_price: o.limit_price,
                payoff,
                protect_qty: o.protect_qty,
                max_premium: o.max_premium,
                expiry_min: o.expiry_min,
                expiry_max: o.expiry_max,
            }),
            o.amount_in + o.max_premium,
        )
    }
}

fn owner_address(env: &Env, o: &OrderIntent) -> Address {
    let b = BytesN::from_array(env, &o.owner);
    let p = if o.owner_type == 0 {
        AddressPayload::AccountIdPublicKeyEd25519(b)
    } else {
        AddressPayload::ContractIdHash(b)
    };
    Address::from_payload(env, p)
}

fn instrument_symbol(env: &Env, o: &OrderIntent) -> Symbol {
    // decode() guarantees [A-Z0-9_]{1,12}
    let s = core::str::from_utf8(&o.instrument[..o.instrument_len]).unwrap();
    Symbol::new(env, s)
}

fn bytes_to_vec(b: &Bytes, out: &mut [u8]) -> bool {
    if b.len() as usize != out.len() {
        return false;
    }
    b.copy_into_slice(out);
    true
}

#[contract_impl]
impl SideriqGateway {
    pub fn __constructor(
        env: &Env,
        owner: &Address,
        endpoint: &Address,
        delegate: &Address,
        engine: &Address,
        settlement_token: &Address,
    ) {
        init_ownable_oapp::<Self>(env, owner, endpoint, delegate);
        env.storage().instance().set(&Key::Engine, engine);
        env.storage().instance().set(&Key::Settlement, settlement_token);
        env.storage().instance().set(&Key::Count, &0u64);
    }

    // ----- views -------------------------------------------------------------

    pub fn engine(env: &Env) -> Address {
        get_engine(env)
    }

    pub fn intent(env: &Env, order_id: &BytesN<32>) -> Option<Intent> {
        load(env, order_id)
    }

    /// order_id delivered under a LayerZero guid, if accepted.
    pub fn intent_by_guid(env: &Env, guid: &BytesN<32>) -> Option<BytesN<32>> {
        env.storage().persistent().get(&Key::Guid(guid.clone()))
    }

    pub fn rejected(env: &Env, guid: &BytesN<32>) -> Option<u32> {
        env.storage().persistent().get(&Key::Rejected(guid.clone()))
    }

    pub fn intent_count(env: &Env) -> u64 {
        env.storage().instance().get(&Key::Count).unwrap_or(0)
    }

    // ----- funding -------------------------------------------------------------

    /// Bind destination funding to a message-only intent and open the order.
    /// `funder` pays exactly the escrow amount in the settlement token (the
    /// labelled pre-funded test escrow path). OFT-funded intents are opened
    /// by `lz_compose` instead and never reach this function.
    pub fn fund_intent(env: &Env, funder: &Address, order_id: &BytesN<32>) -> Result<u64, GatewayError> {
        funder.require_auth();
        let mut i = load(env, order_id).ok_or(GatewayError::UnknownIntent)?;
        if i.status != IntentStatus::Delivered {
            return Err(GatewayError::NotDelivered);
        }
        if env.ledger().timestamp() >= i.deadline {
            return Err(GatewayError::DeadlinePassed);
        }
        let usd: Address = env.storage().instance().get(&Key::Settlement).unwrap();
        let t = token::Client::new(env, &usd);
        let me = env.current_contract_address();
        let before = t.balance(&me);
        t.transfer(funder, &me, &i.escrow_amount);
        if t.balance(&me) - before != i.escrow_amount {
            return Err(GatewayError::FundingMismatch);
        }
        // effects before the engine call; a failure reverts everything
        i.status = IntentStatus::Funded;
        let engine = get_engine(env);
        let args: Vec<Val> = vec![env, me.into_val(env), engine.into_val(env), i.escrow_amount.into_val(env)];
        env.authorize_as_current_contract(vec![
            env,
            InvokerContractAuthEntry::Contract(SubContractInvocation {
                context: ContractContext { contract: usd.clone(), fn_name: Symbol::new(env, "transfer"), args },
                sub_invocations: vec![env],
            }),
        ]);
        let id = EngineClient::new(env, &engine).create_remote_order(
            &i.owner,
            &i.instrument,
            &i.kind,
            &i.deadline,
            &i.order_id,
        );
        if t.balance(&me) != before {
            return Err(GatewayError::FundingMismatch);
        }
        i.engine_order = id;
        save(env, &i);
        IntentFunded {
            order_id: order_id.clone(),
            funder: funder.clone(),
            amount: i.escrow_amount,
            engine_order: id,
            source: String::from_str(env, "pre-funded test escrow (testnet)"),
        }
        .publish(env);
        Ok(id)
    }

    // ----- acknowledgements --------------------------------------------------------

    /// Current lifecycle status for an intent, as an ACK would report it:
    /// (status, stellar_order, amount, option_position).
    pub fn ack_status(env: &Env, order_id: &BytesN<32>) -> Result<(u32, u64, i128, u64), GatewayError> {
        let i = load(env, order_id).ok_or(GatewayError::UnknownIntent)?;
        Ok(match i.status {
            IntentStatus::Delivered => (ACK_RECEIVED as u32, 0, 0, 0),
            IntentStatus::Cancelled => (ACK_CANCELLED as u32, i.engine_order, 0, 0),
            IntentStatus::Funded => {
                let e = EngineClient::new(env, &get_engine(env));
                let o = e.order(&i.engine_order);
                match o.status {
                    EngineOrderStatus::Open => (ACK_FUNDED as u32, i.engine_order, i.escrow_amount, 0),
                    EngineOrderStatus::Executed => {
                        let r = e.order_result(&i.engine_order).unwrap();
                        (ACK_EXECUTED as u32, i.engine_order, r.received, r.option_position)
                    }
                    EngineOrderStatus::Cancelled | EngineOrderStatus::Expired => {
                        (ACK_CANCELLED as u32, i.engine_order, i.escrow_amount, 0)
                    }
                }
            }
        })
    }

    pub fn quote_ack(env: &Env, order_id: &BytesN<32>, options: &Bytes, pay_in_zro: bool) -> Result<MessagingFee, GatewayError> {
        let i = load(env, order_id).ok_or(GatewayError::UnknownIntent)?;
        let msg = Self::ack_message(env, order_id)?;
        let opts = Self::combine_options(env, i.src_eid, MSG_ACK, options);
        Ok(Self::__quote(env, i.src_eid, &msg, &opts, pay_in_zro))
    }

    /// Send the current status back to the source chain. Anyone may pay for
    /// an ACK; it is informational and cannot authorise any payout.
    pub fn send_ack(
        env: &Env,
        caller: &Address,
        order_id: &BytesN<32>,
        options: &Bytes,
        fee: &MessagingFee,
    ) -> Result<MessagingReceipt, GatewayError> {
        caller.require_auth();
        let i = load(env, order_id).ok_or(GatewayError::UnknownIntent)?;
        let msg = Self::ack_message(env, order_id)?;
        let (status, _, _, _) = Self::ack_status(env, order_id)?;
        let opts = Self::combine_options(env, i.src_eid, MSG_ACK, options);
        let r = Self::__lz_send(env, i.src_eid, &msg, &opts, &FeePayer::Verified(caller.clone()), fee, caller);
        AckSent { order_id: order_id.clone(), status, guid: r.guid.clone(), nonce: r.nonce }.publish(env);
        Ok(r)
    }

    #[only_auth]
    pub fn set_engine(env: &Env, engine: &Address) {
        env.storage().instance().set(&Key::Engine, engine);
    }

    /// The LayerZero OFT whose compose messages fund intents. Changing it
    /// only affects future composes; it cannot move any balance.
    #[only_auth]
    pub fn set_oft(env: &Env, oft: &Address) {
        env.storage().instance().set(&Key::Oft, oft);
    }

    pub fn oft(env: &Env) -> Option<Address> {
        env.storage().instance().get(&Key::Oft)
    }

    /// OFT credits that named no Stellar owner (see `OftStranded`).
    pub fn stranded(env: &Env) -> i128 {
        env.storage().instance().get(&Key::Stranded).unwrap_or(0)
    }

    /// LayerZero composer entrypoint (ILayerZeroComposer). Permissionless:
    /// the endpoint's `clear_compose` only accepts the exact queued message,
    /// once, so the caller (executor or anyone) cannot alter or replay it.
    #[allow(clippy::too_many_arguments)]
    pub fn lz_compose(
        env: &Env,
        _executor: &Address,
        from: &Address,
        guid: &BytesN<32>,
        index: u32,
        message: &Bytes,
        _extra_data: &Bytes,
        _value: i128,
    ) -> Result<(), GatewayError> {
        let oft: Address = env.storage().instance().get(&Key::Oft).ok_or(GatewayError::NoOft)?;
        if *from != oft {
            return Err(GatewayError::NotOft);
        }
        let me = env.current_contract_address();
        MessagingComposerClient::new(env, &Self::endpoint(env)).clear_compose(&me, from, guid, &index, message);
        // the OFT encodes this message itself, so its framing is trusted
        let cm = OFTComposeMsg::decode(message);
        let usd: Address = env.storage().instance().get(&Key::Settlement).unwrap();
        let t = token::Client::new(env, &usd);
        let before = t.balance(&me);
        if cm.amount_ld <= 0 || before < cm.amount_ld {
            return Err(GatewayError::FundingMismatch);
        }
        OftCredited { guid: guid.clone(), src_eid: cm.src_eid, compose_from: cm.compose_from.clone(), amount: cm.amount_ld }
            .publish(env);
        let stranded_before = Self::stranded(env);
        Self::on_oft_credit(env, &cm, guid);
        // every unit of the credit left this contract, or is accounted as stranded
        let kept = Self::stranded(env) - stranded_before;
        if t.balance(&me) != before - cm.amount_ld + kept {
            return Err(GatewayError::FundingMismatch);
        }
        Ok(())
    }
}

impl SideriqGateway {
    fn ack_message(env: &Env, order_id: &BytesN<32>) -> Result<Bytes, GatewayError> {
        let (status, stellar_order, amount, option_position) = Self::ack_status(env, order_id)?;
        let b = encode_ack(&order_id.to_array(), status as u8, stellar_order, amount, option_position);
        Ok(Bytes::from_array(env, &b))
    }

    fn on_order(env: &Env, origin: &Origin, guid: &BytesN<32>, o: OrderIntent) {
        let order_id = BytesN::from_array(env, &o.order_id);
        if load(env, &order_id).is_some() {
            reject(env, guid, REJECT_DUPLICATE_ORDER);
            return;
        }
        Self::record(env, origin, guid, &o);
    }

    /// Store a new Delivered intent for a decoded order and index its guid.
    fn record(env: &Env, origin: &Origin, guid: &BytesN<32>, o: &OrderIntent) -> Intent {
        let order_id = BytesN::from_array(env, &o.order_id);
        let (kind, escrow) = to_kind(o);
        let owner = owner_address(env, o);
        let intent = Intent {
            order_id: order_id.clone(),
            guid: guid.clone(),
            src_eid: origin.src_eid,
            sender: origin.sender.clone(),
            nonce: origin.nonce,
            owner: owner.clone(),
            instrument: instrument_symbol(env, o),
            kind,
            escrow_amount: escrow,
            deadline: o.deadline,
            funding_ref: BytesN::from_array(env, &o.funding_ref),
            refund_to: BytesN::from_array(env, &o.refund_to),
            policy_hash: BytesN::from_array(env, &o.policy_hash),
            status: IntentStatus::Delivered,
            engine_order: 0,
            received_at: env.ledger().timestamp(),
            cancel_requested: false,
        };
        save(env, &intent);
        let gk = Key::Guid(guid.clone());
        env.storage().persistent().set(&gk, &order_id);
        env.storage().persistent().extend_ttl(&gk, THRESHOLD, BUMP);
        let n: u64 = env.storage().instance().get(&Key::Count).unwrap_or(0);
        env.storage().instance().set(&Key::Count, &(n + 1));
        IntentReceived { order_id, guid: guid.clone(), src_eid: origin.src_eid, owner, escrow_amount: escrow }.publish(env);
        intent
    }

    /// Open the engine order for `i`, paying the escrow from this contract's
    /// own balance. Returns the engine order id, or None if the engine
    /// refused (the caller then refunds).
    fn open_order(env: &Env, i: &Intent) -> Option<u64> {
        let usd: Address = env.storage().instance().get(&Key::Settlement).unwrap();
        let me = env.current_contract_address();
        let engine = get_engine(env);
        let args: Vec<Val> = vec![env, me.into_val(env), engine.into_val(env), i.escrow_amount.into_val(env)];
        env.authorize_as_current_contract(vec![
            env,
            InvokerContractAuthEntry::Contract(SubContractInvocation {
                context: ContractContext { contract: usd, fn_name: Symbol::new(env, "transfer"), args },
                sub_invocations: vec![env],
            }),
        ]);
        match EngineClient::new(env, &engine).try_create_remote_order(
            &i.owner,
            &i.instrument,
            &i.kind,
            &i.deadline,
            &i.order_id,
        ) {
            Ok(Ok(id)) => Some(id),
            _ => None,
        }
    }

    fn refund(env: &Env, guid: &BytesN<32>, to: &Address, amount: i128, reason: u32) {
        if amount <= 0 {
            return;
        }
        let usd: Address = env.storage().instance().get(&Key::Settlement).unwrap();
        token::Client::new(env, &usd).transfer(&env.current_contract_address(), to, &amount);
        OftRefunded { guid: guid.clone(), to: to.clone(), amount, reason }.publish(env);
    }

    fn strand(env: &Env, guid: &BytesN<32>, amount: i128, reason: u32) {
        let s: i128 = env.storage().instance().get(&Key::Stranded).unwrap_or(0);
        env.storage().instance().set(&Key::Stranded, &(s + amount));
        reject(env, guid, reason);
        OftStranded { guid: guid.clone(), amount, reason }.publish(env);
    }

    /// Bind an OFT credit of `amount` to the order in `inner`.
    fn on_oft_credit(env: &Env, cm: &OFTComposeMsg, guid: &BytesN<32>) {
        let amount = cm.amount_ld;
        let n = cm.compose_msg.len() as usize;
        let mut buf = [0u8; codec::ORDER_LEN];
        let decoded = if n == codec::ORDER_LEN {
            cm.compose_msg.copy_into_slice(&mut buf);
            decode(&buf)
        } else if n == codec::CANCEL_LEN {
            cm.compose_msg.copy_into_slice(&mut buf[..n]);
            decode(&buf[..n])
        } else {
            Err(DecodeError::Length)
        };
        let o = match decoded {
            Ok(Inbound::Order(o)) => o,
            Ok(Inbound::Cancel(_)) => return Self::strand(env, guid, amount, REJECT_NOT_ORDER),
            Err(e) => return Self::strand(env, guid, amount, e as u32),
        };
        let owner = owner_address(env, &o);
        // Only SIDERIQ's EVM gateway may open orders with OFT funds. Funds sent
        // by anyone else go to the Stellar owner their own payload names.
        let trusted = Self::peer(env, cm.src_eid).map_or(false, |p| p == cm.compose_from);
        if !trusted {
            reject(env, guid, REJECT_WRONG_ORIGIN);
            return Self::refund(env, guid, &owner, amount, REJECT_WRONG_ORIGIN);
        }
        let order_id = BytesN::from_array(env, &o.order_id);
        if load(env, &order_id).is_some() {
            reject(env, guid, REJECT_DUPLICATE_ORDER);
            return Self::refund(env, guid, &owner, amount, REJECT_DUPLICATE_ORDER);
        }
        let origin = Origin { src_eid: cm.src_eid, sender: cm.compose_from.clone(), nonce: cm.nonce };
        let mut i = Self::record(env, &origin, guid, &o);
        let reason = if amount < i.escrow_amount {
            REJECT_UNDERFUNDED
        } else if env.ledger().timestamp() >= i.deadline {
            REJECT_DEADLINE
        } else {
            match Self::open_order(env, &i) {
                Some(id) => {
                    i.status = IntentStatus::Funded;
                    i.engine_order = id;
                    save(env, &i);
                    IntentFunded {
                        order_id: order_id.clone(),
                        funder: env.current_contract_address(),
                        amount: i.escrow_amount,
                        engine_order: id,
                        source: String::from_str(env, "LayerZero OFT credit (TESTUSD)"),
                    }
                    .publish(env);
                    // over-funding (never produced by the EVM gateway) goes to the owner
                    Self::refund(env, guid, &owner, amount - i.escrow_amount, 0);
                    return;
                }
                None => REJECT_ENGINE,
            }
        };
        i.status = IntentStatus::Cancelled;
        save(env, &i);
        IntentCancelled { order_id, refunded_on_stellar: amount }.publish(env);
        Self::refund(env, guid, &owner, amount, reason);
    }

    fn on_cancel(env: &Env, origin: &Origin, guid: &BytesN<32>, id: [u8; 32]) {
        let order_id = BytesN::from_array(env, &id);
        let Some(mut i) = load(env, &order_id) else {
            reject(env, guid, REJECT_UNKNOWN_ORDER);
            return;
        };
        if i.src_eid != origin.src_eid || i.sender != origin.sender {
            reject(env, guid, REJECT_WRONG_ORIGIN);
            return;
        }
        i.cancel_requested = true;
        let mut refunded = 0i128;
        match i.status {
            IntentStatus::Delivered => i.status = IntentStatus::Cancelled,
            IntentStatus::Funded => {
                // Executed/expired orders cannot be cancelled; that outcome is
                // reported by the next ACK. Escrow refunds go to the Stellar owner.
                if let Ok(Ok(r)) = EngineClient::new(env, &get_engine(env)).try_gateway_cancel(&i.engine_order) {
                    refunded = r;
                }
            }
            IntentStatus::Cancelled => {}
        }
        save(env, &i);
        IntentCancelled { order_id, refunded_on_stellar: refunded }.publish(env);
    }
}

impl LzReceiveInternal for SideriqGateway {
    fn __lz_receive(
        env: &Env,
        origin: &Origin,
        guid: &BytesN<32>,
        message: &Bytes,
        _extra_data: &Bytes,
        _executor: &Address,
        _value: i128,
    ) {
        // Peer authentication and endpoint `clear` already happened in the
        // default `lz_receive` (clear_payload_and_transfer).
        let gk = Key::Guid(guid.clone());
        if env.storage().persistent().has(&gk) || env.storage().persistent().has(&Key::Rejected(guid.clone())) {
            return; // idempotent
        }
        let n = message.len() as usize;
        let mut buf = [0u8; codec::ORDER_LEN];
        let decoded = if n == codec::ORDER_LEN || n == codec::CANCEL_LEN {
            let slice = &mut buf[..n];
            if bytes_to_vec(message, slice) {
                decode(slice)
            } else {
                Err(DecodeError::Length)
            }
        } else {
            Err(DecodeError::Length)
        };
        match decoded {
            Ok(Inbound::Order(o)) => Self::on_order(env, origin, guid, o),
            Ok(Inbound::Cancel(id)) => Self::on_cancel(env, origin, guid, id),
            Err(e) => reject(env, guid, e as u32),
        }
    }
}

#[cfg(test)]
mod test;
