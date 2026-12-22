extern crate std;

use super::*;
use k256::ecdsa::SigningKey;
use sha2::{Digest, Sha256};
use sha3::Keccak256;
use sideriq_testkit::{u, Token};
use sideriq_types::account::SpendLimit;
use soroban_sdk::testutils::{Address as _, Ledger};
use soroban_sdk::xdr::{
    self, HashIdPreimage, HashIdPreimageSorobanAuthorization, InvokeContractArgs, Limits, ScVal,
    SorobanAddressCredentials, SorobanAuthorizationEntry, SorobanAuthorizedFunction,
    SorobanAuthorizedInvocation, SorobanCredentials, WriteXdr,
};
use soroban_sdk::{map, symbol_short, vec, Address, Env, IntoVal, TryFromVal, Val};

/// Test-only Ethereum key (k256 = the curve MetaMask uses).
struct EthKey(SigningKey);

impl EthKey {
    fn from_byte(b: u8) -> Self {
        EthKey(SigningKey::from_bytes(&[b; 32].into()).unwrap())
    }
    fn address(&self, env: &Env) -> BytesN<20> {
        let pt = self.0.verifying_key().to_encoded_point(false);
        let h = Keccak256::digest(&pt.as_bytes()[1..]);
        BytesN::from_array(env, &h[12..].try_into().unwrap())
    }
    /// Sign a 32-byte EIP-712 digest the way eth_signTypedData_v4 returns it: r || s || v (27/28).
    fn sign_digest(&self, env: &Env, digest: &[u8; 32]) -> BytesN<65> {
        let (sig, rid) = self.0.sign_prehash_recoverable(digest).unwrap();
        let mut out = [0u8; 65];
        out[..64].copy_from_slice(&sig.to_bytes());
        out[64] = 27 + rid.to_byte();
        BytesN::from_array(env, &out)
    }
    fn sign(&self, c: &Ctx, payload: &BytesN<32>) -> BytesN<65> {
        let d = c.acct.digest(payload).to_array();
        self.sign_digest(&c.env, &d)
    }
}

fn env() -> Env {
    let env = Env::default();
    env.ledger().with_mut(|l| {
        l.timestamp = 1_800_000_000;
        l.protocol_version = 30;
        l.sequence_number = 1_000;
        l.min_persistent_entry_ttl = 10_000_000;
        l.min_temp_entry_ttl = 100_000;
        l.max_entry_ttl = 20_000_000;
    });
    env
}

struct Ctx<'a> {
    env: Env,
    acct: EvmAccountClient<'a>,
    owner: EthKey,
    usd: Token<'a>,
    engine: Address,
    venue: Address,
}

fn setup<'a>() -> Ctx<'a> {
    let env = env();
    let owner = EthKey::from_byte(0x11);
    let usd = Token::new(&env);
    let engine = Address::generate(&env);
    let venue = Address::generate(&env);
    let policy = Policy {
        calls: map![&env, (venue.clone(), vec![&env, symbol_short!("trade")])],
        spend: map![&env, (usd.id.clone(), SpendLimit { per_tx: u(1_000), per_day: u(1_500) })],
        recipients: vec![&env, engine.clone()],
    };
    let id = env.register(EvmAccount, (owner.address(&env), policy));
    let acct = EvmAccountClient::new(&env, &id);
    env.mock_all_auths();
    usd.mint(&id, u(10_000));
    env.set_auths(&[]);
    Ctx { env, acct, owner, usd, engine, venue }
}

fn transfer_ctx(c: &Ctx, to: &Address, amount: i128) -> Context {
    Context::Contract(ContractContext {
        contract: c.usd.id.clone(),
        fn_name: symbol_short!("transfer"),
        args: vec![&c.env, c.acct.address.into_val(&c.env), to.into_val(&c.env), amount.into_val(&c.env)],
    })
}

fn call_ctx(c: &Ctx, contract: &Address, f: &str) -> Context {
    Context::Contract(ContractContext { contract: contract.clone(), fn_name: Symbol::new(&c.env, f), args: vec![&c.env] })
}

fn check(c: &Ctx, payload: &BytesN<32>, sig: BytesN<65>, ctxs: soroban_sdk::Vec<Context>) -> Result<(), Result<Error, soroban_sdk::InvokeError>> {
    c.env.try_invoke_contract_check_auth::<Error>(&c.acct.address, payload, sig.into_val(&c.env), &ctxs)
}

// ---------------------------------------------------------------------------
// MetaMask compatibility: vectors produced by ethers v6 (TypedDataEncoder /
// Wallet.signTypedData), which implement eth_signTypedData_v4 exactly.
// ---------------------------------------------------------------------------

fn h(env: &Env, s: &str) -> [u8; 32] {
    let v: std::vec::Vec<u8> = (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap()).collect();
    let _ = env;
    v.try_into().unwrap()
}

#[test]
fn eip712_vector_matches_ethers() {
    let env = Env::default();
    assert_eq!(
        domain_separator(&env).to_array(),
        h(&env, "7e3f8f497f504b709144e3698a2f2829b27c6b37573d25146e1a2b46226cf483")
    );
    let payload = BytesN::from_array(&env, &core::array::from_fn(|i| i as u8));
    let account = b"CD2B4G224XACK3BGK7XP4W2I35M6JWDNJQV7NWM5BUZVQXD5SXFQ2MMC";
    let digest: BytesN<32> = auth_digest(&env, &payload, account).into();
    assert_eq!(digest.to_array(), h(&env, "a61a959712e04c200360c5c5c85f042f853f66afa057225fb96f4e9b393ca335"));
    // ethers Wallet(0x11…11).signTypedData(...) for that message
    let sig = h(&env, "40a28ec46f375636e41b2ff29c3a617d34f03c2fa10e5477ed585d0b9c6cf8e8");
    let sig2 = h(&env, "3a3ec204555feef2656481360f4cc996f7d94bc5b1459e3086e4b9c84ed0cc60");
    let mut full = [0u8; 65];
    full[..32].copy_from_slice(&sig);
    full[32..64].copy_from_slice(&sig2);
    full[64] = 0x1c;
    let who = recover(&env, &auth_digest(&env, &payload, account), &BytesN::from_array(&env, &full)).unwrap();
    let expected: [u8; 20] = h(&env, "19e7e376e7c213b7e7e7e46cc70a5dd086daff2a000000000000000000000000")[..20].try_into().unwrap();
    assert_eq!(who.to_array(), expected);
    assert_eq!(EthKey::from_byte(0x11).address(&env).to_array(), expected);
}

// ---------------------------------------------------------------------------
// __check_auth
// ---------------------------------------------------------------------------

#[test]
fn owner_signature_accepted_and_cost_measured() {
    let c = setup();
    let payload = BytesN::from_array(&c.env, &[9u8; 32]);
    let sig = c.owner.sign(&c, &payload);
    c.env.cost_estimate().budget().reset_default();
    assert_eq!(check(&c, &payload, sig, vec![&c.env, call_ctx(&c, &c.venue, "trade")]), Ok(()));
    let b = c.env.cost_estimate().budget();
    std::println!("evm (secp256k1 + EIP-712) __check_auth cpu_insns={} mem_bytes={}", b.cpu_instruction_cost(), b.memory_bytes_cost());
}

#[test]
fn recovery_byte_0_or_1_also_accepted() {
    let c = setup();
    let payload = BytesN::from_array(&c.env, &[3u8; 32]);
    let mut raw = c.owner.sign(&c, &payload).to_array();
    raw[64] -= 27;
    assert_eq!(check(&c, &payload, BytesN::from_array(&c.env, &raw), vec![&c.env, call_ctx(&c, &c.venue, "trade")]), Ok(()));
}

#[test]
fn other_key_rejected() {
    let c = setup();
    let payload = BytesN::from_array(&c.env, &[9u8; 32]);
    let sig = EthKey::from_byte(0x22).sign(&c, &payload);
    assert_eq!(check(&c, &payload, sig, vec![&c.env, call_ctx(&c, &c.venue, "trade")]), Err(Ok(Error::WrongSigner)));
}

#[test]
fn altered_payload_rejected() {
    let c = setup();
    let payload = BytesN::from_array(&c.env, &[9u8; 32]);
    let sig = c.owner.sign(&c, &payload);
    let other = BytesN::from_array(&c.env, &[8u8; 32]);
    // recovers some other key, never the owner
    assert_eq!(check(&c, &other, sig, vec![&c.env, call_ctx(&c, &c.venue, "trade")]), Err(Ok(Error::WrongSigner)));
}

#[test]
fn signature_for_another_account_rejected() {
    let c = setup();
    let payload = BytesN::from_array(&c.env, &[9u8; 32]);
    // same owner, same payload, but signed for a different account strkey
    let d: BytesN<32> = auth_digest(&c.env, &payload, b"CD2B4G224XACK3BGK7XP4W2I35M6JWDNJQV7NWM5BUZVQXD5SXFQ2MMC").into();
    let sig = c.owner.sign_digest(&c.env, &d.to_array());
    assert_eq!(check(&c, &payload, sig, vec![&c.env, call_ctx(&c, &c.venue, "trade")]), Err(Ok(Error::WrongSigner)));
}

#[test]
fn malformed_signature_rejected() {
    let c = setup();
    let payload = BytesN::from_array(&c.env, &[9u8; 32]);
    let mut raw = c.owner.sign(&c, &payload).to_array();
    raw[64] = 5;
    assert_eq!(check(&c, &payload, BytesN::from_array(&c.env, &raw), vec![&c.env, call_ctx(&c, &c.venue, "trade")]), Err(Ok(Error::BadSignature)));
    // r = s = 0 recovers no key: the host rejects it
    let zero = BytesN::from_array(&c.env, &[0u8; 65]);
    assert!(check(&c, &payload, zero, vec![&c.env, call_ctx(&c, &c.venue, "trade")]).is_err());
}

#[test]
fn policy_enforced_even_with_valid_signature() {
    let c = setup();
    let p = BytesN::from_array(&c.env, &[1u8; 32]);
    let s = || c.owner.sign(&c, &p);
    assert_eq!(check(&c, &p, s(), vec![&c.env, call_ctx(&c, &c.venue, "withdraw")]), Err(Ok(Error::CallNotAllowed)));
    let stranger = Address::generate(&c.env);
    assert_eq!(check(&c, &p, s(), vec![&c.env, transfer_ctx(&c, &stranger, u(10))]), Err(Ok(Error::RecipientNotAllowed)));
    assert_eq!(check(&c, &p, s(), vec![&c.env, transfer_ctx(&c, &c.engine, u(1_001))]), Err(Ok(Error::OverTxLimit)));
    assert_eq!(check(&c, &p, s(), vec![&c.env, transfer_ctx(&c, &c.engine, u(1_000))]), Ok(()));
    // daily budget 1 500: 1 000 already used
    assert_eq!(check(&c, &p, s(), vec![&c.env, transfer_ctx(&c, &c.engine, u(600))]), Err(Ok(Error::OverDailyLimit)));
    assert_eq!(c.acct.spent_today(&c.usd.id), u(1_000));
    // one bad context fails the whole authorisation
    assert_eq!(
        check(&c, &p, s(), vec![&c.env, call_ctx(&c, &c.venue, "trade"), call_ctx(&c, &c.venue, "drain")]),
        Err(Ok(Error::CallNotAllowed))
    );
}

// ---------------------------------------------------------------------------
// End to end through the real Soroban auth pipeline.
// ---------------------------------------------------------------------------

fn signed_entry(c: &Ctx, key: &EthKey, to: &Address, amount: i128, nonce: i64, exp: u32) -> SorobanAuthorizationEntry {
    let env = &c.env;
    let args: std::vec::Vec<ScVal> = std::vec![
        ScVal::try_from_val(env, &c.acct.address.to_val()).unwrap(),
        ScVal::try_from_val(env, &to.to_val()).unwrap(),
        ScVal::try_from_val(env, &IntoVal::<Env, Val>::into_val(&amount, env)).unwrap(),
    ];
    let invocation = SorobanAuthorizedInvocation {
        function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
            contract_address: c.usd.id.clone().try_into().unwrap(),
            function_name: "transfer".try_into().unwrap(),
            args: args.try_into().unwrap(),
        }),
        sub_invocations: std::vec![].try_into().unwrap(),
    };
    let preimage = HashIdPreimage::SorobanAuthorization(HashIdPreimageSorobanAuthorization {
        network_id: xdr::Hash(env.ledger().network_id().to_array()),
        nonce,
        signature_expiration_ledger: exp,
        invocation: invocation.clone(),
    });
    let payload: [u8; 32] = Sha256::digest(preimage.to_xdr(Limits::none()).unwrap()).into();
    let sig = key.sign(c, &BytesN::from_array(env, &payload));
    let sig_val: Val = sig.into_val(env);
    SorobanAuthorizationEntry {
        credentials: SorobanCredentials::Address(SorobanAddressCredentials {
            address: c.acct.address.clone().try_into().unwrap(),
            nonce,
            signature_expiration_ledger: exp,
            signature: ScVal::try_from_val(env, &sig_val).unwrap(),
        }),
        root_invocation: invocation,
    }
}

#[test]
fn e2e_signed_transfer_then_replay_rejected() {
    let c = setup();
    let e = signed_entry(&c, &c.owner, &c.engine, u(100), 42, 1_100);
    c.env.set_auths(&[e.clone()]);
    c.usd.client.transfer(&c.acct.address, &c.engine, &u(100));
    assert_eq!(c.usd.balance(&c.engine), u(100));
    c.env.set_auths(&[e]);
    assert!(c.usd.client.try_transfer(&c.acct.address, &c.engine, &u(100)).is_err());
    assert_eq!(c.usd.balance(&c.engine), u(100));
}

#[test]
fn e2e_expired_or_rebound_signature_rejected() {
    let c = setup();
    let e = signed_entry(&c, &c.owner, &c.engine, u(100), 7, 1_010);
    c.env.ledger().with_mut(|l| l.sequence_number = 1_011);
    c.env.set_auths(&[e]);
    assert!(c.usd.client.try_transfer(&c.acct.address, &c.engine, &u(100)).is_err());
    // signed for 100, submitted for 900
    let e = signed_entry(&c, &c.owner, &c.engine, u(100), 8, 1_100);
    c.env.set_auths(&[e]);
    assert!(c.usd.client.try_transfer(&c.acct.address, &c.engine, &u(900)).is_err());
    assert_eq!(c.usd.balance(&c.engine), 0);
}

#[test]
fn e2e_rotation_hands_over_control() {
    let c = setup();
    let next = EthKey::from_byte(0x33);
    c.env.mock_all_auths();
    c.acct.rotate_owner(&next.address(&c.env));
    c.env.set_auths(&[]);
    assert_eq!(c.acct.owner(), next.address(&c.env));
    let old = signed_entry(&c, &c.owner, &c.engine, u(1), 9, 1_100);
    c.env.set_auths(&[old]);
    assert!(c.usd.client.try_transfer(&c.acct.address, &c.engine, &u(1)).is_err());
    let new = signed_entry(&c, &next, &c.engine, u(1), 10, 1_100);
    c.env.set_auths(&[new]);
    c.usd.client.transfer(&c.acct.address, &c.engine, &u(1));
    assert_eq!(c.usd.balance(&c.engine), u(1));
}

#[test]
fn admin_calls_require_the_account_itself() {
    let c = setup();
    let stranger = EthKey::from_byte(0x44);
    assert!(c.acct.try_rotate_owner(&stranger.address(&c.env)).is_err());
    assert_eq!(c.acct.owner(), c.owner.address(&c.env));
}
