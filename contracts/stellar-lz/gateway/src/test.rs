extern crate std;

use super::*;
use crate::codec::*;
use crate::engine::{EngineOrder, ExecResult};
use endpoint_v2::MessagingParams;
use soroban_sdk::testutils::{Address as _, Ledger};
use soroban_sdk::{contract, contractimpl, contracttype, Address, Bytes, BytesN, Env};

// ---------------------------------------------------------------------------
// Mock LayerZero endpoint: enforces one `clear` per (src_eid, sender, nonce)
// like the real endpoint, records outbound messages.
// ---------------------------------------------------------------------------

#[contracttype]
enum MK {
    Native,
    Cleared(u32, BytesN<32>, u64),
    Sent,
    Nonce,
}

#[contract]
pub struct MockEndpoint;

#[contractimpl]
impl MockEndpoint {
    pub fn __constructor(env: Env, native: Address) {
        env.storage().instance().set(&MK::Native, &native);
    }
    pub fn set_delegate(_env: Env, oapp: Address, _d: Option<Address>) {
        oapp.require_auth();
    }
    pub fn eid(_env: Env) -> u32 {
        40600
    }
    pub fn native_token(env: Env) -> Address {
        env.storage().instance().get(&MK::Native).unwrap()
    }
    pub fn clear(env: Env, caller: Address, origin: Origin, _receiver: Address, _guid: BytesN<32>, _message: Bytes) {
        caller.require_auth();
        let k = MK::Cleared(origin.src_eid, origin.sender, origin.nonce);
        if env.storage().persistent().has(&k) {
            panic!("payload already cleared");
        }
        env.storage().persistent().set(&k, &true);
    }
    pub fn quote(_env: Env, _sender: Address, _params: MessagingParams) -> MessagingFee {
        MessagingFee { native_fee: 1_000, zro_fee: 0 }
    }
    pub fn send(env: Env, sender: Address, params: MessagingParams, _refund: Address) -> MessagingReceipt {
        sender.require_auth();
        let n: u64 = env.storage().instance().get(&MK::Nonce).unwrap_or(0) + 1;
        env.storage().instance().set(&MK::Nonce, &n);
        env.storage().instance().set(&MK::Sent, &params.message);
        MessagingReceipt { guid: BytesN::from_array(&env, &[n as u8; 32]), nonce: n, fee: MessagingFee { native_fee: 1_000, zro_fee: 0 } }
    }
    pub fn last_sent(env: Env) -> Bytes {
        env.storage().instance().get(&MK::Sent).unwrap()
    }
}

// ---------------------------------------------------------------------------
// Mock engine with the OrderEngine ABI (the real engine is soroban-sdk 30 and
// is exercised end to end on testnet; see docs/DEMO_RUNBOOK.md).
// ---------------------------------------------------------------------------

#[contracttype]
enum EK {
    Usd,
    Gw,
    Order(u64),
    Next,
}

#[contract]
pub struct MockEngine;

#[contractimpl]
impl MockEngine {
    pub fn __constructor(env: Env, usd: Address) {
        env.storage().instance().set(&EK::Usd, &usd);
    }
    pub fn set_gateway(env: Env, gw: Address) {
        env.storage().instance().set(&EK::Gw, &gw);
    }
    pub fn create_remote_order(env: Env, owner: Address, instrument: Symbol, kind: OrderKind, deadline: u64, remote_ref: BytesN<32>) -> u64 {
        let gw: Address = env.storage().instance().get(&EK::Gw).unwrap();
        gw.require_auth();
        let usd: Address = env.storage().instance().get(&EK::Usd).unwrap();
        let amount = match &kind {
            OrderKind::Buy(a, _, _) => *a,
            OrderKind::Protected(t) => t.spot_amount_in + t.max_premium,
            _ => panic!(),
        };
        token::Client::new(&env, &usd).transfer(&gw, &env.current_contract_address(), &amount);
        let id: u64 = env.storage().instance().get(&EK::Next).unwrap_or(1);
        env.storage().instance().set(&EK::Next, &(id + 1));
        let o = EngineOrder {
            id,
            owner,
            instrument,
            kind,
            escrow_token: usd,
            escrow_amount: amount,
            deadline,
            status: EngineOrderStatus::Open,
            created_at: env.ledger().timestamp(),
            remote_ref: Some(remote_ref),
        };
        env.storage().instance().set(&EK::Order(id), &o);
        id
    }
    pub fn gateway_cancel(env: Env, order_id: u64) -> i128 {
        let gw: Address = env.storage().instance().get(&EK::Gw).unwrap();
        gw.require_auth();
        let mut o: EngineOrder = env.storage().instance().get(&EK::Order(order_id)).unwrap();
        if o.status != EngineOrderStatus::Open {
            panic!("not open");
        }
        o.status = EngineOrderStatus::Cancelled;
        token::Client::new(&env, &o.escrow_token).transfer(&env.current_contract_address(), &o.owner, &o.escrow_amount);
        env.storage().instance().set(&EK::Order(order_id), &o);
        o.escrow_amount
    }
    pub fn mark_executed(env: Env, order_id: u64) {
        let mut o: EngineOrder = env.storage().instance().get(&EK::Order(order_id)).unwrap();
        o.status = EngineOrderStatus::Executed;
        env.storage().instance().set(&EK::Order(order_id), &o);
    }
    pub fn order(env: Env, id: u64) -> EngineOrder {
        env.storage().instance().get(&EK::Order(id)).unwrap()
    }
    pub fn order_result(env: Env, id: u64) -> Option<ExecResult> {
        let o: EngineOrder = env.storage().instance().get(&EK::Order(id)).unwrap();
        if o.status != EngineOrderStatus::Executed {
            return None;
        }
        Some(ExecResult {
            adapter: o.owner.clone(),
            spent: 1,
            received: 2_500_000,
            option_position: 9,
            premium: 1,
            refunded: 0,
            executed_at: 0,
        })
    }
}

// ---------------------------------------------------------------------------

const ARB_SEPOLIA: u32 = 40231;
const S7: i128 = 10_000_000;

struct Ctx<'a> {
    env: Env,
    gw: SideriqGatewayClient<'a>,
    ep: MockEndpointClient<'a>,
    eng: MockEngineClient<'a>,
    usd: token::Client<'a>,
    usd_admin: token::StellarAssetClient<'a>,
    peer: BytesN<32>,
    owner_g: Address,
    executor: Address,
}

fn evm_peer(env: &Env) -> BytesN<32> {
    let mut b = [0u8; 32];
    b[12..].copy_from_slice(&[0xAB; 20]);
    BytesN::from_array(env, &b)
}

fn setup<'a>() -> Ctx<'a> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|l| {
        l.timestamp = 1_800_000_000;
        l.min_persistent_entry_ttl = 1_000_000;
        l.max_entry_ttl = 2_000_000;
    });
    let admin = Address::generate(&env);
    let native = env.register_stellar_asset_contract_v2(admin.clone()).address();
    let usd_id = env.register_stellar_asset_contract_v2(admin.clone()).address();
    let ep_id = env.register(MockEndpoint, (native.clone(),));
    let eng_id = env.register(MockEngine, (usd_id.clone(),));
    let owner = Address::generate(&env);
    let gw_id = env.register(SideriqGateway, (owner.clone(), ep_id.clone(), owner.clone(), eng_id.clone(), usd_id.clone()));
    let gw = SideriqGatewayClient::new(&env, &gw_id);
    let peer = evm_peer(&env);
    gw.set_peer(&ARB_SEPOLIA, &Some(peer.clone()), &owner);
    let eng = MockEngineClient::new(&env, &eng_id);
    eng.set_gateway(&gw_id);
    let owner_g = Address::generate(&env);
    let usd_admin = token::StellarAssetClient::new(&env, &usd_id);
    let native_admin = token::StellarAssetClient::new(&env, &native);
    native_admin.mint(&owner, &1_000_000);
    Ctx {
        usd: token::Client::new(&env, &usd_id),
        usd_admin,
        ep: MockEndpointClient::new(&env, &ep_id),
        eng,
        gw,
        peer,
        owner_g,
        executor: Address::generate(&env),
        env,
    }
}

fn g_payload(_env: &Env, a: &Address) -> [u8; 32] {
    match a.to_payload().unwrap() {
        AddressPayload::AccountIdPublicKeyEd25519(b) => b.to_array(),
        AddressPayload::ContractIdHash(b) => b.to_array(),
    }
}

fn spec_intent(c: &Ctx, id: u8) -> OrderIntent {
    let mut instrument = [0u8; 12];
    instrument[..5].copy_from_slice(b"TGOLD");
    let owner_type = match c.owner_g.to_payload().unwrap() {
        AddressPayload::AccountIdPublicKeyEd25519(_) => 0,
        AddressPayload::ContractIdHash(_) => 1,
    };
    OrderIntent {
        order_id: [id; 32],
        owner_type,
        owner: g_payload(&c.env, &c.owner_g),
        instrument,
        instrument_len: 5,
        order_type: ORDER_PROTECTED,
        amount_in: 1_000 * S7,
        limit_price: 4_000 * S7,
        min_out: S7 / 4,
        payoff_type: PAYOFF_SPREAD,
        strike_high: 3_800 * S7,
        strike_low: 3_400 * S7,
        protect_qty: S7 / 4,
        max_premium: 12 * S7,
        expiry_min: 1_800_000_000 + 29 * 86_400,
        expiry_max: 1_800_000_000 + 31 * 86_400,
        deadline: 1_800_000_000 + 3_600,
        funding_ref: [7; 32],
        refund_to: [8; 32],
        policy_hash: [9; 32],
    }
}

fn deliver(c: &Ctx, sender: &BytesN<32>, src_eid: u32, nonce: u64, guid: u8, msg: &[u8]) {
    let origin = Origin { src_eid, sender: sender.clone(), nonce };
    c.gw.lz_receive(
        &c.executor,
        &origin,
        &BytesN::from_array(&c.env, &[guid; 32]),
        &Bytes::from_slice(&c.env, msg),
        &Bytes::new(&c.env),
        &0,
    );
}

fn try_deliver(c: &Ctx, sender: &BytesN<32>, src_eid: u32, nonce: u64, guid: u8, msg: &[u8]) -> bool {
    let origin = Origin { src_eid, sender: sender.clone(), nonce };
    c.gw.try_lz_receive(
        &c.executor,
        &origin,
        &BytesN::from_array(&c.env, &[guid; 32]),
        &Bytes::from_slice(&c.env, msg),
        &Bytes::new(&c.env),
        &0,
    )
    .is_ok()
}

#[test]
fn codec_roundtrip_and_rejections() {
    let c = setup();
    let o = spec_intent(&c, 1);
    let b = encode_order(&o);
    assert_eq!(decode(&b), Ok(Inbound::Order(o.clone())));
    let mut bad = b;
    bad[0] = 2;
    assert_eq!(decode(&bad), Err(DecodeError::Version));
    let mut bad = b;
    bad[1] = 9;
    assert_eq!(decode(&bad), Err(DecodeError::Kind));
    assert_eq!(decode(&b[..312]), Err(DecodeError::Length));
    let mut bad = b;
    bad[34] = 3;
    assert_eq!(decode(&bad), Err(DecodeError::OwnerType));
    let mut bad = b;
    bad[67] = b'x'; // lowercase
    assert_eq!(decode(&bad), Err(DecodeError::Instrument));
    let mut bad = b;
    bad[73] = b'Z'; // after padding
    assert_eq!(decode(&bad), Err(DecodeError::Instrument));
    let mut bad = b;
    bad[79] = 7;
    assert_eq!(decode(&bad), Err(DecodeError::OrderType));
    let mut bad = b;
    bad[80] = 0x80; // amount >= 2^127
    assert_eq!(decode(&bad), Err(DecodeError::Range));
    let mut t = o.clone();
    t.protect_qty = t.min_out + 1;
    assert_eq!(decode(&encode_order(&t)), Err(DecodeError::Terms));
    let mut t = o.clone();
    t.strike_low = t.strike_high;
    assert_eq!(decode(&encode_order(&t)), Err(DecodeError::Terms));
    let mut t = o.clone();
    t.order_type = ORDER_SPOT_BUY; // spot buy must not carry option terms
    assert_eq!(decode(&encode_order(&t)), Err(DecodeError::Terms));
    let mut cancel = [0u8; CANCEL_LEN];
    cancel[0] = VERSION;
    cancel[1] = KIND_CANCEL;
    assert_eq!(decode(&cancel), Ok(Inbound::Cancel([0u8; 32])));
}

#[test]
fn delivered_intent_requires_funding_then_creates_order() {
    let c = setup();
    let o = spec_intent(&c, 1);
    deliver(&c, &c.peer, ARB_SEPOLIA, 1, 0xA1, &encode_order(&o));
    let id = BytesN::from_array(&c.env, &o.order_id);
    let i = c.gw.intent(&id).unwrap();
    assert_eq!(i.status, IntentStatus::Delivered);
    assert_eq!(i.owner, c.owner_g);
    assert_eq!(i.escrow_amount, 1_012 * S7);
    assert_eq!(i.instrument, Symbol::new(&c.env, "TGOLD"));
    assert_eq!(c.gw.intent_by_guid(&BytesN::from_array(&c.env, &[0xA1; 32])), Some(id.clone()));
    assert_eq!(c.gw.ack_status(&id), (ACK_RECEIVED as u32, 0, 0, 0));

    // funding binds exactly the escrow amount, once
    let funder = Address::generate(&c.env);
    c.usd_admin.mint(&funder, &(2_000 * S7));
    let eo = c.gw.fund_intent(&funder, &id);
    assert_eq!(c.usd.balance(&funder), 988 * S7);
    assert_eq!(c.usd.balance(&c.gw.address), 0);
    assert_eq!(c.usd.balance(&c.eng.address), 1_012 * S7);
    assert_eq!(c.gw.try_fund_intent(&funder, &id), Err(Ok(GatewayError::NotDelivered)));
    assert_eq!(c.gw.ack_status(&id), (ACK_FUNDED as u32, eo, 1_012 * S7, 0));
    c.eng.mark_executed(&eo);
    assert_eq!(c.gw.ack_status(&id), (ACK_EXECUTED as u32, eo, 2_500_000, 9));
}

#[test]
fn spoofed_peer_rejected() {
    let c = setup();
    let o = spec_intent(&c, 1);
    let mallory = BytesN::from_array(&c.env, &[0xEE; 32]);
    assert!(!try_deliver(&c, &mallory, ARB_SEPOLIA, 1, 1, &encode_order(&o)));
    // right sender bytes but from an unconfigured chain
    assert!(!try_deliver(&c, &c.peer, 40161, 1, 2, &encode_order(&o)));
    assert_eq!(c.gw.intent_count(), 0);
}

#[test]
fn replayed_nonce_and_duplicate_order_id() {
    let c = setup();
    let o = spec_intent(&c, 1);
    deliver(&c, &c.peer, ARB_SEPOLIA, 1, 1, &encode_order(&o));
    // the endpoint refuses to clear the same nonce twice
    assert!(!try_deliver(&c, &c.peer, ARB_SEPOLIA, 1, 1, &encode_order(&o)));
    // a new packet reusing the order_id is recorded as rejected, not executed
    deliver(&c, &c.peer, ARB_SEPOLIA, 2, 2, &encode_order(&o));
    assert_eq!(c.gw.rejected(&BytesN::from_array(&c.env, &[2; 32])), Some(REJECT_DUPLICATE_ORDER));
    assert_eq!(c.gw.intent_count(), 1);
}

#[test]
fn malformed_payload_recorded_not_panicked() {
    let c = setup();
    deliver(&c, &c.peer, ARB_SEPOLIA, 1, 3, &[1, 1, 2, 3]);
    assert_eq!(c.gw.rejected(&BytesN::from_array(&c.env, &[3; 32])), Some(DecodeError::Length as u32));
    let mut b = encode_order(&spec_intent(&c, 4));
    b[79] = 9;
    deliver(&c, &c.peer, ARB_SEPOLIA, 2, 4, &b);
    assert_eq!(c.gw.rejected(&BytesN::from_array(&c.env, &[4; 32])), Some(DecodeError::OrderType as u32));
    assert_eq!(c.gw.intent_count(), 0);
}

#[test]
fn funding_after_deadline_rejected() {
    let c = setup();
    let o = spec_intent(&c, 1);
    deliver(&c, &c.peer, ARB_SEPOLIA, 1, 1, &encode_order(&o));
    c.env.ledger().with_mut(|l| l.timestamp = o.deadline);
    let funder = Address::generate(&c.env);
    c.usd_admin.mint(&funder, &(2_000 * S7));
    assert_eq!(
        c.gw.try_fund_intent(&funder, &BytesN::from_array(&c.env, &o.order_id)),
        Err(Ok(GatewayError::DeadlinePassed))
    );
}

fn cancel_msg(id: [u8; 32]) -> [u8; CANCEL_LEN] {
    let mut m = [0u8; CANCEL_LEN];
    m[0] = VERSION;
    m[1] = KIND_CANCEL;
    m[2..].copy_from_slice(&id);
    m
}

#[test]
fn cancel_before_and_after_funding() {
    let c = setup();
    let a = spec_intent(&c, 1);
    let b = spec_intent(&c, 2);
    deliver(&c, &c.peer, ARB_SEPOLIA, 1, 1, &encode_order(&a));
    deliver(&c, &c.peer, ARB_SEPOLIA, 2, 2, &encode_order(&b));
    // a: cancelled before funding -> nothing moves, cannot be funded later
    deliver(&c, &c.peer, ARB_SEPOLIA, 3, 3, &cancel_msg(a.order_id));
    let ida = BytesN::from_array(&c.env, &a.order_id);
    assert_eq!(c.gw.intent(&ida).unwrap().status, IntentStatus::Cancelled);
    let funder = Address::generate(&c.env);
    c.usd_admin.mint(&funder, &(5_000 * S7));
    assert_eq!(c.gw.try_fund_intent(&funder, &ida), Err(Ok(GatewayError::NotDelivered)));
    // b: funded, then cancelled -> escrow refunded to the Stellar owner
    let idb = BytesN::from_array(&c.env, &b.order_id);
    c.gw.fund_intent(&funder, &idb);
    deliver(&c, &c.peer, ARB_SEPOLIA, 4, 4, &cancel_msg(b.order_id));
    assert_eq!(c.usd.balance(&c.owner_g), 1_012 * S7);
    assert_eq!(c.gw.ack_status(&idb).0, ACK_CANCELLED as u32);
    // cancel for unknown order is recorded
    deliver(&c, &c.peer, ARB_SEPOLIA, 5, 5, &cancel_msg([0x55; 32]));
    assert_eq!(c.gw.rejected(&BytesN::from_array(&c.env, &[5; 32])), Some(REJECT_UNKNOWN_ORDER));
}

#[test]
fn cancel_after_execution_does_not_refund() {
    let c = setup();
    let a = spec_intent(&c, 1);
    deliver(&c, &c.peer, ARB_SEPOLIA, 1, 1, &encode_order(&a));
    let id = BytesN::from_array(&c.env, &a.order_id);
    let funder = Address::generate(&c.env);
    c.usd_admin.mint(&funder, &(5_000 * S7));
    let eo = c.gw.fund_intent(&funder, &id);
    c.eng.mark_executed(&eo);
    deliver(&c, &c.peer, ARB_SEPOLIA, 2, 2, &cancel_msg(a.order_id));
    assert_eq!(c.usd.balance(&c.owner_g), 0);
    let i = c.gw.intent(&id).unwrap();
    assert!(i.cancel_requested);
    assert_eq!(c.gw.ack_status(&id).0, ACK_EXECUTED as u32);
}

#[test]
fn ack_is_sent_to_source_peer_with_exact_layout() {
    let c = setup();
    let a = spec_intent(&c, 1);
    deliver(&c, &c.peer, ARB_SEPOLIA, 1, 1, &encode_order(&a));
    let id = BytesN::from_array(&c.env, &a.order_id);
    let caller = Address::generate(&c.env);
    let native = token::StellarAssetClient::new(&c.env, &c.ep.native_token());
    native.mint(&caller, &10_000);
    let opts = Bytes::from_slice(&c.env, &[0, 3, 1, 0, 17, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 3, 13, 64]);
    let fee = c.gw.quote_ack(&id, &opts, &false);
    let r = c.gw.send_ack(&caller, &id, &opts, &fee);
    assert_eq!(r.nonce, 1);
    let sent = c.ep.last_sent();
    assert_eq!(sent.len() as usize, ACK_LEN);
    let mut buf = [0u8; ACK_LEN];
    sent.copy_into_slice(&mut buf);
    assert_eq!(buf, encode_ack(&a.order_id, ACK_RECEIVED, 0, 0, 0));
}

/// Shared cross-implementation vector: produced by contracts/evm SideriqCodec
/// (test "matches the shared 313-byte vector") and packages/sdk encodeOrder.
#[test]
fn decodes_shared_evm_vector() {
    let hex = include_str!("vector_order_v1.hex").trim();
    let bytes: std::vec::Vec<u8> = (0..hex.len()).step_by(2).map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap()).collect();
    assert_eq!(bytes.len(), ORDER_LEN);
    let Inbound::Order(o) = decode(&bytes).unwrap() else { panic!() };
    assert_eq!(o.order_id, [0xab; 32]);
    assert_eq!(&o.instrument[..o.instrument_len], b"TGOLD");
    assert_eq!(o.amount_in, 1_000 * S7);
    assert_eq!(o.limit_price, 4_000 * S7);
    assert_eq!((o.strike_high, o.strike_low), (3_800 * S7, 3_400 * S7));
    assert_eq!(o.max_premium, 12 * S7);
    assert_eq!(o.deadline, 1_800_003_600);
    assert_eq!(o.refund_to, [0x33; 32]);
    assert_eq!(encode_order(&o).to_vec(), bytes);
}
