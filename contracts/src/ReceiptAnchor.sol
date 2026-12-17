// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @title Velta ReceiptAnchor (LOCAL ONLY — not deployed, not audited)
/// @notice Anchors one Merkle root per completed UTC hour of Velta receipts.
///         A root can be written once and never changed or deleted, so a
///         later proof either matches what was anchored or it does not.
///         This proves a receipt was in the set the operator committed to
///         at anchor time. It does NOT prove the model call happened as
///         described, that the price was fair, or that no receipt was
///         omitted before anchoring.
/// @dev Tree rules must match lib/receipts.js exactly: SHA-256, leaf prefix
///      0x00, node prefix 0x01, positional pairs, odd node promoted.
///
///      Trust model, stated plainly: the operator is the only writer and
///      the contract cannot check that a root was built from real receipts.
///      A compromised operator can anchor a false root for any completed
///      hour at or after `earliestHourId` that is still empty, and roots
///      are immutable, so there is no correction path other than deploying
///      a new anchor and saying so publicly. `anchoredAt` at least makes a
///      late backfill visible. There is deliberately no pause or admin
///      override: the mitigation is operator-key custody, not a switch
///      held by the same party.
contract ReceiptAnchor {
    struct Anchor {
        bytes32 root;
        uint64 leafCount;
        uint64 anchoredAt;
    }

    address public operator;
    address public pendingOperator;
    /// Hours before this can never be anchored, so a fresh deployment
    /// cannot be used to backdate history that predates the service.
    uint64 public immutable earliestHourId;
    mapping(uint64 hourId => Anchor) public anchors;

    event RootAnchored(uint64 indexed hourId, bytes32 root, uint64 leafCount, uint64 anchoredAt);
    event OperatorProposed(address indexed current, address indexed pending);
    event OperatorProposalCancelled(address indexed current, address indexed pending);
    event OperatorChanged(address indexed previous, address indexed current);

    error NotOperator();
    error NotPendingOperator();
    error ZeroAddress();
    error ZeroRoot();
    error EmptyBatch();
    error HourTooEarly(uint64 hourId);
    error HourNotComplete(uint64 hourId);
    error AlreadyAnchored(uint64 hourId);
    error SameOperator();
    error NoPendingOperator();
    error ZeroEarliestHour();

    constructor(address operator_, uint64 earliestHourId_) {
        if (operator_ == address(0)) revert ZeroAddress();
        if (earliestHourId_ == 0) revert ZeroEarliestHour();
        operator = operator_;
        earliestHourId = earliestHourId_;
    }

    /// @param hourId Unix seconds / 3600. The hour must be over: anchoring a
    ///        still-open hour would freeze out receipts created later in it.
    function anchorRoot(uint64 hourId, bytes32 root, uint64 leafCount) external {
        if (msg.sender != operator) revert NotOperator();
        if (root == bytes32(0)) revert ZeroRoot();
        if (leafCount == 0) revert EmptyBatch();
        if (hourId < earliestHourId) revert HourTooEarly(hourId);
        if (block.timestamp < (uint256(hourId) + 1) * 3600) revert HourNotComplete(hourId);
        if (anchors[hourId].root != bytes32(0)) revert AlreadyAnchored(hourId);
        anchors[hourId] = Anchor(root, leafCount, uint64(block.timestamp));
        emit RootAnchored(hourId, root, leafCount, uint64(block.timestamp));
    }

    /// Two-step rotation: a typo cannot hand anchoring to a dead address.
    function proposeOperator(address next) external {
        if (msg.sender != operator) revert NotOperator();
        if (next == address(0)) revert ZeroAddress();
        if (next == operator) revert SameOperator();
        pendingOperator = next;
        emit OperatorProposed(operator, next);
    }

    function cancelOperatorProposal() external {
        if (msg.sender != operator) revert NotOperator();
        if (pendingOperator == address(0)) revert NoPendingOperator();
        address pending = pendingOperator;
        pendingOperator = address(0);
        emit OperatorProposalCancelled(operator, pending);
    }

    function acceptOperator() external {
        if (msg.sender != pendingOperator) revert NotPendingOperator();
        address previous = operator;
        operator = msg.sender;
        pendingOperator = address(0);
        emit OperatorChanged(previous, msg.sender);
    }

    /// @notice Verify `leaf` at exactly `index` in the anchored tree.
    /// @dev The path shape is derived from the anchored `leafCount` and the
    ///      index, not supplied by the caller: sibling sides, promoted odd
    ///      nodes and the exact proof length are all forced. An earlier
    ///      caller-shaped proof also accepted an internal node with a
    ///      truncated path, which is why that entry point was removed
    ///      (see AUDIT_NOTES.md, RA-1). `leaf` must still be the
    ///      0x00-prefixed receipt leaf from lib/receipts.js; this contract
    ///      cannot re-derive a receipt, so a caller must show that step.
    ///      `siblings` is the `sibling` field of each receipts.js proof
    ///      step, in order.
    function verify(uint64 hourId, bytes32 leaf, uint256 index, bytes32[] calldata siblings)
        external
        view
        returns (bool)
    {
        Anchor memory a = anchors[hourId];
        if (a.root == bytes32(0) || index >= a.leafCount) return false;
        bytes32 h = leaf;
        uint256 i = index;
        uint256 width = a.leafCount;
        uint256 used = 0;
        while (width > 1) {
            if (i % 2 == 1) {
                if (used >= siblings.length) return false;
                h = sha256(abi.encodePacked(bytes1(0x01), siblings[used++], h));
            } else if (i + 1 < width) {
                if (used >= siblings.length) return false;
                h = sha256(abi.encodePacked(bytes1(0x01), h, siblings[used++]));
            }
            // else: promoted odd node, no proof step at this level
            i /= 2;
            width = (width + 1) / 2;
        }
        return used == siblings.length && h == a.root;
    }
}
