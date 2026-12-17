// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

interface IERC20Min {
    function balanceOf(address) external view returns (uint256);
    function decimals() external view returns (uint8);
}

/// @title Velta VCredit (LOCAL ONLY — not deployed, not audited, no sale)
/// @notice A 1:1 receipt token for USDG actually locked in this contract.
///         Credit is minted only by the measured balance increase of a
///         deposit, and burned on redemption. There is deliberately NO
///         owner, NO pause, NO freeze/blacklist, NO admin mint and NO seize
///         or sweep function: a pause switch on a redemption contract is a
///         way to trap other people's money, and this design refuses it.
///         NO FEE, FOREVER: `redeemFeeBps` is a compile-time constant 0.
///         There is no fee parameter, no fee recipient, no accrued-fee
///         balance and no claim function — redemption always pays out the
///         full burned amount, and no deployer choice can change that.
/// @dev Consequences, stated plainly: (1) USDG sent here by plain transfer
///      instead of deposit() is stuck as surplus — nobody can recover it;
///      (2) if USDG itself freezes this contract or depegs, VCredit cannot
///      fix that; (3) with no pause, a bug found later cannot stop new
///      deposits on-chain, only in the front end — holders can always
///      redeem, which is the side this design protects; (4) this contract
///      does not invest the USDG. Wiring a yield vault in would break the
///      "locked 1:1" property and is a separate decision with separate
///      risk, not an upgrade to this file; (5) there is no spend/burn-by-
///      operator path: how credit would ever pay for inference (transfer
///      to the operator, who then redeems) is a product decision that has
///      not been made, so this file alone is not a billing system.
///      Whether issuing such a credit is lawful for the operator at all is
///      a legal question this code does not answer.
contract VCredit {
    string public constant name = "Velta Credit";
    string public constant symbol = "VCREDIT";
    uint8 public constant decimals = 6; // matches USDG (verified 6 on chain 4663)
    /// No fee, forever: not a constructor argument, not settable, not
    /// upgradeable. A deployment of this bytecode cannot charge a fee.
    uint256 public constant redeemFeeBps = 0;

    address public immutable underlying; // intended: USDG on Robinhood Chain 4663

    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    uint256 private _locked = 1;

    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);
    event Deposited(address indexed account, uint256 requested, uint256 minted);
    event Redeemed(address indexed account, uint256 burned, uint256 paidOut);

    error ZeroAddress();
    error ZeroAmount();
    error WrongDecimals();
    error InsufficientBalance();
    error InsufficientAllowance();
    error UnderlyingTransferFailed();
    error NoUnderlyingReceived();
    error UnexpectedUnderlyingReceived();
    error TransferToSelf();
    error Reentrant();

    modifier nonReentrant() {
        if (_locked != 1) revert Reentrant();
        _locked = 2;
        _;
        _locked = 1;
    }

    constructor(address underlying_) {
        if (underlying_ == address(0) || underlying_ == address(this) || underlying_.code.length == 0) {
            revert ZeroAddress();
        }
        if (IERC20Min(underlying_).decimals() != decimals) revert WrongDecimals();
        underlying = underlying_;
    }

    /// USDG held here. Invariant: reserves() >= totalSupply, always;
    /// anything above that is unrecoverable plain-transfer surplus.
    function reserves() public view returns (uint256) {
        return IERC20Min(underlying).balanceOf(address(this));
    }

    function deposit(uint256 amount) external nonReentrant returns (uint256 minted) {
        if (amount == 0) revert ZeroAmount();
        uint256 before = reserves();
        _callUnderlying(abi.encodeWithSignature("transferFrom(address,address,uint256)", msg.sender, address(this), amount));
        minted = reserves() - before; // measured, so a fee-on-transfer token cannot mint unbacked credit
        if (minted == 0) revert NoUnderlyingReceived();
        // More than requested means the underlying is not the plain ERC-20
        // this was built for (bonus/rebase/callback donation). Refuse
        // rather than mint the difference to whoever happened to call.
        if (minted > amount) revert UnexpectedUnderlyingReceived();
        totalSupply += minted;
        balanceOf[msg.sender] += minted;
        emit Transfer(address(0), msg.sender, minted);
        emit Deposited(msg.sender, amount, minted);
    }

    function redeem(uint256 amount) external nonReentrant returns (uint256 paidOut) {
        if (amount == 0) revert ZeroAmount();
        if (balanceOf[msg.sender] < amount) revert InsufficientBalance();
        paidOut = amount; // redeemFeeBps is constant 0: full payout, always
        balanceOf[msg.sender] -= amount;
        totalSupply -= amount;
        emit Transfer(msg.sender, address(0), amount);
        _payOut(msg.sender, paidOut);
        emit Redeemed(msg.sender, amount, paidOut);
    }


    function transfer(address to, uint256 value) external returns (bool) {
        _transfer(msg.sender, to, value);
        return true;
    }

    function approve(address spender, uint256 value) external returns (bool) {
        if (spender == address(0)) revert ZeroAddress();
        allowance[msg.sender][spender] = value;
        emit Approval(msg.sender, spender, value);
        return true;
    }

    /// Race-safe alternatives to re-approving a non-zero allowance.
    function increaseAllowance(address spender, uint256 added) external returns (bool) {
        if (spender == address(0)) revert ZeroAddress();
        uint256 next = allowance[msg.sender][spender] + added;
        allowance[msg.sender][spender] = next;
        emit Approval(msg.sender, spender, next);
        return true;
    }

    function decreaseAllowance(address spender, uint256 subtracted) external returns (bool) {
        uint256 current = allowance[msg.sender][spender];
        if (current < subtracted) revert InsufficientAllowance();
        uint256 next = current - subtracted;
        allowance[msg.sender][spender] = next;
        emit Approval(msg.sender, spender, next);
        return true;
    }

    function transferFrom(address from, address to, uint256 value) external returns (bool) {
        uint256 allowed = allowance[from][msg.sender];
        if (allowed != type(uint256).max) {
            if (allowed < value) revert InsufficientAllowance();
            allowance[from][msg.sender] = allowed - value;
        }
        _transfer(from, to, value);
        return true;
    }

    function _transfer(address from, address to, uint256 value) private {
        if (from == address(0) || to == address(0)) revert ZeroAddress();
        // Credit sent to this contract could never be redeemed by anyone.
        if (to == address(this)) revert TransferToSelf();
        if (balanceOf[from] < value) revert InsufficientBalance();
        balanceOf[from] -= value;
        balanceOf[to] += value;
        emit Transfer(from, to, value);
    }


    /// Pay exactly `amount` out, or revert the whole call. Measuring the
    /// balance decrease means an underlying that returns true without
    /// moving tokens cannot burn credit for nothing.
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
