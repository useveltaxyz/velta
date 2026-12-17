// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {VeltaVaultV2} from "../src/VeltaVaultV2.sol";

// Minimal cheatcode surface, so this package needs no downloaded deps.
interface VmVaultV2 {
    function prank(address) external;
    function warp(uint256) external;
    function expectRevert() external;
    function expectRevert(bytes4) external;
    function expectEmit(bool, bool, bool, bool, address) external;
    function sign(uint256, bytes32) external returns (uint8, bytes32, bytes32);
    function addr(uint256) external returns (address);
}

contract VaultV2MockUSDG {
    uint8 public decimals = 6;
    uint256 public transferFeeBps;
    uint256 public bonus;
    bool public lieOnTransfer;
    bool public returnFalse;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    function mint(address to, uint256 v) external { balanceOf[to] += v; }
    function setFee(uint256 bps) external { transferFeeBps = bps; }
    function setDecimals(uint8 d) external { decimals = d; }
    function setBonus(uint256 v) external { bonus = v; }
    function setLie(bool v) external { lieOnTransfer = v; }
    function setReturnFalse(bool v) external { returnFalse = v; }
    function approve(address s, uint256 v) external returns (bool) { allowance[msg.sender][s] = v; return true; }
    function transfer(address to, uint256 v) external returns (bool) {
        if (returnFalse) return false;
        if (lieOnTransfer) return true;
        _move(msg.sender, to, v); return true;
    }
    function transferFrom(address f, address to, uint256 v) external returns (bool) {
        if (returnFalse) return false;
        require(allowance[f][msg.sender] >= v, "allowance");
        allowance[f][msg.sender] -= v; _move(f, to, v);
        if (bonus > 0) balanceOf[to] += bonus;
        return true;
    }
    function _move(address f, address to, uint256 v) private {
        require(balanceOf[f] >= v, "balance");
        balanceOf[f] -= v; balanceOf[to] += v - (v * transferFeeBps) / 10_000;
    }
}

/// Underlying that tries to re-enter the vault mid-transfer.
contract ReentrantVaultV2USDG {
    uint8 public decimals = 6;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    VeltaVaultV2 public target;
    uint8 public attackMode; // 1 = re-enter deposit on transferFrom, 2 = re-enter withdraw on transfer
    function mint(address to, uint256 v) external { balanceOf[to] += v; }
    function arm(VeltaVaultV2 t, uint8 mode) external { target = t; attackMode = mode; }
    function approve(address s, uint256 v) external returns (bool) { allowance[msg.sender][s] = v; return true; }
    function transfer(address to, uint256 v) external returns (bool) {
        balanceOf[msg.sender] -= v; balanceOf[to] += v;
        if (attackMode == 2) { attackMode = 0; target.withdraw(1); } // must hit the lock
        return true;
    }
    function transferFrom(address f, address to, uint256 v) external returns (bool) {
        allowance[f][msg.sender] -= v; balanceOf[f] -= v; balanceOf[to] += v;
        if (attackMode == 1) { attackMode = 0; target.deposit(1); } // must hit the lock
        return true;
    }
}

/// Invariant handler: random deposit/withdraw/preCharge/settle/refund/
/// reclaimExpired/warp/withdrawOperator/cancelNonce across three actors
/// who have granted a large allowance, with ghost accounting. Pre-charges
/// are bounded by balance, remaining allowance and remaining per-user
/// daily cap, exactly as a well-behaved operator would have to be.
contract VaultV2Handler {
    VmVaultV2 constant vm = VmVaultV2(0x7109709ECfa91a80626fF3989D68f67F5b1DD12D);
    VeltaVaultV2 public vault;
    VaultV2MockUSDG public usdg;
    address public owner;
    address public operator;
    address[3] public actors;
    bytes32[] public openCalls;
    uint256 public callCounter;
    uint256 public ghostDeposited;
    uint256 public ghostUserWithdrawn;
    uint256 public ghostOperatorWithdrawn;
    uint256 public ghostOperatorBalance;
    uint256 public ghostHeld;
    uint256 public ghostAllowanceSpent;

    constructor(VeltaVaultV2 v, VaultV2MockUSDG u, address owner_, address operator_, address[3] memory actors_) {
        vault = v; usdg = u; owner = owner_; operator = operator_; actors = actors_;
    }

    function _actor(uint256 seed) private view returns (address) { return actors[seed % 3]; }
    function _bound(uint256 v) private pure returns (uint256) { return 1 + (v % 20_000_000); } // 1..20 USDG
    function _removeOpen(uint256 i) private {
        openCalls[i] = openCalls[openCalls.length - 1];
        openCalls.pop();
    }

    function deposit(uint256 seed, uint256 amount) external {
        address a = _actor(seed);
        amount = _bound(amount);
        vm.prank(a); usdg.approve(address(vault), amount);
        vm.prank(a); uint256 credited = vault.deposit(amount);
        ghostDeposited += credited;
    }

    function withdraw(uint256 seed, uint256 amount) external {
        address a = _actor(seed);
        uint256 bal = vault.balances(a);
        if (bal == 0) return;
        amount = 1 + (amount % bal);
        vm.prank(a); vault.withdraw(amount);
        ghostUserWithdrawn += amount;
    }

    function preCharge(uint256 seed, uint256 amount) external {
        address a = _actor(seed);
        uint256 limit = vault.balances(a);
        uint256 allowance = vault.allowanceRemaining(a);
        if (allowance < limit) limit = allowance;
        uint256 capRoom = vault.dailyCapPerUser() - vault.spentTodayByUser(a);
        if (capRoom < limit) limit = capRoom;
        if (limit == 0) return;
        amount = 1 + (amount % limit);
        bytes32 callId = bytes32(++callCounter + 1_000_000);
        bytes32 keyId = bytes32(callCounter + 777); // fresh key per call: user cap must still bind
        vm.prank(operator); vault.preCharge(a, keyId, amount, callId);
        openCalls.push(callId);
        ghostHeld += amount;
        ghostAllowanceSpent += amount;
    }

    function settle(uint256 seed, uint256 actual) external {
        if (openCalls.length == 0) return;
        uint256 i = seed % openCalls.length;
        bytes32 callId = openCalls[i];
        (, uint64 expiresAt,, uint256 heldAmount) = vault.held(callId);
        if (block.timestamp >= expiresAt) {
            // Expired holds can never settle; a third party reclaims.
            vm.prank(_actor(seed)); vault.reclaimExpired(callId);
            _removeOpen(i);
            ghostHeld -= heldAmount;
            return;
        }
        actual = actual % (heldAmount + 1);
        vm.prank(operator);
        vault.settle(callId, actual, keccak256("model"), keccak256("prompt"));
        _removeOpen(i);
        ghostHeld -= heldAmount;
        ghostOperatorBalance += actual;
    }

    function refund(uint256 seed) external {
        if (openCalls.length == 0) return;
        uint256 i = seed % openCalls.length;
        bytes32 callId = openCalls[i];
        (,,, uint256 heldAmount) = vault.held(callId);
        vm.prank(operator); vault.refund(callId); // allowed before or after expiry
        _removeOpen(i);
        ghostHeld -= heldAmount;
    }

    function reclaimExpired(uint256 seed) external {
        if (openCalls.length == 0) return;
        uint256 i = seed % openCalls.length;
        bytes32 callId = openCalls[i];
        (, uint64 expiresAt,, uint256 heldAmount) = vault.held(callId);
        if (block.timestamp < expiresAt) return;
        vm.prank(_actor(seed + 1)); vault.reclaimExpired(callId);
        _removeOpen(i);
        ghostHeld -= heldAmount;
    }

    function warpForward(uint256 seed) external {
        vm.warp(block.timestamp + (seed % 7201)); // up to 2 hours: crosses hold expiry and day bounds
    }

    function cancelNonce(uint256 seed) external {
        vm.prank(_actor(seed)); vault.cancelWithdrawNonce();
    }

    function withdrawOperator(uint256 amount) external {
        uint256 bal = vault.operatorBalance();
        if (bal == 0) return;
        amount = 1 + (amount % bal);
        vm.prank(owner); vault.withdrawOperator(owner, amount);
        ghostOperatorBalance -= amount;
        ghostOperatorWithdrawn += amount;
    }
}

contract VeltaVaultV2Test {
    VmVaultV2 constant vm = VmVaultV2(0x7109709ECfa91a80626fF3989D68f67F5b1DD12D);
    address owner = address(0x01);
    address operator = address(0x02);
    address alice = address(0xA2);
    address bob = address(0xA3);
    address carol = address(0xA4);
    uint256 alicePk = 111111;
    uint256 bobPk = 222222;
    uint256 constant HANDLER_ALLOWANCE = 1_000_000_000;
    VaultV2MockUSDG usdg;
    VeltaVaultV2 vault;
    VaultV2Handler handler;
    address[3] handlerActors = [address(0xB1), address(0xB2), address(0xB3)];

    event Deposit(address indexed user, uint256 amount);
    event AllowanceSet(address indexed user, uint256 amount, uint256 expiry);
    event AllowanceRevoked(address indexed user, uint256 previousAmount, uint256 previousExpiry);
    event PreCharged(
        bytes32 indexed callId, address indexed user, bytes32 indexed keyId, uint256 amount, uint256 expiresAt
    );
    event HoldReclaimed(bytes32 indexed callId, address indexed user, address indexed reclaimer, uint256 amount);
    event NonceCancelled(address indexed user, uint256 oldNonce, uint256 newNonce);
    event OperatorRevoked(address indexed oldOperator);
    event OperatorTransferStarted(address indexed oldOperator, address indexed pendingOperator);
    event CallRecorded(
        bytes32 indexed callId, address indexed user, bytes32 modelHash, bytes32 promptHash, uint256 cost, uint256 timestamp
    );

    function setUp() public {
        vm.warp(1_700_100_000);
        usdg = new VaultV2MockUSDG();
        vault = new VeltaVaultV2(address(usdg), owner, operator);
        usdg.mint(alice, 1_000_000_000);
        usdg.mint(bob, 1_000_000_000);
        for (uint256 i = 0; i < 3; i++) {
            usdg.mint(handlerActors[i], 1_000_000_000_000);
            vm.prank(handlerActors[i]);
            vault.setOperatorAllowance(HANDLER_ALLOWANCE, block.timestamp + 365 days);
        }
        // Cap/allowance bounds are tested separately at default/lower
        // values; general flow tests run at the hard-max cap.
        vm.prank(owner); vault.setDailyCapPerUser(100_000_000);
        handler = new VaultV2Handler(vault, usdg, owner, operator, handlerActors);
    }

    /// Forge invariant targeting: only the handler is fuzz-called.
    function targetContracts() public view returns (address[] memory) {
        address[] memory t = new address[](1);
        t[0] = address(handler);
        return t;
    }

    function eq(uint256 a, uint256 b, string memory m) private pure { require(a == b, m); }
    function _deposit(address who, uint256 v) private {
        vm.prank(who); usdg.approve(address(vault), v);
        vm.prank(who); vault.deposit(v);
    }
    function _allow(address who, uint256 v) private {
        vm.prank(who); vault.setOperatorAllowance(v, block.timestamp + 7 days);
    }
    function _invariant() private view {
        require(vault.reserves() >= vault.totalLiabilities(), "reserves >= liabilities");
    }
    function _digestVersion(string memory version, address user, address to, uint256 amount, uint256 nonce, uint256 deadline)
        private view returns (bytes32)
    {
        bytes32 domainSep = keccak256(abi.encode(
            keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
            keccak256(bytes("VeltaVault")), keccak256(bytes(version)), block.chainid, address(vault)));
        bytes32 structHash = keccak256(abi.encode(
            keccak256("Withdraw(address user,address to,uint256 amount,uint256 nonce,uint256 deadline)"),
            user, to, amount, nonce, deadline));
        return keccak256(abi.encodePacked("\x19\x01", domainSep, structHash));
    }
    function _digest(address user, address to, uint256 amount, uint256 nonce, uint256 deadline)
        private view returns (bytes32)
    {
        // Independently computed EIP-712 digest, domain VeltaVault / "2".
        bytes32 digest = _digestVersion("2", user, to, amount, nonce, deadline);
        require(digest == vault.hashWithdraw(user, to, amount, nonce, deadline), "hashWithdraw matches v2 domain");
        return digest;
    }
    function _sign(uint256 pk, bytes32 digest) private returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
        return abi.encodePacked(r, s, v);
    }

    // --- Constructor / defaults ---
    function testConstructorGuardsAndDefaults() public {
        vm.expectRevert(); new VeltaVaultV2(address(0), owner, operator);
        vm.expectRevert(); new VeltaVaultV2(alice, owner, operator); // underlying has no code
        vm.expectRevert(); new VeltaVaultV2(address(usdg), address(0), operator);
        vm.expectRevert(); new VeltaVaultV2(address(usdg), owner, address(0));
        VaultV2MockUSDG wrong = new VaultV2MockUSDG(); wrong.setDecimals(18);
        vm.expectRevert(); new VeltaVaultV2(address(wrong), owner, operator);
        VeltaVaultV2 fresh = new VeltaVaultV2(address(usdg), owner, operator);
        eq(fresh.dailyCapPerUser(), 2_000_000, "default cap 2 USDG/day per user");
        eq(fresh.MAX_DAILY_CAP_PER_USER(), 100_000_000, "hard max 100 USDG/day");
        eq(fresh.HOLD_DURATION(), 3600, "hold expiry 1 hour");
        require(!fresh.killSwitch(), "kill off by default");
        require(fresh.owner() == owner && fresh.operator() == operator, "roles set");
        eq(fresh.totalLiabilities(), 0, "empty");
        (uint256 amount, uint256 expiry) = fresh.operatorAllowance(alice);
        eq(amount, 0, "allowance defaults to 0: operator cannot charge");
        eq(expiry, 0, "allowance expiry defaults to 0");
        eq(fresh.allowanceRemaining(alice), 0, "nothing spendable by default");
    }

    // --- Deposit / withdraw ---
    function testDepositWithdrawExactNoFee() public {
        vm.prank(alice); usdg.approve(address(vault), 100_000_000);
        vm.expectEmit(true, false, false, true, address(vault));
        emit Deposit(alice, 100_000_000);
        vm.prank(alice); eq(vault.deposit(100_000_000), 100_000_000, "credited in full, no fee");
        eq(vault.balances(alice), 100_000_000, "ledger");
        eq(vault.reserves(), 100_000_000, "reserves");
        uint256 before = usdg.balanceOf(alice);
        vm.prank(alice); vault.withdraw(40_000_000);
        eq(usdg.balanceOf(alice), before + 40_000_000, "paid in full, no fee");
        eq(vault.balances(alice), 60_000_000, "ledger after");
        _invariant();
        vm.expectRevert(); vault.deposit(0);
        vm.prank(alice); vm.expectRevert(); vault.withdraw(0);
        vm.prank(alice); vm.expectRevert(); vault.withdraw(60_000_001);
        vm.prank(bob); vm.expectRevert(); vault.withdraw(1); // wallet USDG but no ledger balance
    }

    function testMeasuredDeltaFeeBonusLie() public {
        usdg.setFee(500); // underlying skims 5%
        _deposit(alice, 100_000_000);
        eq(vault.balances(alice), 95_000_000, "credited only what arrived");
        _invariant();
        usdg.setFee(0); usdg.setBonus(1);
        vm.prank(alice); usdg.approve(address(vault), 10_000_000);
        vm.prank(alice); vm.expectRevert(); vault.deposit(10_000_000); // more than requested
        usdg.setBonus(0); usdg.setLie(true);
        vm.prank(alice); vm.expectRevert(); vault.withdraw(1_000_000); // returns true, moves nothing
        eq(vault.balances(alice), 95_000_000, "ledger not debited for nothing");
        usdg.setLie(false); usdg.setReturnFalse(true);
        vm.prank(alice); vm.expectRevert(); vault.withdraw(1);
    }

    function testPlainTransferSurplusStuckNotSeizable() public {
        _deposit(alice, 10_000_000);
        vm.prank(alice); usdg.transfer(address(vault), 5_000_000);
        eq(vault.reserves(), 15_000_000, "surplus present");
        eq(vault.totalLiabilities(), 10_000_000, "surplus is not a liability");
        vm.prank(owner); vm.expectRevert(); vault.withdrawOperator(owner, 1); // cannot seize surplus
        vm.prank(alice); vault.withdraw(10_000_000);
        eq(vault.reserves(), 5_000_000, "surplus stays, unrecoverable by design");
    }

    // --- C-H1: user allowance ---
    function testPreChargeRequiresAllowanceAndDecrementsGross() public {
        _deposit(alice, 50_000_000);
        bytes32 keyId = keccak256("key-1");
        bytes32 callId = keccak256("allow-1");
        // Default allowance 0: operator cannot charge at all, however
        // much balance the user has. This is the C-H1 opt-in.
        vm.prank(operator); vm.expectRevert(VeltaVaultV2.AllowanceExpired.selector);
        vault.preCharge(alice, keyId, 1_000_000, callId);
        uint256 expiry = block.timestamp + 7 days;
        vm.expectEmit(true, false, false, true, address(vault));
        emit AllowanceSet(alice, 5_000_000, expiry);
        vm.prank(alice); vault.setOperatorAllowance(5_000_000, expiry);
        // Above the grant reverts and consumes nothing: not allowance,
        // not daily cap, not the callId.
        vm.prank(operator); vm.expectRevert(VeltaVaultV2.AllowanceInsufficient.selector);
        vault.preCharge(alice, keyId, 6_000_000, callId);
        eq(vault.allowanceRemaining(alice), 5_000_000, "allowance untouched by failed charge");
        eq(vault.spentTodayByUser(alice), 0, "cap untouched by failed charge");
        eq(vault.balances(alice), 50_000_000, "balance untouched by failed charge");
        vm.prank(operator); vault.preCharge(alice, keyId, 5_000_000, callId); // same callId now works
        eq(vault.allowanceRemaining(alice), 0, "gross hold decremented the allowance");
        // Settle refunds the difference to the balance but does NOT
        // restore allowance (gross budget, no cycling).
        vm.prank(operator); vault.settle(callId, 2_000_000, keccak256("m"), keccak256("p"));
        eq(vault.balances(alice), 48_000_000, "difference refunded to balance");
        eq(vault.allowanceRemaining(alice), 0, "settle does not restore allowance");
        vm.prank(operator); vm.expectRevert(VeltaVaultV2.AllowanceInsufficient.selector);
        vault.preCharge(alice, keyId, 1, keccak256("allow-2"));
        // Refund does not restore allowance either.
        _allow(alice, 4_000_000);
        vm.prank(operator); vault.preCharge(alice, keyId, 4_000_000, keccak256("allow-3"));
        vm.prank(operator); vault.refund(keccak256("allow-3"));
        eq(vault.balances(alice), 48_000_000, "full refund to balance");
        eq(vault.allowanceRemaining(alice), 0, "refund does not restore allowance");
        // Nobody can grant against someone else: bob's grant is bob's.
        _allow(bob, 9_000_000);
        eq(vault.allowanceRemaining(alice), 0, "bob cannot raise alice's allowance");
        eq(vault.allowanceRemaining(bob), 9_000_000, "bob's grant applies to bob only");
        _invariant();
    }

    function testAllowanceSetReplaceRevokeExpiryAndExistingHold() public {
        _deposit(alice, 50_000_000);
        bytes32 keyId = keccak256("key-1");
        // Positive grant needs a future expiry; zero grant is allowed.
        vm.prank(alice); vm.expectRevert(VeltaVaultV2.InvalidAllowanceExpiry.selector);
        vault.setOperatorAllowance(1_000_000, block.timestamp);
        vm.prank(alice); vm.expectRevert(VeltaVaultV2.InvalidAllowanceExpiry.selector);
        vault.setOperatorAllowance(1_000_000, block.timestamp - 1);
        vm.prank(alice); vault.setOperatorAllowance(0, 0);
        eq(vault.allowanceRemaining(alice), 0, "zero grant");
        // Set replaces, never adds.
        _allow(alice, 5_000_000);
        _allow(alice, 2_000_000);
        eq(vault.allowanceRemaining(alice), 2_000_000, "set replaces remaining allowance");
        // Expiry boundary: valid strictly before expiry.
        uint256 expiry = block.timestamp + 100;
        vm.prank(alice); vault.setOperatorAllowance(10_000_000, expiry);
        vm.warp(expiry - 1);
        vm.prank(operator); vault.preCharge(alice, keyId, 1_000_000, keccak256("exp-1"));
        eq(vault.allowanceRemaining(alice), 9_000_000, "decremented before expiry");
        vm.warp(expiry);
        eq(vault.allowanceRemaining(alice), 0, "expired allowance spends as 0");
        (uint256 stored, uint256 storedExpiry) = vault.operatorAllowance(alice);
        eq(stored, 9_000_000, "stored amount remains for inspection");
        eq(storedExpiry, expiry, "stored expiry");
        vm.prank(operator); vm.expectRevert(VeltaVaultV2.AllowanceExpired.selector);
        vault.preCharge(alice, keyId, 1, keccak256("exp-2"));
        // Revoke is instant for future charges and reports the grant.
        vm.expectEmit(true, false, false, true, address(vault));
        emit AllowanceRevoked(alice, 9_000_000, expiry);
        vm.prank(alice); vault.revokeOperatorAllowance();
        (stored, storedExpiry) = vault.operatorAllowance(alice);
        eq(stored, 0, "revoked amount");
        eq(storedExpiry, 0, "revoked expiry");
        vm.prank(operator); vm.expectRevert(VeltaVaultV2.AllowanceExpired.selector);
        vault.preCharge(alice, keyId, 1, keccak256("exp-3"));
        // But the hold taken while authorised still settles within its
        // own hour, even though the allowance has expired/been revoked.
        vm.prank(operator); vault.settle(keccak256("exp-1"), 400_000, keccak256("m"), keccak256("p"));
        eq(vault.balances(alice), 49_600_000, "existing hold settled after allowance revoke");
        eq(vault.operatorBalance(), 400_000, "settled cost");
        // Re-granting re-enables charging.
        _allow(alice, 1_000_000);
        vm.prank(operator); vault.preCharge(alice, keyId, 1_000_000, keccak256("exp-4"));
        _invariant();
    }

    // --- C-H1: per-user daily cap, fresh-keyId exploit regression ---
    function testFreshKeyIdCannotBypassPerUserCap() public {
        vm.prank(owner); vault.setDailyCapPerUser(2_000_000); // the default
        _deposit(alice, 100_000_000);
        _deposit(bob, 100_000_000);
        _allow(alice, 100_000_000);
        _allow(bob, 100_000_000);
        bytes32 key1 = keccak256("key-1");
        bytes32 key2 = keccak256("key-2");
        vm.prank(operator); vault.preCharge(alice, key1, 1_200_000, keccak256("cap-1"));
        vm.prank(operator); vault.preCharge(alice, key2, 800_000, keccak256("cap-2"));
        eq(vault.spentTodayByUser(alice), 2_000_000, "per-user total across keys");
        eq(vault.spentTodayByUserKey(alice, key1), 1_200_000, "user+key subtotal 1");
        eq(vault.spentTodayByUserKey(alice, key2), 800_000, "user+key subtotal 2");
        // THE v1 EXPLOIT: a fresh keyId must not reset the cap.
        vm.prank(operator); vm.expectRevert(VeltaVaultV2.UserDailyCapExceeded.selector);
        vault.preCharge(alice, keccak256("fresh-key-3"), 1, keccak256("cap-3"));
        vm.prank(operator); vm.expectRevert(VeltaVaultV2.UserDailyCapExceeded.selector);
        vault.preCharge(alice, keccak256("fresh-key-4"), 2_000_000, keccak256("cap-4"));
        vm.prank(operator); vm.expectRevert(VeltaVaultV2.UserDailyCapExceeded.selector);
        vault.preCharge(alice, key1, 1, keccak256("cap-5")); // same key also capped
        // Refund does not restore cap within the day (no cycling), and
        // a fresh key after the refund still fails.
        vm.prank(operator); vault.refund(keccak256("cap-1"));
        eq(vault.balances(alice), 99_200_000, "refund returned to balance");
        eq(vault.spentTodayByUser(alice), 2_000_000, "gross cap spend unchanged by refund");
        vm.prank(operator); vm.expectRevert(VeltaVaultV2.UserDailyCapExceeded.selector);
        vault.preCharge(alice, keccak256("fresh-key-5"), 1, keccak256("cap-6"));
        // The cap is per user, not per keyId globally: bob can use the
        // very same keyId alice exhausted, up to bob's own cap.
        vm.prank(operator); vault.preCharge(bob, key1, 2_000_000, keccak256("cap-7"));
        eq(vault.spentTodayByUser(bob), 2_000_000, "bob has his own cap");
        eq(vault.spentTodayByUserKey(bob, key1), 2_000_000, "bob+key1 separate from alice+key1");
        // Next UTC day resets the window.
        vm.warp((block.timestamp / 86400 + 1) * 86400 + 1);
        eq(vault.spentTodayByUser(alice), 0, "reset next day");
        vm.prank(operator); vault.preCharge(alice, keccak256("fresh-key-6"), 2_000_000, keccak256("cap-8"));
        eq(vault.allowanceRemaining(alice), 96_000_000, "allowance decremented gross across days");
        _invariant();
    }

    function testDailyCapAdminAndMidDayChange() public {
        _deposit(alice, 100_000_000);
        _allow(alice, 100_000_000);
        bytes32 keyId = keccak256("key-1");
        vm.prank(owner); vm.expectRevert(VeltaVaultV2.DailyCapTooHigh.selector);
        vault.setDailyCapPerUser(100_000_001); // hard max 100 USDG
        vm.prank(alice); vm.expectRevert(); vault.setDailyCapPerUser(1);
        vm.prank(operator); vault.preCharge(alice, keyId, 50_000_000, keccak256("adm-1")); // cap is max in setUp
        // Lowering the cap below today's spend blocks further charges;
        // existing holds are unaffected.
        vm.prank(owner); vault.setDailyCapPerUser(2_000_000);
        vm.prank(operator); vm.expectRevert(VeltaVaultV2.UserDailyCapExceeded.selector);
        vault.preCharge(alice, keccak256("fresh"), 1, keccak256("adm-2"));
        vm.prank(operator); vault.settle(keccak256("adm-1"), 1_000_000, keccak256("m"), keccak256("p"));
        // Raising it again re-opens room, but the allowance still bounds.
        vm.prank(owner); vault.setDailyCapPerUser(100_000_000);
        vm.prank(operator); vault.preCharge(alice, keyId, 1_000_000, keccak256("adm-3"));
        eq(vault.allowanceRemaining(alice), 49_000_000, "allowance bound survives cap changes");
        // Zero cap blocks all pre-charges.
        vm.prank(owner); vault.setDailyCapPerUser(0);
        vm.prank(operator); vm.expectRevert(VeltaVaultV2.UserDailyCapExceeded.selector);
        vault.preCharge(alice, keccak256("fresh-2"), 1, keccak256("adm-4"));
        _invariant();
    }

    function testOwnerAsOperatorStillBoundedByAllowanceAndCap() public {
        _deposit(alice, 50_000_000);
        // Owner installs itself as operator (the C-H1 escalation path).
        vm.prank(owner); vault.proposeOperator(owner);
        vm.prank(owner); vault.acceptOperator();
        require(vault.operator() == owner, "owner is operator");
        // Still cannot charge without the user's grant.
        vm.prank(owner); vm.expectRevert(VeltaVaultV2.AllowanceExpired.selector);
        vault.preCharge(alice, keccak256("k"), 1, keccak256("own-1"));
        _allow(alice, 3_000_000);
        vm.prank(owner); vm.expectRevert(VeltaVaultV2.AllowanceInsufficient.selector);
        vault.preCharge(alice, keccak256("k"), 4_000_000, keccak256("own-2"));
        vm.prank(owner); vault.preCharge(alice, keccak256("k"), 3_000_000, keccak256("own-3"));
        // Even with a fresh large grant, the per-user cap binds the
        // owner-operator, fresh keyIds included.
        _allow(alice, 100_000_000);
        vm.prank(owner); vault.setDailyCapPerUser(2_000_000);
        vm.prank(owner); vm.expectRevert(VeltaVaultV2.UserDailyCapExceeded.selector);
        vault.preCharge(alice, keccak256("fresh"), 1, keccak256("own-4"));
        _invariant();
    }

    // --- Pre-charge / settle / refund flow ---
    function testPreChargeSettlePartialRefund() public {
        _deposit(alice, 100_000_000);
        _allow(alice, 20_000_000);
        bytes32 callId = keccak256("call-1");
        bytes32 keyId = keccak256("key-1");
        uint256 t0 = block.timestamp;
        vm.expectEmit(true, true, true, true, address(vault));
        emit PreCharged(callId, alice, keyId, 5_000_000, t0 + 3600);
        vm.prank(operator); vault.preCharge(alice, keyId, 5_000_000, callId);
        eq(vault.balances(alice), 95_000_000, "held out of balance");
        eq(vault.totalHeld(), 5_000_000, "totalHeld");
        (address hu, uint64 expiresAt, VeltaVaultV2.HoldState hs, uint256 ha) = vault.held(callId);
        require(hu == alice && ha == 5_000_000 && hs == VeltaVaultV2.HoldState.Held, "hold recorded Held");
        eq(expiresAt, t0 + 3600, "hold expiry stored: +1 hour");
        bytes32 modelHash = keccak256("model-x");
        bytes32 promptHash = keccak256("prompt-hash-only");
        vm.expectEmit(true, true, false, true, address(vault));
        emit CallRecorded(callId, alice, modelHash, promptHash, 3_250_000, block.timestamp);
        vm.prank(operator); vault.settle(callId, 3_250_000, modelHash, promptHash);
        eq(vault.balances(alice), 96_750_000, "difference refunded to balance");
        eq(vault.operatorBalance(), 3_250_000, "actual cost to operator");
        eq(vault.totalHeld(), 0, "hold released");
        eq(vault.reserves(), vault.totalLiabilities(), "exact backing, no fee skim");
        vm.prank(operator); vm.expectRevert(); vault.settle(callId, 1, modelHash, promptHash);
        vm.prank(operator); vm.expectRevert(); vault.refund(callId);
        vm.prank(operator); vm.expectRevert(); vault.preCharge(alice, keyId, 1, callId);
        _invariant();
    }

    function testRefundFullAndSettleGuards() public {
        _deposit(alice, 50_000_000);
        _allow(alice, 50_000_000);
        bytes32 keyId = keccak256("key-1");
        bytes32 c1 = keccak256("call-refund");
        vm.prank(operator); vault.preCharge(alice, keyId, 8_000_000, c1);
        vm.prank(operator); vault.refund(c1);
        eq(vault.balances(alice), 50_000_000, "full refund");
        eq(vault.operatorBalance(), 0, "nothing settled");
        vm.prank(operator); vm.expectRevert(); vault.refund(c1); // double refund
        bytes32 c2 = keccak256("call-guards");
        vm.prank(operator); vault.preCharge(alice, keyId, 4_000_000, c2);
        vm.prank(operator); vm.expectRevert();
        vault.settle(c2, 4_000_001, keccak256("m"), keccak256("p")); // actual > held
        vm.prank(operator); vm.expectRevert(); vault.settle(c2, 1, bytes32(0), keccak256("p"));
        vm.prank(operator); vm.expectRevert(); vault.settle(keccak256("unknown"), 1, keccak256("m"), keccak256("p"));
        vm.prank(operator); vm.expectRevert(); vault.refund(keccak256("unknown"));
        vm.prank(operator); vault.settle(c2, 4_000_000, keccak256("m"), keccak256("p")); // exact
        eq(vault.operatorBalance(), 4_000_000, "exact settle");
        bytes32 c3 = keccak256("call-zero");
        vm.prank(operator); vault.preCharge(alice, keyId, 2_000_000, c3);
        vm.prank(operator); vault.settle(c3, 0, keccak256("m"), keccak256("p")); // zero cost
        eq(vault.balances(alice), 46_000_000, "zero-cost settle refunds all");
        _invariant();
    }

    function testPreChargeGuardsAndNonOperator() public {
        _deposit(alice, 10_000_000);
        _allow(alice, 20_000_000);
        bytes32 keyId = keccak256("key-1");
        vm.prank(alice); vm.expectRevert(); vault.preCharge(alice, keyId, 1, keccak256("c")); // not operator
        vm.prank(owner); vm.expectRevert(); vault.preCharge(alice, keyId, 1, keccak256("c")); // owner is not operator
        vm.prank(operator); vm.expectRevert(); vault.preCharge(address(0), keyId, 1, keccak256("c"));
        vm.prank(operator); vm.expectRevert(); vault.preCharge(alice, bytes32(0), 1, keccak256("c"));
        vm.prank(operator); vm.expectRevert(); vault.preCharge(alice, keyId, 1, bytes32(0));
        vm.prank(operator); vm.expectRevert(); vault.preCharge(alice, keyId, 0, keccak256("c"));
        vm.prank(operator); vm.expectRevert(); vault.preCharge(alice, keyId, 10_000_001, keccak256("c")); // > balance
        vm.prank(alice); vm.expectRevert(); vault.settle(keccak256("c"), 0, keccak256("m"), keccak256("p"));
        vm.prank(alice); vm.expectRevert(); vault.refund(keccak256("c"));
        eq(vault.allowanceRemaining(alice), 20_000_000, "failed charges consumed no allowance");
    }

    // --- C-H2: hold expiry / reclaim ---
    function testHoldExpiryReclaimByThirdPartyAndSettleReverts() public {
        _deposit(alice, 50_000_000);
        _allow(alice, 20_000_000);
        bytes32 keyId = keccak256("key-1");
        bytes32 callId = keccak256("expire-1");
        uint256 t0 = block.timestamp;
        vm.prank(operator); vault.preCharge(alice, keyId, 5_000_000, callId);
        // Before expiry: reclaim reverts, whoever calls it.
        vm.prank(carol); vm.expectRevert(VeltaVaultV2.HoldNotExpired.selector);
        vault.reclaimExpired(callId);
        vm.warp(t0 + 3599);
        vm.prank(alice); vm.expectRevert(VeltaVaultV2.HoldNotExpired.selector);
        vault.reclaimExpired(callId);
        // At expiry exactly: settle is dead, reclaim is live.
        vm.warp(t0 + 3600);
        vm.prank(operator); vm.expectRevert(VeltaVaultV2.HoldExpired.selector);
        vault.settle(callId, 1, keccak256("m"), keccak256("p"));
        uint256 carolWallet = usdg.balanceOf(carol);
        vm.expectEmit(true, true, true, true, address(vault));
        emit HoldReclaimed(callId, alice, carol, 5_000_000);
        vm.prank(carol); vault.reclaimExpired(callId); // third party, no role at all
        eq(vault.balances(alice), 50_000_000, "full hold back to user balance");
        eq(usdg.balanceOf(carol), carolWallet, "reclaimer gets nothing");
        eq(vault.totalHeld(), 0, "hold released");
        (,, VeltaVaultV2.HoldState hs,) = vault.held(callId);
        require(hs == VeltaVaultV2.HoldState.Reclaimed, "state Reclaimed");
        eq(vault.allowanceRemaining(alice), 15_000_000, "reclaim does not restore allowance");
        eq(vault.spentTodayByUser(alice), 5_000_000, "reclaim does not restore daily cap");
        // Terminal: no double reclaim, no refund/settle after, no callId reuse.
        vm.prank(carol); vm.expectRevert(); vault.reclaimExpired(callId);
        vm.prank(operator); vm.expectRevert(); vault.refund(callId);
        vm.prank(operator); vm.expectRevert(); vault.settle(callId, 1, keccak256("m"), keccak256("p"));
        vm.prank(operator); vm.expectRevert(); vault.preCharge(alice, keyId, 1, callId);
        vm.expectRevert(); vault.reclaimExpired(keccak256("unknown"));
        // Refund after expiry is allowed (it also returns everything).
        bytes32 c2 = keccak256("expire-2");
        vm.prank(operator); vault.preCharge(alice, keyId, 4_000_000, c2);
        vm.warp(block.timestamp + 3600);
        vm.prank(operator); vault.refund(c2);
        eq(vault.balances(alice), 50_000_000, "refund after expiry returns full hold");
        eq(vault.allowanceRemaining(alice), 11_000_000, "allowance gross through refund");
        // Settle one second before expiry still works.
        bytes32 c3 = keccak256("expire-3");
        uint256 t3 = block.timestamp;
        vm.prank(operator); vault.preCharge(alice, keyId, 3_000_000, c3);
        vm.warp(t3 + 3599);
        vm.prank(operator); vault.settle(c3, 1_000_000, keccak256("m"), keccak256("p"));
        eq(vault.operatorBalance(), 1_000_000, "settle inside the hour");
        _invariant();
    }

    // --- Kill switch scope ---
    function testKillSwitchOnlyBlocksDepositAndPreCharge() public {
        address signer = vm.addr(alicePk);
        usdg.mint(signer, 100_000_000);
        _deposit(signer, 50_000_000);
        _allow(signer, 20_000_000);
        bytes32 keyId = keccak256("key-1");
        vm.prank(operator); vault.preCharge(signer, keyId, 5_000_000, keccak256("kill-settle"));
        vm.prank(operator); vault.preCharge(signer, keyId, 4_000_000, keccak256("kill-refund"));
        vm.prank(operator); vault.preCharge(signer, keyId, 3_000_000, keccak256("kill-reclaim"));
        eq(vault.balances(signer), 38_000_000, "three holds open");
        vm.prank(alice); vm.expectRevert(); vault.setKillSwitch(true); // non-owner
        vm.prank(owner); vault.setKillSwitch(true);
        // Blocked: deposit and preCharge only.
        vm.prank(signer); usdg.approve(address(vault), 1_000_000);
        vm.prank(signer); vm.expectRevert(VeltaVaultV2.Killed.selector); vault.deposit(1_000_000);
        vm.prank(operator); vm.expectRevert(VeltaVaultV2.Killed.selector);
        vault.preCharge(signer, keyId, 1, keccak256("kill-new"));
        // Settle is ALLOWED during kill (deliberate v2 change): existing
        // holds complete instead of stranding until expiry.
        vm.prank(operator); vault.settle(keccak256("kill-settle"), 2_000_000, keccak256("m"), keccak256("p"));
        eq(vault.balances(signer), 41_000_000, "settle during kill, difference back");
        eq(vault.operatorBalance(), 2_000_000, "settled during kill");
        // Refund allowed.
        vm.prank(operator); vault.refund(keccak256("kill-refund"));
        eq(vault.balances(signer), 45_000_000, "refund during kill");
        // Reclaim allowed once expired.
        vm.warp(block.timestamp + 3600);
        vm.prank(carol); vault.reclaimExpired(keccak256("kill-reclaim"));
        eq(vault.balances(signer), 48_000_000, "reclaim during kill");
        eq(vault.totalHeld(), 0, "no holds stranded by kill");
        // Withdraw and signed withdraw allowed.
        vm.prank(signer); vault.withdraw(10_000_000);
        uint256 deadline = block.timestamp + 3600;
        bytes memory sig = _sign(alicePk, _digest(signer, carol, 7_000_000, 0, deadline));
        vault.withdrawWithSig(signer, carol, 7_000_000, 0, deadline, sig);
        eq(usdg.balanceOf(carol), 7_000_000, "signed withdraw during kill");
        eq(vault.balances(signer), 31_000_000, "balance after withdrawals");
        // Nonce cancel and allowance changes allowed.
        vm.prank(signer); vault.cancelWithdrawNonce();
        eq(vault.nonces(signer), 2, "cancel nonce during kill");
        _allow(signer, 6_000_000);
        eq(vault.allowanceRemaining(signer), 6_000_000, "set allowance during kill");
        vm.prank(signer); vault.revokeOperatorAllowance();
        eq(vault.allowanceRemaining(signer), 0, "revoke allowance during kill");
        // Owner can still withdraw settled costs.
        vm.prank(owner); vault.withdrawOperator(bob, 2_000_000);
        eq(vault.operatorBalance(), 0, "withdrawOperator during kill");
        // Kill off restores deposit + preCharge.
        vm.prank(owner); vault.setKillSwitch(false);
        _deposit(signer, 1_000_000);
        _allow(signer, 5_000_000);
        vm.prank(operator); vault.preCharge(signer, keyId, 1_000_000, keccak256("kill-after"));
        _invariant();
    }

    // --- C-M1: cancel withdraw nonce ---
    function testCancelWithdrawNonceInvalidatesSignedWithdraw() public {
        address signer = _fundSigner();
        uint256 deadline = block.timestamp + 3600;
        bytes memory sig = _sign(alicePk, _digest(signer, carol, 10_000_000, 0, deadline));
        vm.expectEmit(true, false, false, true, address(vault));
        emit NonceCancelled(signer, 0, 1);
        vm.prank(signer); vault.cancelWithdrawNonce();
        eq(vault.nonces(signer), 1, "nonce bumped");
        vm.expectRevert(VeltaVaultV2.BadNonce.selector);
        vault.withdrawWithSig(signer, carol, 10_000_000, 0, deadline, sig); // leaked sig now dead
        // Someone else cancelling does not touch the signer's nonce.
        vm.prank(bob); vault.cancelWithdrawNonce();
        eq(vault.nonces(bob), 1, "bob bumped his own");
        eq(vault.nonces(signer), 1, "signer unaffected");
        // A fresh signature at the new nonce works.
        bytes memory sig2 = _sign(alicePk, _digest(signer, carol, 10_000_000, 1, deadline));
        vault.withdrawWithSig(signer, carol, 10_000_000, 1, deadline, sig2);
        eq(usdg.balanceOf(carol), 10_000_000, "paid under new nonce");
        eq(vault.nonces(signer), 2, "nonce consumed");
        vm.prank(signer); vault.cancelWithdrawNonce();
        eq(vault.nonces(signer), 3, "cancel again bumps again");
        _invariant();
    }

    // --- C-M3: instant operator revoke ---
    function testRevokeOperatorInstantAndRecovery() public {
        _deposit(alice, 50_000_000);
        _allow(alice, 30_000_000);
        bytes32 keyId = keccak256("key-1");
        bytes32 callId = keccak256("revoke-1");
        uint256 t0 = block.timestamp;
        vm.prank(operator); vault.preCharge(alice, keyId, 5_000_000, callId);
        vm.prank(owner); vault.proposeOperator(carol); // pending successor exists
        vm.prank(alice); vm.expectRevert(); vault.revokeOperator(); // non-owner
        vm.expectEmit(true, true, false, true, address(vault));
        emit OperatorTransferStarted(operator, address(0)); // pending cleared, in events
        vm.expectEmit(true, false, false, true, address(vault));
        emit OperatorRevoked(operator);
        vm.prank(owner); vault.revokeOperator();
        require(vault.operator() == address(0), "operator zeroed instantly");
        require(vault.pendingOperator() == address(0), "pending proposal cleared");
        vm.prank(carol); vm.expectRevert(); vault.acceptOperator(); // cleared proposal cannot accept
        // Pre-charge/settle/refund are impossible for everyone now,
        // including the revoked operator. Refund being blocked is the
        // known cost; expiry + reclaim releases the hold.
        vm.prank(operator); vm.expectRevert(); vault.preCharge(alice, keyId, 1, keccak256("revoke-2"));
        vm.prank(operator); vm.expectRevert(); vault.settle(callId, 1, keccak256("m"), keccak256("p"));
        vm.prank(operator); vm.expectRevert(); vault.refund(callId);
        vm.prank(owner); vm.expectRevert(); vault.settle(callId, 1, keccak256("m"), keccak256("p"));
        // Withdraw stays open; reclaim opens at expiry.
        vm.prank(alice); vault.withdraw(10_000_000);
        eq(vault.balances(alice), 35_000_000, "withdraw after revoke");
        vm.prank(bob); vm.expectRevert(VeltaVaultV2.HoldNotExpired.selector);
        vault.reclaimExpired(callId);
        vm.warp(t0 + 3600);
        vm.prank(bob); vault.reclaimExpired(callId);
        eq(vault.balances(alice), 40_000_000, "hold reclaimed after revoke + expiry");
        // Double revoke reverts rather than emitting a misleading event.
        vm.prank(owner); vm.expectRevert(VeltaVaultV2.NoOperatorToRevoke.selector);
        vault.revokeOperator();
        // Recovery: propose + accept installs a successor who can bill
        // again within the user's existing allowance.
        vm.prank(owner); vault.proposeOperator(carol);
        vm.prank(carol); vault.acceptOperator();
        require(vault.operator() == carol, "successor installed");
        vm.prank(operator); vm.expectRevert(); vault.preCharge(alice, keyId, 1, keccak256("revoke-3"));
        vm.prank(carol); vault.preCharge(alice, keyId, 4_000_000, keccak256("revoke-4"));
        vm.prank(carol); vault.settle(keccak256("revoke-4"), 1_000_000, keccak256("m"), keccak256("p"));
        eq(vault.operatorBalance(), 1_000_000, "successor settled");
        _invariant();
    }

    // --- Signed withdraw ---
    function _fundSigner() private returns (address signer) {
        signer = vm.addr(alicePk);
        usdg.mint(signer, 100_000_000);
        _deposit(signer, 50_000_000);
    }

    function testWithdrawWithSigRelayerAndReplay() public {
        address signer = _fundSigner();
        uint256 deadline = block.timestamp + 3600;
        bytes memory sig = _sign(alicePk, _digest(signer, carol, 12_000_000, 0, deadline));
        vm.prank(bob); vault.withdrawWithSig(signer, carol, 12_000_000, 0, deadline, sig); // relayer
        eq(usdg.balanceOf(carol), 12_000_000, "paid to signed recipient");
        eq(vault.balances(signer), 38_000_000, "debited");
        eq(vault.nonces(signer), 1, "nonce consumed");
        vm.expectRevert(); vault.withdrawWithSig(signer, carol, 12_000_000, 0, deadline, sig); // replay
        bytes memory sig2 = _sign(alicePk, _digest(signer, signer, 1_000_000, 1, block.timestamp));
        vault.withdrawWithSig(signer, signer, 1_000_000, 1, block.timestamp, sig2); // deadline == now valid
        _invariant();
    }

    function testWithdrawWithSigExpiredWrongSignerTampered() public {
        address signer = _fundSigner();
        uint256 deadline = block.timestamp + 3600;
        bytes memory expired = _sign(alicePk, _digest(signer, carol, 1_000_000, 0, block.timestamp - 1));
        vm.expectRevert(); vault.withdrawWithSig(signer, carol, 1_000_000, 0, block.timestamp - 1, expired);
        bytes memory wrong = _sign(bobPk, _digest(signer, carol, 1_000_000, 0, deadline));
        vm.expectRevert(); vault.withdrawWithSig(signer, carol, 1_000_000, 0, deadline, wrong);
        bytes memory good = _sign(alicePk, _digest(signer, carol, 1_000_000, 0, deadline));
        vm.expectRevert(); vault.withdrawWithSig(signer, carol, 2_000_000, 0, deadline, good); // tampered amount
        vm.expectRevert(); vault.withdrawWithSig(signer, bob, 1_000_000, 0, deadline, good); // tampered recipient
        vm.expectRevert(); vault.withdrawWithSig(signer, carol, 1_000_000, 1, deadline, good); // nonce gap
        vm.expectRevert(); vault.withdrawWithSig(signer, carol, 1_000_000, 0, deadline, hex"1234"); // bad length
        eq(vault.nonces(signer), 0, "no failed attempt consumed the nonce");
        eq(vault.balances(signer), 50_000_000, "nothing moved");
    }

    function testWithdrawWithSigV1DomainAndMalleableRejected() public {
        address signer = _fundSigner();
        uint256 deadline = block.timestamp + 3600;
        // A v1-domain (version "1") signature must never verify on v2.
        bytes memory v1Sig = _sign(alicePk, _digestVersion("1", signer, carol, 1_000_000, 0, deadline));
        vm.expectRevert(VeltaVaultV2.BadSignature.selector);
        vault.withdrawWithSig(signer, carol, 1_000_000, 0, deadline, v1Sig);
        // Malleable high-s twin must be rejected.
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(alicePk, _digest(signer, carol, 1_000_000, 0, deadline));
        uint256 n = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;
        bytes memory malleable = abi.encodePacked(r, bytes32(n - uint256(s)), v == 27 ? uint8(28) : uint8(27));
        vm.expectRevert(); vault.withdrawWithSig(signer, carol, 1_000_000, 0, deadline, malleable);
        bytes memory badV = abi.encodePacked(r, s, uint8(26));
        vm.expectRevert(); vault.withdrawWithSig(signer, carol, 1_000_000, 0, deadline, badV);
        eq(vault.nonces(signer), 0, "no failed attempt consumed the nonce");
        eq(vault.balances(signer), 50_000_000, "nothing moved");
    }

    // --- Operator withdrawal / admin rotation ---
    function testWithdrawOperatorOnlySettledBounded() public {
        _deposit(alice, 50_000_000);
        _allow(alice, 20_000_000);
        bytes32 callId = keccak256("op-call");
        vm.prank(operator); vault.preCharge(alice, keccak256("key-1"), 10_000_000, callId);
        vm.prank(owner); vm.expectRevert(); vault.withdrawOperator(owner, 1); // held is not operator's
        vm.prank(operator); vault.settle(callId, 4_000_000, keccak256("m"), keccak256("p"));
        vm.prank(operator); vm.expectRevert(); vault.withdrawOperator(operator, 1); // operator cannot pay itself
        vm.prank(owner); vm.expectRevert(); vault.withdrawOperator(address(0), 1);
        vm.prank(owner); vm.expectRevert(); vault.withdrawOperator(address(vault), 1);
        vm.prank(owner); vm.expectRevert(); vault.withdrawOperator(carol, 4_000_001); // bounded by operatorBalance
        vm.prank(owner); vault.withdrawOperator(carol, 4_000_000);
        eq(usdg.balanceOf(carol), 4_000_000, "settled costs to named address");
        eq(vault.operatorBalance(), 0, "drained exactly");
        eq(vault.reserves(), vault.totalLiabilities(), "user backing untouched");
        _invariant();
    }

    function testOwnerAndOperatorTwoStepRotation() public {
        _deposit(alice, 10_000_000);
        _allow(alice, 10_000_000);
        vm.prank(alice); vm.expectRevert(); vault.proposeOwner(bob);
        vm.prank(owner); vm.expectRevert(); vault.proposeOwner(owner); // same
        vm.prank(owner); vm.expectRevert(); vault.proposeOwner(address(0));
        vm.prank(owner); vault.proposeOwner(bob);
        vm.prank(alice); vm.expectRevert(); vault.acceptOwnership();
        vm.prank(owner); vault.cancelOwnershipTransfer();
        vm.prank(bob); vm.expectRevert(); vault.acceptOwnership(); // cancelled
        vm.prank(owner); vault.proposeOwner(bob);
        vm.prank(bob); vault.acceptOwnership();
        require(vault.owner() == bob, "owner rotated");
        vm.prank(owner); vm.expectRevert(); vault.setKillSwitch(true); // old owner powerless
        vm.prank(owner); vm.expectRevert(); vault.revokeOperator(); // old owner cannot revoke either
        // Operator rotation by new owner; old operator keeps rights
        // until accept (revokeOperator is the instant alternative).
        vm.prank(bob); vault.proposeOperator(carol);
        vm.prank(operator); vault.preCharge(alice, keccak256("key-1"), 1_000_000, keccak256("rot-1"));
        vm.prank(carol); vm.expectRevert(); vault.preCharge(alice, keccak256("key-1"), 1, keccak256("rot-2"));
        vm.prank(carol); vault.acceptOperator();
        require(vault.operator() == carol, "operator rotated");
        vm.prank(operator); vm.expectRevert(); vault.refund(keccak256("rot-1")); // old operator powerless
        vm.prank(carol); vault.refund(keccak256("rot-1"));
        vm.prank(bob); vm.expectRevert(); vault.cancelOperatorProposal(); // none pending
        _invariant();
    }

    function testReentrantUnderlyingBlocked() public {
        ReentrantVaultV2USDG evil = new ReentrantVaultV2USDG();
        VeltaVaultV2 v = new VeltaVaultV2(address(evil), owner, operator);
        evil.mint(alice, 20_000_000);
        evil.arm(v, 1);
        vm.prank(alice); evil.approve(address(v), 10_000_000);
        vm.prank(alice); vm.expectRevert(); v.deposit(10_000_000);
        eq(v.totalBalances(), 0, "nothing credited");
        evil.arm(v, 0);
        vm.prank(alice); v.deposit(10_000_000);
        evil.arm(v, 2);
        vm.prank(alice); vm.expectRevert(); v.withdraw(5_000_000);
        eq(v.balances(alice), 10_000_000, "ledger intact after reentry attempt");
        evil.arm(v, 0);
        vm.prank(alice); v.withdraw(10_000_000);
        eq(evil.balanceOf(alice), 20_000_000, "whole again");
    }

    // --- Fuzz ---
    function testFuzzDepositPreChargeSettleWithdraw(uint256 dep, uint256 hold, uint256 actual, uint256 wd) public {
        dep = 1 + (dep % 90_000_000); // within the 100 USDG/day cap set in setUp
        _deposit(alice, dep);
        _allow(alice, dep);
        hold = hold % (dep + 1);
        uint256 settled;
        if (hold > 0) {
            bytes32 callId = keccak256("fuzz-call");
            vm.prank(operator); vault.preCharge(alice, keccak256("fuzz-key"), hold, callId);
            eq(vault.allowanceRemaining(alice), dep - hold, "allowance decremented gross");
            settled = actual % (hold + 1);
            vm.prank(operator); vault.settle(callId, settled, keccak256("m"), keccak256("p"));
        }
        uint256 bal = dep - settled;
        eq(vault.balances(alice), bal, "balance arithmetic");
        eq(vault.operatorBalance(), settled, "operator arithmetic");
        wd = wd % (bal + 1);
        if (wd > 0) { vm.prank(alice); vault.withdraw(wd); }
        eq(vault.reserves(), vault.totalLiabilities(), "exact backing");
        _invariant();
    }

    function testFuzzFreshKeyCannotBypassCap(uint256 firstRaw, uint256 attemptRaw) public {
        vm.prank(owner); vault.setDailyCapPerUser(2_000_000);
        _deposit(alice, 10_000_000);
        _allow(alice, 10_000_000);
        uint256 first = firstRaw % 2_000_001; // 0..cap
        if (first > 0) {
            vm.prank(operator); vault.preCharge(alice, keccak256("key-a"), first, keccak256("fz-cap-1"));
        }
        uint256 remaining = 2_000_000 - first;
        uint256 attempt = remaining + 1 + (attemptRaw % 1_000_000); // always over the cap room
        vm.prank(operator); vm.expectRevert(VeltaVaultV2.UserDailyCapExceeded.selector);
        vault.preCharge(alice, keccak256("brand-new-key"), attempt, keccak256("fz-cap-2"));
        eq(vault.spentTodayByUser(alice), first, "failed fresh-key charge spent nothing");
        if (remaining > 0) {
            vm.prank(operator);
            vault.preCharge(alice, keccak256("another-fresh-key"), remaining, keccak256("fz-cap-3"));
            eq(vault.spentTodayByUser(alice), 2_000_000, "exactly at cap across fresh keys");
        }
        _invariant();
    }

    function testFuzzAllowanceBoundsPreCharge(uint256 allowanceRaw, uint256 attemptRaw) public {
        _deposit(alice, 100_000_000);
        uint256 grant = allowanceRaw % 50_000_000;
        vm.prank(alice); vault.setOperatorAllowance(grant, block.timestamp + 7 days);
        uint256 attempt = grant + 1 + (attemptRaw % 10_000_000); // always over the grant
        vm.prank(operator); vm.expectRevert(VeltaVaultV2.AllowanceInsufficient.selector);
        vault.preCharge(alice, keccak256("k"), attempt, keccak256("fz-allow-1"));
        eq(vault.allowanceRemaining(alice), grant, "grant untouched by failed charge");
        if (grant > 0) {
            vm.prank(operator); vault.preCharge(alice, keccak256("k"), grant, keccak256("fz-allow-2"));
            eq(vault.allowanceRemaining(alice), 0, "grant fully consumed gross");
        }
        _invariant();
    }

    function testFuzzHoldExpiryBoundary(uint256 deltaRaw) public {
        _deposit(alice, 10_000_000);
        _allow(alice, 10_000_000);
        uint256 t0 = block.timestamp;
        bytes32 callId = keccak256("fz-expire");
        vm.prank(operator); vault.preCharge(alice, keccak256("k"), 2_000_000, callId);
        uint256 delta = deltaRaw % 7201; // 0..2 hours
        vm.warp(t0 + delta);
        if (delta < 3600) {
            vm.prank(carol); vm.expectRevert(VeltaVaultV2.HoldNotExpired.selector);
            vault.reclaimExpired(callId);
            vm.prank(operator); vault.settle(callId, 1_000_000, keccak256("m"), keccak256("p"));
            eq(vault.operatorBalance(), 1_000_000, "settle inside window");
        } else {
            vm.prank(operator); vm.expectRevert(VeltaVaultV2.HoldExpired.selector);
            vault.settle(callId, 1_000_000, keccak256("m"), keccak256("p"));
            vm.prank(carol); vault.reclaimExpired(callId);
            eq(vault.balances(alice), 10_000_000, "reclaimed in full after expiry");
            eq(vault.operatorBalance(), 0, "expired hold never converts");
        }
        _invariant();
    }

    function testFuzzSignedWithdraw(uint256 amount) public {
        address signer = _fundSigner();
        amount = 1 + (amount % 50_000_000);
        uint256 deadline = block.timestamp + 3600;
        bytes memory sig = _sign(alicePk, _digest(signer, carol, amount, 0, deadline));
        vault.withdrawWithSig(signer, carol, amount, 0, deadline, sig);
        eq(usdg.balanceOf(carol), amount, "exact signed payout, no fee");
        eq(vault.balances(signer), 50_000_000 - amount, "exact debit");
        _invariant();
    }

    // --- Invariants (handler-driven) ---
    /// forge-config: default.invariant.runs = 32
    /// forge-config: default.invariant.depth = 64
    function invariant_backing() public view {
        require(vault.reserves() >= vault.totalLiabilities(), "reserves >= totalBalances+held+operatorBalance");
        require(vault.reserves() == vault.totalLiabilities(), "exact: no surplus/fee in handler flow");
    }

    /// forge-config: default.invariant.runs = 32
    /// forge-config: default.invariant.depth = 64
    function invariant_sumAccounting() public view {
        uint256 sum;
        for (uint256 i = 0; i < 3; i++) sum += vault.balances(handlerActors[i]);
        require(sum == vault.totalBalances(), "totalBalances == sum of actor balances");
        require(vault.totalHeld() == handler.ghostHeld(), "totalHeld == ghost held");
        require(vault.operatorBalance() == handler.ghostOperatorBalance(), "operatorBalance == ghost");
        require(
            vault.totalLiabilities() + handler.ghostUserWithdrawn() + handler.ghostOperatorWithdrawn()
                == handler.ghostDeposited(),
            "conservation: liabilities + paid out == deposited"
        );
    }

    /// forge-config: default.invariant.runs = 32
    /// forge-config: default.invariant.depth = 64
    function invariant_allowanceAndCapBounds() public view {
        uint256 remaining;
        for (uint256 i = 0; i < 3; i++) {
            remaining += vault.allowanceRemaining(handlerActors[i]);
            require(
                vault.spentTodayByUser(handlerActors[i]) <= vault.dailyCapPerUser(),
                "per-user daily cap never exceeded, fresh keys included"
            );
        }
        require(
            remaining + handler.ghostAllowanceSpent() == 3 * HANDLER_ALLOWANCE,
            "allowance only ever decreases by gross pre-charges"
        );
    }
}
