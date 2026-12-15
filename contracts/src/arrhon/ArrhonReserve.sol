// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IBurner} from "../Interfaces.sol";

/// @title ArrhonReserve (copied from ARRHON for the fork, renamed so it does not clash with the Corvee Reserve)
/// @notice Collects the 1% fee of every bond. Once the $ARRHON coin exists, the deployer sets its address ONE time and
///         from then on anyone can call buyback(): all ETH held market-buys $ARRHON and burns it. Before that the ETH
///         simply waits here. No withdraw function exists.
contract ArrhonReserve {
    IBurner public immutable burner;
    address public immutable setter;
    address public token;

    error NotSetter();
    error TokenAlreadySet();
    error TokenNotSet();
    error NoRoute(address token);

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

    function buyback(uint256 minBurned) external returns (uint256 burned) {
        if (token == address(0)) revert TokenNotSet();
        uint256 amount = address(this).balance;
        burned = burner.buyAndBurn{value: amount}(token, minBurned);
        emit Buyback(msg.sender, amount, burned);
    }
}
