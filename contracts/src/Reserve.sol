// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IBurner} from "./Interfaces.sol";

/// @title Reserve
/// @notice Collects the 2% fee of every bounty the board pays. Once the $CORVEE coin exists, the deployer sets its
///         address ONE time. buyback() then market-buys $CORVEE with at most MAX_SPEND of the ETH held and burns it.
///         No withdraw function exists: ETH that comes in can only leave as a buyback that burns.
/// @dev buyback is keeper-only and needs a non-zero minimum: a permissionless buyback with a caller-chosen minimum
///      could be sandwiched by its own caller. The keeper quotes the buy with an eth_call and passes a floor below it.
contract Reserve {
    uint256 public constant MAX_SPEND = 1 ether;

    IBurner public immutable burner;
    address public immutable setter;
    address public token;

    error NotSetter();
    error TokenAlreadySet();
    error TokenNotSet();
    error NoRoute(address token);
    error ZeroMinimum();
    error NothingToSpend();

    event Received(address indexed from, uint256 amount);
    event TokenSet(address indexed token);
    event Buyback(address indexed caller, uint256 ethSpent, uint256 tokensBurned);

    constructor(address burner_) {
        burner = IBurner(burner_);
        setter = msg.sender;
    }

    receive() external payable {
        emit Received(msg.sender, msg.value);
    }

    function setToken(address token_) external {
        if (msg.sender != setter) revert NotSetter();
        if (token != address(0)) revert TokenAlreadySet();
        if (burner.route(token_) == 0) revert NoRoute(token_);
        token = token_;
        emit TokenSet(token_);
    }

    /// @param minBurned the fewest tokens this buyback may burn (must be > 0; quote it with an eth_call first)
    function buyback(uint256 minBurned) external returns (uint256 burned) {
        if (msg.sender != setter) revert NotSetter();
        if (token == address(0)) revert TokenNotSet();
        if (minBurned == 0) revert ZeroMinimum();
        uint256 amount = address(this).balance;
        if (amount > MAX_SPEND) amount = MAX_SPEND;
        if (amount == 0) revert NothingToSpend();
        burned = burner.buyAndBurn{value: amount}(token, minBurned);
        emit Buyback(msg.sender, amount, burned);
    }
}
