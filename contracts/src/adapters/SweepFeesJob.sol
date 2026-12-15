// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {ICorveeJob} from "../ICorveeJob.sol";
import {IPonsCurveFactory, IPonsCurveFees, IPonsMemeHook, PonsLaunch} from "../Interfaces.sol";

/// @title SweepFeesJob
/// @notice Job adapter: sweep the fees waiting on a Pons bonding curve. A task is one coin (registered once, reusable
///         by any number of jobs). workable when the curve has not graduated, holds at least `minFees` wei of fees
///         (quoteFeeBalance + creatorTaxBalance) and this adapter may call sweepFees. work calls curve.sweepFees, which
///         credits the protocol and the creator in the Pons fee escrow; this contract never holds the fees.
/// @dev On Robinhood Chain today Pons only lets the coin's deployer or the meme hook's feeSweepOperator (a Pons-run
///      contract) call sweepFees, so on mainnet workable() returns (false, "NOT_OPERATOR") until Pons points that role
///      at this adapter. The Corvee fork demo makes exactly that one change (impersonating the hook owner on the fork).
contract SweepFeesJob is ICorveeJob {
    struct Task {
        address token;
        address curve;
        uint256 minFees;
    }

    address public immutable board;
    IPonsCurveFactory public immutable factory;

    Task[] private _tasks;

    error OnlyBoard();
    error NotAPonsCurveCoin(address token);
    error UnknownTask(uint256 task);

    event TaskCreated(uint256 indexed task, address indexed token, address curve, uint256 minFees);
    event Swept(uint256 indexed task, address indexed token, uint256 fees);

    constructor(address board_, address curveFactory_) {
        board = board_;
        factory = IPonsCurveFactory(curveFactory_);
    }

    /// @notice Register a coin launched by the Pons curve factory. Anyone may do it.
    function create(address token, uint256 minFees) external returns (uint256 task) {
        PonsLaunch memory l = factory.getLaunchedToken(token);
        if (!l.exists || l.curve == address(0)) revert NotAPonsCurveCoin(token);
        task = _tasks.length;
        _tasks.push(Task(token, l.curve, minFees));
        emit TaskCreated(task, token, l.curve, minFees);
    }

    function taskCount() external view returns (uint256) {
        return _tasks.length;
    }

    function getTask(uint256 task) external view returns (Task memory) {
        return _get(task);
    }

    /// @notice Fees waiting on the coin's curve right now (wei, quote token = ETH for ETH-paired coins).
    function feesWaiting(uint256 task) public view returns (uint256) {
        IPonsCurveFees c = IPonsCurveFees(_get(task).curve);
        return c.quoteFeeBalance() + c.creatorTaxBalance();
    }

    function isOperator() public view returns (bool) {
        return IPonsMemeHook(factory.memeHook()).feeSweepOperator() == address(this);
    }

    function workable(uint256 task) external view returns (bool, bytes32) {
        if (task >= _tasks.length) return (false, "UNKNOWN_TASK");
        Task storage t = _tasks[task];
        if (IPonsCurveFees(t.curve).graduated()) return (false, "GRADUATED");
        // the sweep of a buyback coin runs a buyback with min-out 0 (sandwichable): v1 does not sweep those
        if (factory.getLaunchedToken(t.token).buybackEnabled) return (false, "BUYBACK_ON");
        uint256 fees = feesWaiting(task);
        if (fees == 0 || fees < t.minFees) return (false, "NO_FEES");
        if (!isOperator()) return (false, "NOT_OPERATOR");
        return (true, "");
    }

    function work(uint256 task) external {
        if (msg.sender != board) revert OnlyBoard();
        Task storage t = _get(task);
        uint256 fees = feesWaiting(task);
        // minBuybackTokensOut 0 is safe: workable() refuses coins with the Pons buyback switched on
        IPonsCurveFees(t.curve).sweepFees(0);
        emit Swept(task, t.token, fees);
    }

    function _get(uint256 task) private view returns (Task storage) {
        if (task >= _tasks.length) revert UnknownTask(task);
        return _tasks[task];
    }
}
