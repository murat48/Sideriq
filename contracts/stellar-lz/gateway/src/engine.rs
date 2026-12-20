//! Mirror of the OrderEngine's public ABI (contracts/stellar/contracts/order_engine).
//!
//! The engine is built with soroban-sdk 30; this crate with 25.1.1. Soroban
//! contract types encode by name (structs as maps keyed by field name, enums
//! as `[Symbol(variant), ...]`), so these definitions must match the engine's
//! exactly. `scripts/check-abi.sh` diffs the two contract specs in CI.

use soroban_sdk::{contractclient, contracttype, Address, BytesN, Env, Symbol};

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PayoffKind {
    Put(i128),
    PutSpread(i128, i128),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProtectedTerms {
    pub spot_amount_in: i128,
    pub min_qty_out: i128,
    pub limit_price: i128,
    pub payoff: PayoffKind,
    pub protect_qty: i128,
    pub max_premium: i128,
    pub expiry_min: u64,
    pub expiry_max: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum OrderKind {
    Buy(i128, i128, i128),
    Sell(i128, i128, i128),
    StopLoss(i128, i128, i128),
    Protected(ProtectedTerms),
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum EngineOrderStatus {
    Open,
    Executed,
    Cancelled,
    Expired,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EngineOrder {
    pub id: u64,
    pub owner: Address,
    pub instrument: Symbol,
    pub kind: OrderKind,
    pub escrow_token: Address,
    pub escrow_amount: i128,
    pub deadline: u64,
    pub status: EngineOrderStatus,
    pub created_at: u64,
    pub remote_ref: Option<BytesN<32>>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ExecResult {
    pub adapter: Address,
    pub spent: i128,
    pub received: i128,
    pub option_position: u64,
    pub premium: i128,
    pub refunded: i128,
    pub executed_at: u64,
}

#[contractclient(name = "EngineClient")]
pub trait Engine {
    fn create_remote_order(
        env: Env,
        owner: Address,
        instrument: Symbol,
        kind: OrderKind,
        deadline: u64,
        remote_ref: BytesN<32>,
    ) -> u64;
    fn gateway_cancel(env: Env, order_id: u64) -> i128;
    fn order(env: Env, id: u64) -> EngineOrder;
    fn order_result(env: Env, id: u64) -> Option<ExecResult>;
}
