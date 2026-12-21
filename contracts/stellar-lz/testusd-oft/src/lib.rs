//! Build wrapper: re-exports LayerZero's Stellar OFT contract unchanged so it
//! is compiled to wasm inside this workspace (same pinned soroban-sdk 25.1.1
//! and Cargo.lock as the gateway). SIDERIQ deploys it as a LockUnlock adapter
//! over the TESTUSD SAC. No SIDERIQ logic lives here.
#![no_std]
pub use oft::*;
