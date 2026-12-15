// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {ICorveeJob} from "../ICorveeJob.sol";

/// @dev The ARRHON bond functions this adapter uses (ArrhonBond, 2026-12-15-arrhon).
interface IArrhonBond {
    struct Bond {
        address dev;
        uint64 unlockAt;
        uint8 status;
        address token;
        uint256 pledge;
        uint256 amount;
    }

    function check(uint256 id) external view returns (bool slashable, uint256 devBalance, uint256 pledge);
    function slash(uint256 id, uint256 minBurned) external returns (uint256 burned);
    function getBond(uint256 id) external view returns (Bond memory);
}

/// @title BondSlashJob
/// @notice Job adapter: slash an ARRHON dev bond when the dev's bag fell below the pledge before the unlock date.
///         A task is (bond id, price floor): the task creator commits a minimum of tokens per ETH, so the slash buy
///         burns at least bond ETH x floor. A worker who sandwiches the slash can only move the price to that floor.
///         workable = ArrhonBond.check(id).slashable; work calls ArrhonBond.slash(id, minBurned).
/// @dev ArrhonBond.slash itself stays permissionless (ARRHON's own design): this floor protects the jobs posted here,
///      not direct calls to ARRHON. ARRHON is not deployed on Robinhood Chain: Corvee runs a copy on the local fork.
contract BondSlashJob is ICorveeJob {
    struct Task {
        uint256 bondId;
        uint256 minTokensPerEth; // token base units per 1e18 wei of bond ETH
    }

    address public immutable board;
    IArrhonBond public immutable bonds;

    Task[] private _tasks;

    error OnlyBoard();
    error UnknownTask(uint256 task);
    error UnknownBond(uint256 bondId);
    error ZeroFloor();

    event TaskCreated(uint256 indexed task, uint256 indexed bondId, uint256 minTokensPerEth);
    event Slashed(uint256 indexed task, uint256 indexed bondId, uint256 burned, uint256 minBurned);

    constructor(address board_, address arrhonBond_) {
        board = board_;
        bonds = IArrhonBond(arrhonBond_);
    }

    /// @notice Register a bond with a price floor (quote the slash buy with an eth_call first and take a margin).
    function create(uint256 bondId, uint256 minTokensPerEth) external returns (uint256 task) {
        if (minTokensPerEth == 0) revert ZeroFloor();
        try bonds.getBond(bondId) returns (IArrhonBond.Bond memory) {} catch { revert UnknownBond(bondId); }
        task = _tasks.length;
        _tasks.push(Task(bondId, minTokensPerEth));
        emit TaskCreated(task, bondId, minTokensPerEth);
    }

    function taskCount() external view returns (uint256) {
        return _tasks.length;
    }

    function getTask(uint256 task) external view returns (Task memory) {
        if (task >= _tasks.length) revert UnknownTask(task);
        return _tasks[task];
    }

    /// @notice The fewest tokens the slash of `task` may burn right now.
    function minBurned(uint256 task) public view returns (uint256) {
        Task storage t = _tasks[task];
        return bonds.getBond(t.bondId).amount * t.minTokensPerEth / 1e18;
    }

    function workable(uint256 task) external view returns (bool, bytes32) {
        if (task >= _tasks.length) return (false, "UNKNOWN_TASK");
        try bonds.check(_tasks[task].bondId) returns (bool slashable, uint256, uint256) {
            return slashable ? (true, bytes32("")) : (false, bytes32("NOT_SLASHABLE"));
        } catch {
            return (false, "UNKNOWN_BOND");
        }
    }

    function work(uint256 task) external {
        if (msg.sender != board) revert OnlyBoard();
        if (task >= _tasks.length) revert UnknownTask(task);
        uint256 floor = minBurned(task);
        uint256 burned = bonds.slash(_tasks[task].bondId, floor);
        emit Slashed(task, _tasks[task].bondId, burned, floor);
    }
}
