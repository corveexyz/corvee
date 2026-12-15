# AUDIT 2 (separate run, fresh eyes, 15 Dec 2026)

A separate headless run audited the repo as an outsider. It started from a clean install on the worker laptop and
followed the README only. It covered the click-through at 1440 and 390, a hostile probe of every `/api/*` route, the
read-only proxy and the fork guards, the contracts, the npm tarball, git hygiene and the copy. `ecc:security-reviewer` is
not installed on this machine, so the contract review went to a separate security-reviewer subagent with no access to
my notes, and I then checked each of its findings against the code. Nothing was deployed, pushed or published, and
nothing was sent to a live chain. The only sends went to the local anvil fork.

Fix commit: `dca28bc fix(audit-2): dip reference price commit, demo-coin guard on visitor writes`.

## Summary

| Severity | Found | Fixed | Accepted (documented) |
| --- | --- | --- | --- |
| CRITICAL | 0 | | |
| HIGH | 0 | | |
| MEDIUM | 2 | 2 | |
| LOW | 7 | 1 | 6 |
| INFO | 4 | 2 | 2 |

## MEDIUM

| # | Finding | Fix | Evidence |
| --- | --- | --- | --- |
| A2-M1 | `DipBuybackJob.create` took the reference price from the curve's spot price at create time. An attacker pumps the curve just before a poster's create lands, so the reference is high and the trigger sits above the real price. The job is then workable at once, and the attacker works it inside their own pump and sells, keeping the spread. | `create(token, dipBps, maxSlipBps, burn, maxRefPrice)`: if spot is above the poster's committed `maxRefPrice`, the create reverts (`RefPriceTooHigh`). A zero trigger price is refused (`PriceTooLow`), which removes a divide-by-zero brick. The server quotes `priceOf` right before the create and commits +1%. | new `test_dip_pumpBeforeCreateReverts`; all dip fork tests pass; `npm run test:forge` 38/38 (`docs/forge-test.txt`); e2e dip job posted and won by demo agent B |
| A2-M2 | The API accepted any Pons curve coin for visitor posts (`POST /api/jobs`) and market moves (`/api/sim/trade`, `/api/sim/dump`). A coin that was never pre-warmed reads uncached state at the fork block. Once the public RPC has pruned that block, the read fails with "historical state", and the server re-forks, wiping every visitor's jobs. So anyone could trigger a wipe every 3 minutes with one request. | Visitor posts and market moves now accept only the pre-warmed demo set, the same set `/api/choices` offers (`assertOffered`). The seed poster is unchanged. The MCP `post_job` description and the CLI README say so. | unit test "visitor coins: only the pre-warmed demo set"; live: a cold coin gets 400 on all three routes, and a demo coin dip post gets 200 |

## LOW

| # | Finding | Decision |
| --- | --- | --- |
| A2-L1 | Dip min-out is anchored to the trigger price, not spot. After a deep dip, the buy's price impact or a sandwich can take the gap between spot and trigger. | **Accepted, documented.** I tried min-out at spot. Two honest fork buys then reverted, because a 0.05 to 0.5 ETH buy on a real curve has more price impact than 10%. The poster's guarantee stays at the trigger price, and the README now says so. |
| A2-L2 | A poster can cancel at any time, including ahead of a pending `work()`. A custom adapter can also answer `workable` differently in an `eth_call` than on chain (bait jobs). Workers lose gas only. | **Accepted, documented** in README "Honest limits". Agents should prefer the three Corvee adapters. |
| A2-L3 | `CorveeBoard.check` says it "never reverts", but a malformed return from a custom adapter, or that adapter running out of gas, escapes the try/catch. | **Accepted.** Only custom adapters can do this, and `/api/jobs` catches per-job read errors. Batch keepers should call per job. |
| A2-L4 | A poster or owner contract that rejects ETH makes its own `cancel` revert, so its own funds stay locked. | **Accepted.** It only affects the party's own funds. |
| A2-L5 | `Reserve` has one keeper and no withdraw path. | **Accepted, documented** in README "Honest limits". This is the AUDIT-1 design (S-H2): a permissionless buyback could be self-sandwiched. |
| A2-L6 | `PonsBurner`: if a curve buy refunds ETH without graduating the coin, the remainder stays in the burner. | **Accepted.** Pons curves refund only on the buy that completes the curve, and that path is handled (pool buy). |
| A2-L7 | `cli/` has no lockfile, so `npm ci` in `cli/` fails. | **Accepted.** The package has zero dependencies, so there is nothing to lock. `npm install --no-package-lock` works, and `npm pack` and the tarball install work. |

## INFO

- The read-only proxy's header comment named port 5502; it is 5512. **Fixed.**
- README, REPORT and `/docs` said 37 forge tests; there are now 38. **Fixed.**
- A `BondSlashJob` task can be created with `minTokensPerEth = 1`. This adds no risk, because ARRHON's own `slash` is
  already permissionless with a caller-chosen minimum (README limits).
- slop-lint: every page now scores 85/100. The warnings are a warm-cream `#fbf8f1` background, 3 equal columns and 2
  tracked-caps label styles. They come from the home redesign that another session committed during this run
  (`f6bfc84`, `5133c2f`, "fresco plaster"). That work is in progress and not mine, so I left its design files alone.
  The owner should re-run `node scripts/slop-lint.mjs` once the redesign settles. The last clean run, 100/100, was
  before those commits (`docs/slop-lint.txt`).

## Checks that passed

| Check | Result |
| --- | --- |
| Clean start | `npm ci` ok (npm 11 skips the esbuild/sharp install scripts, and the build still works). `npm test` 29/29, `forge test` 37 pass + 1 skip (the live-coin test needs `npm run test:forge`, which gives 38/38). `npm run build` ok. `npm start` brings the fork up in about 20 s and finishes seeding in about 4 min. |
| Click-through, 1440 and 390, 10 pages | 0 console errors (the only one is on the 404 page itself, which is expected), no failed requests, no horizontal scroll, every copy button copies, every internal link returns 200. External links: GitHub repo (not created yet, push pending), X. |
| Fork demo end to end (`scripts/e2e.mjs`) | 32/32 on the patched contracts: sweep, dip, slash posted and raced, market moves, cancel refunds bounty and budget, `/status` 6/6 ok, `/verify` forge output and the fork-only change |
| Admin (`scripts/e2e-admin.mjs`) | 9/9: login, Launched switch, the launch gate (ticker/CA/buy link only in the launched build), switch back, logout |
| API hostile probes | Bad JSON, array body, no content type → 400/415. Huge body 413, cross-origin write 403, unknown host 421, PUT/DELETE 405, bad ids 400/404, path traversal 404, bad percent-encoding 400. Admin config without a session or with a forged cookie 401. 500 errors are reported as `internal error` with no stack. No secrets in any response (`/api/config` pre-launch has no CA). |
| Rate limits | Write routes: the 61st write in 10 min from one IP gets 429. Market moves have a global 20/min cap. Admin login is limited to 8 per 15 min per IP (unit test). |
| Read-only proxy | `eth_sendRawTransaction`, `eth_sendTransaction`, `anvil_*` and `personal_sign` are refused, including inside batches. Browser `Origin` 403, GET 405. |
| Fork guards | Server: `sendTx` / `setBalance` call `assertFork` (anvil on chain 4663), and `FORK_RPC` must be local. CLI: `work` without `--fork` refused; `--rpc` set to the mainnet URL refused (not local); `--rpc` set to the local read-only proxy refused (not anvil). |
| npm package | `npm pack`: 8 files. The tarball installs into a temp folder. `--version`, `--help`, `jobs`, `check`, `post --fork`, `work --fork`, `watch --work --fork` all work (`watch --work --fork` won job #10 against the demo agents and was paid 0.00294 ETH on the fork). `mcp` over stdio works: initialize, tools/list, check_workable, and post_job with an error result. |
| Git | `scripts/secret-scan.mjs --history`: clean, 138 files across all history. No `.env`, admin hash, password file or `data/config.json` was ever committed. `.gitignore` covers those, plus logs, tarballs, scratch and LOG.md. `.github/workflows/ci.yml` parses (jobs `node`, `forge`). |
| Copy | No WIB, Indonesia, NFA, "not affiliated" or "financial advice" in shipped pages; the build bans them. The only numbers are real parameters (0.002 ETH bounty, 0.5 ETH whale buy, 0.0001 ETH minimum). Live numbers come from the scan with block and time. Fork data is labelled "local fork" / "demo agents". |
