// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {VeltaVault} from "../src/VeltaVault.sol";

// Minimal cheatcode surface, so this package needs no downloaded deps.
interface VmVault {
    function prank(address) external;
    function warp(uint256) external;
    function expectRevert() external;
    function expectEmit(bool, bool, bool, bool, address) external;
    function sign(uint256, bytes32) external returns (uint8, bytes32, bytes32);
    function addr(uint256) external returns (address);
}

contract VaultMockUSDG {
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
contract ReentrantVaultUSDG {
    uint8 public decimals = 6;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    VeltaVault public target;
    uint8 public attackMode; // 1 = re-enter deposit on transferFrom, 2 = re-enter withdraw on transfer
    function mint(address to, uint256 v) external { balanceOf[to] += v; }
    function arm(VeltaVault t, uint8 mode) external { target = t; attackMode = mode; }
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
/// withdrawOperator across three actors, with ghost accounting.
contract VaultHandler {
    VmVault constant vm = VmVault(0x7109709ECfa91a80626fF3989D68f67F5b1DD12D);
    VeltaVault public vault;
    VaultMockUSDG public usdg;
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

    constructor(VeltaVault v, VaultMockUSDG u, address owner_, address operator_, address[3] memory actors_) {
        vault = v; usdg = u; owner = owner_; operator = operator_; actors = actors_;
    }

    function _actor(uint256 seed) private view returns (address) { return actors[seed % 3]; }
    function _bound(uint256 v) private pure returns (uint256) { return 1 + (v % 20_000_000); } // 1..20 USDG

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
        uint256 bal = vault.balances(a);
        if (bal == 0) return;
        amount = 1 + (amount % bal);
        if (amount > 20_000_000) amount = 20_000_000;
        bytes32 callId = bytes32(++callCounter + 1_000_000);
        bytes32 keyId = bytes32(callCounter); // fresh key per call: cap not the subject here
        vm.prank(operator); vault.preCharge(a, keyId, amount, callId);
        openCalls.push(callId);
        ghostHeld += amount;
    }

    function settle(uint256 seed, uint256 actual) external {
        if (openCalls.length == 0) return;
        uint256 i = seed % openCalls.length;
        bytes32 callId = openCalls[i];
        (, uint256 heldAmount,) = vault.held(callId);
        actual = actual % (heldAmount + 1);
        vm.prank(operator);
        vault.settle(callId, actual, keccak256("model"), keccak256("prompt"));
        openCalls[i] = openCalls[openCalls.length - 1];
        openCalls.pop();
        ghostHeld -= heldAmount;
        ghostOperatorBalance += actual;
    }

    function refund(uint256 seed) external {
        if (openCalls.length == 0) return;
        uint256 i = seed % openCalls.length;
        bytes32 callId = openCalls[i];
        (, uint256 heldAmount,) = vault.held(callId);
        vm.prank(operator); vault.refund(callId);
        openCalls[i] = openCalls[openCalls.length - 1];
        openCalls.pop();
        ghostHeld -= heldAmount;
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

contract VeltaVaultTest {
    VmVault constant vm = VmVault(0x7109709ECfa91a80626fF3989D68f67F5b1DD12D);
    address owner = address(0x01);
    address operator = address(0x02);
    address alice = address(0xA2);
    address bob = address(0xA3);
    address carol = address(0xA4);
    uint256 alicePk = 111111;
    uint256 bobPk = 222222;
    VaultMockUSDG usdg;
    VeltaVault vault;
    VaultHandler handler;
    address[3] handlerActors = [address(0xB1), address(0xB2), address(0xB3)];

    event Deposit(address indexed user, uint256 amount);
    event CallRecorded(
        bytes32 indexed callId, address indexed user, bytes32 modelHash, bytes32 promptHash, uint256 cost, uint256 timestamp
    );

    function setUp() public {
        usdg = new VaultMockUSDG();
        vault = new VeltaVault(address(usdg), owner, operator);
        usdg.mint(alice, 1_000_000_000);
        usdg.mint(bob, 1_000_000_000);
        for (uint256 i = 0; i < 3; i++) usdg.mint(handlerActors[i], 1_000_000_000_000);
        vm.prank(owner); vault.setDailyCapPerKey(1_000_000_000); // cap tested separately at default/lower
        handler = new VaultHandler(vault, usdg, owner, operator, handlerActors);
        vm.warp(1_700_100_000);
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
    function _invariant() private view {
        require(vault.reserves() >= vault.totalLiabilities(), "reserves >= liabilities");
    }
    function _digest(address user, address to, uint256 amount, uint256 nonce, uint256 deadline)
        private view returns (bytes32)
    {
        // Independently computed EIP-712 digest (not via vault.hashWithdraw).
        bytes32 domainSep = keccak256(abi.encode(
            keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
            keccak256(bytes("VeltaVault")), keccak256(bytes("1")), block.chainid, address(vault)));
        require(domainSep == vault.DOMAIN_SEPARATOR(), "domain separator matches independent computation");
        bytes32 structHash = keccak256(abi.encode(
            keccak256("Withdraw(address user,address to,uint256 amount,uint256 nonce,uint256 deadline)"),
            user, to, amount, nonce, deadline));
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", domainSep, structHash));
        require(digest == vault.hashWithdraw(user, to, amount, nonce, deadline), "hashWithdraw matches");
        return digest;
    }
    function _sign(uint256 pk, bytes32 digest) private returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
        return abi.encodePacked(r, s, v);
    }

    // --- Constructor / defaults ---
    function testConstructorGuardsAndDefaults() public {
        vm.expectRevert(); new VeltaVault(address(0), owner, operator);
        vm.expectRevert(); new VeltaVault(alice, owner, operator); // underlying has no code
        vm.expectRevert(); new VeltaVault(address(usdg), address(0), operator);
        vm.expectRevert(); new VeltaVault(address(usdg), owner, address(0));
        VaultMockUSDG wrong = new VaultMockUSDG(); wrong.setDecimals(18);
        vm.expectRevert(); new VeltaVault(address(wrong), owner, operator);
        VeltaVault fresh = new VeltaVault(address(usdg), owner, operator);
        eq(fresh.dailyCapPerKey(), 10_000_000, "default cap 10 USDG");
        require(!fresh.killSwitch(), "kill off by default");
        require(fresh.owner() == owner && fresh.operator() == operator, "roles set");
        eq(fresh.totalLiabilities(), 0, "empty");
    }

    // --- Deposit / withdraw ---
    function testDepositWithdrawExactNoFee() public {
        vm.prank(alice); usdg.approve(address(vault), 100_000_000);
        vm.expectEmit(true, false, false, true, address(vault));
        emit Deposit(alice, 100_000_000);
        vm.prank(alice); eq(vault.deposit(100_000_000), 100_000_000, "credited in full, no fee");
        eq(vault.balances(alice), 100_000_000, "ledger");
        eq(vault.totalBalances(), 100_000_000, "total");
        eq(vault.reserves(), 100_000_000, "reserves");
        uint256 before = usdg.balanceOf(alice);
        vm.prank(alice); vault.withdraw(40_000_000);
        eq(usdg.balanceOf(alice), before + 40_000_000, "paid in full, no fee");
        eq(vault.balances(alice), 60_000_000, "ledger after");
        _invariant();
        vm.expectRevert(); vault.deposit(0);
        vm.prank(alice); vm.expectRevert(); vault.withdraw(0);
        vm.prank(alice); vm.expectRevert(); vault.withdraw(60_000_001);
        vm.prank(bob); vm.expectRevert(); vault.withdraw(1); // bob has wallet USDG but no ledger balance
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
        vm.prank(owner); vm.expectRevert(); vault.withdrawOperator(owner, 1); // owner cannot seize surplus
        vm.prank(alice); vault.withdraw(10_000_000);
        eq(vault.reserves(), 5_000_000, "surplus stays, unrecoverable by design");
    }

    // --- Pre-charge / settle / refund ---
    function testPreChargeSettlePartialRefund() public {
        _deposit(alice, 100_000_000);
        bytes32 callId = keccak256("call-1");
        bytes32 keyId = keccak256("key-1");
        vm.prank(operator); vault.preCharge(alice, keyId, 5_000_000, callId);
        eq(vault.balances(alice), 95_000_000, "held out of balance");
        eq(vault.totalHeld(), 5_000_000, "totalHeld");
        eq(vault.totalBalances(), 95_000_000, "totalBalances");
        (address hu, uint256 ha, VeltaVault.HoldState hs) = vault.held(callId);
        require(hu == alice && ha == 5_000_000 && hs == VeltaVault.HoldState.Held, "hold recorded Held");
        bytes32 modelHash = keccak256("model-x");
        bytes32 promptHash = keccak256("prompt-hash-only");
        vm.expectEmit(true, true, false, true, address(vault));
        emit CallRecorded(callId, alice, modelHash, promptHash, 3_250_000, block.timestamp);
        vm.prank(operator); vault.settle(callId, 3_250_000, modelHash, promptHash);
        eq(vault.balances(alice), 96_750_000, "difference refunded to balance");
        eq(vault.operatorBalance(), 3_250_000, "actual cost to operator");
        eq(vault.totalHeld(), 0, "hold released");
        eq(vault.reserves(), vault.totalLiabilities(), "exact backing, no fee skim");
        // Double settle / refund after settle / callId reuse all revert.
        vm.prank(operator); vm.expectRevert(); vault.settle(callId, 1, modelHash, promptHash);
        vm.prank(operator); vm.expectRevert(); vault.refund(callId);
        vm.prank(operator); vm.expectRevert(); vault.preCharge(alice, keyId, 1, callId);
        _invariant();
    }

    function testRefundFullAndSettleGuards() public {
        _deposit(alice, 50_000_000);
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
        // Settle at exactly held and at zero both work.
        vm.prank(operator); vault.settle(c2, 4_000_000, keccak256("m"), keccak256("p"));
        eq(vault.operatorBalance(), 4_000_000, "exact settle");
        bytes32 c3 = keccak256("call-zero");
        vm.prank(operator); vault.preCharge(alice, keyId, 2_000_000, c3);
        vm.prank(operator); vault.settle(c3, 0, keccak256("m"), keccak256("p"));
        eq(vault.balances(alice), 46_000_000, "zero-cost settle refunds all");
        _invariant();
    }

    function testPreChargeGuardsAndNonOperator() public {
        _deposit(alice, 10_000_000);
        bytes32 keyId = keccak256("key-1");
        vm.prank(alice); vm.expectRevert(); vault.preCharge(alice, keyId, 1, keccak256("c")); // not operator
        vm.prank(owner); vm.expectRevert(); vault.preCharge(alice, keyId, 1, keccak256("c")); // owner is not operator
        vm.prank(operator); vm.expectRevert(); vault.preCharge(address(0), keyId, 1, keccak256("c"));
        vm.prank(operator); vm.expectRevert(); vault.preCharge(alice, bytes32(0), 1, keccak256("c"));
        vm.prank(operator); vm.expectRevert(); vault.preCharge(alice, keyId, 1, bytes32(0));
        vm.prank(operator); vm.expectRevert(); vault.preCharge(alice, keyId, 0, keccak256("c"));
        vm.prank(operator); vm.expectRevert(); vault.preCharge(alice, keyId, 10_000_001, keccak256("c"));
        vm.prank(alice); vm.expectRevert(); vault.settle(keccak256("c"), 0, keccak256("m"), keccak256("p"));
        vm.prank(alice); vm.expectRevert(); vault.refund(keccak256("c"));
    }

    function testDailyCapPerKeyAndNextDayReset() public {
        _deposit(alice, 100_000_000);
        vm.prank(owner); vault.setDailyCapPerKey(10_000_000);
        bytes32 keyId = keccak256("key-cap");
        vm.prank(operator); vault.preCharge(alice, keyId, 6_000_000, keccak256("cap-1"));
        vm.prank(operator); vault.preCharge(alice, keyId, 4_000_000, keccak256("cap-2"));
        eq(vault.spentToday(keyId), 10_000_000, "spent tracked");
        vm.prank(operator); vm.expectRevert(); vault.preCharge(alice, keyId, 1, keccak256("cap-3"));
        // Refund does not restore cap within the day (no cycling).
        vm.prank(operator); vault.refund(keccak256("cap-1"));
        vm.prank(operator); vm.expectRevert(); vault.preCharge(alice, keyId, 1, keccak256("cap-4"));
        // A different key has its own cap.
        vm.prank(operator); vault.preCharge(alice, keccak256("key-other"), 10_000_000, keccak256("cap-5"));
        // Next UTC day resets.
        uint256 nextDay = (block.timestamp / 86400 + 1) * 86400 + 1;
        vm.warp(nextDay);
        eq(vault.spentToday(keyId), 0, "reset next day");
        vm.prank(operator); vault.preCharge(alice, keyId, 10_000_000, keccak256("cap-6"));
        // Cap admin: hard max, zero blocks, non-owner rejected.
        vm.prank(owner); vm.expectRevert(); vault.setDailyCapPerKey(1_000_000_001);
        vm.prank(alice); vm.expectRevert(); vault.setDailyCapPerKey(1);
        vm.prank(owner); vault.setDailyCapPerKey(0);
        vm.prank(operator); vm.expectRevert(); vault.preCharge(alice, keccak256("key-new"), 1, keccak256("cap-7"));
        _invariant();
    }

    function testKillSwitchBlocksDepositPreChargeSettleNeverWithdrawRefund() public {
        address signer = vm.addr(alicePk);
        usdg.mint(signer, 100_000_000);
        _deposit(signer, 50_000_000);
        bytes32 callId = keccak256("kill-call");
        vm.prank(operator); vault.preCharge(signer, keccak256("key-1"), 5_000_000, callId);
        vm.prank(alice); vm.expectRevert(); vault.setKillSwitch(true); // non-owner
        vm.prank(owner); vault.setKillSwitch(true);
        vm.prank(signer); usdg.approve(address(vault), 1_000_000);
        vm.prank(signer); vm.expectRevert(); vault.deposit(1_000_000);
        vm.prank(operator); vm.expectRevert();
        vault.preCharge(signer, keccak256("key-1"), 1, keccak256("kill-2"));
        vm.prank(operator); vm.expectRevert(); vault.settle(callId, 1, keccak256("m"), keccak256("p"));
        // Withdraw, signed withdraw and refund all stay open.
        vm.prank(signer); vault.withdraw(10_000_000);
        uint256 deadline = block.timestamp + 3600;
        bytes memory sig = _sign(alicePk, _digest(signer, carol, 7_000_000, 0, deadline));
        vault.withdrawWithSig(signer, carol, 7_000_000, 0, deadline, sig);
        eq(usdg.balanceOf(carol), 7_000_000, "signed withdraw during kill");
        vm.prank(operator); vault.refund(callId);
        eq(vault.balances(signer), 33_000_000, "held released during kill");
        vm.prank(owner); vault.setKillSwitch(false);
        _deposit(signer, 1_000_000);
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
        // Deadline exactly now is still valid.
        bytes memory sig2 = _sign(alicePk, _digest(signer, signer, 1_000_000, 1, block.timestamp));
        vault.withdrawWithSig(signer, signer, 1_000_000, 1, block.timestamp, sig2);
        _invariant();
    }

    function testWithdrawWithSigExpiredWrongSignerTamperedMalleable() public {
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
    function testWithdrawOperatorOnlySettled() public {
        _deposit(alice, 50_000_000);
        bytes32 callId = keccak256("op-call");
        vm.prank(operator); vault.preCharge(alice, keccak256("key-1"), 10_000_000, callId);
        vm.prank(owner); vm.expectRevert(); vault.withdrawOperator(owner, 1); // held is not operator's
        vm.prank(operator); vault.settle(callId, 4_000_000, keccak256("m"), keccak256("p"));
        vm.prank(operator); vm.expectRevert(); vault.withdrawOperator(operator, 1); // operator cannot pay itself
        vm.prank(owner); vm.expectRevert(); vault.withdrawOperator(address(0), 1);
        vm.prank(owner); vm.expectRevert(); vault.withdrawOperator(carol, 4_000_001);
        vm.prank(owner); vault.withdrawOperator(carol, 4_000_000);
        eq(usdg.balanceOf(carol), 4_000_000, "settled costs to named address");
        eq(vault.operatorBalance(), 0, "drained exactly");
        eq(vault.reserves(), vault.totalLiabilities(), "user backing untouched");
        _invariant();
    }

    function testOwnerAndOperatorTwoStepRotation() public {
        _deposit(alice, 10_000_000);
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
        // Operator rotation by new owner; old operator keeps rights until accept.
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
        ReentrantVaultUSDG evil = new ReentrantVaultUSDG();
        VeltaVault v = new VeltaVault(address(evil), owner, operator);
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
        dep = 1 + (dep % 500_000_000);
        _deposit(alice, dep);
        hold = hold % (dep + 1);
        uint256 settled;
        if (hold > 0) {
            bytes32 callId = keccak256("fuzz-call");
            vm.prank(operator); vault.preCharge(alice, keccak256("fuzz-key"), hold, callId);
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
}
