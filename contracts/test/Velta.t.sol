// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {ReceiptAnchor} from "../src/ReceiptAnchor.sol";
import {VCredit} from "../src/VCredit.sol";
import {IMorphoVaultV2} from "../src/interfaces.sol";

// Minimal cheatcode surface, so this package needs no downloaded deps.
interface Vm {
    function prank(address) external;
    function warp(uint256) external;
    function expectRevert() external;
}

contract MockUSDG {
    uint8 public decimals = 6;
    uint256 public transferFeeBps; // test-only: fee-on-transfer underlying
    uint256 public bonus; // test-only: delivers more than requested
    bool public lieOnTransfer; // test-only: returns true, moves nothing
    bool public returnFalse;
    mapping(address => bool) public frozen; // test-only: issuer freeze
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    function mint(address to, uint256 v) external { balanceOf[to] += v; }
    function setFee(uint256 bps) external { transferFeeBps = bps; }
    function setDecimals(uint8 d) external { decimals = d; }
    function setBonus(uint256 v) external { bonus = v; }
    function setLie(bool v) external { lieOnTransfer = v; }
    function setReturnFalse(bool v) external { returnFalse = v; }
    function setFrozen(address a, bool v) external { frozen[a] = v; }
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
        require(!frozen[f] && !frozen[to], "frozen");
        require(balanceOf[f] >= v, "balance");
        balanceOf[f] -= v; balanceOf[to] += v - (v * transferFeeBps) / 10_000;
    }
}

/// Underlying that tries to re-enter VCredit during transferFrom.
contract ReentrantUSDG {
    uint8 public decimals = 6;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    VCredit public target;
    bool public attack;
    function mint(address to, uint256 v) external { balanceOf[to] += v; }
    function arm(VCredit t) external { target = t; attack = true; }
    function approve(address s, uint256 v) external returns (bool) { allowance[msg.sender][s] = v; return true; }
    function transfer(address to, uint256 v) external returns (bool) {
        balanceOf[msg.sender] -= v; balanceOf[to] += v; return true;
    }
    function transferFrom(address f, address to, uint256 v) external returns (bool) {
        allowance[f][msg.sender] -= v; balanceOf[f] -= v; balanceOf[to] += v;
        if (attack) { attack = false; target.deposit(1); } // must hit the lock
        return true;
    }
}

/// Test-only Morpho Vault V2 shape; holds nothing real. maxWithdraw is 0
/// on purpose, matching real Vault V2 behaviour.
contract MockMorphoVaultV2 is IMorphoVaultV2 {
    address public asset; uint256 public totalAssets; uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    constructor(address a) { asset = a; }
    function convertToShares(uint256 v) external pure returns (uint256) { return v; }
    function convertToAssets(uint256 v) external pure returns (uint256) { return v; }
    function previewDeposit(uint256 v) external pure returns (uint256) { return v; }
    function previewWithdraw(uint256 v) external pure returns (uint256) { return v; }
    function previewRedeem(uint256 v) external pure returns (uint256) { return v; }
    function maxWithdraw(address) external pure returns (uint256) { return 0; }
    function deposit(uint256 v, address onBehalf) external returns (uint256) {
        totalAssets += v; totalSupply += v; balanceOf[onBehalf] += v; return v;
    }
    function withdraw(uint256 v, address, address onBehalf) external returns (uint256) {
        totalAssets -= v; totalSupply -= v; balanceOf[onBehalf] -= v; return v;
    }
    function redeem(uint256 v, address r, address o) external returns (uint256) { return this.withdraw(v, r, o); }
}

contract VeltaTest {
    Vm constant vm = Vm(0x7109709ECfa91a80626fF3989D68f67F5b1DD12D);
    address op = address(0xA1);
    address alice = address(0xA2);
    address bob = address(0xA3);
    ReceiptAnchor anchor;
    MockUSDG usdg;
    VCredit credit;

    function setUp() public {
        anchor = new ReceiptAnchor(op, 472200);
        usdg = new MockUSDG();
        credit = new VCredit(address(usdg)); // redeemFeeBps is constant 0, no fee arg exists
        usdg.mint(alice, 1_000_000_000); // 1,000 USDG
        vm.warp(1_700_100_000);
    }

    function eq(uint256 a, uint256 b, string memory m) private pure { require(a == b, m); }
    function node(bytes32 l, bytes32 r) private pure returns (bytes32) {
        return sha256(abi.encodePacked(bytes1(0x01), l, r));
    }

    // --- ReceiptAnchor ---
    function testAnchorAndCrossLanguageProof() public {
        // Root/leaf/proof generated by lib/receipts.js, pinned in
        // tests/receipts.test.js. Leaf is index 1 of 3. JS<->Solidity check.
        bytes32 root = 0x7970c7855f502cfdbee574f6f4a30db1b725ce9547e77985942e865d46ee822e;
        bytes32 leaf = 0x199c6a9883ba7822a95639fd609471eeb03648deca171f1a18066a4ba0cad7df;
        vm.prank(op); anchor.anchorRoot(472222, root, 3);
        bytes32[] memory sib = new bytes32[](2);
        sib[0] = 0x663aee8950b5c27a8cc4456a331a26bef72a028950c3623dd31621c680c684ac;
        sib[1] = 0xad58c099c9eb9a7d78d5ba4a8c641b9096b2fe2660d563d13e8761bb5f48af2f;
        require(anchor.verify(472222, leaf, 1, sib), "proof");
        require(!anchor.verify(472222, leaf, 0, sib), "wrong index must fail");
        require(!anchor.verify(472222, leaf, 3, sib), "index out of range");
        require(!anchor.verify(472222, bytes32(uint256(1)), 1, sib), "bad leaf must fail");
        require(!anchor.verify(999999, leaf, 1, sib), "unanchored hour");
        // RA-1 regression: the internal node with a truncated path was
        // accepted by the old caller-shaped proof; index/leafCount binding
        // must reject it, and so must an over-long proof.
        bytes32[] memory truncated = new bytes32[](1); truncated[0] = sib[1];
        require(!anchor.verify(472222, node(sib[0], leaf), 0, truncated), "internal node must fail");
        bytes32[] memory extra = new bytes32[](3);
        extra[0] = sib[0]; extra[1] = sib[1]; extra[2] = bytes32(uint256(7));
        require(!anchor.verify(472222, leaf, 1, extra), "extra sibling must fail");
    }

    function testSingleLeafAndPromotedOddNode() public {
        bytes32 a = bytes32(uint256(11)); bytes32 b = bytes32(uint256(22)); bytes32 c = bytes32(uint256(33));
        vm.prank(op); anchor.anchorRoot(472223, a, 1);
        require(anchor.verify(472223, a, 0, new bytes32[](0)), "single leaf");
        bytes32 root3 = node(node(a, b), c); // before prank: sha256 precompile would consume it
        vm.prank(op); anchor.anchorRoot(472224, root3, 3);
        bytes32[] memory p = new bytes32[](1); p[0] = node(a, b);
        require(anchor.verify(472224, c, 2, p), "promoted odd leaf, one step");
        require(!anchor.verify(472224, c, 1, p), "same leaf, wrong slot");
    }

    function testAnchorGuards() public {
        vm.expectRevert(); anchor.anchorRoot(472222, bytes32(uint256(1)), 1); // not operator
        vm.prank(op); vm.expectRevert(); anchor.anchorRoot(472222, bytes32(0), 1);
        vm.prank(op); vm.expectRevert(); anchor.anchorRoot(472222, bytes32(uint256(1)), 0);
        vm.prank(op); vm.expectRevert(); anchor.anchorRoot(472199, bytes32(uint256(1)), 1); // before earliest
        uint64 openHour = uint64(block.timestamp / 3600);
        vm.prank(op); vm.expectRevert(); anchor.anchorRoot(openHour, bytes32(uint256(1)), 1); // hour not over
        vm.prank(op); anchor.anchorRoot(472222, bytes32(uint256(1)), 1);
        vm.prank(op); vm.expectRevert(); anchor.anchorRoot(472222, bytes32(uint256(2)), 1); // immutable
        vm.expectRevert(); new ReceiptAnchor(address(0), 1);
        vm.expectRevert(); new ReceiptAnchor(op, 0);
    }

    function testOperatorRotationTwoStepAndCancel() public {
        vm.prank(op); vm.expectRevert(); anchor.proposeOperator(op); // same
        vm.prank(op); vm.expectRevert(); anchor.cancelOperatorProposal(); // none pending
        vm.prank(op); anchor.proposeOperator(bob);
        vm.prank(op); anchor.cancelOperatorProposal();
        vm.prank(bob); vm.expectRevert(); anchor.acceptOperator(); // cancelled
        vm.prank(op); anchor.proposeOperator(bob);
        vm.prank(alice); vm.expectRevert(); anchor.acceptOperator();
        vm.prank(bob); anchor.acceptOperator();
        require(anchor.operator() == bob, "rotated");
        vm.prank(op); vm.expectRevert(); anchor.anchorRoot(472222, bytes32(uint256(1)), 1);
    }

    // --- VCredit ---
    function _deposit(uint256 v) private {
        vm.prank(alice); usdg.approve(address(credit), v);
        vm.prank(alice); credit.deposit(v);
    }
    function _invariant() private view {
        require(credit.reserves() >= credit.totalSupply(), "reserves >= supply");
    }

    function testDepositRedeemNoFeeEver() public {
        eq(credit.redeemFeeBps(), 0, "redeemFeeBps constant 0");
        _deposit(100_000_000); // 100 USDG
        eq(credit.balanceOf(alice), 100_000_000, "1:1 mint");
        uint256 before = usdg.balanceOf(alice);
        vm.prank(alice); uint256 out = credit.redeem(40_000_000);
        eq(out, 40_000_000, "full payout, no fee deducted");
        eq(usdg.balanceOf(alice), before + 40_000_000, "alice received every unit");
        eq(credit.totalSupply(), 60_000_000, "burned");
        eq(credit.reserves(), 60_000_000, "reserves == supply, nothing skimmed");
        _invariant();
    }

    function testNoUnbackedMintOnFeeOnTransfer() public {
        usdg.setFee(500); // underlying skims 5%
        _deposit(100_000_000);
        eq(credit.balanceOf(alice), 95_000_000, "minted only what arrived");
        _invariant();
    }

    function testBonusAndLyingUnderlyingRejected() public {
        usdg.setBonus(1);
        vm.prank(alice); usdg.approve(address(credit), 10_000_000);
        vm.prank(alice); vm.expectRevert(); credit.deposit(10_000_000); // more than requested
        usdg.setBonus(0);
        _deposit(10_000_000);
        usdg.setLie(true); // transfer returns true, moves nothing
        vm.prank(alice); vm.expectRevert(); credit.redeem(10_000_000);
        eq(credit.balanceOf(alice), 10_000_000, "credit not burned for nothing");
        usdg.setLie(false); usdg.setReturnFalse(true);
        vm.prank(alice); vm.expectRevert(); credit.redeem(1);
    }

    function testReentrantUnderlyingBlocked() public {
        ReentrantUSDG evil = new ReentrantUSDG();
        VCredit c = new VCredit(address(evil));
        evil.mint(alice, 10_000_000); evil.arm(c);
        vm.prank(alice); evil.approve(address(c), 10_000_000);
        vm.prank(alice); vm.expectRevert(); c.deposit(10_000_000);
        eq(c.totalSupply(), 0, "nothing minted");
    }

    function testPlainTransferSurplusIsNotMinted() public {
        _deposit(10_000_000);
        vm.prank(alice); usdg.transfer(address(credit), 5_000_000); // stuck surplus
        eq(credit.totalSupply(), 10_000_000, "no mint from donation");
        uint256 before = usdg.balanceOf(alice);
        vm.prank(alice); eq(credit.redeem(10_000_000), 10_000_000, "full payout, surplus not paid out");
        eq(usdg.balanceOf(alice), before + 10_000_000, "exactly the burned amount");
        eq(credit.reserves(), 5_000_000, "surplus stays, unrecoverable by design");
    }

    function testCreditGuardsAndErc20() public {
        vm.expectRevert(); credit.deposit(0);
        vm.prank(alice); vm.expectRevert(); credit.redeem(1); // no balance
        _deposit(10_000_000);
        vm.prank(alice); credit.transfer(bob, 3_000_000);
        vm.prank(bob); vm.expectRevert(); credit.transferFrom(alice, bob, 1); // no allowance
        vm.prank(alice); credit.approve(bob, 1_000_000);
        vm.prank(alice); credit.increaseAllowance(bob, 1_000_000);
        vm.prank(alice); vm.expectRevert(); credit.decreaseAllowance(bob, 2_000_001);
        vm.prank(bob); credit.transferFrom(alice, bob, 2_000_000);
        eq(credit.balanceOf(bob), 5_000_000, "erc20 moves");
        vm.prank(alice); credit.approve(bob, type(uint256).max);
        vm.prank(bob); credit.transferFrom(alice, bob, 1);
        eq(credit.allowance(alice, bob), type(uint256).max, "max allowance not decremented");
        vm.prank(alice); vm.expectRevert(); credit.transfer(address(0), 1);
        vm.prank(alice); vm.expectRevert(); credit.transfer(address(credit), 1); // would strand credit
        vm.expectRevert(); credit.transferFrom(address(0), bob, 0); // no fake mint event
        // Bob can always redeem his own credit: no pause/freeze exists.
        vm.prank(bob); credit.redeem(5_000_000);
        eq(usdg.balanceOf(bob), 5_000_000, "redeem always open, full payout");
    }

    function testConstructorGuardsNoFeeOption() public {
        vm.expectRevert(); new VCredit(address(0));
        vm.expectRevert(); new VCredit(alice); // underlying has no code
        MockUSDG wrong = new MockUSDG(); wrong.setDecimals(18);
        vm.expectRevert(); new VCredit(address(wrong));
        VCredit free = new VCredit(address(usdg));
        eq(free.redeemFeeBps(), 0, "redeemFeeBps is constant 0, not a choice");
    }

    function testDustRedeemsInFull() public {
        _deposit(1_000);
        vm.prank(alice); eq(credit.redeem(99), 99, "dust pays out in full");
        eq(credit.reserves(), credit.totalSupply(), "nothing skimmed");
    }

    function testFuzzBackingInvariant(uint256 dep, uint256 red) public {
        dep = 1 + (dep % 1_000_000_000);
        _deposit(dep);
        red = red % (dep + 1);
        if (red > 0) { vm.prank(alice); credit.redeem(red); }
        _invariant();
        eq(credit.totalSupply(), dep - red, "supply arithmetic");
        eq(credit.reserves(), credit.totalSupply(), "exact, no fee skim, no surplus here");
    }

    function testFuzzTwoHoldersNeverShareBacking(uint256 a, uint256 b) public {
        a = 1 + (a % 400_000_000); b = 1 + (b % 400_000_000);
        usdg.mint(bob, b);
        _deposit(a);
        vm.prank(bob); usdg.approve(address(credit), b);
        vm.prank(bob); credit.deposit(b);
        vm.prank(alice); credit.redeem(a); // alice exits fully first
        vm.prank(bob); uint256 out = credit.redeem(b); // bob must still be whole
        eq(out, b, "last holder paid in full, no fee");
        _invariant();
    }

    function testMockMorphoVaultShape() public {
        MockMorphoVaultV2 v = new MockMorphoVaultV2(address(usdg));
        eq(v.deposit(100, alice), 100, "shares");
        eq(v.maxWithdraw(alice), 0, "Vault V2 max* is always 0, never size with it");
        eq(v.withdraw(40, alice, alice), 40, "withdraw");
        eq(v.totalAssets(), 60, "assets");
    }
}
