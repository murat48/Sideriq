// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.22;

/// @title SIDERIQ cross-chain payload codec v1 (EVM side)
/// @notice Byte-for-byte mirror of contracts/stellar-lz/gateway/src/codec.rs.
///         ORDER_INTENT = 313 bytes, CANCEL = 34 bytes, ACK = 67 bytes.
library SideriqCodec {
    uint8 internal constant VERSION = 1;
    uint8 internal constant KIND_ORDER = 1;
    uint8 internal constant KIND_CANCEL = 2;
    uint8 internal constant KIND_ACK = 0x81;
    uint256 internal constant ORDER_LEN = 313;
    uint256 internal constant ACK_LEN = 67;

    uint8 internal constant ORDER_SPOT_BUY = 1;
    uint8 internal constant ORDER_PROTECTED = 2;
    uint8 internal constant PAYOFF_NONE = 0;
    uint8 internal constant PAYOFF_PUT = 1;
    uint8 internal constant PAYOFF_SPREAD = 2;

    error InvalidOrder(uint8 code);
    error InvalidAck();

    struct Order {
        uint8 ownerType; // 0 = Stellar G account, 1 = Stellar C contract
        bytes32 owner;
        bytes12 instrument; // ASCII [A-Z0-9_], right-padded with 0x00
        uint8 orderType;
        uint128 amountIn;
        uint128 limitPrice;
        uint128 minOut;
        uint8 payoffType;
        uint128 strikeHigh;
        uint128 strikeLow;
        uint128 protectQty;
        uint128 maxPremium;
        uint64 expiryMin;
        uint64 expiryMax;
        uint64 deadline;
    }

    struct Ack {
        bytes32 orderId;
        uint8 status;
        uint64 stellarOrder;
        uint128 amount;
        uint64 optionPosition;
    }

    /// Same validation as the Stellar decoder, so users never pay for a message
    /// the destination would reject. Codes mirror DecodeError.
    function validate(Order calldata o) internal pure {
        if (o.ownerType > 1) revert InvalidOrder(4);
        _validateInstrument(o.instrument);
        if (o.amountIn == 0 || o.limitPrice == 0 || o.minOut == 0 || o.deadline == 0) revert InvalidOrder(9);
        if (o.amountIn > uint128(type(int128).max) || o.limitPrice > uint128(type(int128).max) || o.minOut > uint128(type(int128).max)) revert InvalidOrder(8);
        if (o.orderType == ORDER_SPOT_BUY) {
            if (
                o.payoffType != PAYOFF_NONE || o.strikeHigh != 0 || o.strikeLow != 0 || o.protectQty != 0 || o.maxPremium != 0
                    || o.expiryMin != 0 || o.expiryMax != 0
            ) revert InvalidOrder(9);
        } else if (o.orderType == ORDER_PROTECTED) {
            if (o.payoffType == PAYOFF_PUT) {
                if (o.strikeHigh == 0 || o.strikeLow != 0) revert InvalidOrder(9);
            } else if (o.payoffType == PAYOFF_SPREAD) {
                if (o.strikeHigh <= o.strikeLow) revert InvalidOrder(9);
            } else {
                revert InvalidOrder(6);
            }
            if (o.protectQty == 0 || o.protectQty > o.minOut || o.maxPremium == 0 || o.expiryMin > o.expiryMax) revert InvalidOrder(9);
            if (uint256(o.amountIn) + uint256(o.maxPremium) > uint256(uint128(type(int128).max))) revert InvalidOrder(8);
            if (o.strikeHigh > uint128(type(int128).max) || o.protectQty > uint128(type(int128).max) || o.maxPremium > uint128(type(int128).max)) revert InvalidOrder(8);
        } else {
            revert InvalidOrder(5);
        }
    }

    function _validateInstrument(bytes12 s) private pure {
        bool ended;
        uint256 len;
        for (uint256 i = 0; i < 12; i++) {
            bytes1 c = s[i];
            if (c == 0) {
                ended = true;
                continue;
            }
            if (ended) revert InvalidOrder(7);
            bool ok = (c >= 0x41 && c <= 0x5A) || (c >= 0x30 && c <= 0x39) || c == 0x5F;
            if (!ok) revert InvalidOrder(7);
            len++;
        }
        if (len == 0) revert InvalidOrder(7);
    }

    function encodeOrder(bytes32 orderId, Order calldata o, bytes32 fundingRef, bytes32 refundTo, bytes32 policyHash)
        internal
        pure
        returns (bytes memory)
    {
        bytes memory head = abi.encodePacked(
            VERSION, KIND_ORDER, orderId, o.ownerType, o.owner, o.instrument, o.orderType, o.amountIn, o.limitPrice, o.minOut
        );
        bytes memory body = abi.encodePacked(
            o.payoffType, o.strikeHigh, o.strikeLow, o.protectQty, o.maxPremium, o.expiryMin, o.expiryMax, o.deadline
        );
        bytes memory out = abi.encodePacked(head, body, fundingRef, refundTo, policyHash);
        assert(out.length == ORDER_LEN);
        return out;
    }

    function encodeCancel(bytes32 orderId) internal pure returns (bytes memory) {
        return abi.encodePacked(VERSION, KIND_CANCEL, orderId);
    }

    function decodeAck(bytes calldata m) internal pure returns (Ack memory a) {
        if (m.length != ACK_LEN || uint8(m[0]) != VERSION || uint8(m[1]) != KIND_ACK) revert InvalidAck();
        a.orderId = bytes32(m[2:34]);
        a.status = uint8(m[34]);
        a.stellarOrder = uint64(bytes8(m[35:43]));
        a.amount = uint128(bytes16(m[43:59]));
        a.optionPosition = uint64(bytes8(m[59:67]));
        if (a.status == 0 || a.status > 4) revert InvalidAck();
    }
}
