# AUDIT 1 (build run, 15 Dec 2026)

Two independent reviews ran on the committed repo: `ecc:code-reviewer` (correctness and quality) and
`ecc:security-reviewer` (live-chain write paths, API, admin, static serving, XSS, contracts, git history). Then an
outsider click-through (`scripts/e2e.mjs`, Playwright) of every page, link, button, form and copy button, plus the admin
launch gate (`scripts/e2e-admin.mjs`). Every finding below has its fix and evidence.

## Summary

| Source | CRITICAL | HIGH | MEDIUM | LOW |
| --- | --- | --- | --- | --- |
| security review | 0 | 2 (fixed) | 6 (5 fixed, 1 accepted) | 4 (3 fixed, 1 accepted) |
| code review | 0 | 0 | 4 (fixed) | 10 (fixed) |
| own testing | | 1 (fixed) | 3 (fixed) | |

## HIGH

| # | Finding | Fix | Evidence |
| --- | --- | --- | --- |
| S-H1 | `BondSlashJob` called `slash(id, 1)`: the paid worker could sandwich the slash buy and keep most of the bond | A slash task now commits a price floor (`create(bondId, minTokensPerEth)`); the server quotes the slash buy with an `eth_call` and posts 80% of it; `work` passes `amount x floor` as `minBurned` | `test_bondSlash_sandwichBelowFloorRevertsAndPaysNobody` (worker pumps the curve first: reverts, bond still holding, bounty still in escrow), `test_bondSlash_paysWorkerWhenDevSells` asserts burned >= floor |
| S-H2 | `Reserve.buyback(minBurned)` was permissionless with a caller-chosen minimum (self-sandwich) | keeper-only (the deployer), `minBurned > 0` required, at most 1 ETH per call | `test_reserve_buybackIsKeeperOnlyWithAFloor` |
| O-H1 | Own find: the public RPC prunes state about 10 to 15 minutes after the fork block, so later reads of uncached slots fail ("historical state is not available") | boot pre-warms every slot the demo flows touch for a fixed coin set (eth_call simulations) and the form offers only that set; on a pruned-state error the server re-forks from the latest block (`anvil_reset`), redeploys, reseeds, retries with a pause on rate limits; an idle-only probe covers direct CLI/MCP clients; /app shows the fork epoch | e2e 32/32 three runs in a row on one fork; LOG.md re-fork lines |

## MEDIUM

| # | Finding | Fix |
| --- | --- | --- |
| S-M3 | `sweepFees(0)` sandwichable on coins with the Pons buyback on | `SweepFeesJob.workable` returns `BUYBACK_ON` for those coins; `test_sweep_buybackCoinNotWorkable` |
| S-M4 | Rate limits keyed on the socket address (shared behind a proxy) | `TRUST_PROXY=1` opt-in reads the first `X-Forwarded-For` hop; default stays the socket |
| S-M5 | Unauthenticated market moves change the shared fork | global limiter on `/api/sim/*` (20 per minute) on top of the per-IP write limit |
| S-M6 | anvil :5511 has no auth (local only, cheatcodes open) | ACCEPTED: fork-only state, bound to 127.0.0.1, `--allow-origin` limited to the site; the read-only proxy still refuses every write upstream. Documented here |
| S-M7 | Admin session not revocable | server-side session set; logout deletes the nonce; test "logout revokes the session server-side" |
| S-M8 / C-L | Workers can be griefed by malicious adapters | demo agents only race Corvee's own adapters; documented for bot authors on /agents ("How to win") |
| C-M1 | Agents re-logged a skipped job every poll | one decision per agent per job (`done` set) |
| C-M3 | `eth_sendTransaction` retried on timeout (double post / double work) | `rpc.mjs` never retries `eth_send*`; non-2xx HTTP throws; test "rpc never retries a send" |
| C-M4 | Pollers stacked requests on a heavy endpoint | `listJobs` 1 s single-flight cache server-side; `single()` in-flight guard on every page poller |
| O-M | Bond seeding found 0 holders on one boot (most devs sell early) | live `balanceOf` pre-filter over 4 API pages; bonds are replenished when none is holding |
| O-M | Lazy art and the finale canvas missing from full-page shots | shot script walks the page first |
| O-M | `[hidden]` lost to `.field{display:grid}` on /app | `[hidden]{display:none !important}` |

## LOW (all fixed unless noted)

Leaderboard label "too late" also counted gas skips (now "skipped"); wrong error attribution after a send (pre-send vs
post-send handled apart, a sent tx with an unread receipt shows as "unknown" with its hash); expired jobs polled forever
(filtered); job totals over the newest 120 only (now labelled "newest N listed"); dip budget stranded if the board post
failed (adapter `cancel` on failure); cancel button stayed disabled after an error; "undefined%" on unreadable dip
detail; one bad tick ended `corvee watch` (caught per tick); MCP `tip_gwei` unvalidated (0 to 1000 enforced); duplicated
read-method allowlist (ACCEPTED: identical lists, both tested); `readJson` without a body timeout (ACCEPTED: Node's
`requestTimeout` applies); unbounded admin attempt map (ACCEPTED: keys are IPs, pruned by window); proxy without a Host
check (ACCEPTED: read-only and refuses browsers).

## Verified clean by the reviewers

No path sends to the live chain (proxy allowlist exact-match per batch item, `live` client read-only, `assertFork` and
`assertLocalFork` before every send, `FORK_RPC` pinned to localhost). Path traversal, bad Host (421), cross-origin POST
(403), non-JSON (415), bad token (400), unauthenticated admin write (401) all refused live. No `innerHTML` with server
data. Board escrow: status set before transfers, `nonReentrant`, single payout, cancel always pays the poster. Secret
scan over the full history: clean.

## Outsider click-through (after the fixes)

`node scripts/e2e.mjs`: 32/32, three consecutive runs on the same fork. Hero command copy; fees-waiting number;
home try-it posts a real sweep job, an agent wins and is paid 0.00196 ETH; /app sweep after a whale trade, dip after a
whale dump (B won, A's tx reverted in the same block), slash after the dev moves 25% of the bag; a second slash on the
slashed bond refused; cancel returns bounty and dip budget; bad token 400; cross-origin 403; /jobs totals; /status 6
sources; /verify forge output and the fork-only change; /admin wrong password; every internal link 200; 0 console
errors. `node scripts/e2e-admin.mjs`: 9/9 (login, Launched shows $CORVEE + CA + buy link, off hides it, logout).
`node scripts/mcp-smoke.mjs`: initialize, 4 tools, list_jobs, check_workable, post_job, work_job (nothing sent while
not workable). Every number is real or labelled demo: see LARP-AUDIT.md.
