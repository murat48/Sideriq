// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.22;

import {OApp, Origin, MessagingFee, MessagingReceipt} from "@layerzerolabs/oapp-evm/contracts/oapp/OApp.sol";
import {OAppOptionsType3} from "@layerzerolabs/oapp-evm/contracts/oapp/libs/OAppOptionsType3.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IOFT, SendParam, OFTReceipt} from "@layerzerolabs/oft-evm/contracts/interfaces/IOFT.sol";
import {SideriqCodec} from "./SideriqCodec.sol";

/// @title SIDERIQ EVM intent gateway (LayerZero V2 OApp)
/// @notice Users on an EVM chain submit order intents that are delivered to the
///         SIDERIQ Stellar gateway. Stellar is the canonical execution chain.
///
///         Two submission paths:
///         * `submitFundedIntent`: the escrow travels with the order. The user's
///           TESTUSD is sent through the LayerZero OFT to the Stellar gateway,
///           with the v1 order payload as the OFT compose message; on Stellar
///           the credit and the order are bound in one `lz_compose`.
///         * `submitIntent`: message only; Stellar funds it from a labelled
///           pre-funded test escrow.
///
///         This contract never holds user tokens across transactions: OFT
///         funds are pulled and sent in the same call. There is no timeout
///         refund here by design: cancellation is requested over LayerZero and
///         resolved on Stellar (refunds go to the Stellar owner), and the
///         outcome comes back as an ACK, so a source refund can never race
///         destination execution.
contract SideriqIntentGateway is OApp, OAppOptionsType3 {
    using SafeERC20 for IERC20;
    uint16 public constant MSG_ORDER = 1;
    uint16 public constant MSG_CANCEL = 2;

    /// Stellar endpoint id (40600 testnet, 30600 mainnet).
    uint32 public immutable stellarEid;
    /// TESTUSD OFT used by `submitFundedIntent` (address(0): disabled).
    IOFT public immutable oft;
    /// Decimals of the settlement amounts inside the payload (Stellar SAC: 7).
    uint8 public constant SETTLEMENT_DECIMALS = 7;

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
    event IntentFunded(bytes32 indexed orderId, uint256 amount, bytes32 oftGuid);
    event AckReceived(bytes32 indexed orderId, uint8 status, uint64 stellarOrder, uint128 amount, uint64 optionPosition, bytes32 guid);

    error UnknownIntent();
    error NotIntentOwner();
    error AlreadyFinal();
    error WrongSourceChain();
    error OftDisabled();
    error OftDecimals();
    error DustAmount(uint256 escrow, uint256 unit);
    error NoStellarPeer();
    error AmountMismatch(uint256 expected, uint256 received);

    constructor(address endpoint, address owner_, uint32 stellarEid_, address oft_) OApp(endpoint, owner_) Ownable(owner_) {
        stellarEid = stellarEid_;
        oft = IOFT(oft_);
        // payload amounts are Stellar 7-dp units and are sent 1:1 as OFT amounts
        if (oft_ != address(0) && IERC20Metadata(IOFT(oft_).token()).decimals() != SETTLEMENT_DECIMALS) revert OftDecimals();
    }

    /// Deterministic id of the caller's next intent.
    function nextOrderId(address user) public view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(this), user, nonces[user]));
    }

    function policyHash(SideriqCodec.Order calldata o, address user) public pure returns (bytes32) {
        return keccak256(abi.encode(o, user));
    }

    function buildPayload(SideriqCodec.Order calldata o, address user) public view returns (bytes32 orderId, bytes memory payload) {
        // fundingRef = 0: no source-chain token movement (pre-funded test escrow).
        return _buildPayload(o, user, bytes32(0));
    }

    function _buildPayload(SideriqCodec.Order calldata o, address user, bytes32 fundingRef)
        internal
        view
        returns (bytes32 orderId, bytes memory payload)
    {
        SideriqCodec.validate(o);
        orderId = nextOrderId(user);
        payload = SideriqCodec.encodeOrder(orderId, o, fundingRef, bytes32(uint256(uint160(user))), policyHash(o, user));
    }

    /// Settlement units the Stellar order escrows (spot: amountIn, protected:
    /// amountIn + maxPremium). Equal to the OFT amount sent.
    function escrowAmount(SideriqCodec.Order calldata o) public pure returns (uint256) {
        return o.orderType == SideriqCodec.ORDER_SPOT_BUY ? uint256(o.amountIn) : uint256(o.amountIn) + uint256(o.maxPremium);
    }

    function _fundedSend(SideriqCodec.Order calldata o, address user, bytes calldata oftOptions)
        internal
        view
        returns (bytes32 orderId, bytes memory payload, SendParam memory sp)
    {
        if (address(oft) == address(0)) revert OftDisabled();
        bytes32 to = peers[stellarEid];
        if (to == bytes32(0)) revert NoStellarPeer();
        // fundingRef records which OFT carries the escrow
        (orderId, payload) = _buildPayload(o, user, bytes32(uint256(uint160(address(oft)))));
        uint256 amount = escrowAmount(o);
        uint256 unit = 10 ** (SETTLEMENT_DECIMALS - oft.sharedDecimals());
        if (amount % unit != 0) revert DustAmount(amount, unit);
        sp = SendParam({
            dstEid: stellarEid,
            to: to,
            amountLD: amount,
            minAmountLD: amount,
            extraOptions: oftOptions,
            composeMsg: payload,
            oftCmd: ""
        });
    }

    function quoteFundedSubmit(SideriqCodec.Order calldata o, address user, bytes calldata oftOptions)
        external
        view
        returns (MessagingFee memory)
    {
        (,, SendParam memory sp) = _fundedSend(o, user, oftOptions);
        return oft.quoteSend(sp, false);
    }

    /// Submit an order whose escrow travels with it. Pulls exactly the escrow
    /// in TESTUSD from the caller (approve this contract first) and sends it
    /// through the OFT to the Stellar gateway in the same call.
    function submitFundedIntent(SideriqCodec.Order calldata o, bytes calldata oftOptions)
        external
        payable
        returns (bytes32 orderId, MessagingReceipt memory receipt)
    {
        bytes memory payload;
        SendParam memory sp;
        (orderId, payload, sp) = _fundedSend(o, msg.sender, oftOptions);
        nonces[msg.sender]++;
        IERC20 token = IERC20(oft.token());
        token.safeTransferFrom(msg.sender, address(this), sp.amountLD);
        if (oft.approvalRequired()) token.forceApprove(address(oft), sp.amountLD);
        OFTReceipt memory r;
        (receipt, r) = oft.send{value: msg.value}(sp, MessagingFee(msg.value, 0), payable(msg.sender));
        if (r.amountSentLD != sp.amountLD || r.amountReceivedLD != sp.amountLD) revert AmountMismatch(sp.amountLD, r.amountReceivedLD);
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
        emit IntentFunded(orderId, sp.amountLD, receipt.guid);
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
