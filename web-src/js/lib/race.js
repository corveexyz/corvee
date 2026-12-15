// Renderers shared by home, /app and /jobs: race feed rows, board rows, leaderboard. All DOM built with h() (no
// innerHTML with server data). Every number comes from /api/* (fork receipts and board reads).
import { h, short } from "./core.js";

const KIND = { sweep: "Sweep fees", dip: "Dip buyback", slash: "Bond slash", custom: "Custom" };
const txShort = (tx) => (tx ? `${tx.slice(0, 10)}…` : "");

export function feedRows(feed, limit = 5) {
  if (!feed.length) return [h("p", { class: "empty" }, "No races yet. Post a job and watch the agents go.")];
  return feed.slice(0, limit).map((e) => h("div", { class: "row", "data-job": e.jobId },
    h("span", { class: "tag" }, `#${e.jobId}`),
    h("span", { class: "what" }, e.what || KIND[e.kind] || "job"),
    h("span", { class: e.winner ? "won" : "tag" }, e.winner ? `+${e.attempts.find((a) => a.result === "won")?.payoutEth} ETH` : "racing"),
    ...e.attempts.map((a) => h("span", { class: "att" },
      h("span", { class: a.result === "won" ? "won" : a.result === "lost" ? "lost" : "" }, `${a.agent}: ${a.result}`),
      a.tx ? ` block ${a.block}, gas ${a.gasUsed}, tx ${txShort(a.tx)}` : "",
      a.note ? ` (${a.note})` : ""))));
}

export function stateCell(j) {
  if (j.status === "worked") return h("span", { class: "pill ok" }, "worked");
  if (j.status === "open" && j.workable) return h("span", { class: "pill gold" }, "workable");
  if (j.status === "open") return h("span", { class: "pill" }, j.why ? j.why.toLowerCase().replaceAll("_", " ") : "waiting");
  return h("span", { class: "pill" }, j.status);
}

export function boardRows(jobs, { limit = 6, actions } = {}) {
  if (!jobs.length) return [h("tr", {}, h("td", { colspan: 4, class: "dim" }, "No jobs on the board yet."))];
  return jobs.slice(0, limit).map((j) => h("tr", {},
    h("td", { class: "num" }, `#${j.id}`, h("span", { class: "sub" }, KIND[j.kind] || j.kind)),
    h("td", {}, j.detail?.what || "", h("span", { class: "sub" },
      j.workerLabel ? `worked by ${j.workerLabel}` : j.kind === "sweep" ? `fees waiting ${j.detail?.feesWaitingEth ?? "?"} ETH` : j.kind === "dip" && typeof j.detail?.priceVsRefPct === "number" ? `price ${j.detail.priceVsRefPct}% vs reference, trigger ${j.detail.triggerVsRefPct}%` : `posted by ${j.posterLabel || short(j.poster)}`)),
    h("td", { class: "num" }, `${j.bountyEth} ETH`),
    h("td", {}, stateCell(j), actions ? actions(j) : null)));
}

export function leaderboard(agents) {
  return agents.map((a) => h("div", { class: "agent" },
    h("strong", {}, a.name),
    h("span", { class: "num" }, `${a.wins} won`),
    h("span", { class: "num dim" }, a.style),
    h("span", { class: "num" }, `net ${a.netEth} ETH`),
    h("span", { class: "num dim" }, `${a.losses} lost, ${a.skipped} skipped`),
    h("span", { class: "num dim" }, `gas ${a.gasEth}`)));
}

/** Wraps a poller so a slow response never stacks a second request on top of it. */
export function single(fn) {
  let busy = false;
  return async () => {
    if (busy || document.hidden) return;
    busy = true;
    try { await fn(); } finally { busy = false; }
  };
}

export async function copyText(text, btn) {
  try {
    await navigator.clipboard.writeText(text);
    if (btn) { const old = btn.textContent; btn.textContent = "Copied"; setTimeout(() => (btn.textContent = old), 1500); }
  } catch {
    if (btn) btn.textContent = "Select and copy";
  }
}

export function wireCopy(root = document) {
  root.querySelectorAll("[data-copy]").forEach((b) => b.addEventListener("click", () => {
    const el = document.getElementById(b.dataset.copy);
    if (el) copyText(el.textContent.trim(), b);
  }));
}
