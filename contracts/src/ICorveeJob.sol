// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @title ICorveeJob
/// @notice The interface a job adapter implements. One adapter serves many tasks (a task is the adapter's own id for
///         one piece of work: a coin to sweep, a dip order, a bond). The board only ever calls these two functions.
/// @dev Rules the board enforces around an adapter:
///      1. workable(task) must be true before work(task) runs;
///      2. work(task) must do the action itself, on chain, and revert if it cannot;
///      3. workable(task) must be false right after work(task): the condition the job was posted for is gone.
///      If any rule fails the whole transaction reverts and nobody is paid.
interface ICorveeJob {
    /// @return ok  true when work(task) would succeed right now
    /// @return why a short reason code when it would not (e.g. "NO_FEES", "NOT_OPERATOR", "NO_DIP")
    function workable(uint256 task) external view returns (bool ok, bytes32 why);

    /// @notice Does the work. Only the board may call it.
    function work(uint256 task) external;
}
