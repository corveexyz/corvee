// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

// Real Robinhood Chain (4663) addresses and the parts of the Pons interfaces the fork tests need.
// Sources: pons-sniper src/config/abis.ts + src/ponsV3.ts, checked on chain (pool ids match the Pons API).

address constant CURVE_FACTORY = 0x7eD598BcEf8bd9Edd8C97A195C6d13f40801EC7e;
address constant POOL_FACTORY = 0x134216dE473810945cD63d6c874e7a5c42E64ced;
address constant UNIVERSAL_ROUTER = 0x8876789976dEcBfCbBbe364623C63652db8C0904;
address constant DEAD = 0x000000000000000000000000000000000000dEaD;

struct Socials {
    string twitter;
    string telegram;
    string discord;
    string website;
    string farcaster;
}

struct TokenParams {
    string name;
    string symbol;
    string logo;
    string description;
    Socials socials;
    address creatorFeeRecipient;
    uint16 creatorTaxBps;
    bool buybackEnabled;
    bytes32 expectedEconomics;
    bytes32 salt;
}

interface IPonsLaunch {
    function launchToken(TokenParams calldata params, uint256 launchConfigId, address pairToken)
        external
        payable
        returns (address token, address curve);
    function previewLaunchEconomics(uint256 launchConfigId, address pairToken) external view returns (bytes32);
    function launchFee() external view returns (uint256);
}

interface IPonsCurveFull {
    function buy(uint256 quoteIn, uint256 minTokensOut, address recipient) external payable returns (uint256);
    function sell(uint256 tokensIn, uint256 minQuoteOut, address recipient) external returns (uint256);
    function graduated() external view returns (bool);
    function graduationThreshold() external view returns (uint256);
    function realQuoteReserve() external view returns (uint256);
}

interface IERC20Full {
    function balanceOf(address) external view returns (uint256);
    function transfer(address, uint256) external returns (bool);
    function approve(address, uint256) external returns (bool);
}
