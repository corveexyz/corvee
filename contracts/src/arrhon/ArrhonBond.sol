// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

// Copied unchanged from ARRHON (2026-12-15-arrhon/contracts/src) so the BondSlash job can call slash() on the local fork.
// ARRHON is not deployed on Robinhood Chain; Corvee deploys this copy on its fork only.

import {IERC20, IBurner} from "../Interfaces.sol";

/// @title ArrhonBond
/// @notice A Pons dev locks ETH against their own bag.
///         post    the coin's Pons deployer locks ETH, pledging to keep >= `pledge` tokens until `unlockAt`.
///                 1% of the ETH goes to the reserve.
///         slash   before `unlockAt`, anyone may call it. If balanceOf(dev) < pledge the bond market-buys the coin
///                 and the tokens go to the dead address. Otherwise it reverts.
///         release after `unlockAt`, the dev takes the bond back.
///         No owner, no oracle, no vote, no upgrade.
/// @dev Honest limits: only the posting wallet is watched; the slash buy is a market buy (min-out is the caller's
///      argument, so a careless or hostile caller can pass a low value and be sandwiched).
contract ArrhonBond {
    enum Status {
        None,
        Holding,
        Slashed,
        Released
    }

    struct Bond {
        address dev;
        uint64 unlockAt;
        Status status;
        address token;
        uint256 pledge;
        uint256 amount; // ETH at stake after the reserve fee
    }

    uint256 public constant FEE_BPS = 100; // 1% to the reserve
    uint256 public constant MIN_BOND = 0.001 ether;
    uint256 public constant MAX_LOCK = 365 days;
    uint256 public constant MIN_LOCK = 1 hours;

    IBurner public immutable burner;
    address public immutable reserve;

    Bond[] private _bonds;
    uint256 private _lock = 1;

    error Reentrancy();
    error BondTooSmall(uint256 sent, uint256 min);
    error BadUnlock(uint256 unlockAt);
    error ZeroPledge();
    error NoBurnRoute(address token);
    error NotTheDev(address caller, address dev);
    error PledgeAboveBalance(uint256 pledge, uint256 balance);
    error UnknownBond(uint256 id);
    error NotHolding(uint256 id, Status status);
    error StillHolding(uint256 balance, uint256 pledge);
    error TooEarly(uint256 unlockAt);
    error TooLate(uint256 unlockAt);
    error EthTransferFailed();

    event Posted(
        uint256 indexed id, address indexed dev, address indexed token, uint256 pledge, uint256 amount, uint256 fee,
        uint64 unlockAt
    );
    event Slashed(
        uint256 indexed id, address indexed caller, address indexed token, uint256 devBalance, uint256 pledge,
        uint256 ethSpent, uint256 tokensBurned
    );
    event Released(uint256 indexed id, address indexed dev, uint256 amount);

    modifier nonReentrant() {
        if (_lock != 1) revert Reentrancy();
        _lock = 2;
        _;
        _lock = 1;
    }

    constructor(address burner_, address reserve_) {
        burner = IBurner(burner_);
        reserve = reserve_;
    }

    // ------------------------------------------------------------------ writes

    /// @notice Lock msg.value against your own bag of `token`. Only the coin's Pons deployer can post.
    function post(address token, uint256 pledge, uint64 unlockAt) external payable nonReentrant returns (uint256 id) {
        if (msg.value < MIN_BOND) revert BondTooSmall(msg.value, MIN_BOND);
        if (pledge == 0) revert ZeroPledge();
        if (unlockAt < block.timestamp + MIN_LOCK || unlockAt > block.timestamp + MAX_LOCK) revert BadUnlock(unlockAt);
        if (burner.route(token) == 0) revert NoBurnRoute(token);
        address dev = burner.devOf(token);
        if (dev == address(0) || msg.sender != dev) revert NotTheDev(msg.sender, dev);
        uint256 balance = IERC20(token).balanceOf(msg.sender);
        if (pledge > balance) revert PledgeAboveBalance(pledge, balance);

        uint256 fee = msg.value * FEE_BPS / 10_000;
        uint256 amount = msg.value - fee;
        id = _bonds.length;
        _bonds.push(Bond(msg.sender, unlockAt, Status.Holding, token, pledge, amount));
        emit Posted(id, msg.sender, token, pledge, amount, fee, unlockAt);
        _send(reserve, fee);
    }

    /// @notice Anyone: if the dev's balance fell below the pledge before the unlock date, buy the coin and burn it.
    /// @param minBurned the fewest tokens the slash buy may burn (sandwich protection; quote it with an eth_call first).
    function slash(uint256 id, uint256 minBurned) external nonReentrant returns (uint256 burned) {
        Bond storage b = _get(id);
        if (b.status != Status.Holding) revert NotHolding(id, b.status);
        if (block.timestamp >= b.unlockAt) revert TooLate(b.unlockAt);
        uint256 balance = IERC20(b.token).balanceOf(b.dev);
        if (balance >= b.pledge) revert StillHolding(balance, b.pledge);

        uint256 amount = b.amount;
        b.status = Status.Slashed;
        b.amount = 0;
        burned = burner.buyAndBurn{value: amount}(b.token, minBurned);
        emit Slashed(id, msg.sender, b.token, balance, b.pledge, amount, burned);
    }

    /// @notice The dev takes the bond back once the unlock date has passed.
    function release(uint256 id) external nonReentrant {
        Bond storage b = _get(id);
        if (b.status != Status.Holding) revert NotHolding(id, b.status);
        if (msg.sender != b.dev) revert NotTheDev(msg.sender, b.dev);
        if (block.timestamp < b.unlockAt) revert TooEarly(b.unlockAt);
        uint256 amount = b.amount;
        b.status = Status.Released;
        b.amount = 0;
        emit Released(id, b.dev, amount);
        _send(b.dev, amount);
    }

    // ------------------------------------------------------------------ reads

    function bondCount() external view returns (uint256) {
        return _bonds.length;
    }

    function getBond(uint256 id) external view returns (Bond memory) {
        return _get(id);
    }

    /// @notice What a slash would see right now.
    function check(uint256 id) external view returns (bool slashable, uint256 devBalance, uint256 pledge) {
        Bond storage b = _get(id);
        devBalance = IERC20(b.token).balanceOf(b.dev);
        pledge = b.pledge;
        slashable = b.status == Status.Holding && block.timestamp < b.unlockAt && devBalance < pledge;
    }

    function _get(uint256 id) private view returns (Bond storage) {
        if (id >= _bonds.length) revert UnknownBond(id);
        return _bonds[id];
    }

    function _send(address to, uint256 value) private {
        if (value == 0) return;
        (bool ok,) = to.call{value: value}("");
        if (!ok) revert EthTransferFailed();
    }
}
