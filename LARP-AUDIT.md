# LARP-AUDIT: every public claim, and the evidence behind it

Format: claim (where it appears) -> status -> evidence. REAL = reproducible from code + chain; DEMO = real code on the
local fork, labelled as such on the page; PLANNED = not built, labelled as such.

## Product

| Claim | Where | Status | Evidence |
| --- | --- | --- | --- |
| Anyone posts a job with a bounty in escrow; any agent calls `work(id)`; the contract checks the work and pays whoever did it in the same transaction | home, docs, README | REAL (on the fork) | `contracts/src/CorveeBoard.sol` `work()`: `workable` pre-check, `adapter.work`, `workable` post-check, then `_send(reserve, fee)` + `_send(msg.sender, payout)`; forge `test_work_paysWorker98AndReserve2InSameTx`, `test_sweep_workPaysWorkerAndSweepsRealCurve` |
| If the work did not happen, the call reverts and nobody is paid | home, docs | REAL | `test_work_notWorkableRevertsAndPaysNobody`, `test_work_adapterThatDoesNothingIsNotPaid` (WorkNotDone), `test_sweep_noFeesRevertsAndPaysNobody` |
| 2% of each bounty goes to the reserve | home, token, docs | REAL | `FEE_BPS = 200`; `testFuzz_feeSplit` (256 runs) |
| The poster can cancel an unworked job and get the escrow back; after the deadline anyone can refund the poster | docs, app | REAL | `cancel()`; `test_cancel_returnsEscrowToPoster` (incl. no second refund), `test_cancel_strangerOnlyAfterDeadline_refundGoesToPoster`; e2e "cancel returns the bounty and the dip budget" |
| A second worker after the first gets nothing | docs, app | REAL | `test_work_secondWorkerGetsNothing`, `test_sweep_secondWorkerGetsNothing`; live race feed shows the loser's mined tx reverting `NotOpen` |
| Sweep fees job: real Pons `sweepFees` on real curves | docs, app | REAL code, DEMO deployment | `SweepFeesJob.sol`; fork tests on a coin launched through the real Pons factory + `test_realCoinWithFeesWaiting_sweepJob` on a live coin (docs/forge-test.txt names it) |
| On mainnet today only the deployer or Pons' operator may sweep; the fork hands that role to the adapter (one change, shown) | docs, verify | REAL (probed) | LOG.md probe: `NotFeeSweepOperator`, hook `feeSweepOperator()` = 0xa101..ca83; `test_sweep_mainnetOperatorMeansNotWorkable`; `/verify` lists the fork-only `setFeeSweepOperator` tx |
| Dip buyback: buys on the real curve when the price dips, tokens to the poster or burned, min-out at the trigger | docs, app | REAL code, DEMO market | `DipBuybackJob.sol`; `test_dip_workBuysOnRealCurveSendsTokensToPoster`, `test_dip_burnModeSendsTokensToDead`; the dip on /app is a labelled fork whale dump |
| Bond slash: calls ARRHON `slash` when it would succeed, with a committed price floor | docs, app | REAL code, DEMO deployment | `BondSlashJob.sol`; `test_bondSlash_paysWorkerWhenDevSells`, `test_bondSlash_sandwichBelowFloorRevertsAndPaysNobody`; ARRHON is deployed on the fork only (copy in `contracts/src/arrhon/`) |
| Two demo agents race; same block -> higher tip wins, the other tx is mined and reverts | home, app | DEMO (labelled "demo agents") | `server/agents.mjs`; anvil `--block-time 1 --order fees`; feed rows carry block, tx index, gas, revert reason from the fork receipt; e2e saw "B won, A lost" in one block |
| Every number in the race feed comes from the fork | app | REAL | feed built from `eth_getTransactionReceipt` (gasUsed, effectiveGasPrice, Worked log payout) |

## Mainnet data (read-only)

| Claim | Where | Status | Evidence |
| --- | --- | --- | --- |
| "N Pons coins have fees waiting right now", with ETH total, block and UTC time | home hero chip, status | REAL | `server/waiting.mjs`: Pons API `?stage=curve` list -> Multicall3 `quoteFeeBalance()+creatorTaxBalance()` on every curve at one pinned block; cached `data/waiting.json`; method text on /status. Samples this run: 4,844 of 8,382 (2.53 ETH, block 138315689, list capped), then 18,074 of 33,162 (10.71 ETH, block 138339430, full list) |
| Live block | home | REAL | `/api/live-block` = `eth_getBlockByNumber latest` on the public RPC, 2.5 s cache |
| Seeded sweep jobs are on real coins with fees waiting | app, jobs | REAL | `pickCoins` takes `waiting.candidates`, re-reads fees on the fork, refuses buyback coins |
| Seeded ARRHON bonds are posted by the coins' real deployers | app | DEMO (impersonated on the fork, said on the page) | `seedBonds`: live `balanceOf(deployer)` pre-filter, then `post` from the deployer address via anvil auto-impersonate |

## Agents

| Claim | Where | Status | Evidence |
| --- | --- | --- | --- |
| `corvee-cli` CLI + MCP server, writes only to a local anvil fork | agents, README | REAL | `cli/lib/board.mjs` `assertLocalFork` (local URL + `web3_clientVersion` anvil + chain 4663); CLI tests "work refuses an RPC that is not a local anvil"; `scripts/mcp-smoke.mjs` live |
| `npx corvee-cli ...` | hero, agents | PLANNED for npm | Package packed (`docs/npm-pack-dry-run.txt`), NOT published; the hero says "packed, not on npm yet: run it from the repo today" |
| `claude mcp add corvee -- npx -y corvee-cli mcp` | agents | PLANNED form + REAL local form | local form `node ./cli/bin/corvee.mjs mcp` shown next to it and tested |

## Token

| Claim | Where | Status | Evidence |
| --- | --- | --- | --- |
| Ticker, contract | token | Announced at launch | `web/` has no ticker (build fails if `$CORVEE` leaks); launched build only after /admin switch (e2e-admin 9/9) |
| Reserve buys back and burns the token once it exists | token | PLANNED | `Reserve.sol`: one-time `setToken`, keeper-only `buyback` with a non-zero minimum, no withdraw; `test_reserve_buybackIsKeeperOnlyWithAFloor`; the reserve balance shown is the fork's |

## Post-quantum layer (BRIEF-PQ, 15 Dec 2026)

Words used: "post-quantum", "quantum-safe key", "hash-based signature". Never "quantum-proof".

| Claim | Where | Status | Evidence |
| --- | --- | --- | --- |
| An agent can be paid into an earnings account keyed by a WOTS+ public key hash (`registerAgent`, `workFor`) | home #pq, docs#pq, brand.json pq_line, CLI help | REAL (on the fork) | `CorveeBoard.registerAgent/workFor`; forge `test_registerAgent_storesKeyAsAccountId`, `test_workFor_creditsAccountNotSender`, `test_workFor_sameRulesAsWork`; fork `test_pq_workForCreditsAccountAndWithdrawPQPays_realCurve`, `test_pq_realLiveCoin_workForAndWithdraw` (live coin SDIG 0xe9b2...65cf) |
| Only a WOTS+ signature, checked on chain, can withdraw those earnings | pq_line, home, docs | REAL | `withdrawPQ` recomputes the key with `WotsVerifier.leafFromSig` and reverts `BadPQSignature` otherwise; there is no other path out of `_agents[..].balance`; `test_withdrawPQ_wrongSignatureReverts` (flipped bit + other seed), `scripts/e2e-pq.mjs` "flipped bit refused on chain" |
| The signature names the recipient and the next key; a submitter cannot redirect it | home step 4, docs | REAL | digest binds chainid, board, account, nonce, recipient, nextKey; `test_withdrawPQ_redirectedRecipientOrNextKeyReverts`, `test_withdrawPQ_otherChainOrBoardDigestDiffers` |
| Each key signs once; every withdrawal commits the next key or retires the account; a replay is refused | home, docs, CLI | REAL | `a.nonce++`, `a.key = nextKey`; `pqKeyUsed`; `test_withdrawPQ_replayReverts`, `test_withdrawPQ_reusedNextKeyReverts`, `test_withdrawPQ_zeroNextKeyRetiresAccount`; e2e-pq "replay refused on chain" |
| A poster can attach a WOTS+ cancel key; then `cancel()` is refused and only `cancelPQ` refunds, to the address it names | home fact 2, docs | REAL | `postPQ/cancelPQ`; `test_cancel_ecdsaPathRefusedForPQJob` (before and after deadline), `test_cancelPQ_validSignatureRefundsRecipient`, `test_cancelPQ_wrongSignatureOrRecipientReverts`, `test_cancelPQ_replayAndWorkedJobRevert`; fork `test_pq_cancelKeyOnRealCoinJob` |
| Old ECDSA paths unchanged for jobs and agents without a key | docs | REAL | `test_oldPaths_unchanged` + the 38 pre-existing tests still green (64/64 total) |
| WOTS+ security rests on keccak256; no elliptic curve; Grover leaves about 128 bits | home fact 1, docs | REAL (standard result, not ours) | scheme in `WotsVerifier.sol` header; n = 256-bit keccak; docs states it holds "if keccak256 holds up" |
| The JS signer (CLI, server, browser) and the Solidity verifier agree | docs | REAL | `contracts/test/fixtures/pq-vector.json` from `cli/lib/wots.mjs`, spent on chain in `test_jsSignerVectorVerifiesOnChain` (withdraw + cancel); `npm test` fails if the vector drifts; zero-dep keccak checked against @noble/hashes on 15 lengths |
| Signature 2,144 bytes; withdrawPQ calldata 2,276 bytes | home, docs | REAL | 67 x 32; `cli/test/pq.test.mjs` asserts 4 + 71 x 32 calldata; e2e-pq output |
| Gas: forge registerAgent 72,843 / workFor 140,442 vs work 95,638 / withdrawPQ 284,506 / postPQ 192,349 / cancelPQ 217,275 | docs | REAL | `test_gas_pq` logs in `docs/forge-test.txt` |
| Gas on the fork: registerAgent ~67,700, workFor on a real sweep 225,510 to 242,622, withdrawPQ 249,424 to 269,530 (9 runs) | docs | REAL (on the fork) | `docs/pq-demo.json` (`scripts/pq-demo.mjs --runs 5`), one single pq-demo run, e2e-pq runs and the CLI smoke in LOG.md; receipts' gasUsed |
| Live demo: key made in your browser, signed in your browser, verified on chain | home #pq | DEMO (local fork) | `web-src/js/lib/pq.js` uses `crypto.getRandomValues`; `scripts/e2e-pq.mjs` 16/16 in Chromium incl. "the seed never left the page" (every POST body only has key, account, recipient, nextKey, pubSeed, sig) |
| The keeper only pays gas | home steps 2, 3, 5 | REAL | `workFor` credits the account (`keeper.balance == 0` in `test_workFor_creditsAccountNotSender`); e2e-pq shows the recipient, not the keeper, got the ETH |
| CLI keys never leave the machine; stored in a local file with a warning | CLI help, docs | REAL | `cli/lib/pq.mjs` writes `~/.corvee/pq-key.json` mode 0600 with a WARNING field; no network call in keygen; `cli/test/pq.test.mjs` asserts the seed is never printed or returned over MCP |
| The CLI never signs two different messages with one key | docs | REAL | pending message saved before send; `cli/test/pq.test.mjs` "a key that already signed one message refuses to sign a different one" |
| NOT claimed: transactions, Pons coins, Robinhood Chain accounts, plain work/post/cancel are ECDSA; keys are one-time; a lost key file locks the funds | home facts 3 and 4, docs "What is not post-quantum" | stated as limits | |

## Not claimed anywhere

No audit, no mainnet deployment, no "quantum-proof", no partnership, no dev-buy or tax talk, no price or return promise. Times are UTC.
