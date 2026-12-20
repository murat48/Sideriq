// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.22;

import {MessagingParams, MessagingFee, MessagingReceipt, Origin} from "@layerzerolabs/lz-evm-protocol-v2/contracts/interfaces/ILayerZeroEndpointV2.sol";

interface IReceiver {
    function lzReceive(Origin calldata, bytes32, bytes calldata, address, bytes calldata) external payable;
}

/// Minimal test double for EndpointV2: records sends, lets tests deliver
/// inbound packets, and refuses to deliver the same (srcEid, sender, nonce) twice.
contract EndpointV2Mock {
    uint32 public immutable eid;
    uint256 public constant FEE = 1e12;
    uint64 public outboundNonce;
    bytes public lastMessage;
    uint32 public lastDstEid;
    bytes32 public lastReceiver;
    bytes public lastOptions;
    mapping(bytes32 => bool) public delivered;

    constructor(uint32 eid_) {
        eid = eid_;
    }

    function setDelegate(address) external {}

    function quote(MessagingParams calldata, address) external pure returns (MessagingFee memory) {
        return MessagingFee(FEE, 0);
    }

    function send(MessagingParams calldata p, address) external payable returns (MessagingReceipt memory) {
        require(msg.value >= FEE, "fee");
        outboundNonce++;
        lastMessage = p.message;
        lastDstEid = p.dstEid;
        lastReceiver = p.receiver;
        lastOptions = p.options;
        return MessagingReceipt(keccak256(abi.encode(outboundNonce, p.dstEid)), outboundNonce, MessagingFee(msg.value, 0));
    }

    function deliver(address oapp, Origin calldata origin, bytes32 guid, bytes calldata message) external {
        bytes32 k = keccak256(abi.encode(origin.srcEid, origin.sender, origin.nonce));
        require(!delivered[k], "already delivered");
        delivered[k] = true;
        IReceiver(oapp).lzReceive(origin, guid, message, msg.sender, "");
    }
}
