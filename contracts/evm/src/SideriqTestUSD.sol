// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.22;

import {OFT} from "@layerzerolabs/oft-evm/contracts/OFT.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/// @title TESTUSD on EVM testnets: a LayerZero OFT (mint/burn) peered with the
///        Stellar TESTUSD lock/unlock OFT adapter.
/// @notice TEST TOKEN, NO VALUE. Not USDT0 and not a stablecoin. There is no
///         mint function: supply on this chain only appears when TESTUSD is
///         locked on Stellar and bridged here, and it is burned when bridged
///         back. 7 decimals, like the Stellar asset, so amounts are identical
///         on both chains (shared decimals 6, so multiples of 10 base units).
contract SideriqTestUSD is OFT {
    constructor(address lzEndpoint, address owner_)
        OFT("SIDERIQ TESTUSD (test token, no value)", "TESTUSD", lzEndpoint, owner_)
        Ownable(owner_)
    {}

    function decimals() public pure override returns (uint8) {
        return 7;
    }
}
