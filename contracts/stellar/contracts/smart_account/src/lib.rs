//! SIDERIQ Smart Account — Soroban custom account authorised by native
//! ML-DSA-65 (FIPS 204) signatures, verified on-chain with the Protocol 30
//! host function `verify_sig_ml_dsa_65`.
//!
//! What is protected: every authorisation of this account (trading calls,
//! token transfers, policy changes, signer rotation) requires an ML-DSA-65
//! signature over the Soroban authorisation payload. The payload already
//! binds network id, nonce, signature-expiration ledger and the full
//! invocation tree; we additionally bind this account's address and use an
//! ML-DSA context string for domain separation. There is no ed25519,
//! secp256r1 or passkey fallback.
//!
//! What is NOT protected: Stellar consensus, fee-paying source accounts,
//! EVM accounts, LayerZero DVNs, issuers, USDT0, oracles and the rest of the
//! application. See docs/THREAT_MODEL.md.
//!
//! Trading policy (enforced inside `__check_auth`, even for valid signatures):
//! * only allowlisted (contract, function) pairs may be authorised;
//! * token `transfer` is only allowed to allowlisted recipients, within a
//!   per-transaction cap and a rolling UTC-day budget per token;
//! * `approve`, contract creation and arbitrary calls are rejected;
//! * calls to this account itself (policy / rotation) are always allowed for
//!   the owner key and never for the recovery key, except recovery functions.
//!
//! Recovery: an optional ML-DSA recovery key can *propose* a new owner key;
//! it only takes effect after `recovery_delay` seconds and the owner can
//! cancel it at any time before then.
#![no_std]

use soroban_sdk::auth::{Context, ContractContext, CustomAccountInterface};
use soroban_sdk::crypto::Hash;
use soroban_sdk::xdr::ToXdr;
use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, Address, Bytes, BytesN, Env,
    Map, Symbol, TryFromVal, Vec,
};

pub const PK_LEN: u32 = 1952;
pub const SIG_LEN: u32 = 3309;
/// ML-DSA context string (FIPS 204 `ctx`), domain-separating SIDERIQ
/// account authorisations from any other use of the same key.
pub const AUTH_CONTEXT: &[u8] = b"SIDERIQ/smart-account/auth/v1";

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Role {
    Owner,
    Recovery,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AuthSig {
    pub role: Role,
    pub sig: BytesN<3309>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SpendLimit {
    pub per_tx: i128,
    pub per_day: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Policy {
    /// contract -> functions that may be authorised on it
    pub calls: Map<Address, Vec<Symbol>>,
    /// token -> spend limits for `transfer` from this account
    pub spend: Map<Address, SpendLimit>,
    /// addresses that may receive `transfer`s from this account
    pub recipients: Vec<Address>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PendingRecovery {
    pub new_signer: BytesN<1952>,
    pub executable_at: u64,
}

#[contracttype]
enum Key {
    Signer,
    SignerVersion,
    Policy,
    Recovery,
    RecoveryDelay,
    Pending,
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
    NoRecoveryKey = 7,
    RecoveryNotAllowed = 8,
    NoPending = 9,
    TooEarly = 10,
    BadDelay = 11,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SignerRotated {
    pub version: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PolicyUpdated {
    pub calls: u32,
    pub tokens: u32,
    pub recipients: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RecoveryProposed {
    pub executable_at: u64,
}

const BUMP: u32 = 535_000;
const THRESHOLD: u32 = 100_000;
const MIN_RECOVERY_DELAY: u64 = 86_400;

#[contract]
pub struct SmartAccount;

fn bump(env: &Env) {
    env.storage().instance().extend_ttl(THRESHOLD, BUMP);
}

fn policy(env: &Env) -> Policy {
    env.storage().instance().get(&Key::Policy).unwrap()
}

/// Bytes the signer signs: the 32-byte Soroban auth payload followed by the
/// XDR of this account's address.
pub fn signed_message(env: &Env, payload: &BytesN<32>, account: &Address) -> Bytes {
    let mut m = Bytes::from_array(env, &payload.to_array());
    m.append(&account.clone().to_xdr(env));
    m
}

fn verify(env: &Env, pk: &BytesN<1952>, payload: &BytesN<32>, sig: &BytesN<3309>) {
    let msg = signed_message(env, payload, &env.current_contract_address());
    let ctx = Bytes::from_slice(env, AUTH_CONTEXT);
    // Panics (and so fails authorisation) on any invalid or malformed signature.
    env.crypto().ml_dsa_65_verify(pk, &msg, sig, &ctx);
}

fn check_owner_context(env: &Env, p: &Policy, c: &ContractContext, day: u64) -> Result<(), Error> {
    let me = env.current_contract_address();
    if c.contract == me {
        return Ok(()); // self-administration with the owner key
    }
    let transfer = Symbol::new(env, "transfer");
    if c.fn_name == transfer {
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

fn check_recovery_context(env: &Env, c: &ContractContext) -> Result<(), Error> {
    if c.contract != env.current_contract_address() {
        return Err(Error::RecoveryNotAllowed);
    }
    let ok = c.fn_name == Symbol::new(env, "recovery_propose") || c.fn_name == Symbol::new(env, "recovery_finalize");
    if ok {
        Ok(())
    } else {
        Err(Error::RecoveryNotAllowed)
    }
}

#[contractimpl]
impl SmartAccount {
    pub fn __constructor(env: Env, signer: BytesN<1952>, policy: Policy) {
        let s = env.storage().instance();
        s.set(&Key::Signer, &signer);
        s.set(&Key::SignerVersion, &1u32);
        s.set(&Key::Policy, &policy);
    }

    // ----- views -------------------------------------------------------------

    pub fn signer(env: Env) -> BytesN<1952> {
        env.storage().instance().get(&Key::Signer).unwrap()
    }

    pub fn signer_version(env: Env) -> u32 {
        env.storage().instance().get(&Key::SignerVersion).unwrap()
    }

    pub fn policy(env: Env) -> Policy {
        policy(&env)
    }

    pub fn recovery(env: Env) -> (Option<BytesN<1952>>, u64, Option<PendingRecovery>) {
        let s = env.storage().instance();
        (s.get(&Key::Recovery), s.get(&Key::RecoveryDelay).unwrap_or(0), s.get(&Key::Pending))
    }

    pub fn spent_today(env: Env, token: Address) -> i128 {
        let day = env.ledger().timestamp() / 86_400;
        env.storage().temporary().get(&Key::Spent(token, day)).unwrap_or(0)
    }

    /// Exposed so off-chain signers can confirm the exact context string.
    pub fn auth_context(env: Env) -> Bytes {
        Bytes::from_slice(&env, AUTH_CONTEXT)
    }

    // ----- owner administration (requires this account's own auth) -------------

    /// Rotate the owner ML-DSA key. Invalidates any pending recovery.
    pub fn rotate_signer(env: Env, new_signer: BytesN<1952>) {
        env.current_contract_address().require_auth();
        let s = env.storage().instance();
        s.set(&Key::Signer, &new_signer);
        let v: u32 = s.get(&Key::SignerVersion).unwrap();
        s.set(&Key::SignerVersion, &(v + 1));
        s.remove(&Key::Pending);
        bump(&env);
        SignerRotated { version: v + 1 }.publish(&env);
    }

    pub fn set_policy(env: Env, policy: Policy) {
        env.current_contract_address().require_auth();
        PolicyUpdated {
            calls: policy.calls.len(),
            tokens: policy.spend.len(),
            recipients: policy.recipients.len(),
        }
        .publish(&env);
        env.storage().instance().set(&Key::Policy, &policy);
        bump(&env);
    }

    /// Set (or clear) the recovery key and its delay (>= 1 day).
    pub fn set_recovery(env: Env, key: Option<BytesN<1952>>, delay: u64) -> Result<(), Error> {
        env.current_contract_address().require_auth();
        let s = env.storage().instance();
        match key {
            Some(k) => {
                if delay < MIN_RECOVERY_DELAY {
                    return Err(Error::BadDelay);
                }
                s.set(&Key::Recovery, &k);
                s.set(&Key::RecoveryDelay, &delay);
            }
            None => {
                s.remove(&Key::Recovery);
                s.remove(&Key::Pending);
            }
        }
        Ok(())
    }

    pub fn recovery_cancel(env: Env) -> Result<(), Error> {
        env.current_contract_address().require_auth();
        if !env.storage().instance().has(&Key::Pending) {
            return Err(Error::NoPending);
        }
        env.storage().instance().remove(&Key::Pending);
        Ok(())
    }

    // ----- recovery (authorised by the recovery key via __check_auth) ------------

    pub fn recovery_propose(env: Env, new_signer: BytesN<1952>) -> Result<u64, Error> {
        env.current_contract_address().require_auth();
        let s = env.storage().instance();
        if !s.has(&Key::Recovery) {
            return Err(Error::NoRecoveryKey);
        }
        let delay: u64 = s.get(&Key::RecoveryDelay).unwrap();
        let at = env.ledger().timestamp() + delay;
        s.set(&Key::Pending, &PendingRecovery { new_signer, executable_at: at });
        RecoveryProposed { executable_at: at }.publish(&env);
        Ok(at)
    }

    pub fn recovery_finalize(env: Env) -> Result<(), Error> {
        env.current_contract_address().require_auth();
        let s = env.storage().instance();
        let p: PendingRecovery = s.get(&Key::Pending).ok_or(Error::NoPending)?;
        if env.ledger().timestamp() < p.executable_at {
            return Err(Error::TooEarly);
        }
        s.set(&Key::Signer, &p.new_signer);
        let v: u32 = s.get(&Key::SignerVersion).unwrap();
        s.set(&Key::SignerVersion, &(v + 1));
        s.remove(&Key::Pending);
        SignerRotated { version: v + 1 }.publish(&env);
        Ok(())
    }
}

#[contractimpl]
impl CustomAccountInterface for SmartAccount {
    type Signature = AuthSig;
    type Error = Error;

    fn __check_auth(
        env: Env,
        signature_payload: Hash<32>,
        signature: AuthSig,
        auth_contexts: Vec<Context>,
    ) -> Result<(), Error> {
        let payload: BytesN<32> = signature_payload.into();
        let s = env.storage().instance();
        match signature.role {
            Role::Owner => {
                let pk: BytesN<1952> = s.get(&Key::Signer).unwrap();
                verify(&env, &pk, &payload, &signature.sig);
                let p = policy(&env);
                let day = env.ledger().timestamp() / 86_400;
                for ctx in auth_contexts.iter() {
                    match ctx {
                        Context::Contract(c) => check_owner_context(&env, &p, &c, day)?,
                        _ => return Err(Error::UnsupportedContext),
                    }
                }
            }
            Role::Recovery => {
                let pk: BytesN<1952> = s.get(&Key::Recovery).ok_or(Error::NoRecoveryKey)?;
                verify(&env, &pk, &payload, &signature.sig);
                for ctx in auth_contexts.iter() {
                    match ctx {
                        Context::Contract(c) => check_recovery_context(&env, &c)?,
                        _ => return Err(Error::UnsupportedContext),
                    }
                }
            }
        }
        bump(&env);
        Ok(())
    }
}

#[cfg(test)]
mod test;
