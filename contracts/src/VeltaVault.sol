// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

interface IERC20MinVault {
    function balanceOf(address) external view returns (uint256);
    function decimals() external view returns (uint8);
}

/// @title VeltaVault (LOCAL ONLY — not deployed, not audited)
/// @notice Internal-ledger vault for USDG on Robinhood Chain (4663).
///         Users deposit USDG and get a ledger balance (NOT a token:
///         there is no ERC-20 here, balances are not transferable).
///         The billing operator pre-charges a hold per API call, then
///         settles the actual model cost: the difference returns to the
///         user, the actual cost accrues to `operatorBalance`, and the
///         owner withdraws settled costs to a named address.
///         NO FEE, FOREVER, same as VCredit: there is no fee parameter,
///         no fee recipient and no skim on deposit, withdraw or settle.
///         `operatorBalance` is exactly the sum of settled call costs
///         the user agreed to pay for inference — nothing else can
///         enter it, and no deployer choice can add a fee to this
///         bytecode. There is no proxy and no upgrade path.
/// @dev Trust model, stated plainly: the operator is trusted to
///      pre-charge only for calls the user actually made and to settle
///      at the real cost. The contract bounds that trust — per-key
///      daily cap, holds are per-call and settle cannot exceed the
///      hold, every settle/refund is an indexed event carrying the
///      model/prompt hashes (hashes only, never prompt content) — but
///      it cannot verify off-chain that a call happened. The owner
///      (intended: a Safe/multisig) controls operator rotation, the
///      daily cap, the kill switch and settled-cost withdrawal; the
///      owner cannot touch user balances or held funds. The kill
///      switch pauses deposit, preCharge and settle (recording), and
///      NEVER withdraw, signed withdraw or refund: a pause that traps
///      user money is refused by design, and refund stays open during
///      a kill so held funds can always be released back to users.
///      USDG sent by plain transfer instead of deposit() is stuck
///      surplus — nobody, including the owner, can recover it.
///      If USDG itself freezes this contract or depegs, this contract
///      cannot fix that. Whether operating this vault is lawful for
///      the operator is a legal question this code does not answer.
contract VeltaVault {
    uint8 public constant underlyingDecimals = 6; // USDG, verified 6 on chain 4663
    uint256 public constant DEFAULT_DAILY_CAP_PER_KEY = 10_000_000; // 10 USDG
    uint256 public constant MAX_DAILY_CAP_PER_KEY = 1_000_000_000; // hard max 1,000 USDG

    address public immutable underlying; // intended: USDG 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168 on 4663

    address public owner;
    address public pendingOwner;
    address public operator; // billing hot key; distinct from owner in operation
    address public pendingOperator;
    bool public killSwitch;
    uint256 public dailyCapPerKey = DEFAULT_DAILY_CAP_PER_KEY;

    mapping(address => uint256) public balances;
    uint256 public totalBalances;
    uint256 public operatorBalance; // settled call costs only, no fee ever enters here
    uint256 public totalHeld;
    mapping(address => uint256) public nonces; // per-user, for withdrawWithSig

    enum HoldState { None, Held, Settled, Refunded }
    struct Hold {
        address user;
        uint256 amount;
        HoldState state;
    }
    mapping(bytes32 => Hold) public held; // callId => hold, callIds are single-use forever

    struct KeySpend {
        uint64 day; // block.timestamp / 86400 at last pre-charge
        uint256 spent; // gross pre-charged that day (settle/refund do not restore cap)
    }
    mapping(bytes32 => KeySpend) public dailySpent; // keyId => spend window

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
    event PreCharged(bytes32 indexed callId, address indexed user, bytes32 indexed keyId, uint256 amount);
    event Settled(bytes32 indexed callId, address indexed user, uint256 heldAmount, uint256 actualCost, uint256 refunded);
    event Refunded(bytes32 indexed callId, address indexed user, uint256 amount);
    /// Hashes + metadata only: modelHash/promptHash never carry content.
    event CallRecorded(
        bytes32 indexed callId, address indexed user, bytes32 modelHash, bytes32 promptHash, uint256 cost, uint256 timestamp
    );
    event OperatorWithdrawn(address indexed to, uint256 amount);
    event KillSwitchSet(bool enabled);
    event OperatorSet(address indexed oldOperator, address indexed newOperator);
    event OperatorTransferStarted(address indexed oldOperator, address indexed pendingOperator);
    event DailyCapSet(uint256 oldCap, uint256 newCap);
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
    error SameAddress();
    error Killed();
    error InsufficientBalance();
    error InsufficientOperatorBalance();
    error DailyCapExceeded();
    error DailyCapTooHigh();
    error CallIdUsed();
    error HoldNotActive();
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
        if (IERC20MinVault(underlying_).decimals() != underlyingDecimals) revert WrongDecimals();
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
        return IERC20MinVault(underlying).balanceOf(address(this));
    }

    /// Everything the ledger owes: user balances + open holds + settled
    /// operator costs. Invariant: reserves() >= totalLiabilities().
    function totalLiabilities() public view returns (uint256) {
        return totalBalances + totalHeld + operatorBalance;
    }

    /// Gross amount pre-charged against `keyId` in the current UTC day.
    function spentToday(bytes32 keyId) public view returns (uint256) {
        KeySpend storage s = dailySpent[keyId];
        return s.day == block.timestamp / 86400 ? s.spent : 0;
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

    /// Withdraw to msg.sender. Never paused, including during kill.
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

    function _withdraw(address user, address to, uint256 amount) private {
        if (amount == 0) revert ZeroAmount();
        if (to == address(0)) revert ZeroAddress();
        if (to == address(this)) revert TransferToSelf();
        if (balances[user] < amount) revert InsufficientBalance();
        balances[user] -= amount;
        totalBalances -= amount;
        _payOut(to, amount);
    }

    // --- Billing (operator) ---

    /// Hold `amount` of `user`'s balance for one call. Enforces the
    /// per-key daily cap on gross pre-charges; settle/refund do not
    /// restore cap within the day (conservative, no cycling).
    function preCharge(address user, bytes32 keyId, uint256 amount, bytes32 callId) external nonReentrant onlyOperator {
        if (killSwitch) revert Killed();
        if (user == address(0)) revert ZeroAddress();
        if (keyId == bytes32(0) || callId == bytes32(0)) revert ZeroId();
        if (amount == 0) revert ZeroAmount();
        if (held[callId].state != HoldState.None) revert CallIdUsed();
        if (balances[user] < amount) revert InsufficientBalance();
        uint64 today = uint64(block.timestamp / 86400);
        KeySpend storage spend = dailySpent[keyId];
        uint256 spent = spend.day == today ? spend.spent : 0;
        if (spent + amount > dailyCapPerKey) revert DailyCapExceeded();
        spend.day = today;
        spend.spent = spent + amount;
        balances[user] -= amount;
        totalBalances -= amount;
        held[callId] = Hold({user: user, amount: amount, state: HoldState.Held});
        totalHeld += amount;
        emit PreCharged(callId, user, keyId, amount);
    }

    /// Settle a hold at the actual cost: difference back to the user,
    /// actual cost to operatorBalance, and the call recorded by hash.
    /// Paused by the kill switch (it is the recording path); refund
    /// stays open so held funds are never trapped by a kill.
    function settle(bytes32 callId, uint256 actualCost, bytes32 modelHash, bytes32 promptHash)
        external
        nonReentrant
        onlyOperator
    {
        if (killSwitch) revert Killed();
        if (modelHash == bytes32(0) || promptHash == bytes32(0)) revert ZeroId();
        Hold storage hold = held[callId];
        if (hold.state != HoldState.Held) revert HoldNotActive();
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

    /// Release a hold in full (failed call). Never paused.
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

    // --- Owner admin ---

    /// Withdraw settled call costs to a named address. Can never touch
    /// user balances, held funds or plain-transfer surplus.
    function withdrawOperator(address to, uint256 amount) external onlyOwner nonReentrant {
        if (amount == 0) revert ZeroAmount();
        if (to == address(0)) revert ZeroAddress();
        if (to == address(this)) revert TransferToSelf();
        if (operatorBalance < amount) revert InsufficientOperatorBalance();
        operatorBalance -= amount;
        _payOut(to, amount);
        emit OperatorWithdrawn(to, amount);
    }

    function setKillSwitch(bool enabled) external onlyOwner {
        killSwitch = enabled;
        emit KillSwitchSet(enabled);
    }

    function setDailyCapPerKey(uint256 newCap) external onlyOwner {
        if (newCap > MAX_DAILY_CAP_PER_KEY) revert DailyCapTooHigh();
        emit DailyCapSet(dailyCapPerKey, newCap);
        dailyCapPerKey = newCap;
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

    // --- Internals ---

    function _computeDomainSeparator(uint256 chainId) private view returns (bytes32) {
        return keccak256(
            abi.encode(
                _DOMAIN_TYPEHASH, keccak256(bytes("VeltaVault")), keccak256(bytes("1")), chainId, address(this)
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
