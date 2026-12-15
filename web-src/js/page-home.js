// Home: "The School of Agents" hero (pinned push through the fresco into the coin changing hands, GSAP ScrollTrigger +
// Lenis), the jobs ticker, live block + fees waiting (mainnet, read-only), the race feed and board from the fork, the
// try-it run and the finale field.
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import Lenis from "lenis";
import { $, api, boot, h, reduced, setMsg } from "./lib/core.js";
import { feedRows, boardRows, leaderboard, copyText, wireCopy, single } from "./lib/race.js";
import { createField } from "./lib/field.js";
import { pqDemo } from "./lib/pq.js";

boot();
wireCopy();
pqDemo($("[data-pq-demo]"));
const calm = reduced();
const sky = null;
if ($("[data-field]")) createField($("[data-field]"), { reduced: calm });

// ------------------------------------------------------------------ hero: push through the crowd into the ledger
if (!calm && $("[data-athens]")) {
  gsap.registerPlugin(ScrollTrigger);
  if (matchMedia("(pointer: fine)").matches) {
    const lenis = new Lenis({ lerp: 0.1, anchors: true });
    lenis.on("scroll", ScrollTrigger.update);
    gsap.ticker.add((t) => lenis.raf(t * 1000));
    gsap.ticker.lagSmoothing(0);
  }
  const plate = $("[data-plate]");
  // move the ledger (52.4% / 52% of the plate) to the centre of the screen while zooming into it
  const toCentre = () => {
    const r = plate.getBoundingClientRect();
    const st = gsap.getProperty(plate, "x") || 0, sy = gsap.getProperty(plate, "y") || 0;
    return { x: innerWidth / 2 - (r.left - st + r.width * 0.524), y: innerHeight / 2 - (r.top - sy + r.height * 0.52) };
  };
  const tl = gsap.timeline({
    defaults: { ease: "none" },
    scrollTrigger: { trigger: "[data-athens]", start: "top top", end: "bottom bottom", scrub: true, invalidateOnRefresh: true },
  });
  const out = { tl: { x: -80, y: -40 }, tr: { x: 80, y: -40 }, bl: { x: -80, y: 50 }, br: { x: 80, y: 50 } };
  for (const [k, v] of Object.entries(out)) tl.to(`[data-edge="${k}"]`, { ...v, opacity: 0, duration: 0.14 }, 0);
  tl
    .fromTo(plate, { x: 0, y: 0, scale: 1 }, { x: () => toCentre().x, y: () => toCentre().y, scale: 5.2, duration: 0.66, ease: "power2.in" }, 0.04)
    .to(".l-front", { scale: 1.7, opacity: 0, duration: 0.4, ease: "power1.in" }, 0.14)
    .to(".l-mid", { scale: 1.07, duration: 0.6, ease: "power1.in" }, 0.08)
    .fromTo("[data-hands]", { opacity: 0, scale: 1.28 }, { opacity: 1, duration: 0.14 }, 0.58)
    .to("[data-hands]", { scale: 1, duration: 0.36, ease: "power2.out" }, 0.58)
    .fromTo("[data-handoff]", { opacity: 0, y: 30 }, { opacity: 1, y: 0, duration: 0.1, ease: "power2.out" }, 0.8);
  // opening: the fresco is there from the first frame and settles in; the labels pin themselves to the edges
  gsap.from("[data-intro]", { scale: 1.14, opacity: 0, filter: "blur(10px)", duration: 1.8, ease: "expo.out", clearProps: "filter" });
  for (const [k, v] of Object.entries(out)) gsap.from(`[data-edge="${k}"]`, { x: v.x * 0.6, y: v.y * 0.6, opacity: 0, duration: 1.1, ease: "expo.out", delay: 0.55 + "tl tr bl br".split(" ").indexOf(k) * 0.08 });
  addEventListener("load", () => ScrollTrigger.refresh());
}

// ------------------------------------------------------------------ ticker: real jobs on the fork + fees on mainnet
async function ticker() {
  const track = $("[data-ticker]");
  if (!track) return;
  const items = [];
  try {
    const f = await api("/api/feed");
    for (const e of f.feed.slice(0, 10)) {
      const won = e.attempts?.find((a) => a.result === "won");
      items.push({ text: `#${e.jobId} ${(e.what || e.kind || "job").toLowerCase()}${won ? ` · +${won.payoutEth} ETH to ${e.winner}` : " · racing"}`, paid: !!won });
    }
  } catch { /* fork not ready: the mainnet item still shows */ }
  try {
    const w = await api("/api/waiting");
    items.push({ text: `${fmtInt(w.coinsWithFees)} Pons coins have fees waiting · mainnet block ${fmtInt(w.block)}` });
  } catch { /* scan not ready */ }
  if (!items.length) return;
  const row = () => items.map((i) => h("span", { class: i.paid ? "paid" : "" }, i.text));
  track.replaceChildren(...row(), ...row().map((n) => (n.setAttribute("aria-hidden", "true"), n)));
  track.style.setProperty("--dur", `${Math.max(30, track.scrollWidth / 2 / 60)}s`);
}

$("[data-copy-cmd]")?.addEventListener("click", async () => {
  await copyText($("[data-cmd]").textContent, null);
  $("[data-cmd-note]").textContent = "Copied. Run it next to npm start in the repo.";
});

const fmtInt = (n) => Number(n).toLocaleString("en-US");
const hhmm = (iso) => new Date(iso).toISOString().slice(11, 16);

async function chain() {
  try {
    const b = await api("/api/live-block");
    $("[data-block]").textContent = fmtInt(b.number);
  } catch {
    $("[data-block]").textContent = "unavailable";
  }
  try {
    const w = await api("/api/waiting");
    $("[data-fees-coins]").textContent = fmtInt(w.coinsWithFees);
    $("[data-fees-meta]").textContent = `${w.totalFeesEth} ETH on ${fmtInt(w.coinsScanned)} curves, block ${fmtInt(w.block)}, ${hhmm(w.computedAt)} UTC`;
  } catch (e) {
    $("[data-fees-coins]").textContent = "?";
    $("[data-fees-meta]").textContent = e.status === 503 ? "first scan running" : "scan unavailable";
  }
}

let seenWon = new Set();
let firstFeed = true;
async function feed() {
  try {
    const f = await api("/api/feed");
    $("[data-feed]").replaceChildren(...feedRows(f.feed, 4));
    for (const e of f.feed) {
      if (e.winner && !seenWon.has(e.jobId)) {
        seenWon.add(e.jobId);
        if (!firstFeed) {
          sky?.flash();
          $(`[data-feed] [data-job="${e.jobId}"]`)?.classList.add("flash");
        }
      }
    }
    firstFeed = false;
  } catch (e) {
    $("[data-feed]").replaceChildren(h("p", { class: "empty" }, e.status === 503 ? "The local fork is starting." : "The fork is not reachable."));
  }
}

async function board() {
  try {
    const [j, a] = await Promise.all([api("/api/jobs"), api("/api/agents")]);
    $("[data-board]").replaceChildren(...boardRows(j.jobs, { limit: 6 }));
    $("[data-lb]").replaceChildren(...leaderboard(a.agents));
    $("[data-reserve]").textContent = `Reserve on the fork right now: ${j.reserveEth} ETH from ${j.totals.worked} paid jobs.`;
  } catch {
    $("[data-board]").replaceChildren(h("tr", {}, h("td", { colspan: 4, class: "dim" }, "The local fork is not ready.")));
  }
}

// ------------------------------------------------------------------ try it: post a real sweep job, watch it raced
const rail = $("[data-rail]");
const step = (k, text, cls = "on") => {
  const li = rail.querySelector(`[data-k="${k}"]`);
  li.classList.add(cls);
  li.querySelector("[data-out]").textContent = text;
};
$("[data-run]")?.addEventListener("click", async (ev) => {
  const btn = ev.currentTarget;
  const msg = $("[data-run-msg]");
  btn.disabled = true;
  rail.querySelectorAll("li").forEach((li) => { li.classList.remove("on", "paid"); li.querySelector("[data-out]").textContent = ""; });
  try {
    setMsg(msg, "Picking a real coin with fees waiting.");
    const c = await api("/api/choices");
    let coin = c.sweep.find((x) => x.hasFees);
    if (!coin && c.sweep[0]) {
      // every demo coin was swept already: a fork whale trades first, so fees build up again
      setMsg(msg, `Fees on the demo coins were already swept. A fork whale trades ${c.sweep[0].symbol} to build new fees.`);
      const t = await api("/api/sim/trade", { token: c.sweep[0].token });
      coin = { ...c.sweep[0], feesWaitingEth: t.feesAfterEth };
    }
    if (!coin) throw new Error("No demo coin is readable on the fork right now. Try /app for the other jobs.");
    setMsg(msg, `Posting a sweep job on $${coin.symbol}.`);
    const r = await api("/api/jobs", { kind: "sweep", token: coin.token, bounty: 0.002, minutes: 30 });
    step("post", `job #${r.id} on $${coin.symbol}, ${coin.feesWaitingEth} ETH of fees waiting, tx ${r.steps.at(-1).tx.slice(0, 12)}…`);
    setMsg(msg, "Agents are racing.");
    for (let i = 0; i < 40; i++) {
      await new Promise((t) => setTimeout(t, 700));
      const f = await api("/api/feed");
      const e = f.feed.find((x) => x.jobId === r.id);
      if (e?.attempts.length) step("race", e.attempts.map((a) => `${a.agent}: ${a.result}${a.block ? ` in block ${a.block}` : ""}`).join(". "));
      if (e?.winner) {
        const w = e.attempts.find((a) => a.result === "won");
        step("paid", `${e.winner} paid ${w.payoutEth} ETH, gas ${w.gasUsed}, tx ${w.tx.slice(0, 12)}…`, "paid");
        rail.querySelector('[data-k="paid"]').classList.add("on");
        setMsg(msg, "Done. Real mainnet fees, swept on the fork.");
        sky?.flash();
        feed();
        board();
        return;
      }
    }
    setMsg(msg, "No agent has worked it yet. See the board.", true);
  } catch (e) {
    setMsg(msg, e.message, true);
  } finally {
    btn.disabled = false;
  }
});

// ------------------------------------------------------------------ polling (only while the tab is visible)
chain();
feed();
board();
ticker();
setInterval(single(ticker), 30000);
setInterval(single(feed), 2500);
setInterval(single(board), 8000);
setInterval(single(chain), 15000);
