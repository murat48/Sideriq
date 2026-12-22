//! Needs the built account wasm (`stellar contract build`); skipped, with a
//! note, when it is missing so `cargo test` works on a fresh checkout.
extern crate std;

use super::*;
use soroban_sdk::{map, vec, Bytes, Env};

const WASM: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/wasm32v1-none/release/sideriq_evm_account.wasm");

#[test]
fn deterministic_permissionless_idempotent_deploy() {
    let Ok(wasm) = std::fs::read(WASM) else {
        std::println!("skipped: build {WASM} first (stellar contract build)");
        return;
    };
    let env = Env::default();
    let hash = env.deployer().upload_contract_wasm(Bytes::from_slice(&env, &wasm));
    let policy = Policy { calls: map![&env], spend: map![&env], recipients: vec![&env] };
    let f = EvmAccountFactoryClient::new(&env, &env.register(EvmAccountFactory, (hash.clone(), policy.clone())));
    let owner = BytesN::from_array(&env, &[0xab; 20]);
    let predicted = f.address_of(&owner);
    assert!(!f.is_deployed(&owner));
    // no auth mocked: deploy is permissionless
    let a = f.deploy(&owner);
    assert_eq!(a, predicted);
    assert!(f.is_deployed(&owner));
    // second call returns the same account, deploys nothing new
    assert_eq!(f.deploy(&owner), a);
    // the account is owned by `owner` and starts with the default policy
    let owner_of: BytesN<20> = env.invoke_contract(&a, &soroban_sdk::Symbol::new(&env, "owner"), vec![&env]);
    assert_eq!(owner_of, owner);
    let p: Policy = env.invoke_contract(&a, &soroban_sdk::Symbol::new(&env, "policy"), vec![&env]);
    assert_eq!(p, policy);
    // a different owner gets a different address
    assert_ne!(f.address_of(&BytesN::from_array(&env, &[0xcd; 20])), a);
}
