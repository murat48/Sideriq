// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.22;

import {OApp, Origin, MessagingFee, MessagingReceipt} from "@layerzerolabs/oapp-evm/contracts/oapp/OApp.sol";
import {OAppOptionsType3} from "@layerzerolabs/oapp-evm/contracts/oapp/libs/OAppOptionsType3.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {SideriqCodec} from "./SideriqCodec.sol";

/// @title SIDERIQ EVM intent gateway (LayerZero V2 OApp)
/// @notice Users on an EVM chain submit order intents that are delivered to the
///         SIDERIQ Stellar gateway. Stellar is the canonical execution chain.
///
///         This contract holds NO user tokens. On testnet, destination funding
///         is a separately labelled pre-funded Stellar escrow ("message delivery
///         demonstrated; token transfer simulated or pre-funded"). There is no
///         timeout refund here by design: cancellation is requested over
///         LayerZero and resolved on Stellar, and the outcome comes back as an
///         ACK, so a source refund can never race destination execution.
contract SideriqIntentGateway is OApp, OAppOptionsType3 {
    uint16 public constant MSG_ORDER = 1;
    uint16 public constant MSG_CANCEL = 2;

    /// Stellar endpoint id (40600 testnet, 30600 mainnet).
    uint32 public immutable stellarEid;

    enum Status {
        None,
        Sent,
        Received,
        Funded,
        Executed,
        Cancelled
    }

    struct Intent {
        address user;
        Status status;
        bool cancelRequested;
        bytes32 guid;
        uint64 stellarOrder;
        uint128 amount;
        uint64 optionPosition;
        uint64 lastAckAt;
    }

    mapping(bytes32 => Intent) public intents;
    mapping(address => uint256) public nonces;

    event IntentSent(bytes32 indexed orderId, address indexed user, bytes32 guid, uint64 nonce, bytes payload);
    event CancelRequested(bytes32 indexed orderId, bytes32 guid);
    event AckReceived(bytes32 indexed orderId, uint8 status, uint64 stellarOrder, uint128 amount, uint64 optionPosition, bytes32 guid);

    error UnknownIntent();
    error NotIntentOwner();
    error AlreadyFinal();
    error WrongSourceChain();

    constructor(address endpoint, address owner_, uint32 stellarEid_) OApp(endpoint, owner_) Ownable(owner_) {
        stellarEid = stellarEid_;
    }

    /// Deterministic id of the caller's next intent.
    function nextOrderId(address user) public view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(this), user, nonces[user]));
    }

    function policyHash(SideriqCodec.Order calldata o, address user) public pure returns (bytes32) {
        return keccak256(abi.encode(o, user));
    }

    function buildPayload(SideriqCodec.Order calldata o, address user) public view returns (bytes32 orderId, bytes memory payload) {
        SideriqCodec.validate(o);
        orderId = nextOrderId(user);
        // TESTNET: fundingRef = 0 means "no source-chain token movement; the
        // Stellar side is funded from a labelled pre-funded test escrow".
        payload = SideriqCodec.encodeOrder(orderId, o, bytes32(0), bytes32(uint256(uint160(user))), policyHash(o, user));
    }

    function quoteSubmit(SideriqCodec.Order calldata o, address user, bytes calldata extraOptions)
        external
        view
        returns (MessagingFee memory)
    {
        (, bytes memory payload) = buildPayload(o, user);
        return _quote(stellarEid, payload, combineOptions(stellarEid, MSG_ORDER, extraOptions), false);
    }

    function submitIntent(SideriqCodec.Order calldata o, bytes calldata extraOptions)
        external
        payable
        returns (bytes32 orderId, MessagingReceipt memory receipt)
    {
        bytes memory payload;
        (orderId, payload) = buildPayload(o, msg.sender);
        nonces[msg.sender]++;
        receipt = _lzSend(
            stellarEid,
            payload,
            combineOptions(stellarEid, MSG_ORDER, extraOptions),
            MessagingFee(msg.value, 0),
            payable(msg.sender)
        );
        intents[orderId] = Intent({
            user: msg.sender,
            status: Status.Sent,
            cancelRequested: false,
            guid: receipt.guid,
            stellarOrder: 0,
            amount: 0,
            optionPosition: 0,
            lastAckAt: 0
        });
        emit IntentSent(orderId, msg.sender, receipt.guid, receipt.nonce, payload);
    }

    function quoteCancel(bytes32 orderId, bytes calldata extraOptions) external view returns (MessagingFee memory) {
        return _quote(stellarEid, SideriqCodec.encodeCancel(orderId), combineOptions(stellarEid, MSG_CANCEL, extraOptions), false);
    }

    /// Ask Stellar to cancel. Funds (if any) are refunded on Stellar to the
    /// order's Stellar owner; the result arrives as an ACK.
    function requestCancel(bytes32 orderId, bytes calldata extraOptions) external payable returns (MessagingReceipt memory r) {
        Intent storage i = intents[orderId];
        if (i.user == address(0)) revert UnknownIntent();
        if (i.user != msg.sender) revert NotIntentOwner();
        if (i.status == Status.Executed || i.status == Status.Cancelled) revert AlreadyFinal();
        i.cancelRequested = true;
        r = _lzSend(
            stellarEid,
            SideriqCodec.encodeCancel(orderId),
            combineOptions(stellarEid, MSG_CANCEL, extraOptions),
            MessagingFee(msg.value, 0),
            payable(msg.sender)
        );
        emit CancelRequested(orderId, r.guid);
    }

    /// ACKs are informational: they update displayed status and can never
    /// release funds (this contract holds none).
    function _lzReceive(Origin calldata origin, bytes32 guid, bytes calldata message, address, bytes calldata)
        internal
        override
    {
        // OAppReceiver already enforced msg.sender == endpoint and sender == peer.
        if (origin.srcEid != stellarEid) revert WrongSourceChain();
        SideriqCodec.Ack memory a = SideriqCodec.decodeAck(message);
        Intent storage i = intents[a.orderId];
        if (i.user == address(0)) revert UnknownIntent();
        // terminal states are never downgraded; out-of-order ACKs are ignored
        if (i.status == Status.Executed || i.status == Status.Cancelled) return;
        Status next = Status(a.status + 1); // 1 RECEIVED -> Received, ... 4 CANCELLED -> Cancelled
        if (uint8(next) < uint8(i.status)) return;
        i.status = next;
        i.stellarOrder = a.stellarOrder;
        i.amount = a.amount;
        i.optionPosition = a.optionPosition;
        i.lastAckAt = uint64(block.timestamp);
        emit AckReceived(a.orderId, a.status, a.stellarOrder, a.amount, a.optionPosition, guid);
    }
}
