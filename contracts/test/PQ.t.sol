// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import "forge-std/Test.sol";
import {CorveeBoard} from "../src/CorveeBoard.sol";
import {FlagJob} from "./Unit.t.sol";
import {PQKeys} from "./PQKeys.sol";

/// Post-quantum earnings accounts and cancel keys (WOTS+ over keccak256), offline: a flag adapter, the real board and
/// the real WotsVerifier. PQKeys is a plain-Solidity reference signer (the JS twin is cli/lib/wots.mjs).
contract PQTest is Test {
    CorveeBoard board;
    FlagJob job;
    address reserve = makeAddr("reserve");
    address poster = makeAddr("poster");
    address keeper = makeAddr("keeper"); // any ECDSA wallet: pays gas, decides nothing
    address agentB = makeAddr("agentB");
    address cold = makeAddr("cold"); // where the agent wants its earnings
    address thief = makeAddr("thief");
    bytes32 seed = keccak256("corvee pq agent seed");
    bytes32 cseed = keccak256("corvee pq cancel seed");
    uint64 deadline;

    function setUp() public {
        board = new CorveeBoard(reserve);
        job = new FlagJob(address(board));
        vm.deal(poster, 100 ether);
        deadline = uint64(block.timestamp + 1 days);
    }

    function _post(uint256 task, uint256 bounty) internal returns (uint256 id) {
        vm.prank(poster);
        id = board.post{value: bounty}(address(job), task, deadline);
        job.set(task, true);
    }

    function _register() internal returns (bytes32 account) {
        vm.prank(keeper);
        account = board.registerAgent(PQKeys.keyOf(seed, 0));
    }

    function _earn(bytes32 account, uint256 task, uint256 bounty) internal returns (uint256 id) {
        id = _post(task, bounty);
        vm.prank(keeper);
        board.workFor(id, account);
    }

    function _wsig(bytes32 account, uint256 nonce, address to, bytes32 next) internal view returns (bytes32[67] memory) {
        return PQKeys.sign(seed, nonce, board.pqWithdrawDigest(account, nonce, to, next));
    }

    function _postPQ(uint256 task, uint256 bounty) internal returns (uint256 id) {
        vm.prank(poster);
        id = board.postPQ{value: bounty}(address(job), task, deadline, PQKeys.keyOf(cseed, 0));
    }

    function _csig(uint256 id, address to) internal view returns (bytes32[67] memory) {
        return PQKeys.sign(cseed, 0, board.pqCancelDigest(id, to));
    }

    // ------------------------------------------------------------------ earnings accounts: register + credit

    function test_registerAgent_storesKeyAsAccountId() public {
        bytes32 key = PQKeys.keyOf(seed, 0);
        vm.expectEmit(true, false, false, false);
        emit CorveeBoard.AgentRegistered(key);
        bytes32 account = _register();
        assertEq(account, key);
        (bytes32 k, uint256 n, uint256 bal) = board.agentOf(account);
        assertEq(k, key);
        assertEq(n, 0);
        assertEq(bal, 0);
        assertTrue(board.pqKeyUsed(key));
    }

    function test_registerAgent_zeroOrUsedKeyReverts() public {
        vm.expectRevert(CorveeBoard.ZeroKey.selector);
        board.registerAgent(bytes32(0));
        bytes32 account = _register();
        vm.expectRevert(abi.encodeWithSelector(CorveeBoard.KeyUsed.selector, account));
        board.registerAgent(account);
    }

    function test_workFor_creditsAccountNotSender() public {
        bytes32 account = _register();
        uint256 id = _post(1, 1 ether);
        vm.expectEmit(true, true, false, true);
        emit CorveeBoard.Credited(id, account, 0.98 ether);
        vm.prank(keeper);
        uint256 payout = board.workFor(id, account);
        assertEq(payout, 0.98 ether);
        assertEq(keeper.balance, 0, "submitter gets nothing but the gas bill");
        assertEq(reserve.balance, 0.02 ether, "same 2% fee as work()");
        (,, uint256 bal) = board.agentOf(account);
        assertEq(bal, 0.98 ether);
        assertEq(address(board).balance, 0.98 ether, "held for the account");
        CorveeBoard.Job memory j = board.getJob(id);
        assertEq(uint8(j.status), uint8(CorveeBoard.Status.Worked));
        assertEq(j.worker, keeper);
    }

    function test_workFor_unknownAccountReverts() public {
        uint256 id = _post(1, 1 ether);
        vm.expectRevert(abi.encodeWithSelector(CorveeBoard.UnknownAccount.selector, bytes32(uint256(7))));
        board.workFor(id, bytes32(uint256(7)));
    }

    function test_workFor_sameRulesAsWork() public {
        bytes32 account = _register();
        uint256 id = _post(1, 1 ether);
        job.set(1, false);
        vm.expectRevert(abi.encodeWithSelector(CorveeBoard.NotWorkable.selector, id, bytes32("NOTHING")));
        board.workFor(id, account);
        job.set(1, true);
        vm.prank(agentB);
        board.work(id); // a plain ECDSA agent wins the race
        vm.expectRevert(abi.encodeWithSelector(CorveeBoard.NotOpen.selector, id, CorveeBoard.Status.Worked));
        board.workFor(id, account);
    }

    // ------------------------------------------------------------------ withdrawPQ

    function test_withdrawPQ_validSignaturePaysRecipientAndCommitsNextKey() public {
        bytes32 account = _register();
        _earn(account, 1, 1 ether);
        _earn(account, 2, 0.5 ether);
        bytes32 next = PQKeys.keyOf(seed, 1);
        bytes32[67] memory sig = _wsig(account, 0, cold, next);
        vm.expectEmit(true, true, false, true);
        emit CorveeBoard.WithdrawnPQ(account, cold, 1.47 ether, 0, next);
        vm.prank(keeper);
        uint256 amount = board.withdrawPQ(account, cold, next, PQKeys.pubSeedOf(seed, 0), sig);
        assertEq(amount, 1.47 ether);
        assertEq(cold.balance, 1.47 ether);
        assertEq(keeper.balance, 0);
        (bytes32 k, uint256 n, uint256 bal) = board.agentOf(account);
        assertEq(k, next, "next key controls the account");
        assertEq(n, 1);
        assertEq(bal, 0);
        assertTrue(board.pqKeyUsed(next));
        // the account keeps earning and the next key withdraws
        _earn(account, 3, 1 ether);
        bytes32 next2 = PQKeys.keyOf(seed, 2);
        board.withdrawPQ(account, cold, next2, PQKeys.pubSeedOf(seed, 1), _wsig(account, 1, cold, next2));
        assertEq(cold.balance, 1.47 ether + 0.98 ether);
    }

    function test_withdrawPQ_wrongSignatureReverts() public {
        bytes32 account = _register();
        _earn(account, 1, 1 ether);
        bytes32 next = PQKeys.keyOf(seed, 1);
        bytes32[67] memory sig = _wsig(account, 0, cold, next);
        sig[13] = bytes32(uint256(sig[13]) ^ 1); // one flipped bit
        bytes32 ps = PQKeys.pubSeedOf(seed, 0);
        vm.expectRevert(CorveeBoard.BadPQSignature.selector);
        board.withdrawPQ(account, cold, next, ps, sig);
        // and a well-formed signature from another seed
        bytes32 other = keccak256("not the agent");
        bytes32[67] memory osig = PQKeys.sign(other, 0, board.pqWithdrawDigest(account, 0, cold, next));
        bytes32 ops = PQKeys.pubSeedOf(other, 0);
        vm.expectRevert(CorveeBoard.BadPQSignature.selector);
        board.withdrawPQ(account, cold, next, ops, osig);
    }

    function test_withdrawPQ_redirectedRecipientOrNextKeyReverts() public {
        bytes32 account = _register();
        _earn(account, 1, 1 ether);
        bytes32 next = PQKeys.keyOf(seed, 1);
        bytes32[67] memory sig = _wsig(account, 0, cold, next);
        bytes32 ps = PQKeys.pubSeedOf(seed, 0);
        // a front-runner copies the signature and swaps the recipient or the next key
        vm.startPrank(thief);
        vm.expectRevert(CorveeBoard.BadPQSignature.selector);
        board.withdrawPQ(account, thief, next, ps, sig);
        vm.expectRevert(CorveeBoard.BadPQSignature.selector);
        board.withdrawPQ(account, cold, keccak256("thief key"), ps, sig);
        vm.stopPrank();
        // submitting it unchanged only does what the agent signed
        vm.prank(thief);
        board.withdrawPQ(account, cold, next, ps, sig);
        assertEq(cold.balance, 0.98 ether);
        assertEq(thief.balance, 0);
    }

    function test_withdrawPQ_replayReverts() public {
        bytes32 account = _register();
        _earn(account, 1, 1 ether);
        bytes32 next = PQKeys.keyOf(seed, 1);
        bytes32[67] memory sig = _wsig(account, 0, cold, next);
        bytes32 ps = PQKeys.pubSeedOf(seed, 0);
        board.withdrawPQ(account, cold, next, ps, sig);
        _earn(account, 2, 1 ether);
        // same signature again: the nonce moved and key 0 is spent
        vm.expectRevert(CorveeBoard.BadPQSignature.selector);
        board.withdrawPQ(account, cold, next, ps, sig);
        (,, uint256 bal) = board.agentOf(account);
        assertEq(bal, 0.98 ether, "second credit untouched");
    }

    function test_withdrawPQ_otherChainOrBoardDigestDiffers() public {
        bytes32 account = _register();
        bytes32 next = PQKeys.keyOf(seed, 1);
        bytes32 d = board.pqWithdrawDigest(account, 0, cold, next);
        CorveeBoard other = new CorveeBoard(reserve);
        assertTrue(other.pqWithdrawDigest(account, 0, cold, next) != d, "board address bound");
        vm.chainId(1);
        assertTrue(board.pqWithdrawDigest(account, 0, cold, next) != d, "chain id bound");
    }

    function test_withdrawPQ_reusedNextKeyReverts() public {
        bytes32 account = _register();
        // committing the current key (or any key already seen) as the next key would reuse a one-time key
        bytes32[67] memory sig = _wsig(account, 0, cold, account);
        bytes32 ps = PQKeys.pubSeedOf(seed, 0);
        vm.expectRevert(abi.encodeWithSelector(CorveeBoard.KeyUsed.selector, account));
        board.withdrawPQ(account, cold, account, ps, sig);
    }

    function test_withdrawPQ_zeroNextKeyRetiresAccount() public {
        bytes32 account = _register();
        _earn(account, 1, 1 ether);
        bytes32 ps = PQKeys.pubSeedOf(seed, 0);
        board.withdrawPQ(account, cold, bytes32(0), ps, _wsig(account, 0, cold, bytes32(0)));
        assertEq(cold.balance, 0.98 ether);
        (bytes32 k,,) = board.agentOf(account);
        assertEq(k, bytes32(0));
        uint256 id = _post(2, 1 ether);
        vm.expectRevert(abi.encodeWithSelector(CorveeBoard.UnknownAccount.selector, account));
        board.workFor(id, account);
    }

    function test_withdrawPQ_zeroRecipientAndUnknownAccountRevert() public {
        bytes32 account = _register();
        bytes32 ps = PQKeys.pubSeedOf(seed, 0);
        bytes32[67] memory sig = _wsig(account, 0, address(0), bytes32(0));
        vm.expectRevert(CorveeBoard.ZeroRecipient.selector);
        board.withdrawPQ(account, address(0), bytes32(0), ps, sig);
        vm.expectRevert(abi.encodeWithSelector(CorveeBoard.UnknownAccount.selector, bytes32(uint256(5))));
        board.withdrawPQ(bytes32(uint256(5)), cold, bytes32(0), ps, sig);
    }

    // ------------------------------------------------------------------ cancel key

    function test_postPQ_storesCancelKey() public {
        bytes32 key = PQKeys.keyOf(cseed, 0);
        uint256 id = _postPQ(1, 1 ether);
        assertEq(board.cancelKeyOf(id), key);
        assertTrue(board.pqKeyUsed(key));
        CorveeBoard.Job memory j = board.getJob(id);
        assertEq(j.bounty, 1 ether);
        // the same key cannot be attached to a second job
        vm.prank(poster);
        vm.expectRevert(abi.encodeWithSelector(CorveeBoard.KeyUsed.selector, key));
        board.postPQ{value: 1 ether}(address(job), 2, deadline, key);
        vm.prank(poster);
        vm.expectRevert(CorveeBoard.ZeroKey.selector);
        board.postPQ{value: 1 ether}(address(job), 2, deadline, bytes32(0));
    }

    function test_cancel_ecdsaPathRefusedForPQJob() public {
        uint256 id = _postPQ(1, 1 ether);
        vm.prank(poster);
        vm.expectRevert(abi.encodeWithSelector(CorveeBoard.PQKeyRequired.selector, id));
        board.cancel(id);
        vm.warp(deadline + 1); // also after the deadline: the expiry refund needs the key too
        vm.expectRevert(abi.encodeWithSelector(CorveeBoard.PQKeyRequired.selector, id));
        board.cancel(id);
    }

    function test_cancelPQ_validSignatureRefundsRecipient() public {
        uint256 id = _postPQ(1, 1 ether);
        bytes32[67] memory sig = _csig(id, cold);
        vm.expectEmit(true, true, false, true);
        emit CorveeBoard.CancelledPQ(id, cold, 1 ether);
        vm.prank(keeper);
        board.cancelPQ(id, cold, PQKeys.pubSeedOf(cseed, 0), sig);
        assertEq(cold.balance, 1 ether);
        assertEq(uint8(board.getJob(id).status), uint8(CorveeBoard.Status.Cancelled));
    }

    function test_cancelPQ_wrongSignatureOrRecipientReverts() public {
        uint256 id = _postPQ(1, 1 ether);
        bytes32[67] memory sig = _csig(id, cold);
        bytes32 ps = PQKeys.pubSeedOf(cseed, 0);
        vm.expectRevert(CorveeBoard.BadPQSignature.selector);
        board.cancelPQ(id, thief, ps, sig);
        sig[66] = bytes32(uint256(sig[66]) ^ (1 << 200));
        vm.expectRevert(CorveeBoard.BadPQSignature.selector);
        board.cancelPQ(id, cold, ps, sig);
    }

    function test_cancelPQ_replayAndWorkedJobRevert() public {
        uint256 id = _postPQ(1, 1 ether);
        bytes32[67] memory sig = _csig(id, cold);
        bytes32 ps = PQKeys.pubSeedOf(cseed, 0);
        board.cancelPQ(id, cold, ps, sig);
        vm.expectRevert(abi.encodeWithSelector(CorveeBoard.NotOpen.selector, id, CorveeBoard.Status.Cancelled));
        board.cancelPQ(id, cold, ps, sig);
        // a PQ job can still be worked like any job; then there is nothing to cancel
        uint256 id2 = _postPQ2(2);
        job.set(2, true);
        vm.prank(agentB);
        board.work(id2);
        vm.expectRevert(abi.encodeWithSelector(CorveeBoard.NotOpen.selector, id2, CorveeBoard.Status.Worked));
        board.cancelPQ(id2, cold, ps, sig);
    }

    function _postPQ2(uint256 task) internal returns (uint256 id) {
        vm.prank(poster);
        id = board.postPQ{value: 1 ether}(address(job), task, deadline, PQKeys.keyOf(keccak256("second cancel seed"), 0));
    }

    function test_cancelPQ_afterDeadlineStillNeedsKey() public {
        uint256 id = _postPQ(1, 1 ether);
        vm.warp(deadline + 1);
        board.cancelPQ(id, cold, PQKeys.pubSeedOf(cseed, 0), _csig(id, cold));
        assertEq(cold.balance, 1 ether);
    }

    function test_cancelPQ_onEcdsaJobReverts() public {
        uint256 id = _post(1, 1 ether);
        bytes32[67] memory sig;
        vm.expectRevert(abi.encodeWithSelector(CorveeBoard.NoPQKey.selector, id));
        board.cancelPQ(id, cold, bytes32(0), sig);
    }

    // ------------------------------------------------------------------ backward compatible

    function test_oldPaths_unchanged() public {
        uint256 id = _post(1, 1 ether);
        vm.prank(agentB);
        assertEq(board.work(id), 0.98 ether);
        assertEq(agentB.balance, 0.98 ether);
        uint256 id2 = _post(2, 1 ether);
        vm.prank(poster);
        board.cancel(id2);
        assertEq(board.cancelKeyOf(id2), bytes32(0));
        assertEq(poster.balance, 99 ether);
    }

    // ------------------------------------------------------------------ gas (docs/gas.txt, /docs#pq)

    function test_gas_pq() public {
        bytes32 key = PQKeys.keyOf(seed, 0);
        uint256 g = gasleft();
        bytes32 account = board.registerAgent(key);
        console.log("gas registerAgent", g - gasleft());
        uint256 id = _post(1, 1 ether);
        g = gasleft();
        board.workFor(id, account);
        console.log("gas workFor (first credit, flag adapter)", g - gasleft());
        uint256 id1 = _post(9, 1 ether);
        vm.prank(agentB);
        g = gasleft();
        board.work(id1);
        console.log("gas work (same adapter, for comparison)", g - gasleft());
        bytes32 next = PQKeys.keyOf(seed, 1);
        bytes32[67] memory sig = _wsig(account, 0, cold, next);
        bytes32 ps = PQKeys.pubSeedOf(seed, 0);
        g = gasleft();
        board.withdrawPQ(account, cold, next, ps, sig);
        console.log("gas withdrawPQ", g - gasleft());
        bytes32 ckey = PQKeys.keyOf(cseed, 0);
        vm.prank(poster);
        g = gasleft();
        uint256 id2 = board.postPQ{value: 1 ether}(address(job), 2, deadline, ckey);
        console.log("gas postPQ", g - gasleft());
        bytes32[67] memory csig = _csig(id2, cold);
        bytes32 cps = PQKeys.pubSeedOf(cseed, 0);
        g = gasleft();
        board.cancelPQ(id2, cold, cps, csig);
        console.log("gas cancelPQ", g - gasleft());
        console.log("signature bytes", uint256(67 * 32));
    }

    // ------------------------------------------------------------------ the JS signer agrees (cli/lib/wots.mjs)

    /// test/fixtures/pq-vector.json is written by `node scripts/pq-vector.mjs` with the JS signer the CLI, server and
    /// site use; npm test fails if the JS output drifts from the committed file.
    function test_jsSignerVectorVerifiesOnChain() public {
        string memory j = vm.readFile("test/fixtures/pq-vector.json");
        bytes32 jsSeed = vm.parseJsonBytes32(j, ".seed");
        assertEq(vm.parseJsonBytes32(j, ".key"), PQKeys.keyOf(jsSeed, 0), "JS key == Solidity reference key");
        assertEq(vm.parseJsonBytes32(j, ".nextKey"), PQKeys.keyOf(jsSeed, 1), "JS next key == Solidity reference");
        assertEq(vm.parseJsonBytes32(j, ".pubSeed"), PQKeys.pubSeedOf(jsSeed, 0), "JS pubSeed == Solidity reference");
        bytes32[67] memory sig = _arr(vm.parseJsonBytes32Array(j, ".sig"));
        assertEq(sig[0], PQKeys.sign(jsSeed, 0, vm.parseJsonBytes32(j, ".digest"))[0], "JS sig == Solidity reference sig");

        // a board deployed at the vector's address, on the vector's chain id
        address at = vm.parseJsonAddress(j, ".board");
        vm.etch(at, address(board).code);
        vm.store(at, bytes32(uint256(1)), bytes32(uint256(1))); // _lock = 1 (etched code has no storage)
        FlagJob job2 = new FlagJob(at);
        vm.chainId(vm.parseJsonUint(j, ".chainId"));
        _jsCancel(j, CorveeBoard(at), job2); // first, so the JS cancel key is job 0 (what the vector signs)
        _jsWithdraw(j, CorveeBoard(at), job2, sig);
    }

    function _jsCancel(string memory j, CorveeBoard b2, FlagJob job2) internal {
        bytes32 ckey = vm.parseJsonBytes32(j, ".cancelKey");
        assertEq(ckey, PQKeys.keyOf(vm.parseJsonBytes32(j, ".cancelSeed"), 0), "JS cancel key == reference");
        address cto = vm.parseJsonAddress(j, ".cancelRecipient");
        vm.prank(poster);
        uint256 cid = b2.postPQ{value: 0.5 ether}(address(job2), 2, deadline, ckey);
        assertEq(cid, 0);
        assertEq(b2.pqCancelDigest(0, cto), vm.parseJsonBytes32(j, ".cancelDigest"), "JS cancel digest == contract");
        b2.cancelPQ(0, cto, vm.parseJsonBytes32(j, ".cancelPubSeed"), _arr(vm.parseJsonBytes32Array(j, ".cancelSig")));
        assertEq(cto.balance, 0.5 ether);
    }

    function _jsWithdraw(string memory j, CorveeBoard b2, FlagJob job2, bytes32[67] memory sig) internal {
        address to = vm.parseJsonAddress(j, ".recipient");
        bytes32 next = vm.parseJsonBytes32(j, ".nextKey");
        bytes32 account = b2.registerAgent(vm.parseJsonBytes32(j, ".key"));
        vm.prank(poster);
        uint256 id = b2.post{value: 1 ether}(address(job2), 1, deadline);
        job2.set(1, true);
        b2.workFor(id, account);
        assertEq(b2.pqWithdrawDigest(account, 0, to, next), vm.parseJsonBytes32(j, ".digest"), "JS digest == contract");
        b2.withdrawPQ(account, to, next, vm.parseJsonBytes32(j, ".pubSeed"), sig);
        assertEq(to.balance, 0.98 ether);
    }

    function _arr(bytes32[] memory s) internal pure returns (bytes32[67] memory out) {
        assertEq(s.length, 67);
        for (uint256 i; i < 67; ++i) out[i] = s[i];
    }
}
