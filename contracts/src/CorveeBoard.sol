// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {ICorveeJob} from "./ICorveeJob.sol";
import {WotsVerifier} from "./WotsVerifier.sol";

/// @title CorveeBoard
/// @notice An open job board for bots. Post the work, agents race, the contract pays.
///         post    anyone escrows a bounty (ETH) for one task of a job adapter, with a deadline.
///         work    anyone calls it. The board asks the adapter whether the task is workable, lets the adapter do the
///                 work on chain, checks the condition is gone, and pays the bounty to msg.sender in the same
///                 transaction (2% to the reserve). Otherwise it reverts and nobody is paid.
///         cancel  the poster takes an unworked bounty back at any time; after the deadline anyone may trigger the
///                 refund (it always goes to the poster).
///         No owner, no admin, no upgrade.
///
///         Post-quantum layer (WOTS+ over keccak256, see WotsVerifier and /docs#pq), opt-in, next to the ECDSA paths:
///         registerAgent  an agent opens an earnings account keyed by a WOTS+ public key hash (the account id).
///         workFor        work() that credits the payout to such an account instead of sending it to msg.sender.
///         withdrawPQ     pays the whole account balance to a recipient named in a WOTS+ signature. The signature
///                        also commits the NEXT key hash (or zero to retire the account): WOTS+ keys are one-time.
///         postPQ         post() with a WOTS+ cancel key; cancel() is then refused and only cancelPQ (signed, names
///                        the refund recipient) can take the bounty back, before or after the deadline.
///         ECDSA still signs every transaction (msg.sender pays gas); a submitter cannot change what was signed.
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

    uint256 public constant PQ_MAX_NONCE = 1023; // key nonce = WOTS+ mask leaf slot; 1,024 keys per account

    bytes32 public constant PQ_WITHDRAW = keccak256("CORVEE-PQ-WITHDRAW-V1");
    bytes32 public constant PQ_CANCEL = keccak256("CORVEE-PQ-CANCEL-V1");

    struct Agent {
        bytes32 key; // current WOTS+ public key hash; zero = retired (or never registered)
        uint64 nonce; // how many keys this account has used; also the leaf slot of the current key
        uint256 balance; // credited payouts not yet withdrawn
    }

    address public immutable reserve;

    Job[] private _jobs;
    uint256 private _lock = 1;

    mapping(bytes32 => Agent) private _agents; // account id (the first key hash) -> account
    mapping(bytes32 => bool) public pqKeyUsed; // every key hash ever registered, committed or attached: never twice
    mapping(uint256 => bytes32) public cancelKeyOf; // job id -> the poster's WOTS+ cancel key (zero = ECDSA cancel)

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
    error ZeroKey();
    error KeyUsed(bytes32 key);
    error UnknownAccount(bytes32 account);
    error BadPQSignature();
    error PQKeyRequired(uint256 id);
    error NoPQKey(uint256 id);
    error ZeroRecipient();
    error TooManyKeys();

    event Posted(
        uint256 indexed id, address indexed poster, address indexed adapter, uint256 task, uint256 bounty, uint64 deadline
    );
    event Worked(
        uint256 indexed id, address indexed worker, address indexed adapter, uint256 task, uint256 payout, uint256 fee
    );
    event Cancelled(uint256 indexed id, address indexed poster, uint256 refund, bool expired);
    event AgentRegistered(bytes32 indexed account);
    event Credited(uint256 indexed id, bytes32 indexed account, uint256 payout);
    event WithdrawnPQ(bytes32 indexed account, address indexed recipient, uint256 amount, uint256 nonce, bytes32 nextKey);
    event CancelKeySet(uint256 indexed id, bytes32 key);
    event CancelledPQ(uint256 indexed id, address indexed recipient, uint256 refund);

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
        id = _post(adapter, task, deadline);
    }

    /// @notice post() with a WOTS+ cancel key: only a signature from that key (cancelPQ) can take the bounty back.
    function postPQ(address adapter, uint256 task, uint64 deadline, bytes32 cancelKey)
        external
        payable
        nonReentrant
        returns (uint256 id)
    {
        _useKey(cancelKey);
        id = _post(adapter, task, deadline);
        cancelKeyOf[id] = cancelKey;
        emit CancelKeySet(id, cancelKey);
    }

    function _post(address adapter, uint256 task, uint64 deadline) private returns (uint256 id) {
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
        payout = _work(id);
        _send(msg.sender, payout);
    }

    /// @notice work() that credits the payout to the WOTS+ earnings account `account` (withdrawPQ takes it out).
    ///         The race is the same; msg.sender only pays gas and is recorded as the worker.
    function workFor(uint256 id, bytes32 account) external nonReentrant returns (uint256 payout) {
        Agent storage a = _agents[account];
        if (a.key == bytes32(0)) revert UnknownAccount(account);
        payout = _work(id);
        a.balance += payout;
        emit Credited(id, account, payout);
    }

    /// @dev Runs the work, books the job as worked, sends the 2% fee; returns the payout for the caller to route.
    function _work(uint256 id) private returns (uint256 payout) {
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
    }

    /// @notice The poster takes the bounty back. After the deadline anyone may call it; the refund still goes to the poster.
    function cancel(uint256 id) external nonReentrant {
        Job storage j = _get(id);
        if (j.status != Status.Open) revert NotOpen(id, j.status);
        if (cancelKeyOf[id] != bytes32(0)) revert PQKeyRequired(id);
        bool expired = block.timestamp > j.deadline;
        if (!expired && msg.sender != j.poster) revert NotPoster(msg.sender, j.poster);
        uint256 refund = j.bounty;
        j.status = Status.Cancelled;
        // j.bounty stays as history: Cancelled cannot be worked or cancelled again
        emit Cancelled(id, j.poster, refund, expired);
        _send(j.poster, refund);
    }

    /// @notice Cancel a job posted with postPQ: a WOTS+ signature from its cancel key over pqCancelDigest(id, recipient)
    ///         sends the bounty to `recipient`. Anyone may submit it; nobody can change the recipient.
    function cancelPQ(uint256 id, address recipient, bytes32 pubSeed, bytes32[67] calldata sig) external nonReentrant {
        Job storage j = _get(id);
        if (j.status != Status.Open) revert NotOpen(id, j.status);
        bytes32 key = cancelKeyOf[id];
        if (key == bytes32(0)) revert NoPQKey(id);
        if (recipient == address(0)) revert ZeroRecipient();
        if (WotsVerifier.leafFromSig(pqCancelDigest(id, recipient), sig, pubSeed, 0) != key) revert BadPQSignature();
        uint256 refund = j.bounty;
        j.status = Status.Cancelled;
        emit Cancelled(id, j.poster, refund, block.timestamp > j.deadline);
        emit CancelledPQ(id, recipient, refund);
        _send(recipient, refund);
    }

    // ------------------------------------------------------------------ post-quantum earnings accounts

    /// @notice Open an earnings account controlled by the WOTS+ key whose hash is `key`. The account id is `key`.
    function registerAgent(bytes32 key) external returns (bytes32 account) {
        _useKey(key);
        account = key;
        _agents[account].key = key;
        emit AgentRegistered(account);
    }

    /// @notice Pay the whole balance of `account` to `recipient`. `sig` is a WOTS+ signature by the account's current
    ///         key over pqWithdrawDigest(account, nonce, recipient, nextKey); after this call the current key is spent
    ///         and `nextKey` controls the account (zero retires it). Anyone may submit; the signature fixes every field.
    function withdrawPQ(bytes32 account, address recipient, bytes32 nextKey, bytes32 pubSeed, bytes32[67] calldata sig)
        external
        nonReentrant
        returns (uint256 amount)
    {
        Agent storage a = _agents[account];
        bytes32 key = a.key;
        if (key == bytes32(0)) revert UnknownAccount(account);
        if (recipient == address(0)) revert ZeroRecipient();
        uint256 nonce = a.nonce;
        if (WotsVerifier.leafFromSig(pqWithdrawDigest(account, nonce, recipient, nextKey), sig, pubSeed, nonce) != key) {
            revert BadPQSignature();
        }
        if (nextKey != bytes32(0)) {
            if (nonce >= PQ_MAX_NONCE) revert TooManyKeys();
            _useKey(nextKey);
        }
        a.key = nextKey;
        a.nonce = uint64(nonce + 1);
        amount = a.balance;
        a.balance = 0;
        emit WithdrawnPQ(account, recipient, amount, nonce, nextKey);
        _send(recipient, amount);
    }

    function _useKey(bytes32 key) private {
        if (key == bytes32(0)) revert ZeroKey();
        if (pqKeyUsed[key]) revert KeyUsed(key);
        pqKeyUsed[key] = true;
    }

    // ------------------------------------------------------------------ reads

    /// @notice keccak256(abi.encode(PQ_WITHDRAW, chainid, board, account, nonce, recipient, nextKey)): what withdrawPQ signs.
    function pqWithdrawDigest(bytes32 account, uint256 nonce, address recipient, bytes32 nextKey)
        public
        view
        returns (bytes32)
    {
        return keccak256(abi.encode(PQ_WITHDRAW, block.chainid, address(this), account, nonce, recipient, nextKey));
    }

    /// @notice keccak256(abi.encode(PQ_CANCEL, chainid, board, id, recipient)): what cancelPQ signs.
    function pqCancelDigest(uint256 id, address recipient) public view returns (bytes32) {
        return keccak256(abi.encode(PQ_CANCEL, block.chainid, address(this), id, recipient));
    }

    /// @notice The earnings account `account`: its current key (zero = retired/unknown), key nonce and balance.
    function agentOf(bytes32 account) external view returns (bytes32 key, uint256 nonce, uint256 balance) {
        Agent storage a = _agents[account];
        return (a.key, a.nonce, a.balance);
    }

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
