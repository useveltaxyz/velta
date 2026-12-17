// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

interface IERC20MinVaultV2 {
    function balanceOf(address) external view returns (uint256);
    function decimals() external view returns (uint8);
}

/// @title VeltaVaultV2 (LOCAL ONLY — not deployed, not audited)
/// @notice Internal-ledger vault for USDG on Robinhood Chain (4663),
///         fixing the privileged-power findings against the deployed,
///         immutable v1 (`VeltaVault`, see AUDIT_PACKET.md C-H1/C-H2 and
///         the Mediums). Users deposit USDG and get a ledger balance
///         (NOT a token: there is no ERC-20 here, balances are not
///         transferable). The billing operator pre-charges a hold per
///         API call, then settles the actual model cost: the difference
///         returns to the user, the actual cost accrues to
///         `operatorBalance`, and the owner withdraws settled costs.
///         NO FEE, FOREVER: no fee parameter, no fee recipient, no skim
///         on deposit, withdraw or settle. No proxy, no upgrade path.
///
/// @dev What changed from v1, and the trust model that remains:
///
///      C-H1 (operator custodial in effect) — bounded, not eliminated.
///      Two independent on-chain bounds now gate every `preCharge`:
///      1. Per-USER daily cap (`dailyCapPerUser`, default 2 USDG/day,
///         hard max 100 USDG/day, UTC day). The cap is keyed by the
///         user address, so minting fresh `keyId`s cannot bypass it —
///         that was the v1 exploit. `keyId` is kept for accounting
///         only; a per-user+key subtotal is also tracked and checked
///         against the same cap value (with the same value it cannot
///         bind before the per-user cap, so it is accounting /
///         defense-in-depth, not a separate bound).
///      2. User-set operator allowance (session budget). Default 0:
///         the operator cannot pre-charge a user at all until that
///         user calls `setOperatorAllowance(amount, expiry)` from
///         their own address. Each pre-charge decrements the
///         allowance by the gross hold amount; settle/refund/reclaim
///         do NOT restore it, so the total gross amount the operator
///         can ever hold against a user is bounded by what the user
///         explicitly granted, until the user grants more. The user
///         can `revokeOperatorAllowance()` at any time to stop all
///         future pre-charges instantly. Nobody — not the operator,
///         not the owner, not an owner who installs itself as
///         operator — can set or raise another user's allowance.
///      The operator is still trusted WITHIN those bounds: it can
///      pre-charge up to min(allowance, daily cap, balance) and settle
///      a hold at up to the held amount with no on-chain proof a call
///      happened. The bounds cap the loss; they do not verify billing
///      honesty. Users should grant small, short-lived allowances.
///
///      C-H2 (holds stranded forever) — fixed. Every hold stores
///      `expiresAt = preCharge time + HOLD_DURATION` (1 hour).
///      `settle` is only valid strictly before `expiresAt` and reverts
///      after it: an expired hold can never be converted into
///      operator funds. After expiry anyone may call
///      `reclaimExpired(callId)` to return the full hold to the user's
///      ledger balance — no operator, owner or kill-switch state can
///      block it. `refund` (operator only) is allowed at any time
///      while the hold is open, before or after expiry, because it
///      also returns the full amount to the user; after expiry,
///      refund and reclaim race harmlessly to the same outcome.
///      Losing the operator key now strands a hold for at most 1 hour.
///
///      Mediums:
///      - C-M1: `cancelWithdrawNonce()` lets a user bump their
///        withdraw nonce, invalidating every outstanding signed
///        withdrawal. Never blocked by the kill switch.
///      - C-M3: `revokeOperator()` lets the owner zero the operator
///        instantly (and clears any pending operator proposal).
///        Pre-charge/settle/refund then revert for everyone until a
///        successor is proposed and accepts; withdraw, signed
///        withdraw, nonce cancel and (after expiry) reclaim stay
///        open. Note refund is impossible while revoked — the 1-hour
///        hold expiry + reclaim path is what releases those funds.
///      - Kill-switch scope (deliberate change from v1): the kill
///        switch blocks ONLY `deposit` and `preCharge`. `settle` is
///        allowed during a kill so calls already held can complete
///        instead of stranding until expiry; refund, reclaim,
///        withdraw, signed withdraw, nonce cancel and allowance
///        changes are also never blocked. The kill switch therefore
///        stops new money in and new holds — it does not freeze
///        settlement of existing holds. To freeze settlement too,
///        the owner revokes the operator (above).
///      - C-M4: `withdrawOperator` remains owner-only and bounded by
///        `operatorBalance` (settled costs only; it can never touch
///        user balances, holds or plain-transfer surplus). No
///        timelock/allowlist was added — with C-H1 bounded by user
///        allowance, the amount that can ever reach
///        `operatorBalance` from a user is bounded by that user's
///        grant, but the owner still chooses the payout address.
///      - C-M2 (USDG issuer freeze/pause/depeg) is inherent to the
///        underlying and unchanged: this contract cannot fix it.
///
///      Allowance semantics, precisely: `setOperatorAllowance` SETS
///      the remaining allowance to exactly `amount` (it replaces, it
///      does not add) with the given `expiry`; the allowance is valid
///      strictly before `expiry`. Revoking or expiring an allowance
///      stops future pre-charges only — a hold already taken can
///      still settle until its own 1-hour expiry, because it was
///      authorised when taken. Likewise lowering the daily cap does
///      not affect existing holds. Gross pre-charges count against
///      both the daily cap and the allowance; settle/refund/reclaim
///      restore neither (no cycling within a day or a grant).
///
///      Intended flow: user approves + deposits, then sets an
///      allowance sized for gross holds (e.g. 10 USDG for 7 days);
///      the operator pre-charges per call (at most 2 USDG/day gross
///      by default) and settles within the hour. The user tops the
///      allowance up by setting it again, or revokes it to stop
///      billing. USDG sent by plain transfer instead of `deposit()`
///      is stuck surplus — nobody, including the owner, can recover
///      it. Whether operating this vault is lawful is a legal
///      question this code does not answer.
contract VeltaVaultV2 {
    uint8 public constant underlyingDecimals = 6; // USDG, verified 6 on chain 4663
    uint256 public constant DEFAULT_DAILY_CAP_PER_USER = 2_000_000; // 2 USDG/day per user
    uint256 public constant MAX_DAILY_CAP_PER_USER = 100_000_000; // hard max 100 USDG/day per user
    uint256 public constant HOLD_DURATION = 1 hours; // settle window; then reclaimable by anyone

    address public immutable underlying; // intended: USDG 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168 on 4663

    address public owner;
    address public pendingOwner;
    address public operator; // billing hot key; address(0) after revokeOperator until a successor accepts
    address public pendingOperator;
    bool public killSwitch;
    uint256 public dailyCapPerUser = DEFAULT_DAILY_CAP_PER_USER;

    mapping(address => uint256) public balances;
    uint256 public totalBalances;
    uint256 public operatorBalance; // settled call costs only, no fee ever enters here
    uint256 public totalHeld;
    mapping(address => uint256) public nonces; // per-user, for withdrawWithSig

    enum HoldState { None, Held, Settled, Refunded, Reclaimed }
    struct Hold {
        address user;
        uint64 expiresAt; // settle valid strictly before this; reclaim valid at/after it
        HoldState state;
        uint256 amount;
    }
    mapping(bytes32 => Hold) public held; // callId => hold, callIds are single-use forever

    struct DailySpend {
        uint64 day; // block.timestamp / 86400 at last pre-charge
        uint256 spent; // gross pre-charged that day (settle/refund/reclaim do not restore cap)
    }
    mapping(address => DailySpend) public userDailySpent; // user => spend window (the C-H1 bound)
    mapping(address => mapping(bytes32 => DailySpend)) public userKeyDailySpent; // user+key subtotal, accounting

    struct OperatorAllowance {
        uint256 amount; // remaining gross pre-charge budget the user granted the operator
        uint256 expiry; // valid strictly before this timestamp
    }
    mapping(address => OperatorAllowance) public operatorAllowances; // user => grant; default 0 = no charging

    uint256 private _locked = 1;
    uint256 private immutable _initialChainId;
    bytes32 private immutable _initialDomainSeparator;

    bytes32 private constant _DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 private constant _WITHDRAW_TYPEHASH =
        keccak256("Withdraw(address user,address to,uint256 amount,uint256 nonce,uint256 deadline)");
    // secp256k1n / 2, for low-s signature enforcement
    uint256 private constant _SECP256K1N_HALF =
        0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0;

    event Deposit(address indexed user, uint256 amount);
    event Withdraw(address indexed user, uint256 amount);
    event WithdrawWithSig(address indexed user, address indexed to, uint256 amount, uint256 nonce);
    event AllowanceSet(address indexed user, uint256 amount, uint256 expiry);
    event AllowanceRevoked(address indexed user, uint256 previousAmount, uint256 previousExpiry);
    event PreCharged(
        bytes32 indexed callId, address indexed user, bytes32 indexed keyId, uint256 amount, uint256 expiresAt
    );
    event Settled(bytes32 indexed callId, address indexed user, uint256 heldAmount, uint256 actualCost, uint256 refunded);
    event Refunded(bytes32 indexed callId, address indexed user, uint256 amount);
    event HoldReclaimed(bytes32 indexed callId, address indexed user, address indexed reclaimer, uint256 amount);
    /// Hashes + metadata only: modelHash/promptHash never carry content.
    event CallRecorded(
        bytes32 indexed callId, address indexed user, bytes32 modelHash, bytes32 promptHash, uint256 cost, uint256 timestamp
    );
    event OperatorWithdrawn(address indexed to, uint256 amount);
    event KillSwitchSet(bool enabled);
    event OperatorSet(address indexed oldOperator, address indexed newOperator);
    event OperatorTransferStarted(address indexed oldOperator, address indexed pendingOperator);
    event OperatorRevoked(address indexed oldOperator);
    event DailyCapPerUserSet(uint256 oldCap, uint256 newCap);
    event NonceCancelled(address indexed user, uint256 oldNonce, uint256 newNonce);
    event OwnershipTransferStarted(address indexed oldOwner, address indexed pendingOwner);
    event OwnershipTransferred(address indexed oldOwner, address indexed newOwner);

    error ZeroAddress();
    error ZeroAmount();
    error ZeroId();
    error WrongDecimals();
    error NotOwner();
    error NotOperator();
    error NotPendingOwner();
    error NotPendingOperator();
    error NoPendingTransfer();
    error NoOperatorToRevoke();
    error SameAddress();
    error Killed();
    error InsufficientBalance();
    error InsufficientOperatorBalance();
    error AllowanceInsufficient();
    error AllowanceExpired();
    error InvalidAllowanceExpiry();
    error UserDailyCapExceeded();
    error UserKeyDailyCapExceeded();
    error DailyCapTooHigh();
    error CallIdUsed();
    error HoldNotActive();
    error HoldExpired();
    error HoldNotExpired();
    error ActualExceedsHeld();
    error UnderlyingTransferFailed();
    error NoUnderlyingReceived();
    error UnexpectedUnderlyingReceived();
    error TransferToSelf();
    error ExpiredSignature();
    error BadNonce();
    error BadSignature();
    error Reentrant();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier onlyOperator() {
        // After revokeOperator, operator == address(0) and no caller can
        // satisfy this, so preCharge/settle/refund are all impossible
        // until a successor is proposed and accepts.
        if (msg.sender != operator) revert NotOperator();
        _;
    }

    modifier nonReentrant() {
        if (_locked != 1) revert Reentrant();
        _locked = 2;
        _;
        _locked = 1;
    }

    constructor(address underlying_, address owner_, address operator_) {
        if (underlying_ == address(0) || underlying_ == address(this) || underlying_.code.length == 0) {
            revert ZeroAddress();
        }
        if (IERC20MinVaultV2(underlying_).decimals() != underlyingDecimals) revert WrongDecimals();
        if (owner_ == address(0) || operator_ == address(0)) revert ZeroAddress();
        underlying = underlying_;
        owner = owner_;
        operator = operator_;
        _initialChainId = block.chainid;
        _initialDomainSeparator = _computeDomainSeparator(block.chainid);
        emit OwnershipTransferred(address(0), owner_);
        emit OperatorSet(address(0), operator_);
    }

    // --- Views ---

    /// USDG actually held here.
    function reserves() public view returns (uint256) {
        return IERC20MinVaultV2(underlying).balanceOf(address(this));
    }

    /// Everything the ledger owes: user balances + open holds + settled
    /// operator costs. Invariant: reserves() >= totalLiabilities().
    function totalLiabilities() public view returns (uint256) {
        return totalBalances + totalHeld + operatorBalance;
    }

    /// Gross amount pre-charged against `user` in the current UTC day,
    /// across every keyId. This is the number fresh keyIds cannot reset.
    function spentTodayByUser(address user) public view returns (uint256) {
        DailySpend storage s = userDailySpent[user];
        return s.day == block.timestamp / 86400 ? s.spent : 0;
    }

    /// Gross amount pre-charged against `user`+`keyId` today (accounting
    /// subtotal; the per-user total above is the binding cap).
    function spentTodayByUserKey(address user, bytes32 keyId) public view returns (uint256) {
        DailySpend storage s = userKeyDailySpent[user][keyId];
        return s.day == block.timestamp / 86400 ? s.spent : 0;
    }

    /// The user's stored operator allowance grant (amount, expiry),
    /// whether or not it has expired. Default (0, 0): no charging.
    function operatorAllowance(address user) public view returns (uint256 amount, uint256 expiry) {
        OperatorAllowance storage a = operatorAllowances[user];
        return (a.amount, a.expiry);
    }

    /// Allowance the operator could actually spend right now: 0 once
    /// expired, otherwise the remaining gross budget.
    function allowanceRemaining(address user) public view returns (uint256) {
        OperatorAllowance storage a = operatorAllowances[user];
        return block.timestamp < a.expiry ? a.amount : 0;
    }

    function DOMAIN_SEPARATOR() public view returns (bytes32) {
        return block.chainid == _initialChainId
            ? _initialDomainSeparator
            : _computeDomainSeparator(block.chainid);
    }

    /// EIP-712 digest a user signs to authorise withdrawWithSig.
    function hashWithdraw(address user, address to, uint256 amount, uint256 nonce, uint256 deadline)
        public
        view
        returns (bytes32)
    {
        bytes32 structHash = keccak256(abi.encode(_WITHDRAW_TYPEHASH, user, to, amount, nonce, deadline));
        return keccak256(abi.encodePacked("\x19\x01", DOMAIN_SEPARATOR(), structHash));
    }

    // --- User funds ---

    /// Deposit USDG (exact-approve flow assumed: approve this contract
    /// for `amount`, then call). Credits only the measured balance
    /// increase, so a fee-on-transfer underlying cannot create
    /// unbacked ledger balance. Returns the credited amount.
    /// Blocked by the kill switch; withdraw never is.
    function deposit(uint256 amount) external nonReentrant returns (uint256 credited) {
        if (killSwitch) revert Killed();
        if (amount == 0) revert ZeroAmount();
        uint256 before = reserves();
        _callUnderlying(
            abi.encodeWithSignature("transferFrom(address,address,uint256)", msg.sender, address(this), amount)
        );
        credited = reserves() - before;
        if (credited == 0) revert NoUnderlyingReceived();
        if (credited > amount) revert UnexpectedUnderlyingReceived();
        balances[msg.sender] += credited;
        totalBalances += credited;
        emit Deposit(msg.sender, credited);
    }

    /// Withdraw to msg.sender. Never paused, including during kill or
    /// after operator revocation.
    function withdraw(uint256 amount) external nonReentrant {
        _withdraw(msg.sender, msg.sender, amount);
        emit Withdraw(msg.sender, amount);
    }

    /// Withdraw authorised by the user's EIP-712 signature; anyone may
    /// relay it, funds go to the signed `to`. Never paused.
    function withdrawWithSig(
        address user,
        address to,
        uint256 amount,
        uint256 nonce,
        uint256 deadline,
        bytes calldata signature
    ) external nonReentrant {
        if (block.timestamp > deadline) revert ExpiredSignature();
        if (nonce != nonces[user]) revert BadNonce();
        if (signature.length != 65) revert BadSignature();
        bytes32 r;
        bytes32 s;
        uint8 v;
        assembly {
            r := calldataload(signature.offset)
            s := calldataload(add(signature.offset, 32))
            v := byte(0, calldataload(add(signature.offset, 64)))
        }
        if (v != 27 && v != 28) revert BadSignature();
        if (uint256(s) > _SECP256K1N_HALF) revert BadSignature(); // malleable high-s
        address signer = ecrecover(hashWithdraw(user, to, amount, nonce, deadline), v, r, s);
        if (signer == address(0) || signer != user) revert BadSignature();
        nonces[user] = nonce + 1; // consumed before payout, anti-replay
        _withdraw(user, to, amount);
        emit Withdraw(user, amount);
        emit WithdrawWithSig(user, to, amount, nonce);
    }

    /// Invalidate every outstanding signed withdrawal by bumping the
    /// caller's nonce (C-M1). Only affects the caller. Never paused:
    /// a user must always be able to kill a leaked signature, kill
    /// switch or not.
    function cancelWithdrawNonce() external {
        uint256 oldNonce = nonces[msg.sender];
        nonces[msg.sender] = oldNonce + 1;
        emit NonceCancelled(msg.sender, oldNonce, oldNonce + 1);
    }

    function _withdraw(address user, address to, uint256 amount) private {
        if (amount == 0) revert ZeroAmount();
        if (to == address(0)) revert ZeroAddress();
        if (to == address(this)) revert TransferToSelf();
        if (balances[user] < amount) revert InsufficientBalance();
        balances[user] -= amount;
        totalBalances -= amount;
        _payOut(to, amount);
    }

    // --- User authorisation (operator allowance / session budget) ---

    /// Grant the operator a gross pre-charge budget against the
    /// caller's balance. SETS the remaining allowance to exactly
    /// `amount` (replacing any previous grant, not adding to it),
    /// valid strictly before `expiry`. Setting amount 0 is allowed
    /// and equivalent to revoking. Only the caller can grant against
    /// their own balance; there is no way to grant for someone else.
    /// Never paused — opting out or re-scoping must always work.
    function setOperatorAllowance(uint256 amount, uint256 expiry) external {
        if (amount > 0 && expiry <= block.timestamp) revert InvalidAllowanceExpiry();
        operatorAllowances[msg.sender] = OperatorAllowance({amount: amount, expiry: expiry});
        emit AllowanceSet(msg.sender, amount, expiry);
    }

    /// Instantly stop all future pre-charges against the caller.
    /// Holds already taken can still settle until their 1-hour
    /// expiry (they were authorised when taken); use the expiry /
    /// reclaim path for those. Never paused.
    function revokeOperatorAllowance() external {
        OperatorAllowance storage a = operatorAllowances[msg.sender];
        uint256 previousAmount = a.amount;
        uint256 previousExpiry = a.expiry;
        a.amount = 0;
        a.expiry = 0;
        emit AllowanceRevoked(msg.sender, previousAmount, previousExpiry);
    }

    // --- Billing (operator) ---

    /// Hold `amount` of `user`'s balance for one call. Requires, all
    /// on-chain: the user granted an unexpired operator allowance of
    /// at least `amount` (decremented by the gross amount, never
    /// restored), the per-user daily cap has room (fresh `keyId`s do
    /// not reset it), and the user+key subtotal is within the same
    /// cap. The hold expires 1 hour from now; after that it can only
    /// be refunded/reclaimed back to the user, never settled.
    function preCharge(address user, bytes32 keyId, uint256 amount, bytes32 callId) external nonReentrant onlyOperator {
        if (killSwitch) revert Killed();
        if (user == address(0)) revert ZeroAddress();
        if (keyId == bytes32(0) || callId == bytes32(0)) revert ZeroId();
        if (amount == 0) revert ZeroAmount();
        if (held[callId].state != HoldState.None) revert CallIdUsed();
        if (balances[user] < amount) revert InsufficientBalance();
        OperatorAllowance storage allowance = operatorAllowances[user];
        if (block.timestamp >= allowance.expiry) revert AllowanceExpired();
        if (allowance.amount < amount) revert AllowanceInsufficient();
        uint64 today = uint64(block.timestamp / 86400);
        DailySpend storage userSpend = userDailySpent[user];
        uint256 userSpent = userSpend.day == today ? userSpend.spent : 0;
        if (userSpent + amount > dailyCapPerUser) revert UserDailyCapExceeded();
        DailySpend storage keySpend = userKeyDailySpent[user][keyId];
        uint256 keySpent = keySpend.day == today ? keySpend.spent : 0;
        if (keySpent + amount > dailyCapPerUser) revert UserKeyDailyCapExceeded();
        // Effects. Gross accounting: none of allowance, user cap or
        // key subtotal is restored by settle/refund/reclaim.
        allowance.amount -= amount;
        userSpend.day = today;
        userSpend.spent = userSpent + amount;
        keySpend.day = today;
        keySpend.spent = keySpent + amount;
        balances[user] -= amount;
        totalBalances -= amount;
        uint64 expiresAt = uint64(block.timestamp + HOLD_DURATION);
        held[callId] = Hold({user: user, expiresAt: expiresAt, state: HoldState.Held, amount: amount});
        totalHeld += amount;
        emit PreCharged(callId, user, keyId, amount, expiresAt);
    }

    /// Settle a hold at the actual cost: difference back to the user,
    /// actual cost to operatorBalance, and the call recorded by hash.
    /// Only valid strictly before the hold's expiry — after expiry
    /// the hold can only return to the user (refund/reclaim), never
    /// convert. Allowed during the kill switch (deliberate, see
    /// contract docs): the kill stops new holds, not completion of
    /// existing ones. Impossible while the operator is revoked.
    function settle(bytes32 callId, uint256 actualCost, bytes32 modelHash, bytes32 promptHash)
        external
        nonReentrant
        onlyOperator
    {
        if (modelHash == bytes32(0) || promptHash == bytes32(0)) revert ZeroId();
        Hold storage hold = held[callId];
        if (hold.state != HoldState.Held) revert HoldNotActive();
        if (block.timestamp >= hold.expiresAt) revert HoldExpired();
        if (actualCost > hold.amount) revert ActualExceedsHeld();
        address user = hold.user;
        uint256 heldAmount = hold.amount;
        uint256 refunded = heldAmount - actualCost;
        hold.state = HoldState.Settled;
        totalHeld -= heldAmount;
        if (refunded > 0) {
            balances[user] += refunded;
            totalBalances += refunded;
        }
        operatorBalance += actualCost;
        emit Settled(callId, user, heldAmount, actualCost, refunded);
        emit CallRecorded(callId, user, modelHash, promptHash, actualCost, block.timestamp);
    }

    /// Release a hold in full (failed call). Operator only, allowed
    /// at any time while the hold is open — before or after expiry —
    /// and during the kill switch, because it only ever returns
    /// funds to the user. Impossible while the operator is revoked;
    /// reclaimExpired covers that case after the 1-hour expiry.
    function refund(bytes32 callId) external nonReentrant onlyOperator {
        Hold storage hold = held[callId];
        if (hold.state != HoldState.Held) revert HoldNotActive();
        address user = hold.user;
        uint256 amount = hold.amount;
        hold.state = HoldState.Refunded;
        totalHeld -= amount;
        balances[user] += amount;
        totalBalances += amount;
        emit Refunded(callId, user, amount);
    }

    /// Permissionless release of an expired hold back to the user's
    /// ledger balance (C-H2). Anyone may call it; funds go to the
    /// user, never the caller. Never blocked by the kill switch or
    /// operator revocation — this is the path that frees holds when
    /// the operator key is lost or revoked.
    function reclaimExpired(bytes32 callId) external nonReentrant {
        Hold storage hold = held[callId];
        if (hold.state != HoldState.Held) revert HoldNotActive();
        if (block.timestamp < hold.expiresAt) revert HoldNotExpired();
        address user = hold.user;
        uint256 amount = hold.amount;
        hold.state = HoldState.Reclaimed;
        totalHeld -= amount;
        balances[user] += amount;
        totalBalances += amount;
        emit HoldReclaimed(callId, user, msg.sender, amount);
    }

    // --- Owner admin ---

    /// Withdraw settled call costs to a named address, bounded by
    /// `operatorBalance`. Can never touch user balances, held funds
    /// or plain-transfer surplus.
    function withdrawOperator(address to, uint256 amount) external onlyOwner nonReentrant {
        if (amount == 0) revert ZeroAmount();
        if (to == address(0)) revert ZeroAddress();
        if (to == address(this)) revert TransferToSelf();
        if (operatorBalance < amount) revert InsufficientOperatorBalance();
        operatorBalance -= amount;
        _payOut(to, amount);
        emit OperatorWithdrawn(to, amount);
    }

    /// Kill switch scope: blocks ONLY deposit and preCharge. Settle,
    /// refund, reclaim, withdraw, signed withdraw, nonce cancel and
    /// allowance changes stay open (see contract docs).
    function setKillSwitch(bool enabled) external onlyOwner {
        killSwitch = enabled;
        emit KillSwitchSet(enabled);
    }

    /// Set the per-user daily cap (gross pre-charges per UTC day).
    /// Hard max 100 USDG; zero blocks all pre-charges. Raising the
    /// cap never overrides a user's allowance, which still bounds
    /// every pre-charge. Lowering it does not affect existing holds.
    function setDailyCapPerUser(uint256 newCap) external onlyOwner {
        if (newCap > MAX_DAILY_CAP_PER_USER) revert DailyCapTooHigh();
        emit DailyCapPerUserSet(dailyCapPerUser, newCap);
        dailyCapPerUser = newCap;
    }

    /// Two-step ownership (Safe-ready): propose, then the new owner
    /// accepts. The old owner keeps full rights until acceptance.
    function proposeOwner(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert ZeroAddress();
        if (newOwner == owner) revert SameAddress();
        pendingOwner = newOwner;
        emit OwnershipTransferStarted(owner, newOwner);
    }

    function acceptOwnership() external {
        if (pendingOwner == address(0)) revert NoPendingTransfer();
        if (msg.sender != pendingOwner) revert NotPendingOwner();
        emit OwnershipTransferred(owner, pendingOwner);
        owner = pendingOwner;
        pendingOwner = address(0);
    }

    function cancelOwnershipTransfer() external onlyOwner {
        if (pendingOwner == address(0)) revert NoPendingTransfer();
        pendingOwner = address(0);
        emit OwnershipTransferStarted(owner, address(0));
    }

    /// Two-step operator rotation, same shape as ownership: the old
    /// operator keeps billing rights until the new one accepts.
    /// For an instant freeze use revokeOperator instead.
    function proposeOperator(address newOperator) external onlyOwner {
        if (newOperator == address(0)) revert ZeroAddress();
        if (newOperator == operator) revert SameAddress();
        pendingOperator = newOperator;
        emit OperatorTransferStarted(operator, newOperator);
    }

    function acceptOperator() external {
        if (pendingOperator == address(0)) revert NoPendingTransfer();
        if (msg.sender != pendingOperator) revert NotPendingOperator();
        emit OperatorSet(operator, pendingOperator);
        operator = pendingOperator;
        pendingOperator = address(0);
    }

    function cancelOperatorProposal() external onlyOwner {
        if (pendingOperator == address(0)) revert NoPendingTransfer();
        pendingOperator = address(0);
        emit OperatorTransferStarted(operator, address(0));
    }

    /// Instantly revoke the operator (C-M3): operator becomes
    /// address(0), any pending proposal is cleared, and
    /// preCharge/settle/refund revert for everyone until the owner
    /// proposes a successor who accepts. Withdraw, signed withdraw,
    /// nonce cancel and post-expiry reclaim stay open, so user funds
    /// are never trapped by a revocation — open holds release via
    /// reclaimExpired at most 1 hour after they were taken.
    function revokeOperator() external onlyOwner {
        if (operator == address(0)) revert NoOperatorToRevoke();
        address oldOperator = operator;
        operator = address(0);
        pendingOperator = address(0);
        emit OperatorTransferStarted(oldOperator, address(0)); // pending proposal cleared
        emit OperatorRevoked(oldOperator);
    }

    // --- Internals ---

    function _computeDomainSeparator(uint256 chainId) private view returns (bytes32) {
        // Domain name stays "VeltaVault"; version "2" separates v2
        // signatures from v1 (a v1 signature can never replay here).
        return keccak256(
            abi.encode(
                _DOMAIN_TYPEHASH, keccak256(bytes("VeltaVault")), keccak256(bytes("2")), chainId, address(this)
            )
        );
    }

    /// Pay exactly `amount` out, or revert the whole call. Measuring
    /// the balance decrease means an underlying that returns true
    /// without moving tokens cannot debit the ledger for nothing.
    function _payOut(address to, uint256 amount) private {
        uint256 before = reserves();
        _callUnderlying(abi.encodeWithSignature("transfer(address,uint256)", to, amount));
        if (before - reserves() != amount) revert UnderlyingTransferFailed();
    }

    /// Tolerates tokens that return no bool; rejects a false return.
    function _callUnderlying(bytes memory data) private {
        (bool ok, bytes memory ret) = underlying.call(data);
        if (!ok || (ret.length != 0 && (ret.length < 32 || !abi.decode(ret, (bool))))) {
            revert UnderlyingTransferFailed();
        }
    }
}
