// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {ICorveeJob} from "../ICorveeJob.sol";

/// @dev The two ARRHON bond functions this adapter uses (ArrhonBond, 2026-12-15-arrhon).
interface IArrhonBond {
    function check(uint256 id) external view returns (bool slashable, uint256 devBalance, uint256 pledge);
    function slash(uint256 id, uint256 minBurned) external returns (uint256 burned);
}

/// @title BondSlashJob
/// @notice Job adapter: slash an ARRHON dev bond when the dev's bag fell below the pledge before the unlock date. The
///         task id IS the ARRHON bond id, so anyone can post a bounty on any bond without a set-up step. workable is
///         ArrhonBond.check(id).slashable; work calls ArrhonBond.slash, which buys the coin and burns it.
/// @dev minBurned is 1: the slash buy is a market buy and can be sandwiched (ARRHON's own documented limit).
///      ARRHON is not deployed on Robinhood Chain: Corvee deploys a copy of it on the local fork only.
contract BondSlashJob is ICorveeJob {
    address public immutable board;
    IArrhonBond public immutable bonds;

    error OnlyBoard();

    event Slashed(uint256 indexed bondId, uint256 burned);

    constructor(address board_, address arrhonBond_) {
        board = board_;
        bonds = IArrhonBond(arrhonBond_);
    }

    function workable(uint256 task) external view returns (bool, bytes32) {
        try bonds.check(task) returns (bool slashable, uint256, uint256) {
            return slashable ? (true, bytes32("")) : (false, bytes32("NOT_SLASHABLE"));
        } catch {
            return (false, "UNKNOWN_BOND");
        }
    }

    function work(uint256 task) external {
        if (msg.sender != board) revert OnlyBoard();
        uint256 burned = bonds.slash(task, 1);
        emit Slashed(task, burned);
    }
}
