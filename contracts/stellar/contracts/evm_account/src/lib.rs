//! SIDERIQ EVM Account — a Soroban custom account owned by an Ethereum
//! address and authorised by EIP-712 signatures from an ordinary EVM wallet
//! (MetaMask, Rabby, …). Someone coming from Ethereum gets a Stellar account
//! they control with the key they already have: no Stellar wallet, no new
//! seed phrase.
//!
//! Signature: for every Soroban authorisation of this account the owner signs
//! (eth_signTypedData_v4)
//!
//! ```text
//! domain  EIP712Domain(string name,string version)
//!         name = "SIDERIQ Stellar Account", version = "1"
//! message StellarAuthorization(string account,bytes32 payload)
//!         account = this contract's C-address (strkey), payload = the 32-byte
//!         Soroban authorisation payload handed to `__check_auth`
//! ```
//!
//! `__check_auth` rebuilds the EIP-712 digest, recovers the signer with the
//! `secp256k1_recover` host function, derives the Ethereum address
//! (keccak256 of the public key, last 20 bytes) and compares it with the
//! owner. The payload already binds network id, nonce, expiration ledger and
//! the whole invocation tree; the account address in the message binds the
//! signature to this account. The wallet shows the payload as an opaque hash,
//! so the app must show the user what they are authorising before asking.
//!
//! Trading policy (enforced inside `__check_auth`, even for valid signatures),
//! the same rules as the ML-DSA smart account:
//! * only allowlisted (contract, function) pairs may be authorised;
//! * token `transfer` only to allowlisted recipients, within a per-transaction
//!   cap and a rolling UTC-day budget per token;
//! * calls to this account itself (policy change, owner rotation) are allowed
//!   for the owner.
//!
//! There is no admin and no recovery key: the Ethereum key is the only
//! authority. Losing it loses the account, exactly as on Ethereum.
#![no_std]

use sideriq_types::account::Policy;
use soroban_sdk::auth::{Context, ContractContext, CustomAccountInterface};
use soroban_sdk::crypto::Hash;
use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, Address, Bytes, BytesN, Env, Symbol,
    TryFromVal, Vec,
};

pub const DOMAIN_NAME: &[u8] = b"SIDERIQ Stellar Account";
pub const DOMAIN_VERSION: &[u8] = b"1";
pub const DOMAIN_TYPE: &[u8] = b"EIP712Domain(string name,string version)";
pub const AUTH_TYPE: &[u8] = b"StellarAuthorization(string account,bytes32 payload)";
/// Length of a contract strkey ("C" + 55 base32 characters).
const STRKEY_LEN: usize = 56;

#[contracttype]
enum Key {
    Owner,
    Policy,
    Spent(Address, u64),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    CallNotAllowed = 1,
    RecipientNotAllowed = 2,
    OverTxLimit = 3,
    OverDailyLimit = 4,
    UnsupportedContext = 5,
    MalformedArgs = 6,
    /// The 65-byte signature has an invalid recovery byte (v).
    BadSignature = 7,
    /// The signature is valid but was made by a different Ethereum key.
    WrongSigner = 8,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OwnerRotated {
    pub owner: BytesN<20>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PolicyUpdated {
    pub calls: u32,
    pub tokens: u32,
    pub recipients: u32,
}

const BUMP: u32 = 535_000;
const THRESHOLD: u32 = 100_000;

#[contract]
pub struct EvmAccount;

fn bump(env: &Env) {
    env.storage().instance().extend_ttl(THRESHOLD, BUMP);
}

fn policy(env: &Env) -> Policy {
    env.storage().instance().get(&Key::Policy).unwrap()
}

fn keccak(env: &Env, data: &[u8]) -> BytesN<32> {
    env.crypto().keccak256(&Bytes::from_slice(env, data)).into()
}

/// EIP-712 domain separator for ("SIDERIQ Stellar Account", "1").
pub fn domain_separator(env: &Env) -> BytesN<32> {
    let mut b = Bytes::from_array(env, &keccak(env, DOMAIN_TYPE).to_array());
    b.extend_from_array(&keccak(env, DOMAIN_NAME).to_array());
    b.extend_from_array(&keccak(env, DOMAIN_VERSION).to_array());
    env.crypto().keccak256(&b).into()
}

/// EIP-712 digest the owner signs for `payload` on the account whose strkey
/// is `account` (exposed for off-chain cross-checks).
pub fn auth_digest(env: &Env, payload: &BytesN<32>, account: &[u8]) -> Hash<32> {
    let mut s = Bytes::from_array(env, &keccak(env, AUTH_TYPE).to_array());
    s.extend_from_array(&keccak(env, account).to_array());
    s.extend_from_array(&payload.to_array());
    let struct_hash: BytesN<32> = env.crypto().keccak256(&s).into();
    let mut m = Bytes::from_array(env, &[0x19, 0x01]);
    m.extend_from_array(&domain_separator(env).to_array());
    m.extend_from_array(&struct_hash.to_array());
    env.crypto().keccak256(&m)
}

fn account_strkey(env: &Env) -> [u8; STRKEY_LEN] {
    let s = env.current_contract_address().to_string();
    let mut buf = [0u8; STRKEY_LEN];
    s.copy_into_slice(&mut buf);
    buf
}

/// Ethereum address that produced `sig` (r || s || v) over `digest`.
fn recover(env: &Env, digest: &Hash<32>, sig: &BytesN<65>) -> Result<BytesN<20>, Error> {
    let raw = sig.to_array();
    let v = raw[64];
    let recovery_id = match v {
        27 | 28 => (v - 27) as u32,
        0 | 1 => v as u32,
        _ => return Err(Error::BadSignature),
    };
    let mut rs = [0u8; 64];
    rs.copy_from_slice(&raw[..64]);
    // Panics (and so fails authorisation) on a signature that recovers no key.
    let pk = env.crypto().secp256k1_recover(digest, &BytesN::from_array(env, &rs), recovery_id).to_array();
    let h = keccak(env, &pk[1..]).to_array(); // drop the 0x04 SEC1 prefix
    let mut a = [0u8; 20];
    a.copy_from_slice(&h[12..]);
    Ok(BytesN::from_array(env, &a))
}

fn check_context(env: &Env, p: &Policy, c: &ContractContext, day: u64) -> Result<(), Error> {
    let me = env.current_contract_address();
    if c.contract == me {
        return Ok(()); // self-administration with the owner key
    }
    if c.fn_name == Symbol::new(env, "transfer") {
        if let Some(limit) = p.spend.get(c.contract.clone()) {
            if c.args.len() != 3 {
                return Err(Error::MalformedArgs);
            }
            let from = Address::try_from_val(env, &c.args.get_unchecked(0)).map_err(|_| Error::MalformedArgs)?;
            let to = Address::try_from_val(env, &c.args.get_unchecked(1)).map_err(|_| Error::MalformedArgs)?;
            let amount = i128::try_from_val(env, &c.args.get_unchecked(2)).map_err(|_| Error::MalformedArgs)?;
            if from != me || amount < 0 {
                return Err(Error::MalformedArgs);
            }
            if !p.recipients.contains(&to) {
                return Err(Error::RecipientNotAllowed);
            }
            if amount > limit.per_tx {
                return Err(Error::OverTxLimit);
            }
            let k = Key::Spent(c.contract.clone(), day);
            let spent: i128 = env.storage().temporary().get(&k).unwrap_or(0);
            let new = spent.checked_add(amount).ok_or(Error::OverDailyLimit)?;
            if new > limit.per_day {
                return Err(Error::OverDailyLimit);
            }
            env.storage().temporary().set(&k, &new);
            env.storage().temporary().extend_ttl(&k, 34_560, 34_560);
            return Ok(());
        }
    }
    match p.calls.get(c.contract.clone()) {
        Some(fns) if fns.contains(&c.fn_name) => Ok(()),
        _ => Err(Error::CallNotAllowed),
    }
}

#[contractimpl]
impl EvmAccount {
    pub fn __constructor(env: Env, owner: BytesN<20>, policy: Policy) {
        let s = env.storage().instance();
        s.set(&Key::Owner, &owner);
        s.set(&Key::Policy, &policy);
        bump(&env);
    }

    // ----- views -------------------------------------------------------------

    /// The Ethereum address (20 bytes) that controls this account.
    pub fn owner(env: Env) -> BytesN<20> {
        env.storage().instance().get(&Key::Owner).unwrap()
    }

    pub fn policy(env: Env) -> Policy {
        policy(&env)
    }

    pub fn spent_today(env: Env, token: Address) -> i128 {
        let day = env.ledger().timestamp() / 86_400;
        env.storage().temporary().get(&Key::Spent(token, day)).unwrap_or(0)
    }

    /// The EIP-712 digest the owner must sign for `payload` (for wallets and
    /// tests to cross-check the encoding).
    pub fn digest(env: Env, payload: BytesN<32>) -> BytesN<32> {
        auth_digest(&env, &payload, &account_strkey(&env)).into()
    }

    // ----- owner administration (requires this account's own auth) -------------

    /// Hand the account to another Ethereum key.
    pub fn rotate_owner(env: Env, new_owner: BytesN<20>) {
        env.current_contract_address().require_auth();
        env.storage().instance().set(&Key::Owner, &new_owner);
        bump(&env);
        OwnerRotated { owner: new_owner }.publish(&env);
    }

    pub fn set_policy(env: Env, policy: Policy) {
        env.current_contract_address().require_auth();
        PolicyUpdated { calls: policy.calls.len(), tokens: policy.spend.len(), recipients: policy.recipients.len() }
            .publish(&env);
        env.storage().instance().set(&Key::Policy, &policy);
        bump(&env);
    }
}

#[contractimpl]
impl CustomAccountInterface for EvmAccount {
    /// r (32) || s (32) || v (1), as returned by eth_signTypedData_v4.
    type Signature = BytesN<65>;
    type Error = Error;

    fn __check_auth(env: Env, signature_payload: Hash<32>, signature: BytesN<65>, auth_contexts: Vec<Context>) -> Result<(), Error> {
        let payload: BytesN<32> = signature_payload.into();
        let digest = auth_digest(&env, &payload, &account_strkey(&env));
        let signer = recover(&env, &digest, &signature)?;
        let owner: BytesN<20> = env.storage().instance().get(&Key::Owner).unwrap();
        if signer != owner {
            return Err(Error::WrongSigner);
        }
        let p = policy(&env);
        let day = env.ledger().timestamp() / 86_400;
        for ctx in auth_contexts.iter() {
            match ctx {
                Context::Contract(c) => check_context(&env, &p, &c, day)?,
                _ => return Err(Error::UnsupportedContext),
            }
        }
        bump(&env);
        Ok(())
    }
}

#[cfg(test)]
mod test;
