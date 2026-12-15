// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import "forge-std/Test.sol";
import {CorveeBoard} from "../src/CorveeBoard.sol";
import {ICorveeJob} from "../src/ICorveeJob.sol";

/// A task is "pending work" until work() clears it.
contract FlagJob is ICorveeJob {
    address public board;
    mapping(uint256 => bool) public pending;

    constructor(address board_) {
        board = board_;
    }

    function set(uint256 task, bool v) external {
        pending[task] = v;
    }

    function workable(uint256 task) external view returns (bool, bytes32) {
        return pending[task] ? (true, bytes32("")) : (false, bytes32("NOTHING"));
    }

    function work(uint256 task) external {
        require(msg.sender == board, "only board");
        pending[task] = false;
    }
}

/// Says the work is done but leaves the condition in place: the board must refuse to pay.
contract LazyJob is ICorveeJob {
    function workable(uint256) external pure returns (bool, bytes32) {
        return (true, "");
    }

    function work(uint256) external {}
}

/// Tries to re-enter the board from work().
contract ReentrantJob is ICorveeJob {
    CorveeBoard public board;
    bool public done;
    bytes public lastError;

    constructor(CorveeBoard b) {
        board = b;
    }

    function workable(uint256) external view returns (bool, bytes32) {
        return done ? (false, bytes32("DONE")) : (true, bytes32(""));
    }

    function work(uint256 task) external {
        try board.work(task) {} catch (bytes memory err) {
            lastError = err;
        }
        try board.cancel(task) {} catch {}
        done = true;
    }
}

contract RevertingJob is ICorveeJob {
    function workable(uint256) external pure returns (bool, bytes32) {
        revert("boom");
    }

    function work(uint256) external pure {
        revert("boom");
    }
}

contract RejectEth {
    receive() external payable {
        revert("no");
    }
}

contract UnitTest is Test {
    CorveeBoard board;
    FlagJob job;
    address reserve = makeAddr("reserve");
    address poster = makeAddr("poster");
    address agentA = makeAddr("agentA");
    address agentB = makeAddr("agentB");
    uint64 deadline;

    function setUp() public {
        board = new CorveeBoard(reserve);
        job = new FlagJob(address(board));
        vm.deal(poster, 10 ether);
        deadline = uint64(block.timestamp + 1 days);
    }

    function _post(uint256 task, uint256 bounty) internal returns (uint256 id) {
        vm.prank(poster);
        id = board.post{value: bounty}(address(job), task, deadline);
    }

    function test_post_escrowsBounty() public {
        uint256 id = _post(7, 1 ether);
        CorveeBoard.Job memory j = board.getJob(id);
        assertEq(j.poster, poster);
        assertEq(j.adapter, address(job));
        assertEq(j.task, 7);
        assertEq(j.bounty, 1 ether);
        assertEq(uint8(j.status), uint8(CorveeBoard.Status.Open));
        assertEq(address(board).balance, 1 ether);
        assertEq(board.jobCount(), 1);
    }

    function test_post_rejectsSmallBountyBadDeadlineAndEoaAdapter() public {
        vm.startPrank(poster);
        vm.expectRevert(abi.encodeWithSelector(CorveeBoard.BountyTooSmall.selector, 1, 0.0001 ether));
        board.post{value: 1}(address(job), 1, deadline);
        vm.expectRevert(abi.encodeWithSelector(CorveeBoard.BadDeadline.selector, block.timestamp));
        board.post{value: 1 ether}(address(job), 1, uint64(block.timestamp));
        uint64 tooFar = uint64(block.timestamp + 91 days);
        vm.expectRevert(abi.encodeWithSelector(CorveeBoard.BadDeadline.selector, tooFar));
        board.post{value: 1 ether}(address(job), 1, tooFar);
        vm.expectRevert(abi.encodeWithSelector(CorveeBoard.NotAContract.selector, agentA));
        board.post{value: 1 ether}(agentA, 1, deadline);
        vm.stopPrank();
    }

    function test_work_paysWorker98AndReserve2InSameTx() public {
        uint256 id = _post(1, 1 ether);
        job.set(1, true);
        vm.prank(agentA);
        uint256 payout = board.work(id);
        assertEq(payout, 0.98 ether);
        assertEq(agentA.balance, 0.98 ether);
        assertEq(reserve.balance, 0.02 ether);
        assertEq(address(board).balance, 0);
        CorveeBoard.Job memory j = board.getJob(id);
        assertEq(uint8(j.status), uint8(CorveeBoard.Status.Worked));
        assertEq(j.worker, agentA);
        assertEq(j.bounty, 1 ether, "bounty kept as history");
    }

    function test_work_notWorkableRevertsAndPaysNobody() public {
        uint256 id = _post(1, 1 ether);
        vm.prank(agentA);
        vm.expectRevert(abi.encodeWithSelector(CorveeBoard.NotWorkable.selector, id, bytes32("NOTHING")));
        board.work(id);
        assertEq(agentA.balance, 0);
        assertEq(address(board).balance, 1 ether);
    }

    function test_work_secondWorkerGetsNothing() public {
        uint256 id = _post(1, 1 ether);
        job.set(1, true);
        vm.prank(agentA);
        board.work(id);
        vm.prank(agentB);
        vm.expectRevert(abi.encodeWithSelector(CorveeBoard.NotOpen.selector, id, CorveeBoard.Status.Worked));
        board.work(id);
        assertEq(agentB.balance, 0);
    }

    function test_work_adapterThatDoesNothingIsNotPaid() public {
        LazyJob lazy = new LazyJob();
        vm.prank(poster);
        uint256 id = board.post{value: 1 ether}(address(lazy), 1, deadline);
        vm.prank(agentA);
        vm.expectRevert(abi.encodeWithSelector(CorveeBoard.WorkNotDone.selector, id));
        board.work(id);
        assertEq(agentA.balance, 0);
    }

    function test_work_afterDeadlineReverts() public {
        uint256 id = _post(1, 1 ether);
        job.set(1, true);
        vm.warp(deadline + 1);
        vm.prank(agentA);
        vm.expectRevert(abi.encodeWithSelector(CorveeBoard.Expired.selector, deadline));
        board.work(id);
        (bool ok, bytes32 why) = board.check(id);
        assertFalse(ok);
        assertEq(why, bytes32("EXPIRED"));
    }

    function test_work_reentryIsBlocked() public {
        ReentrantJob r = new ReentrantJob(board);
        vm.prank(poster);
        uint256 id = board.post{value: 1 ether}(address(r), 1, deadline);
        vm.prank(agentA);
        board.work(id);
        assertEq(agentA.balance, 0.98 ether, "outer worker paid once");
        assertEq(bytes4(r.lastError()), CorveeBoard.Reentrancy.selector);
        assertEq(uint8(board.getJob(id).status), uint8(CorveeBoard.Status.Worked));
    }

    function test_work_workerThatRejectsEthReverts() public {
        uint256 id = _post(1, 1 ether);
        job.set(1, true);
        RejectEth bad = new RejectEth();
        vm.prank(address(bad));
        vm.expectRevert(CorveeBoard.EthTransferFailed.selector);
        board.work(id);
        assertEq(uint8(board.getJob(id).status), uint8(CorveeBoard.Status.Open), "still open for others");
    }

    function test_cancel_returnsEscrowToPoster() public {
        uint256 id = _post(1, 1 ether);
        uint256 before = poster.balance;
        vm.prank(poster);
        board.cancel(id);
        assertEq(poster.balance, before + 1 ether);
        assertEq(address(board).balance, 0);
        vm.prank(poster);
        vm.expectRevert(abi.encodeWithSelector(CorveeBoard.NotOpen.selector, id, CorveeBoard.Status.Cancelled));
        board.cancel(id); // no second refund
        job.set(1, true);
        vm.prank(agentA);
        vm.expectRevert(abi.encodeWithSelector(CorveeBoard.NotOpen.selector, id, CorveeBoard.Status.Cancelled));
        board.work(id);
    }

    function test_cancel_strangerOnlyAfterDeadline_refundGoesToPoster() public {
        uint256 id = _post(1, 1 ether);
        vm.prank(agentA);
        vm.expectRevert(abi.encodeWithSelector(CorveeBoard.NotPoster.selector, agentA, poster));
        board.cancel(id);
        vm.warp(deadline + 1);
        uint256 before = poster.balance;
        vm.prank(agentA);
        board.cancel(id);
        assertEq(poster.balance, before + 1 ether);
        assertEq(agentA.balance, 0);
    }

    function test_cancel_workedJobReverts() public {
        uint256 id = _post(1, 1 ether);
        job.set(1, true);
        vm.prank(agentA);
        board.work(id);
        vm.prank(poster);
        vm.expectRevert(abi.encodeWithSelector(CorveeBoard.NotOpen.selector, id, CorveeBoard.Status.Worked));
        board.cancel(id);
    }

    function test_check_neverRevertsForKnownJob() public {
        RevertingJob rj = new RevertingJob();
        vm.prank(poster);
        uint256 id = board.post{value: 1 ether}(address(rj), 1, deadline);
        (bool ok, bytes32 why) = board.check(id);
        assertFalse(ok);
        assertEq(why, bytes32("ADAPTER_REVERT"));
        vm.expectRevert(abi.encodeWithSelector(CorveeBoard.UnknownJob.selector, 99));
        board.check(99);
    }

    function test_onlyBoardMayCallAdapterWork() public {
        job.set(1, true);
        vm.prank(agentA);
        vm.expectRevert("only board");
        job.work(1);
    }

    function testFuzz_feeSplit(uint96 bounty) public {
        vm.assume(bounty >= 0.0001 ether);
        vm.deal(poster, bounty);
        uint256 id = _post(3, bounty);
        job.set(3, true);
        vm.prank(agentA);
        uint256 payout = board.work(id);
        assertEq(payout + reserve.balance, bounty);
        assertEq(reserve.balance, uint256(bounty) * 200 / 10_000);
    }
}
