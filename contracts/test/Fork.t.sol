// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import "forge-std/Test.sol";
import "./Pons.sol";
import {CorveeBoard} from "../src/CorveeBoard.sol";
import {Reserve} from "../src/Reserve.sol";
import {PonsBurner} from "../src/PonsBurner.sol";
import {SweepFeesJob} from "../src/adapters/SweepFeesJob.sol";
import {DipBuybackJob} from "../src/adapters/DipBuybackJob.sol";
import {BondSlashJob} from "../src/adapters/BondSlashJob.sol";
import {ArrhonBond} from "../src/arrhon/ArrhonBond.sol";
import {ArrhonReserve} from "../src/arrhon/ArrhonReserve.sol";
import {PQKeys} from "./PQKeys.sol";

interface IOwnedHook {
    function owner() external view returns (address);
    function feeSweepOperator() external view returns (address);
    function setFeeSweepOperator(address) external;
}

interface ICurveFactoryHook {
    function memeHook() external view returns (address);
}

interface ICurveFees {
    function quoteFeeBalance() external view returns (uint256);
    function creatorTaxBalance() external view returns (uint256);
    function getReserves() external view returns (uint256, uint256);
}

/// Fork tests against the real Pons contracts on Robinhood Chain (chain 4663). Each test launches a real coin through
/// the real Pons curve factory on the fork and trades it on the real curve so fees build up.
/// RPC: CORVEE_FORK_RPC (default https://rpc.mainnet.chain.robinhood.com). Nothing is ever sent to the live chain.
contract ForkTest is Test {
    CorveeBoard board;
    Reserve reserve;
    PonsBurner burner;
    SweepFeesJob sweep;
    DipBuybackJob dip;
    address dev = makeAddr("dev");
    address poster = makeAddr("poster");
    address agentA = makeAddr("agentA");
    address agentB = makeAddr("agentB");
    address trader = makeAddr("trader");
    address token;
    address curve;
    IOwnedHook hook;
    uint64 deadline;

    function setUp() public {
        vm.createSelectFork(vm.envOr("CORVEE_FORK_RPC", string("https://rpc.mainnet.chain.robinhood.com")));
        burner = new PonsBurner(CURVE_FACTORY, POOL_FACTORY, UNIVERSAL_ROUTER);
        reserve = new Reserve(address(burner));
        board = new CorveeBoard(address(reserve));
        sweep = new SweepFeesJob(address(board), CURVE_FACTORY);
        dip = new DipBuybackJob(address(board), CURVE_FACTORY);
        hook = IOwnedHook(ICurveFactoryHook(CURVE_FACTORY).memeHook());
        vm.deal(dev, 20 ether);
        vm.deal(poster, 20 ether);
        vm.deal(trader, 50 ether);

        IPonsLaunch f = IPonsLaunch(CURVE_FACTORY);
        TokenParams memory p = TokenParams(
            "Corvee Fork Coin", "CFC", "", "fork test", Socials("", "", "", "", ""), dev, 200, false,
            f.previewLaunchEconomics(0, address(0)), keccak256("corvee.fork")
        );
        uint256 fee = f.launchFee();
        vm.prank(dev);
        (token, curve) = f.launchToken{value: fee}(p, 0, address(0));
        _pass(60); // past the launch snipe-tax window
        deadline = uint64(block.timestamp + 1 days);
    }

    function _pass(uint256 s) internal {
        vm.warp(block.timestamp + s);
        vm.roll(block.number + s * 4);
    }

    function _trade(uint256 eth) internal returns (uint256 got) {
        vm.prank(trader);
        got = IPonsCurveFull(curve).buy{value: eth}(eth, 0, trader);
    }

    function _handOperatorToSweep() internal {
        vm.prank(hook.owner());
        hook.setFeeSweepOperator(address(sweep));
    }

    function _postSweepJob(uint256 bounty) internal returns (uint256 id, uint256 task) {
        task = sweep.create(token, 0);
        vm.prank(poster);
        id = board.post{value: bounty}(address(sweep), task, deadline);
    }

    // ------------------------------------------------------------------ SweepFees

    function test_sweep_feesWaitingAfterRealTrades() public {
        (, uint256 task) = _postSweepJob(0.01 ether);
        assertEq(sweep.feesWaiting(task), 0, "fresh coin, no fees");
        _trade(1 ether);
        uint256 fees = sweep.feesWaiting(task);
        assertGt(fees, 0, "curve fee + 2% creator tax build up");
        assertEq(fees, ICurveFees(curve).quoteFeeBalance() + ICurveFees(curve).creatorTaxBalance());
    }

    function test_sweep_mainnetOperatorMeansNotWorkable() public {
        (uint256 id, uint256 task) = _postSweepJob(0.01 ether);
        _trade(1 ether);
        (bool ok, bytes32 why) = sweep.workable(task);
        assertFalse(ok);
        assertEq(why, bytes32("NOT_OPERATOR"), "today only Pons' own operator or the deployer may sweep");
        vm.prank(agentA);
        vm.expectRevert(abi.encodeWithSelector(CorveeBoard.NotWorkable.selector, id, bytes32("NOT_OPERATOR")));
        board.work(id);
    }

    function test_sweep_workPaysWorkerAndSweepsRealCurve() public {
        _handOperatorToSweep();
        (uint256 id, uint256 task) = _postSweepJob(0.01 ether);
        _trade(1 ether);
        uint256 fees = sweep.feesWaiting(task);
        (bool ok,) = board.check(id);
        assertTrue(ok);

        uint256 before = agentA.balance;
        vm.prank(agentA);
        uint256 payout = board.work(id);
        assertEq(payout, 0.0098 ether);
        assertEq(agentA.balance - before, 0.0098 ether, "worker paid in the same tx");
        assertEq(address(reserve).balance, 0.0002 ether, "2% to the reserve");
        assertEq(sweep.feesWaiting(task), 0, "curve swept");
        assertGt(fees, 0);
        assertEq(address(sweep).balance, 0, "adapter keeps no fees");
    }

    function test_sweep_noFeesRevertsAndPaysNobody() public {
        _handOperatorToSweep();
        (uint256 id,) = _postSweepJob(0.01 ether);
        vm.prank(agentA);
        vm.expectRevert(abi.encodeWithSelector(CorveeBoard.NotWorkable.selector, id, bytes32("NO_FEES")));
        board.work(id);
        assertEq(agentA.balance, 0);
        assertEq(address(board).balance, 0.01 ether);
    }

    function test_sweep_secondWorkerGetsNothing() public {
        _handOperatorToSweep();
        (uint256 id,) = _postSweepJob(0.01 ether);
        _trade(1 ether);
        vm.prank(agentA);
        board.work(id);
        vm.prank(agentB);
        vm.expectRevert(abi.encodeWithSelector(CorveeBoard.NotOpen.selector, id, CorveeBoard.Status.Worked));
        board.work(id);
        assertEq(agentB.balance, 0);
    }

    function test_sweep_secondJobOnSameCoinNotWorkableUntilNewFees() public {
        _handOperatorToSweep();
        (uint256 id1, uint256 task) = _postSweepJob(0.01 ether);
        vm.prank(poster);
        uint256 id2 = board.post{value: 0.01 ether}(address(sweep), task, deadline);
        _trade(1 ether);
        vm.prank(agentA);
        board.work(id1);
        vm.prank(agentB);
        vm.expectRevert(abi.encodeWithSelector(CorveeBoard.NotWorkable.selector, id2, bytes32("NO_FEES")));
        board.work(id2);
        _trade(0.5 ether); // new fees
        vm.prank(agentB);
        board.work(id2);
        assertEq(agentB.balance, 0.0098 ether);
    }

    function test_sweep_cancelReturnsEscrow() public {
        (uint256 id,) = _postSweepJob(0.05 ether);
        uint256 before = poster.balance;
        vm.prank(poster);
        board.cancel(id);
        assertEq(poster.balance - before, 0.05 ether);
    }

    function test_sweep_deadlinePassedNoWorkAnyoneRefundsPoster() public {
        _handOperatorToSweep();
        (uint256 id,) = _postSweepJob(0.05 ether);
        _trade(1 ether);
        _pass(1 days + 1);
        vm.prank(agentA);
        vm.expectRevert(abi.encodeWithSelector(CorveeBoard.Expired.selector, deadline));
        board.work(id);
        uint256 before = poster.balance;
        vm.prank(agentB);
        board.cancel(id);
        assertEq(poster.balance - before, 0.05 ether);
    }

    function test_sweep_onlyBoardCallsAdapter() public {
        _handOperatorToSweep();
        uint256 task = sweep.create(token, 0);
        _trade(1 ether);
        vm.prank(agentA);
        vm.expectRevert(SweepFeesJob.OnlyBoard.selector);
        sweep.work(task);
    }

    function test_sweep_rejectsNonPonsCoin() public {
        vm.expectRevert(abi.encodeWithSelector(SweepFeesJob.NotAPonsCurveCoin.selector, address(0xBEEF)));
        sweep.create(address(0xBEEF), 0);
    }

    /// A live recent curve coin with real fees waiting on mainnet (CORVEE_REAL_COIN, picked by scripts/forge-test.mjs).
    function test_realCoinWithFeesWaiting_sweepJob() public {
        address real = vm.envOr("CORVEE_REAL_COIN", address(0));
        if (real == address(0)) {
            vm.skip(true);
            return;
        }
        _handOperatorToSweep();
        uint256 task = sweep.create(real, 0);
        uint256 fees = sweep.feesWaiting(task);
        assertGt(fees, 0, "the picked coin has fees waiting on mainnet");
        vm.prank(poster);
        uint256 id = board.post{value: 0.002 ether}(address(sweep), task, deadline);
        vm.prank(agentA);
        board.work(id);
        assertEq(sweep.feesWaiting(task), 0);
        assertEq(agentA.balance, 0.00196 ether);
        emit log_named_uint("real fees swept (wei)", fees);
    }

    // ------------------------------------------------------------------ post-quantum (WOTS+) on real Pons coins

    /// An agent account keyed by a WOTS+ key earns a sweep of a real Pons curve and withdraws with a signature.
    function test_pq_workForCreditsAccountAndWithdrawPQPays_realCurve() public {
        _handOperatorToSweep();
        bytes32 seed = keccak256("corvee fork pq agent");
        vm.prank(agentA);
        bytes32 account = board.registerAgent(PQKeys.keyOf(seed, 0));
        (uint256 id, uint256 task) = _postSweepJob(0.01 ether);
        _trade(1 ether);
        assertGt(sweep.feesWaiting(task), 0);
        uint256 before = agentA.balance;
        vm.prank(agentA);
        board.workFor(id, account);
        assertEq(agentA.balance, before, "the ECDSA submitter only paid gas");
        assertEq(sweep.feesWaiting(task), 0, "real curve swept");
        (,, uint256 bal) = board.agentOf(account);
        assertEq(bal, 0.0098 ether);

        address cold = makeAddr("pq cold wallet");
        bytes32 next = PQKeys.keyOf(seed, 1);
        bytes32[67] memory sig = PQKeys.sign(seed, 0, board.pqWithdrawDigest(account, 0, cold, next));
        bytes32 ps = PQKeys.pubSeedOf(seed, 0);
        sig[0] = bytes32(uint256(sig[0]) ^ 1);
        vm.expectRevert(CorveeBoard.BadPQSignature.selector);
        board.withdrawPQ(account, cold, next, ps, sig);
        sig[0] = bytes32(uint256(sig[0]) ^ 1);
        vm.prank(agentB);
        board.withdrawPQ(account, cold, next, ps, sig);
        assertEq(cold.balance, 0.0098 ether);
        vm.expectRevert(CorveeBoard.BadPQSignature.selector);
        board.withdrawPQ(account, cold, next, ps, sig);
    }

    /// A sweep job on a real coin posted with a WOTS+ cancel key: the poster's ECDSA key cannot cancel it, the
    /// WOTS+ signature can, and the refund goes where the signature says.
    function test_pq_cancelKeyOnRealCoinJob() public {
        bytes32 cseed = keccak256("corvee fork pq cancel");
        uint256 task = sweep.create(token, 0);
        vm.prank(poster);
        uint256 id = board.postPQ{value: 0.01 ether}(address(sweep), task, deadline, PQKeys.keyOf(cseed, 0));
        vm.prank(poster);
        vm.expectRevert(abi.encodeWithSelector(CorveeBoard.PQKeyRequired.selector, id));
        board.cancel(id);
        address cold = makeAddr("pq refund wallet");
        bytes32[67] memory sig = PQKeys.sign(cseed, 0, board.pqCancelDigest(id, cold));
        board.cancelPQ(id, cold, PQKeys.pubSeedOf(cseed, 0), sig);
        assertEq(cold.balance, 0.01 ether);
    }

    /// The live coin picked by scripts/forge-test.mjs (CORVEE_REAL_COIN), swept for a WOTS+ earnings account.
    function test_pq_realLiveCoin_workForAndWithdraw() public {
        address real = vm.envOr("CORVEE_REAL_COIN", address(0));
        if (real == address(0)) {
            vm.skip(true);
            return;
        }
        _handOperatorToSweep();
        bytes32 seed = keccak256("corvee live pq agent");
        bytes32 account = board.registerAgent(PQKeys.keyOf(seed, 0));
        uint256 task = sweep.create(real, 0);
        assertGt(sweep.feesWaiting(task), 0, "the picked coin has fees waiting on mainnet");
        vm.prank(poster);
        uint256 id = board.post{value: 0.002 ether}(address(sweep), task, deadline);
        vm.prank(agentA);
        board.workFor(id, account);
        assertEq(sweep.feesWaiting(task), 0);
        address cold = makeAddr("live pq cold");
        bytes32 next = PQKeys.keyOf(seed, 1);
        bytes32 ps = PQKeys.pubSeedOf(seed, 0);
        bytes32[67] memory sig = PQKeys.sign(seed, 0, board.pqWithdrawDigest(account, 0, cold, next));
        uint256 g = gasleft();
        board.withdrawPQ(account, cold, next, ps, sig);
        emit log_named_uint("withdrawPQ gas on the fork (live coin)", g - gasleft());
        assertEq(cold.balance, 0.00196 ether);
    }

    // ------------------------------------------------------------------ DipBuyback

    function _dipTask(uint16 dipBps, bool burn) internal returns (uint256 task, uint256 id) {
        _trade(2 ether); // the price runs up first
        uint256 quoted = dip.priceOf(curve);
        vm.prank(poster);
        task = dip.create{value: 0.5 ether}(token, dipBps, 1000, burn, quoted * 101 / 100);
        vm.prank(poster);
        id = board.post{value: 0.01 ether}(address(dip), task, deadline);
    }

    function _dump(uint256 pct) internal {
        uint256 bal = IERC20Full(token).balanceOf(trader);
        vm.startPrank(trader);
        IERC20Full(token).approve(curve, type(uint256).max);
        IPonsCurveFull(curve).sell(bal * pct / 100, 0, trader);
        vm.stopPrank();
    }

    function test_dip_notWorkableUntilPriceDips() public {
        (uint256 task, uint256 id) = _dipTask(1000, false);
        (bool ok, bytes32 why) = dip.workable(task);
        assertFalse(ok);
        assertEq(why, bytes32("NO_DIP"));
        vm.prank(agentA);
        vm.expectRevert(abi.encodeWithSelector(CorveeBoard.NotWorkable.selector, id, bytes32("NO_DIP")));
        board.work(id);
    }

    function test_dip_workBuysOnRealCurveSendsTokensToPoster() public {
        (uint256 task, uint256 id) = _dipTask(1000, false);
        _dump(80);
        assertLe(dip.currentPrice(task), dip.triggerPrice(task), "price is below the trigger");
        uint256 before = IERC20Full(token).balanceOf(poster);
        vm.prank(agentA);
        board.work(id);
        uint256 got = IERC20Full(token).balanceOf(poster) - before;
        assertGt(got, 0, "poster got tokens");
        assertEq(dip.getTask(task).tokensBought, got);
        assertEq(uint8(dip.getTask(task).status), uint8(DipBuybackJob.Status.Bought));
        assertEq(agentA.balance, 0.0098 ether);
        assertEq(address(dip).balance, 0, "budget spent");
    }

    function test_dip_burnModeSendsTokensToDead() public {
        (uint256 task, uint256 id) = _dipTask(1000, true);
        _dump(80);
        uint256 deadBefore = IERC20Full(token).balanceOf(DEAD);
        vm.prank(agentB);
        board.work(id);
        assertEq(IERC20Full(token).balanceOf(DEAD) - deadBefore, dip.getTask(task).tokensBought);
    }

    function test_dip_ownerCancelReturnsBudget() public {
        (uint256 task,) = _dipTask(1000, false);
        uint256 before = poster.balance;
        vm.prank(poster);
        dip.cancel(task);
        assertEq(poster.balance - before, 0.5 ether);
        (bool ok, bytes32 why) = dip.workable(task);
        assertFalse(ok);
        assertEq(why, bytes32("CANCELLED"));
    }

    function test_dip_strangerCannotCancelOrWorkDirectly() public {
        (uint256 task,) = _dipTask(1000, false);
        _dump(80);
        vm.startPrank(agentA);
        vm.expectRevert(abi.encodeWithSelector(DipBuybackJob.NotOwner.selector, agentA, poster));
        dip.cancel(task);
        vm.expectRevert(DipBuybackJob.OnlyBoard.selector);
        dip.work(task);
        vm.stopPrank();
    }

    function test_dip_createValidates() public {
        vm.startPrank(poster);
        vm.expectRevert(abi.encodeWithSelector(DipBuybackJob.BudgetTooSmall.selector, 1, 0.001 ether));
        dip.create{value: 1}(token, 1000, 1000, false, type(uint256).max);
        vm.expectRevert(abi.encodeWithSelector(DipBuybackJob.BadDip.selector, 50));
        dip.create{value: 0.01 ether}(token, 50, 1000, false, type(uint256).max);
        vm.expectRevert(abi.encodeWithSelector(DipBuybackJob.BadSlip.selector, 6000));
        dip.create{value: 0.01 ether}(token, 1000, 6000, false, type(uint256).max);
        vm.stopPrank();
    }

    /// AUDIT 2: someone pumps the curve right before the poster's create lands, to set a high reference price and make
    /// the dip trigger at once. The poster's committed maxRefPrice makes that create revert, so no budget is escrowed.
    function test_dip_pumpBeforeCreateReverts() public {
        uint256 quoted = dip.priceOf(curve);
        _trade(2 ether); // the pump lands first
        uint256 pumped = dip.priceOf(curve);
        assertGt(pumped, quoted * 101 / 100);
        vm.prank(poster);
        vm.expectRevert(abi.encodeWithSelector(DipBuybackJob.RefPriceTooHigh.selector, pumped, quoted * 101 / 100));
        dip.create{value: 0.5 ether}(token, 1000, 1000, false, quoted * 101 / 100);
    }

    // ------------------------------------------------------------------ BondSlash (ARRHON on the fork)

    function _bondSetup() internal returns (ArrhonBond bonds, BondSlashJob slashJob, uint256 bondId, uint256 bag) {
        ArrhonReserve ar = new ArrhonReserve(address(burner));
        bonds = new ArrhonBond(address(burner), address(ar));
        slashJob = new BondSlashJob(address(board), address(bonds));
        vm.startPrank(dev);
        bag = IPonsCurveFull(curve).buy{value: 0.3 ether}(0.3 ether, 0, dev);
        IERC20Full(token).approve(curve, type(uint256).max);
        bondId = bonds.post{value: 1 ether}(token, bag, uint64(block.timestamp + 7 days));
        vm.stopPrank();
    }

    /// tokens per ETH the bond's buy would get right now (eth_call style quote), less 20%
    function _floor(ArrhonBond bonds, uint256 bondId) internal returns (uint256) {
        uint256 amount = bonds.getBond(bondId).amount;
        uint256 snap = vm.snapshotState();
        vm.deal(address(this), amount);
        uint256 quote = IPonsCurveFull(curve).buy{value: amount}(amount, 0, address(this));
        vm.revertToState(snap);
        return quote * 1e18 / amount * 80 / 100;
    }

    function test_bondSlash_paysWorkerWhenDevSells() public {
        (ArrhonBond bonds, BondSlashJob slashJob, uint256 bondId, uint256 bag) = _bondSetup();
        uint256 task = slashJob.create(bondId, _floor(bonds, bondId));
        vm.prank(poster);
        uint256 id = board.post{value: 0.01 ether}(address(slashJob), task, deadline);

        vm.prank(agentA);
        vm.expectRevert(abi.encodeWithSelector(CorveeBoard.NotWorkable.selector, id, bytes32("NOT_SLASHABLE")));
        board.work(id);

        _pass(600);
        vm.prank(dev);
        IPonsCurveFull(curve).sell(bag / 4, 0, dev); // the dev moves part of the bag

        uint256 deadBefore = IERC20Full(token).balanceOf(DEAD);
        uint256 floor = slashJob.minBurned(task);
        vm.prank(agentB);
        board.work(id);
        assertGe(IERC20Full(token).balanceOf(DEAD) - deadBefore, floor, "burned at least the committed floor");
        assertEq(uint8(bonds.getBond(bondId).status), uint8(ArrhonBond.Status.Slashed));
        assertEq(agentB.balance, 0.0098 ether);
    }

    function test_bondSlash_sandwichBelowFloorRevertsAndPaysNobody() public {
        (ArrhonBond bonds, BondSlashJob slashJob, uint256 bondId, uint256 bag) = _bondSetup();
        uint256 task = slashJob.create(bondId, _floor(bonds, bondId));
        vm.prank(poster);
        uint256 id = board.post{value: 0.01 ether}(address(slashJob), task, deadline);
        _pass(600);
        vm.prank(dev);
        IPonsCurveFull(curve).sell(bag / 4, 0, dev);
        // a worker front-runs its own work() with a big buy that pushes the price up
        vm.prank(trader);
        IPonsCurveFull(curve).buy{value: 3 ether}(3 ether, 0, trader);
        vm.prank(trader);
        vm.expectRevert(); // ArrhonBond -> PonsBurner BurnedTooLittle: the floor holds
        board.work(id);
        assertEq(uint8(bonds.getBond(bondId).status), uint8(ArrhonBond.Status.Holding));
        assertEq(address(board).balance, 0.01 ether, "bounty still in escrow");
    }

    function test_bondSlash_unknownBondAndZeroFloorRefused() public {
        ArrhonReserve ar = new ArrhonReserve(address(burner));
        ArrhonBond bonds = new ArrhonBond(address(burner), address(ar));
        BondSlashJob slashJob = new BondSlashJob(address(board), address(bonds));
        vm.expectRevert(abi.encodeWithSelector(BondSlashJob.UnknownBond.selector, 42));
        slashJob.create(42, 1);
        vm.expectRevert(BondSlashJob.ZeroFloor.selector);
        slashJob.create(0, 0);
        (bool ok, bytes32 why) = slashJob.workable(7);
        assertFalse(ok);
        assertEq(why, bytes32("UNKNOWN_TASK"));
    }

    // ------------------------------------------------------------------ Reserve

    function test_reserve_buybackIsKeeperOnlyWithAFloor() public {
        vm.deal(address(reserve), 0.5 ether);
        vm.prank(agentA);
        vm.expectRevert(Reserve.NotSetter.selector);
        reserve.buyback(1);
        reserve.setToken(token); // this test contract deployed the reserve, so it is the setter
        vm.expectRevert(Reserve.ZeroMinimum.selector);
        reserve.buyback(0);
        uint256 deadBefore = IERC20Full(token).balanceOf(DEAD);
        uint256 burned = reserve.buyback(1);
        assertEq(IERC20Full(token).balanceOf(DEAD) - deadBefore, burned);
        assertEq(address(reserve).balance, 0);
    }

    // ------------------------------------------------------------------ buyback coins are not swept

    function test_sweep_buybackCoinNotWorkable() public {
        IPonsLaunch f = IPonsLaunch(CURVE_FACTORY);
        TokenParams memory p = TokenParams(
            "Corvee Buyback Coin", "CBC", "", "fork test", Socials("", "", "", "", ""), dev, 200, true,
            f.previewLaunchEconomics(0, address(0)), keccak256("corvee.fork.bb")
        );
        uint256 fee = f.launchFee();
        vm.prank(dev);
        (address bbToken, address bbCurve) = f.launchToken{value: fee}(p, 0, address(0));
        _pass(60);
        _handOperatorToSweep();
        vm.prank(trader);
        IPonsCurveFull(bbCurve).buy{value: 1 ether}(1 ether, 0, trader);
        uint256 task = sweep.create(bbToken, 0);
        (bool ok, bytes32 why) = sweep.workable(task);
        assertFalse(ok);
        assertEq(why, bytes32("BUYBACK_ON"));
    }
}
