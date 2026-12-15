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

## Not claimed anywhere

No audit, no mainnet deployment, no partnership, no dev-buy or tax talk, no price or return promise. Times are UTC.
