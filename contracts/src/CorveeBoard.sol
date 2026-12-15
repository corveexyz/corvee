// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {ICorveeJob} from "./ICorveeJob.sol";

/// @title CorveeBoard
/// @notice An open job board for bots. Post the work, agents race, the contract pays.
///         post    anyone escrows a bounty (ETH) for one task of a job adapter, with a deadline.
///         work    anyone calls it. The board asks the adapter whether the task is workable, lets the adapter do the
///                 work on chain, checks the condition is gone, and pays the bounty to msg.sender in the same
///                 transaction (2% to the reserve). Otherwise it reverts and nobody is paid.
///         cancel  the poster takes an unworked bounty back at any time; after the deadline anyone may trigger the
///                 refund (it always goes to the poster).
///         No owner, no admin, no upgrade.
/// @dev Honest limits: work() is a public race, so a pending work() can be copied and front-run; that is the race.
///      The board trusts the adapter the poster picked: a poster who names a bad adapter only risks their own bounty.
contract CorveeBoard {
    enum Status {
        None,
        Open,
        Worked,
        Cancelled
    }

    struct Job {
        address poster;
        uint64 deadline;
        Status status;
        address adapter;
        uint64 postedAt;
        uint256 task;
        uint256 bounty;
        address worker;
        uint64 workedAt;
    }

    uint256 public constant FEE_BPS = 200; // 2% of every bounty paid goes to the reserve
    uint256 public constant MIN_BOUNTY = 0.0001 ether;
    uint256 public constant MIN_DURATION = 1 minutes;
    uint256 public constant MAX_DURATION = 90 days;

    address public immutable reserve;

    Job[] private _jobs;
    uint256 private _lock = 1;

    error Reentrancy();
    error BountyTooSmall(uint256 sent, uint256 min);
    error BadDeadline(uint256 deadline);
    error NotAContract(address adapter);
    error UnknownJob(uint256 id);
    error NotOpen(uint256 id, Status status);
    error Expired(uint256 deadline);
    error NotPoster(address caller, address poster);
    error NotWorkable(uint256 id, bytes32 why);
    error WorkNotDone(uint256 id);
    error EthTransferFailed();

    event Posted(
        uint256 indexed id, address indexed poster, address indexed adapter, uint256 task, uint256 bounty, uint64 deadline
    );
    event Worked(
        uint256 indexed id, address indexed worker, address indexed adapter, uint256 task, uint256 payout, uint256 fee
    );
    event Cancelled(uint256 indexed id, address indexed poster, uint256 refund, bool expired);

    modifier nonReentrant() {
        if (_lock != 1) revert Reentrancy();
        _lock = 2;
        _;
        _lock = 1;
    }

    constructor(address reserve_) {
        reserve = reserve_;
    }

    // ------------------------------------------------------------------ writes

    /// @notice Escrow msg.value as the bounty for `task` of `adapter`, workable until `deadline`.
    function post(address adapter, uint256 task, uint64 deadline) external payable nonReentrant returns (uint256 id) {
        if (msg.value < MIN_BOUNTY) revert BountyTooSmall(msg.value, MIN_BOUNTY);
        if (deadline < block.timestamp + MIN_DURATION || deadline > block.timestamp + MAX_DURATION) {
            revert BadDeadline(deadline);
        }
        if (adapter.code.length == 0) revert NotAContract(adapter);
        id = _jobs.length;
        _jobs.push(Job(msg.sender, deadline, Status.Open, adapter, uint64(block.timestamp), task, msg.value, address(0), 0));
        emit Posted(id, msg.sender, adapter, task, msg.value, deadline);
    }

    /// @notice Race for job `id`: if the work happens in this call, msg.sender is paid in this call.
    function work(uint256 id) external nonReentrant returns (uint256 payout) {
        Job storage j = _get(id);
        if (j.status != Status.Open) revert NotOpen(id, j.status);
        if (block.timestamp > j.deadline) revert Expired(j.deadline);
        ICorveeJob adapter = ICorveeJob(j.adapter);
        (bool ok, bytes32 why) = adapter.workable(j.task);
        if (!ok) revert NotWorkable(id, why);

        adapter.work(j.task);

        (bool still,) = adapter.workable(j.task);
        if (still) revert WorkNotDone(id);

        uint256 bounty = j.bounty;
        uint256 fee = bounty * FEE_BPS / 10_000;
        payout = bounty - fee;
        j.status = Status.Worked;
        j.worker = msg.sender;
        j.workedAt = uint64(block.timestamp);
        // j.bounty stays as history: the status change above is what stops a second payout
        emit Worked(id, msg.sender, j.adapter, j.task, payout, fee);
        _send(reserve, fee);
        _send(msg.sender, payout);
    }

    /// @notice The poster takes the bounty back. After the deadline anyone may call it; the refund still goes to the poster.
    function cancel(uint256 id) external nonReentrant {
        Job storage j = _get(id);
        if (j.status != Status.Open) revert NotOpen(id, j.status);
        bool expired = block.timestamp > j.deadline;
        if (!expired && msg.sender != j.poster) revert NotPoster(msg.sender, j.poster);
        uint256 refund = j.bounty;
        j.status = Status.Cancelled;
        // j.bounty stays as history: Cancelled cannot be worked or cancelled again
        emit Cancelled(id, j.poster, refund, expired);
        _send(j.poster, refund);
    }

    // ------------------------------------------------------------------ reads

    function jobCount() external view returns (uint256) {
        return _jobs.length;
    }

    function getJob(uint256 id) external view returns (Job memory) {
        return _get(id);
    }

    /// @notice What a work() call would see right now. Never reverts for a known job (adapter reverts become "ADAPTER_REVERT").
    function check(uint256 id) external view returns (bool ok, bytes32 why) {
        Job storage j = _get(id);
        if (j.status != Status.Open) return (false, j.status == Status.Worked ? bytes32("WORKED") : bytes32("CANCELLED"));
        if (block.timestamp > j.deadline) return (false, "EXPIRED");
        try ICorveeJob(j.adapter).workable(j.task) returns (bool ok_, bytes32 why_) {
            return (ok_, why_);
        } catch {
            return (false, "ADAPTER_REVERT");
        }
    }

    function _get(uint256 id) private view returns (Job storage) {
        if (id >= _jobs.length) revert UnknownJob(id);
        return _jobs[id];
    }

    function _send(address to, uint256 value) private {
        if (value == 0) return;
        (bool ok,) = to.call{value: value}("");
        if (!ok) revert EthTransferFailed();
    }
}
