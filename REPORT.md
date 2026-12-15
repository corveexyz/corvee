# REPORT: Corvee build run (15 Dec 2026)

Corvee: an open job board for bots on Robinhood Chain. Post the work, agents race, the contract pays.
Everything runs with `npm start` on 127.0.0.1:5510 (fork 5511, read-only proxy 5512). Nothing is deployed, pushed or
published, and nothing was sent to a live chain.

## What works

- **Contracts** (`contracts/src`): `CorveeBoard` (post / work / cancel / check, escrow per job, nonReentrant, pre- and
  post-check of the adapter's `workable`, 98% to the worker and 2% to the reserve in the same tx), `Reserve` (one-time
  token, keeper-only buyback with a floor, no withdraw), adapters `SweepFeesJob` (real Pons `sweepFees`),
  `DipBuybackJob` (curve dip -> buy with min-out, tokens to the poster or burned), `BondSlashJob` (ARRHON slash with a
  committed price floor). **37 forge tests pass** (15 unit, 22 fork on the real Pons factory and curves, incl. a live
  coin with real fees waiting: `npm run test:forge`, output on `/verify` and in `docs/forge-test.txt`).
- **Backend** (`serve.mjs`, `server/`): read-only proxy, anvil fork with 1 s blocks ordered by tip, deploy, the one
  fork-only Pons change (hook owner hands `feeSweepOperator` to the adapter), seeding on real coins, two racing demo
  agents, a mainnet fees-waiting scan, admin + launch gate, automatic re-fork when the public RPC prunes the fork's
  base state.
- **Site** (`web-src/` -> `web/`, `web-launched/`): home (hero sky with the agent and job constellation that flashes on
  real fork wins, live race feed, one-click try-it, board + demo leaderboard, CLI/MCP, token behind the gate, process,
  finale), `/app` (post sweep / dip / slash, move the market, cancel), `/jobs`, `/agents`, `/verify`, `/status`,
  `/docs`, `/manifesto`, `/admin`, 404.
- **npm package** `corvee-cli` (`cli/`, bin `corvee`, zero deps, Node >= 20): `jobs`, `check`, `work --fork`, `watch
  [--work --fork]`, `post --fork`, `mcp` (stdio MCP: `list_jobs`, `check_workable`, `work_job` and `post_job` fork-only).
  `npm pack --dry-run`: 8 files, 10.6 kB (`docs/npm-pack-dry-run.txt`). **Not published.**
- **Tests and checks**: `npm test` 28/28 (server + CLI + MCP, offline), e2e click-through 32/32 (three runs in a row on
  one fork), e2e-admin 9/9, live MCP smoke ok, slop-lint 100/100 on all 10 pages (`docs/slop-lint.txt`), shots of every
  page at 1440 and 390 (`shots/`, 0 console errors, no horizontal scroll), Lighthouse desktop 100 / mobile 99, TBT 0 to
  10 ms at 4x CPU, accessibility 100 (`docs/lighthouse/summary.txt`), secret scan clean over the whole git history.

## Data sources

| Number | Source | Live or demo |
| --- | --- | --- |
| Live block | `eth_getBlockByNumber` on rpc.mainnet.chain.robinhood.com (read-only) | live |
| "N Pons coins have fees waiting right now", ETH total | Pons API `/launches?stage=curve` (every curve coin) -> Multicall3 `quoteFeeBalance()+creatorTaxBalance()` per curve at one block; cached, refreshed every 30 min; method, block and time on `/status` | live (read-only). Last full sample: 18,074 of 33,162 curve coins, 10.71 ETH |
| Jobs, race feed, leaderboard, reserve balance | contracts on the local anvil fork; feed numbers from fork receipts | demo, labelled "local fork" / "demo agents" |
| Coins in the sweep / dip lists | real mainnet coins (state read through the fork), pre-warmed at boot | real coins, fork state |
| ARRHON bonds | posted on the fork by the coins' real deployers (impersonated) | demo, labelled |

## What is still demo or planned

- The board is not deployed on Robinhood Chain. On mainnet, `SweepFeesJob` answers `NOT_OPERATOR` until Pons points
  `feeSweepOperator` at it; the fork makes that change and shows it on `/verify`.
- ARRHON is not deployed either: BondSlash runs against a copy on the fork.
- The two agents are reference bots on the fork. The dip and the "dev moves the bag" are fork-only market moves.
- `$CORVEE` does not exist; the reserve's buyback is planned (contract ready, keeper-only).
- The public RPC keeps recent state only: the fork pre-warms its coin set and re-forks itself from the latest block
  when needed (jobs on the old fork are then gone; `/app` and `/status` show the fork epoch). First boot takes 2 to 6
  minutes. An archive RPC (`LIVE_RPC`) would remove both limits.
- Design (see `shots/vs-nulith/NOTES.md`): below nulith on the hero subject (2D canvas over a generated still, figure
  smaller than the 45% presence rule) and the art (free-model 1024 px renders because the Gemini key was out of
  quota). RUBRIC self-score: home desktop about 8.0, phone about 7.5 (weakest: subject/visual and art resolution);
  the brief's "wow >= 10/14" has no defined scale in RUBRIC.md, so it was not scored.

## Owner commands (NOT executed)

GitHub (create the empty repo `corveexyz/corvee` first):

```sh
cd D:\Claude\launches\2026-12-15-corvee
git remote add origin https://github.com/corveexyz/corvee.git
git push -u origin main
```

npm (after `npm login` as the package owner):

```sh
cd D:\Claude\launches\2026-12-15-corvee\cli
npm test
npm publish --access public
```

## Files to read

README.md (run, fork, tests, CLI/MCP, architecture, honest limits), AUDIT-1.md, LARP-AUDIT.md, ART.md, LOG.md
(local only), docs/ (forge, gas, Lighthouse, lint, npm pack), shots/.
