//! SIDERIQ EVM Account Factory: one `sideriq-evm-account` per Ethereum
//! address, at an address anyone can compute in advance (salt = the 20-byte
//! Ethereum address, left-padded to 32 bytes). Any device with the same
//! MetaMask account therefore finds the same Stellar account, and LayerZero
//! orders can name it as their owner before it is deployed.
//!
//! `deploy` is permissionless: whoever pays the fee, the account is always
//! owned by `owner` and starts with the factory's default policy, so
//! deploying it "for" someone gives the deployer no control. The wasm hash
//! and default policy are set once in the constructor; there is no admin.
#![no_std]

use sideriq_types::account::Policy;
use soroban_sdk::{contract, contractevent, contractimpl, contracttype, Address, BytesN, Env};

#[contracttype]
enum Key {
    Wasm,
    Policy,
    Deployed(BytesN<20>),
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AccountDeployed {
    #[topic]
    pub owner: BytesN<20>,
    pub account: Address,
}

const BUMP: u32 = 535_000;
const THRESHOLD: u32 = 100_000;

#[contract]
pub struct EvmAccountFactory;

fn salt(env: &Env, owner: &BytesN<20>) -> BytesN<32> {
    let mut s = [0u8; 32];
    s[12..].copy_from_slice(&owner.to_array());
    BytesN::from_array(env, &s)
}

#[contractimpl]
impl EvmAccountFactory {
    pub fn __constructor(env: Env, wasm_hash: BytesN<32>, policy: Policy) {
        let s = env.storage().instance();
        s.set(&Key::Wasm, &wasm_hash);
        s.set(&Key::Policy, &policy);
        s.extend_ttl(THRESHOLD, BUMP);
    }

    pub fn wasm_hash(env: Env) -> BytesN<32> {
        env.storage().instance().get(&Key::Wasm).unwrap()
    }

    /// Default policy every new account starts with (the owner can change it later).
    pub fn policy(env: Env) -> Policy {
        env.storage().instance().get(&Key::Policy).unwrap()
    }

    /// The Stellar address of `owner`'s account, deployed or not.
    pub fn address_of(env: Env, owner: BytesN<20>) -> Address {
        env.deployer().with_current_contract(salt(&env, &owner)).deployed_address()
    }

    pub fn is_deployed(env: Env, owner: BytesN<20>) -> bool {
        env.storage().persistent().has(&Key::Deployed(owner))
    }

    /// Deploy `owner`'s account if it does not exist yet; returns its address either way.
    pub fn deploy(env: Env, owner: BytesN<20>) -> Address {
        let k = Key::Deployed(owner.clone());
        let addr = Self::address_of(env.clone(), owner.clone());
        if env.storage().persistent().has(&k) {
            return addr;
        }
        let s = env.storage().instance();
        let wasm: BytesN<32> = s.get(&Key::Wasm).unwrap();
        let policy: Policy = s.get(&Key::Policy).unwrap();
        let deployed = env.deployer().with_current_contract(salt(&env, &owner)).deploy_v2(wasm, (owner.clone(), policy));
        env.storage().persistent().set(&k, &true);
        env.storage().persistent().extend_ttl(&k, THRESHOLD, BUMP);
        s.extend_ttl(THRESHOLD, BUMP);
        AccountDeployed { owner, account: deployed.clone() }.publish(&env);
        deployed
    }
}

#[cfg(test)]
mod test;
