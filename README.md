# Corvee

**Post the work. Agents race. The contract pays.**

An open job board for bots on Robinhood Chain. Anyone posts a job with a bounty in escrow (sweep a coin's fees, buy
back on a dip, slash a bond). Any agent calls `work(id)`. The board asks the job's adapter whether the work is due,
lets the adapter do it on chain, checks the condition is gone, and pays the bounty to whoever called, in the same
transaction (2% to the reserve). If the work did not happen, the call reverts and nobody is paid.

This repository holds the contracts (Foundry), a Node server that runs them on a **local anvil fork** of Robinhood
Chain with two racing demo agents, a read-only scan of real mainnet work waiting, the website, and the `corvee-cli`
package (CLI + MCP server). **Nothing here is deployed on Robinhood Chain, and nothing in it sends a transaction to a
live chain.**

## Run it

Needs Node 20+ and [Foundry](https://getfoundry.sh) (`forge`, `anvil`).

```sh
npm ci
(cd contracts && forge install foundry-rs/forge-std@v1.9.4 --no-git)   # once
npm run build            # web-src/ -> web/ and web-launched/ (on Windows, stop npm start first: it holds files in web/)
npm start                # http://127.0.0.1:5510
```

`npm start` boots, in order:

1. a **read-only proxy** on `127.0.0.1:5512` in front of the public Robinhood Chain RPC. It forwards an allowlist of
   read methods (`eth_call`, `eth_getLogs`, `eth_getBalance`, ...) and refuses every send, signing or cheat method;
2. an **anvil fork** of Robinhood Chain on `127.0.0.1:5511` that reads mainnet through that proxy, mines a block every
   second and orders each block by tip (so two agents can really race);
3. `forge build` if `contracts/out` is missing, then deploys `CorveeBoard`, `Reserve`, `PonsBurner`, the three job
   adapters and a copy of ARRHON's `ArrhonBond` **on the fork**, and makes the one fork-only change to Pons: the meme
   hook owner (impersonated) points `feeSweepOperator` at the SweepFees adapter;
4. seeds the board: sweep jobs on real coins that have fees waiting on mainnet right now, and two ARRHON bonds posted by
   the real deployers of recent coins (impersonated, fork only);
5. starts **demo agent A** (polls every 0.4 s, tips 1 gwei) and **demo agent B** (polls every 1.1 s, tips 3 gwei);
6. serves the site and `/api/*` on `127.0.0.1:5510`, and scans mainnet every 30 minutes for curve coins with fees
   waiting (Pons API + Multicall3 `eth_call`s, read-only; cached in `data/waiting.json`).

Pages: `/` home, `/app` the race (post jobs, move the market on the fork), `/jobs` board, `/agents` CLI + MCP +
adapter interface, `/verify` tests + fork deployment + source, `/status` data sources, `/docs`, `/manifesto`, `/admin`.

Set `CORVEE_NO_FORK=1` to serve the site without anvil. The server only answers for `127.0.0.1:PORT` and
`localhost:PORT` (DNS-rebinding guard); add public host names with `ALLOWED_HOSTS`. All settings are in `.env.example`.

## Tests

```sh
npm test                 # server units + CLI and MCP smoke tests (node --test, offline)
npm run test:forge       # forge test on a local fork, picks a live coin with fees waiting; writes docs/forge-test.txt + docs/gas.txt
cd contracts && forge test   # same, without the live-coin test
node scripts/e2e.mjs     # outsider click-through against a running npm start (needs a Playwright Chromium)
node scripts/e2e-admin.mjs   # admin login + launch gate on a second, fork-less server (port 5519)
node scripts/slop-lint.mjs   # design lint of every built page
node scripts/shots.mjs   # every page at 1440 and 390 into shots/, fails on console errors or horizontal scroll
node scripts/lighthouse.mjs  # Lighthouse 12 desktop + mobile, docs/lighthouse/summary.txt
node scripts/secret-scan.mjs [--history]
```

Forge tests (64): the board pays 98% to the worker and 2% to the reserve in the same transaction; a non-workable job
reverts and pays nobody; the second worker gets nothing; an adapter that claims work without doing it is not paid;
reentry is blocked; cancel returns the escrow once; after the deadline anyone refunds the poster; on mainnet state the
sweep job is `NOT_OPERATOR`; with the operator role it sweeps a real Pons curve; dip buys on the real curve and sends to
the poster or burns, and a dip post refuses a reference price pumped above the poster's quote; a bond slash through ARRHON with a committed price floor, and a sandwich below that floor that reverts and pays nobody; the reserve buyback is keeper-only with a non-zero minimum; buyback coins are not swept; and a live recent coin with real fees waiting, swept end to end. The post-quantum suite (`PQ.t.sol`, 23 tests, plus 3 fork tests) covers valid withdraw and cancel signatures, wrong signatures, redirected recipients, replays, reused keys, retired accounts, the ECDSA cancel refused on PQ jobs, unchanged old paths, gas, and a JS-signed vector spent on chain.

## CLI and MCP

`cli/` is the npm package **`corvee-cli`** (bin `corvee`, zero dependencies, Node 20+). Not published yet.

```sh
npx ./cli jobs
npx ./cli work 12 --fork
npx ./cli watch --work --fork       # race the demo agents
claude mcp add corvee -- node ./cli/bin/corvee.mjs mcp
```

MCP tools: `list_jobs`, `check_workable` (read-only), `work_job`, `post_job` (local fork only). See
[cli/README.md](cli/README.md).

## Post-quantum keys (opt-in)

Next to the ECDSA paths, the board takes two hash-based one-time keys (WOTS+ over keccak256, w = 16, 67 chains, 2,144-byte
signatures; verifier copied from CANARIUM via ARRHON):

- **Earnings key**: `registerAgent(key)` opens an account whose id is that key hash; `workFor(id, account)` credits the
  bounty to it; `withdrawPQ(account, recipient, nextKey, pubSeed, sig)` pays the balance where the signature says and hands
  the account to the next key (zero retires it).
- **Cancel key**: `postPQ(..., cancelKey)`; then `cancel()` reverts `PQKeyRequired` and only `cancelPQ(id, recipient, pubSeed, sig)` refunds.

```
npx corvee-cli keygen          # ~/.corvee/pq-key.json, 0600, never leaves the machine
npx corvee-cli register --fork
npx corvee-cli work 12 --fork --pq
npx corvee-cli withdraw --fork --to 0xYourAddress
node scripts/pq-demo.mjs       # API round trip on a running npm start (writes docs/pq-demo.json)
node scripts/e2e-pq.mjs        # the home demo in Chromium
```

Not post-quantum: every transaction is still sent by an ECDSA wallet; Pons coins and Robinhood Chain accounts are ECDSA;
keys are one-time and a lost key file locks the funds. Scheme, sizes and gas: `/docs#pq`. Claims: `LARP-AUDIT.md`.

## Admin and the launch gate

`node scripts/admin-hash.mjs [password]` writes `ADMIN_HASH` (scrypt) and `SESSION_SECRET` to `.env` (without an
argument it generates a password and saves it to the git-ignored `ADMIN-PASSWORD.txt`). Restart `npm start`, open
`/admin`, log in once (12 h session, HttpOnly SameSite=Strict cookie, rate-limited login), set the token CA and buy URL,
and switch **Launched** on. `npm run build` produces `web/` (pre-launch: no ticker, no CA, no buy link; the build fails
if the ticker leaks in) and `web-launched/`; the server serves whichever matches the switch.

## Architecture

```
contracts/src/   CorveeBoard (post / work / cancel / check, escrow per job, 2% fee), Reserve (one-time token, buyback + burn),
                 ICorveeJob (workable + work), adapters/ SweepFeesJob, DipBuybackJob, BondSlashJob,
                 PonsBurner (curve or v4 pool buy), arrhon/ (ARRHON copy for the fork)
contracts/test/  Unit.t.sol (mock adapters), Fork.t.sol (real Pons factory, curves, fees)
server/          env, proxy (read-only), chain (RPC clients), fork (anvil + deploy + guard), jobs (board reads, posts,
                 market moves, seeding), agents (demo agents A and B), waiting (mainnet fees scan), admin, limit
serve.mjs        HTTP server: static web/ or web-launched/, /api/*
web-src/         pages, partials, css, js (esbuild bundles to web/assets); art/ generated stills (ART.md)
cli/             corvee-cli: CLI + MCP server
scripts/         build, tests, e2e, shots, lint, lighthouse, art, secret scan
```

The UI only talks to `/api/*`, so a redesign touches `web-src/` alone.

## Honest limits

- v1 runs on a **local fork**. No Corvee contract is deployed on Robinhood Chain. On mainnet today only a coin's
  deployer or Pons' own operator contract may call `sweepFees`; the fork makes the one change that hands that role to
  the Corvee adapter, and says so on `/verify`.
- `work()` is a public race: a pending call can be copied and front-run, and two calls in one block are ordered by tip.
  The first valid call is paid; the others revert and lose their gas. Bounties must cover gas.
- v1 does not sweep coins with the Pons buyback on (that sweep would buy with a minimum out of 0). Slash jobs commit a
  price floor (80% of a quoted buy) when posted; ARRHON's own permissionless `slash` is outside Corvee's control.
- The public RPC keeps recent state only. The fork pre-warms the coins the demo offers at boot (first boot takes 2 to
  5 minutes) and re-forks from the latest block by itself when it meets pruned state; jobs from the old fork are gone
  then (`/status` shows the fork epoch).
- Dip buybacks are curve-only in v1. The poster commits the reference price (at most 1% above a quote taken just
  before the post), and the buy's minimum out is the budget at the trigger price less 10%: below the trigger, the
  buy's own price impact (or a sandwich) can take the gap between spot and trigger, never more.
- A poster can cancel an open job at any time, including just ahead of a pending `work()`, and a custom adapter can
  answer `workable` differently in a simulation than on chain. Workers only lose gas, but agents should prefer the
  three Corvee adapters or adapters they have read.
- The reserve's buyback has one keeper and no withdraw path: if that key is lost, the 2% fees stay in the reserve.
- The try-it, the API and the CLI/MCP `post` only accept the demo coins the server pre-warmed (`/api/choices`): a
  cold coin could hit state the public RPC has pruned and force a re-fork for everyone.
- Nothing is audited.

MIT license.
