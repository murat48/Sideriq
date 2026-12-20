extern crate std;

use super::*;
use ml_dsa::{MlDsa65, SigningKey};
use sha2::{Digest, Sha256};
use sideriq_testkit::{u, Token, S7};
use soroban_sdk::testutils::{Address as _, Ledger};
use soroban_sdk::xdr::{
    self, HashIdPreimage, HashIdPreimageSorobanAuthorization, InvokeContractArgs, Limits, ScVal,
    SorobanAddressCredentials, SorobanAuthorizationEntry, SorobanAuthorizedFunction,
    SorobanAuthorizedInvocation, SorobanCredentials, WriteXdr,
};
use soroban_sdk::{map, symbol_short, vec, Address, Env, IntoVal, TryFromVal, Val};

struct Key65 {
    sk: SigningKey<MlDsa65>,
}

impl Key65 {
    fn from_seed(b: u8) -> Self {
        // Deterministic test-only seeds. Real keys use OS randomness.
        let seed = [b; 32];
        Key65 { sk: SigningKey::<MlDsa65>::from_seed(&seed.into()) }
    }
    fn pk(&self, env: &Env) -> BytesN<1952> {
        let enc = self.sk.expanded_key().verifying_key().encode();
        BytesN::from_array(env, &enc.as_slice().try_into().unwrap())
    }
    fn sign_raw(&self, env: &Env, msg: &[u8], ctx: &[u8]) -> BytesN<3309> {
        let sig = self.sk.expanded_key().sign_deterministic(msg, ctx).unwrap();
        let enc = sig.encode();
        BytesN::from_array(env, &enc.as_slice().try_into().unwrap())
    }
    /// Sign as the off-chain SIDERIQ signer does: payload || account XDR.
    fn sign(&self, env: &Env, payload: &BytesN<32>, account: &Address) -> BytesN<3309> {
        let m = signed_message(env, payload, account);
        let mut buf = std::vec![0u8; m.len() as usize];
        m.copy_into_slice(&mut buf);
        self.sign_raw(env, &buf, AUTH_CONTEXT)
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
    acct: SmartAccountClient<'a>,
    owner: Key65,
    usd: Token<'a>,
    engine: Address,
    venue: Address,
}

fn setup<'a>() -> Ctx<'a> {
    let env = env();
    let owner = Key65::from_seed(7);
    let usd = Token::new(&env);
    let engine = Address::generate(&env);
    let venue = Address::generate(&env);
    let policy = Policy {
        calls: map![&env, (venue.clone(), vec![&env, symbol_short!("trade")])],
        spend: map![&env, (usd.id.clone(), SpendLimit { per_tx: u(1_000), per_day: u(1_500) })],
        recipients: vec![&env, engine.clone()],
    };
    let id = env.register(SmartAccount, (owner.pk(&env), policy));
    let acct = SmartAccountClient::new(&env, &id);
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
    Context::Contract(ContractContext {
        contract: contract.clone(),
        fn_name: Symbol::new(&c.env, f),
        args: vec![&c.env],
    })
}

fn check(c: &Ctx, payload: &BytesN<32>, sig: AuthSig, ctxs: soroban_sdk::Vec<Context>) -> Result<(), Result<Error, soroban_sdk::InvokeError>> {
    c.env.try_invoke_contract_check_auth::<Error>(&c.acct.address, payload, sig.into_val(&c.env), &ctxs)
}

fn owner_sig(c: &Ctx, payload: &BytesN<32>) -> AuthSig {
    AuthSig { role: Role::Owner, sig: c.owner.sign(&c.env, payload, &c.acct.address) }
}

#[test]
fn valid_ml_dsa_signature_accepted_and_cost_measured() {
    let c = setup();
    let payload = BytesN::from_array(&c.env, &[9u8; 32]);
    let sig = owner_sig(&c, &payload);
    c.env.cost_estimate().budget().reset_default();
    assert_eq!(check(&c, &payload, sig, vec![&c.env, call_ctx(&c, &c.venue, "trade")]), Ok(()));
    let b = c.env.cost_estimate().budget();
    std::println!("ml_dsa_65 __check_auth cpu_insns={} mem_bytes={}", b.cpu_instruction_cost(), b.memory_bytes_cost());
}

#[test]
fn altered_payload_rejected() {
    let c = setup();
    let payload = BytesN::from_array(&c.env, &[9u8; 32]);
    let sig = owner_sig(&c, &payload);
    let other = BytesN::from_array(&c.env, &[8u8; 32]);
    assert!(check(&c, &other, sig, vec![&c.env, call_ctx(&c, &c.venue, "trade")]).is_err());
}

#[test]
fn different_signer_rejected() {
    let c = setup();
    let payload = BytesN::from_array(&c.env, &[9u8; 32]);
    let mallory = Key65::from_seed(66);
    let sig = AuthSig { role: Role::Owner, sig: mallory.sign(&c.env, &payload, &c.acct.address) };
    assert!(check(&c, &payload, sig, vec![&c.env, call_ctx(&c, &c.venue, "trade")]).is_err());
}

#[test]
fn wrong_domain_or_account_binding_rejected() {
    let c = setup();
    let payload = BytesN::from_array(&c.env, &[9u8; 32]);
    // signature over the bare payload (no account binding)
    let bare = c.owner.sign_raw(&c.env, &payload.to_array(), AUTH_CONTEXT);
    assert!(check(&c, &payload, AuthSig { role: Role::Owner, sig: bare }, vec![&c.env]).is_err());
    // correct message, wrong ML-DSA context string
    let m = signed_message(&c.env, &payload, &c.acct.address);
    let mut buf = std::vec![0u8; m.len() as usize];
    m.copy_into_slice(&mut buf);
    let wrong_ctx = c.owner.sign_raw(&c.env, &buf, b"other-app");
    assert!(check(&c, &payload, AuthSig { role: Role::Owner, sig: wrong_ctx }, vec![&c.env]).is_err());
    // signature produced for a different account address
    let other_acct = Address::generate(&c.env);
    let s = c.owner.sign(&c.env, &payload, &other_acct);
    assert!(check(&c, &payload, AuthSig { role: Role::Owner, sig: s }, vec![&c.env]).is_err());
}

#[test]
fn malformed_signature_rejected() {
    let c = setup();
    let payload = BytesN::from_array(&c.env, &[9u8; 32]);
    let zero = BytesN::from_array(&c.env, &[0u8; 3309]);
    assert!(check(&c, &payload, AuthSig { role: Role::Owner, sig: zero }, vec![&c.env]).is_err());
    // wrong length cannot even be decoded into the signature type
    let short: Val = (Role::Owner, BytesN::from_array(&c.env, &[0u8; 2420])).into_val(&c.env);
    assert!(c
        .env
        .try_invoke_contract_check_auth::<Error>(&c.acct.address, &payload, short, &vec![&c.env])
        .is_err());
}

#[test]
fn policy_enforced_even_with_valid_signature() {
    let c = setup();
    let payload = BytesN::from_array(&c.env, &[1u8; 32]);
    let s = || owner_sig(&c, &payload);
    let stranger = Address::generate(&c.env);
    assert_eq!(check(&c, &payload, s(), vec![&c.env, call_ctx(&c, &stranger, "trade")]), Err(Ok(Error::CallNotAllowed)));
    assert_eq!(check(&c, &payload, s(), vec![&c.env, call_ctx(&c, &c.venue, "drain")]), Err(Ok(Error::CallNotAllowed)));
    assert_eq!(check(&c, &payload, s(), vec![&c.env, transfer_ctx(&c, &stranger, u(10))]), Err(Ok(Error::RecipientNotAllowed)));
    assert_eq!(check(&c, &payload, s(), vec![&c.env, transfer_ctx(&c, &c.engine, u(1_001))]), Err(Ok(Error::OverTxLimit)));
    assert_eq!(check(&c, &payload, s(), vec![&c.env, call_ctx(&c, &c.usd.id, "approve")]), Err(Ok(Error::CallNotAllowed)));
    assert_eq!(check(&c, &payload, s(), vec![&c.env, transfer_ctx(&c, &c.engine, u(1_000))]), Ok(()));
    assert_eq!(check(&c, &payload, s(), vec![&c.env, transfer_ctx(&c, &c.engine, u(500))]), Ok(()));
    assert_eq!(check(&c, &payload, s(), vec![&c.env, transfer_ctx(&c, &c.engine, 1)]), Err(Ok(Error::OverDailyLimit)));
    assert_eq!(c.acct.spent_today(&c.usd.id), u(1_500));
    // next UTC day the budget resets
    c.env.ledger().with_mut(|l| l.timestamp += 86_400);
    assert_eq!(check(&c, &payload, s(), vec![&c.env, transfer_ctx(&c, &c.engine, u(1_000))]), Ok(()));
    // self-administration is allowed for the owner key
    assert_eq!(check(&c, &payload, s(), vec![&c.env, call_ctx(&c, &c.acct.address, "set_policy")]), Ok(()));
}

#[test]
fn recovery_key_limited_to_recovery_calls() {
    let c = setup();
    let rec = Key65::from_seed(99);
    c.env.mock_all_auths();
    c.acct.set_recovery(&Some(rec.pk(&c.env)), &86_400);
    assert_eq!(c.acct.try_set_recovery(&Some(rec.pk(&c.env)), &60), Err(Ok(Error::BadDelay)));
    c.env.set_auths(&[]);
    let payload = BytesN::from_array(&c.env, &[3u8; 32]);
    let sig = || AuthSig { role: Role::Recovery, sig: rec.sign(&c.env, &payload, &c.acct.address) };
    assert_eq!(check(&c, &payload, sig(), vec![&c.env, call_ctx(&c, &c.acct.address, "recovery_propose")]), Ok(()));
    assert_eq!(check(&c, &payload, sig(), vec![&c.env, call_ctx(&c, &c.acct.address, "rotate_signer")]), Err(Ok(Error::RecoveryNotAllowed)));
    assert_eq!(check(&c, &payload, sig(), vec![&c.env, transfer_ctx(&c, &c.engine, 1)]), Err(Ok(Error::RecoveryNotAllowed)));
    // recovery key cannot impersonate the owner role
    let forged = AuthSig { role: Role::Owner, sig: rec.sign(&c.env, &payload, &c.acct.address) };
    assert!(check(&c, &payload, forged, vec![&c.env]).is_err());
}

#[test]
fn recovery_timelock_and_owner_cancel() {
    let c = setup();
    let rec = Key65::from_seed(99);
    let new_owner = Key65::from_seed(100);
    c.env.mock_all_auths();
    c.acct.set_recovery(&Some(rec.pk(&c.env)), &86_400);
    let at = c.acct.recovery_propose(&new_owner.pk(&c.env));
    assert_eq!(c.acct.try_recovery_finalize(), Err(Ok(Error::TooEarly)));
    c.acct.recovery_cancel();
    assert_eq!(c.acct.try_recovery_finalize(), Err(Ok(Error::NoPending)));
    c.acct.recovery_propose(&new_owner.pk(&c.env));
    c.env.ledger().with_mut(|l| l.timestamp = at + 1);
    c.acct.recovery_finalize();
    assert_eq!(c.acct.signer(), new_owner.pk(&c.env));
    assert_eq!(c.acct.signer_version(), 2);
}

// ---------------------------------------------------------------------------
// End-to-end through the real Soroban auth pipeline: a signed
// SorobanAuthorizationEntry with nonce and expiration ledger.
// ---------------------------------------------------------------------------

fn signed_entry(c: &Ctx, key: &Key65, to: &Address, amount: i128, nonce: i64, exp: u32) -> SorobanAuthorizationEntry {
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
    let payload = BytesN::from_array(env, &payload);
    let sig = AuthSig { role: Role::Owner, sig: key.sign(env, &payload, &c.acct.address) };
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
    // same entry again: nonce already consumed
    c.env.set_auths(&[e]);
    assert!(c.usd.client.try_transfer(&c.acct.address, &c.engine, &u(100)).is_err());
    assert_eq!(c.usd.balance(&c.engine), u(100));
}

#[test]
fn e2e_expired_signature_rejected() {
    let c = setup();
    let e = signed_entry(&c, &c.owner, &c.engine, u(100), 7, 1_010);
    c.env.ledger().with_mut(|l| l.sequence_number = 1_011);
    c.env.set_auths(&[e]);
    assert!(c.usd.client.try_transfer(&c.acct.address, &c.engine, &u(100)).is_err());
}

#[test]
fn e2e_signature_bound_to_arguments() {
    let c = setup();
    // signed for 100, submitted for 900
    let e = signed_entry(&c, &c.owner, &c.engine, u(100), 8, 1_100);
    c.env.set_auths(&[e]);
    assert!(c.usd.client.try_transfer(&c.acct.address, &c.engine, &u(900)).is_err());
}

#[test]
fn e2e_rotation_revokes_old_key() {
    let c = setup();
    let new_owner = Key65::from_seed(11);
    c.env.mock_all_auths();
    c.acct.rotate_signer(&new_owner.pk(&c.env));
    c.env.set_auths(&[]);
    let old = signed_entry(&c, &c.owner, &c.engine, u(1), 9, 1_100);
    c.env.set_auths(&[old]);
    assert!(c.usd.client.try_transfer(&c.acct.address, &c.engine, &u(1)).is_err());
    let new = signed_entry(&c, &new_owner, &c.engine, u(1), 10, 1_100);
    c.env.set_auths(&[new]);
    c.usd.client.transfer(&c.acct.address, &c.engine, &u(1));
    assert_eq!(c.usd.balance(&c.engine), u(1));
    let _ = S7;
}

/// Cross-implementation vector: packages/sdk/test/sdk.test.ts asserts the same bytes.
#[test]
fn signed_message_test_vector() {
    let env = Env::default();
    let acct = Address::from_str(&env, "CCKMGEPZYPJXBX4FIYFB5KEV7UV4HLP7PIMBGJ5WM3NCSU4ROSRM6D6V");
    let payload = BytesN::from_array(&env, &[9u8; 32]);
    let m = signed_message(&env, &payload, &acct);
    let mut buf = std::vec![0u8; m.len() as usize];
    m.copy_into_slice(&mut buf);
    let hex: std::string::String = buf.iter().map(|b| std::format!("{:02x}", b)).collect();
    assert_eq!(
        hex,
        "0909090909090909090909090909090909090909090909090909090909090909\
         0000001200000001\
         94c311f9c3d370df85460a1ea895fd2bc3adff7a181327b666da29539174a2cf"
            .replace(' ', ""),
        "{hex}"
    );
}
