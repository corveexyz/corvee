// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

interface IERC20 {
    function balanceOf(address) external view returns (uint256);
    function transfer(address to, uint256 value) external returns (bool);
}

/// @dev Record returned by both Pons factories (curve factory 0x7eD5... and instant-pool factory 0x1342...).
struct PonsLaunch {
    address token;
    address curve;
    address deployer;
    address creatorFeeRecipient;
    address pairToken;
    uint256 graduationThreshold;
    uint24 poolFee;
    int24 tickSpacing;
    uint16 creatorTaxBps;
    bool buybackEnabled;
    uint8 phase;
    uint256 sweptQuote;
    uint256 sweptTokens;
    uint256 sweptAt;
    bool exists;
}

interface IPonsFactory {
    function getLaunchedToken(address token) external view returns (PonsLaunch memory);
}

interface IPonsCurveFactory is IPonsFactory {
    function memeHook() external view returns (address);
    function createGraduatedPool(address token) external;
}

interface IPonsPoolFactory is IPonsFactory {
    function hookOf(address token) external view returns (address);
}

interface IPonsCurve {
    function buy(uint256 quoteIn, uint256 minTokensOut, address recipient) external payable returns (uint256 tokensOut);
    function graduated() external view returns (bool);
}

interface IUniversalRouter {
    function execute(bytes calldata commands, bytes[] calldata inputs, uint256 deadline) external payable;
}

/// @dev Uniswap v4 pool key (currency0 < currency1; native ETH is address(0)).
struct PoolKey {
    address currency0;
    address currency1;
    uint24 fee;
    int24 tickSpacing;
    address hooks;
}

struct ExactInputSingleParams {
    PoolKey poolKey;
    bool zeroForOne;
    uint128 amountIn;
    uint128 amountOutMinimum;
    bytes hookData;
}

/// @dev The parts of a Pons curve the Corvee jobs read and call (checked on chain 4663, see LOG.md).
interface IPonsCurveFees {
    function quoteFeeBalance() external view returns (uint256);
    function creatorTaxBalance() external view returns (uint256);
    /// @dev reverts NotFeeSweepOperator unless msg.sender is the coin deployer or the meme hook's feeSweepOperator
    function sweepFees(uint256 minBuybackTokensOut) external;
    function getReserves() external view returns (uint256 quoteReserve, uint256 tokenReserve);
    function graduated() external view returns (bool);
    function buy(uint256 quoteIn, uint256 minTokensOut, address recipient) external payable returns (uint256 tokensOut);
}

interface IPonsMemeHook {
    function feeSweepOperator() external view returns (address);
}

/// @notice Buys a coin with ETH and sends every token to the dead address.
interface IBurner {
    function buyAndBurn(address token, uint256 minBurned) external payable returns (uint256 burned);
    function devOf(address token) external view returns (address);
    function route(address token) external view returns (uint8);
}
