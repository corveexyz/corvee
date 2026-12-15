// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {ICorveeJob} from "../ICorveeJob.sol";
import {IERC20, IPonsCurveFactory, IPonsCurveFees, PonsLaunch} from "../Interfaces.sol";

/// @title DipBuybackJob
/// @notice Job adapter: buy a Pons coin on its bonding curve when the price dips. The poster escrows the buy budget
///         here and sets a dip (in bps) below a reference price (the curve's spot price when the task is created).
///         workable when the curve spot price is at or below the trigger price. work spends the whole budget on the
///         curve and sends the tokens to the recipient (the poster, or 0x...dEaD to burn them). One buy per task.
/// @dev v1 is curve-only: a coin that graduates to its Uniswap v4 pool is no longer workable and the poster cancels.
///      Price = quoteReserve * 1e18 / tokenReserve from curve.getReserves() (the curve's own virtual reserves).
///      minTokensOut = budget at the trigger price minus `maxSlipBps`, so a sandwich cannot take more than that. The poster commits `maxRefPrice`: a create that lands after someone pumped the curve
///      (to set a high reference and make the dip trigger at once) reverts instead of escrowing the budget.
contract DipBuybackJob is ICorveeJob {
    enum Status {
        None,
        Waiting,
        Bought,
        Cancelled
    }

    struct Task {
        address owner;
        Status status;
        address token;
        address curve;
        address recipient;
        uint16 dipBps;
        uint16 maxSlipBps;
        uint256 refPrice; // wei of quote per 1e18 token units, at create time
        uint256 budget;
        uint256 tokensBought;
    }

    address public constant DEAD = 0x000000000000000000000000000000000000dEaD;
    uint256 public constant MIN_BUDGET = 0.001 ether;

    address public immutable board;
    IPonsCurveFactory public immutable factory;

    Task[] private _tasks;
    uint256 private _lock = 1;

    error OnlyBoard();
    error Reentrancy();
    error NotAPonsCurveCoin(address token);
    error NotEthPaired(address token);
    error AlreadyGraduated(address token);
    error BudgetTooSmall(uint256 sent, uint256 min);
    error BadDip(uint256 dipBps);
    error BadSlip(uint256 maxSlipBps);
    error UnknownTask(uint256 task);
    error NotWaiting(uint256 task);
    error NotOwner(address caller, address owner);
    error NotDipped(uint256 price, uint256 trigger);
    error RefPriceTooHigh(uint256 refPrice, uint256 maxRefPrice);
    error PriceTooLow(uint256 refPrice);
    error EthTransferFailed();

    event TaskCreated(
        uint256 indexed task, address indexed owner, address indexed token, uint256 budget, uint256 refPrice,
        uint16 dipBps, address recipient
    );
    event Bought(uint256 indexed task, address indexed token, uint256 price, uint256 ethSpent, uint256 tokensOut);
    event TaskCancelled(uint256 indexed task, uint256 refund);

    modifier nonReentrant() {
        if (_lock != 1) revert Reentrancy();
        _lock = 2;
        _;
        _lock = 1;
    }

    constructor(address board_, address curveFactory_) {
        board = board_;
        factory = IPonsCurveFactory(curveFactory_);
    }

    receive() external payable {} // curve refunds (a buy that completes the curve) come back here and go to the recipient

    /// @notice Escrow msg.value as the buy budget. burn = true sends the bought tokens to 0x...dEaD.
    ///         maxRefPrice: the highest spot price the poster accepts as the reference (quote it just before sending).
    function create(address token, uint16 dipBps, uint16 maxSlipBps, bool burn, uint256 maxRefPrice)
        external
        payable
        nonReentrant
        returns (uint256 task)
    {
        if (msg.value < MIN_BUDGET) revert BudgetTooSmall(msg.value, MIN_BUDGET);
        if (dipBps < 100 || dipBps > 9000) revert BadDip(dipBps);
        if (maxSlipBps > 5000) revert BadSlip(maxSlipBps);
        PonsLaunch memory l = factory.getLaunchedToken(token);
        if (!l.exists || l.curve == address(0)) revert NotAPonsCurveCoin(token);
        if (l.pairToken != address(0)) revert NotEthPaired(token);
        if (IPonsCurveFees(l.curve).graduated()) revert AlreadyGraduated(token);
        uint256 ref = priceOf(l.curve);
        if (ref > maxRefPrice) revert RefPriceTooHigh(ref, maxRefPrice);
        if (ref * (10_000 - dipBps) / 10_000 == 0) revert PriceTooLow(ref);
        task = _tasks.length;
        address recipient = burn ? DEAD : msg.sender;
        _tasks.push(Task(msg.sender, Status.Waiting, token, l.curve, recipient, dipBps, maxSlipBps, ref, msg.value, 0));
        emit TaskCreated(task, msg.sender, token, msg.value, ref, dipBps, recipient);
    }

    /// @notice The owner takes the budget back while the buy has not happened.
    function cancel(uint256 task) external nonReentrant {
        Task storage t = _get(task);
        if (t.status != Status.Waiting) revert NotWaiting(task);
        if (msg.sender != t.owner) revert NotOwner(msg.sender, t.owner);
        uint256 refund = t.budget;
        t.status = Status.Cancelled;
        // t.budget stays as history: only a Waiting task can be cancelled or bought
        emit TaskCancelled(task, refund);
        _send(t.owner, refund);
    }

    // ------------------------------------------------------------------ job interface

    function workable(uint256 task) external view returns (bool, bytes32) {
        if (task >= _tasks.length) return (false, "UNKNOWN_TASK");
        Task storage t = _tasks[task];
        if (t.status != Status.Waiting) return (false, t.status == Status.Bought ? bytes32("BOUGHT") : bytes32("CANCELLED"));
        if (IPonsCurveFees(t.curve).graduated()) return (false, "GRADUATED");
        if (priceOf(t.curve) > triggerPrice(task)) return (false, "NO_DIP");
        return (true, "");
    }

    function work(uint256 task) external nonReentrant {
        if (msg.sender != board) revert OnlyBoard();
        Task storage t = _get(task);
        if (t.status != Status.Waiting) revert NotWaiting(task);
        uint256 price = priceOf(t.curve);
        uint256 trigger = triggerPrice(task);
        if (price > trigger) revert NotDipped(price, trigger);

        uint256 budget = t.budget;
        // tokens the budget buys at the trigger price, less the allowed slippage (curve fee, creator tax and the buy's
        // own price impact included). The poster's guarantee is the trigger price: below it, the buy's price impact
        // (or a sandwich) may take the gap between spot and trigger, never more.
        uint256 minOut = budget * 1e18 / trigger * (10_000 - t.maxSlipBps) / 10_000;
        t.status = Status.Bought;
        // t.budget stays as history: Bought cannot be bought or cancelled again
        uint256 balBefore = address(this).balance - budget;
        uint256 got = IPonsCurveFees(t.curve).buy{value: budget}(budget, minOut, t.recipient);
        t.tokensBought = got;
        emit Bought(task, t.token, price, budget, got);
        // a buy that completes the curve refunds the unspent part to this contract: pass it on
        uint256 refund = address(this).balance - balBefore;
        if (refund > 0) _send(t.recipient == DEAD ? t.owner : t.recipient, refund);
    }

    // ------------------------------------------------------------------ reads

    function priceOf(address curve) public view returns (uint256) {
        (uint256 q, uint256 tk) = IPonsCurveFees(curve).getReserves();
        return tk == 0 ? type(uint256).max : q * 1e18 / tk;
    }

    function triggerPrice(uint256 task) public view returns (uint256) {
        Task storage t = _get(task);
        return t.refPrice * (10_000 - t.dipBps) / 10_000;
    }

    function currentPrice(uint256 task) external view returns (uint256) {
        return priceOf(_get(task).curve);
    }

    function taskCount() external view returns (uint256) {
        return _tasks.length;
    }

    function getTask(uint256 task) external view returns (Task memory) {
        return _get(task);
    }

    function _get(uint256 task) private view returns (Task storage) {
        if (task >= _tasks.length) revert UnknownTask(task);
        return _tasks[task];
    }

    function _send(address to, uint256 value) private {
        (bool ok,) = to.call{value: value}("");
        if (!ok) revert EthTransferFailed();
    }
}
