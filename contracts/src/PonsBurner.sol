// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {
    IERC20, IBurner, IPonsCurveFactory, IPonsPoolFactory, IPonsCurve, IUniversalRouter, PonsLaunch, PoolKey,
    ExactInputSingleParams
} from "./Interfaces.sol";

/// @title PonsBurner
/// @notice Market-buys a Pons coin with ETH and sends the tokens to 0x...dEaD. Three routes, read from the real Pons
///         factories on Robinhood Chain:
///         1 CURVE  coin from the curve factory that has not graduated: curve.buy(..., recipient = dead)
///         2 POOL   coin from the curve factory after graduation: Uniswap v4 pool (ETH, coin, fee, spacing, memeHook)
///         3 POOL   coin from the instant-pool factory: Uniswap v4 pool with the hook from hookOf(coin)
///         A curve buy that graduates the coin refunds the rest; that rest is spent on the new pool in the same call.
/// @dev Holds no funds between calls. No owner. minBurned is checked on the dead address balance change.
contract PonsBurner is IBurner {
    address public constant DEAD = 0x000000000000000000000000000000000000dEaD;
    uint8 public constant ROUTE_NONE = 0;
    uint8 public constant ROUTE_CURVE = 1;
    uint8 public constant ROUTE_POOL = 2;
    uint8 private constant PHASE_SWEPT = 1;

    // UniversalRouter command V4_SWAP and the v4 actions: SWAP_EXACT_IN_SINGLE, SETTLE_ALL, TAKE (to dead)
    bytes private constant V4_SWAP = hex"10";
    bytes private constant SWAP_SETTLE_TAKE = hex"060c0e";

    IPonsCurveFactory public immutable curveFactory;
    IPonsPoolFactory public immutable poolFactory;
    IUniversalRouter public immutable router;

    error NoRoute(address token);
    error NotEthPaired(address token);
    error BurnedTooLittle(uint256 burned, uint256 minBurned);
    error NothingToSpend();

    event Burned(address indexed token, uint8 route, uint256 ethIn, uint256 tokensBurned);

    constructor(address curveFactory_, address poolFactory_, address router_) {
        curveFactory = IPonsCurveFactory(curveFactory_);
        poolFactory = IPonsPoolFactory(poolFactory_);
        router = IUniversalRouter(router_);
    }

    receive() external payable {}

    /// @notice The Pons deployer of `token`, or address(0) when neither factory launched it.
    function devOf(address token) external view returns (address) {
        (PonsLaunch memory l,) = _launch(token);
        return l.exists ? l.deployer : address(0);
    }

    /// @notice How a buy of `token` would execute right now (0 none, 1 curve, 2 pool).
    function route(address token) public view returns (uint8) {
        (PonsLaunch memory l, bool fromCurveFactory) = _launch(token);
        if (!l.exists || l.pairToken != address(0)) return ROUTE_NONE;
        if (fromCurveFactory && !IPonsCurve(l.curve).graduated()) return ROUTE_CURVE;
        return ROUTE_POOL;
    }

    /// @notice Spends all ETH sent on `token` and burns what it buys. Reverts if fewer than `minBurned` tokens burn.
    function buyAndBurn(address token, uint256 minBurned) external payable returns (uint256 burned) {
        if (msg.value == 0) revert NothingToSpend();
        (PonsLaunch memory l, bool fromCurveFactory) = _launch(token);
        if (!l.exists) revert NoRoute(token);
        if (l.pairToken != address(0)) revert NotEthPaired(token);

        uint256 before = IERC20(token).balanceOf(DEAD);
        // only spend what this call brought: ETH donated or forced in earlier must not change the route
        uint256 held = address(this).balance - msg.value;
        uint8 used = ROUTE_POOL;
        if (fromCurveFactory && !IPonsCurve(l.curve).graduated()) {
            used = ROUTE_CURVE;
            IPonsCurve(l.curve).buy{value: msg.value}(msg.value, 0, DEAD);
        }
        uint256 rest = address(this).balance - held;
        // after a curve buy, a refund only goes to the pool if that buy really graduated the coin
        if (rest > 0 && (used == ROUTE_POOL || IPonsCurve(l.curve).graduated())) {
            // a curve coin that graduated stays in phase 1 until someone opens its pool (permissionless on Pons)
            if (fromCurveFactory && curveFactory.getLaunchedToken(token).phase == PHASE_SWEPT) {
                curveFactory.createGraduatedPool(token);
            }
            // whole amount (graduated or instant pool) or the refund left after a curve buy that graduated the coin
            address hook = fromCurveFactory ? curveFactory.memeHook() : poolFactory.hookOf(token);
            _poolBuy(token, l, hook, rest);
        }
        burned = IERC20(token).balanceOf(DEAD) - before;
        if (burned < minBurned) revert BurnedTooLittle(burned, minBurned);
        emit Burned(token, used, msg.value, burned);
    }

    function _launch(address token) private view returns (PonsLaunch memory l, bool fromCurveFactory) {
        l = curveFactory.getLaunchedToken(token);
        if (l.exists) return (l, true);
        l = poolFactory.getLaunchedToken(token);
        return (l, false);
    }

    function _poolBuy(address token, PonsLaunch memory l, address hook, uint256 amount) private {
        // ETH (address 0) always sorts first, so the buy is currency0 -> currency1
        PoolKey memory key = PoolKey(address(0), token, l.poolFee, l.tickSpacing, hook);
        bytes[] memory params = new bytes[](3);
        params[0] = abi.encode(ExactInputSingleParams(key, true, uint128(amount), 0, ""));
        params[1] = abi.encode(address(0), amount);
        params[2] = abi.encode(token, DEAD, uint256(0)); // amount 0 = the whole open delta
        bytes[] memory inputs = new bytes[](1);
        inputs[0] = abi.encode(SWAP_SETTLE_TAKE, params);
        router.execute{value: amount}(V4_SWAP, inputs, block.timestamp);
    }
}
