//! Trading policy shared by SIDERIQ custom accounts that are deployed by a
//! factory (the EVM-key account). Field names and layout match the ML-DSA
//! smart account's own `Policy`, so the same policy ScVal works for both.
use soroban_sdk::{contracttype, Address, Map, Symbol, Vec};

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
