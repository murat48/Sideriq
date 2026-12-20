// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.22;
import {SideriqCodec} from "../SideriqCodec.sol";

contract CodecHarness {
    function encode(bytes32 orderId, SideriqCodec.Order calldata o, bytes32 f, bytes32 r, bytes32 p) external pure returns (bytes memory) {
        SideriqCodec.validate(o);
        return SideriqCodec.encodeOrder(orderId, o, f, r, p);
    }
    function ack(bytes calldata m) external pure returns (SideriqCodec.Ack memory) {
        return SideriqCodec.decodeAck(m);
    }
}
