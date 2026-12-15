// /app: post a job on the fork as the visitor, move the market (fork only), watch the race, cancel your own jobs.
import { $, $$, api, boot, h, setMsg, explain } from "./lib/core.js";
import { feedRows, boardRows, leaderboard, single } from "./lib/race.js";

boot();
const form = $("[data-post]");
let kind = "sweep";
let choices = null;
const HELP = {
  sweep: "Sweep the fees waiting on a real Pons curve. Workable when fees are there; the agent that sweeps is paid the bounty.",
  dip: "Escrow a buy budget. A fork whale buys 1 ETH first (the run-up), then the job is workable when the price falls below your trigger. The winner buys for you on the real curve.",
  slash: "Bounty on an ARRHON dev bond. Workable when the dev's bag falls below the pledge. The winner slashes it: the bond buys the coin and burns it.",
};

function setKind(k) {
  kind = k;
  $$("[data-kind]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.kind === k)));
  $$("[data-for]").forEach((el) => { el.hidden = !el.dataset.for.split(" ").includes(k); });
  $("[data-kind-help]").textContent = HELP[k];
  fillCoins();
}
$$("[data-kind]").forEach((b) => b.addEventListener("click", () => setKind(b.dataset.kind)));

function fillCoins() {
  if (!choices) return;
  const sel = $("#f-token");
  const list = kind === "dip" ? choices.dip.map((c) => [c.token, `$${c.symbol}`]) : choices.sweep.map((c) => [c.token, `$${c.symbol}, ${c.feesWaitingEth} ETH of fees waiting`]);
  const keep = sel.value;
  sel.replaceChildren(...(list.length ? list.map(([v, t]) => h("option", { value: v }, t)) : [h("option", { value: "" }, "No coin available right now")]));
  if (list.some(([v]) => v === keep)) sel.value = keep;
  $("#f-bond").replaceChildren(...(choices.bonds.length
    ? choices.bonds.map((b) => h("option", { value: b.bondId }, `#${b.bondId} $${b.symbol}, ${b.bondEth} ETH bond, ${b.status}${b.slashable ? ", slashable now" : ""}`))
    : [h("option", { value: "" }, "No ARRHON bonds on the fork")]));
}

async function loadChoices() {
  try {
    choices = await api("/api/choices");
    fillCoins();
  } catch (e) {
    setMsg($("[data-msg]"), e.message, true);
  }
}

form.addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const btn = form.querySelector("button[type=submit]");
  const f = form.elements;
  const body = { kind, bounty: Number(f.bounty.value), minutes: Number(f.minutes.value) };
  if (kind !== "slash") body.token = f.token.value;
  if (kind === "dip") Object.assign(body, { dipPct: Number(f.dipPct.value), budget: Number(f.budget.value) });
  if (kind === "slash") body.bondId = Number(f.bondId.value);
  btn.disabled = true;
  setMsg($("[data-msg]"), "Sending to the fork.");
  $("[data-steps]").replaceChildren();
  try {
    const r = await api("/api/jobs", body);
    setMsg($("[data-msg]"), `Job #${r.id} posted: ${r.job.detail?.what}. ${r.job.workable ? "Workable now: the agents are on it." : `Not workable yet (${r.job.why}).`}`);
    $("[data-steps]").replaceChildren(...r.steps.map((s) => h("li", {}, `${s.step}: block ${s.block}, tx ${s.tx.slice(0, 14)}…`)));
    refresh();
  } catch (e) {
    setMsg($("[data-msg]"), explain(e), true);
  } finally {
    btn.disabled = false;
  }
});

$$("[data-sim]").forEach((b) => b.addEventListener("click", async () => {
  const which = b.dataset.sim;
  const msg = $("[data-sim-msg]");
  const body = which === "move-bag" ? { bondId: Number($("#f-bond").value) } : { token: $("#f-token").value };
  if (which === "move-bag" && kind !== "slash") setKind("slash");
  b.disabled = true;
  setMsg(msg, "Sending to the fork.");
  try {
    const r = await api(`/api/sim/${which}`, which === "move-bag" ? { bondId: Number($("#f-bond").value) } : body);
    setMsg(msg, `${r.what}${r.priceChangePct !== undefined ? `: price ${r.priceChangePct}%` : ""}${r.feesAfterEth ? `: fees now ${r.feesAfterEth} ETH` : ""}. Block ${r.block}.`);
    refresh();
    loadChoices();
  } catch (e) {
    setMsg(msg, explain(e), true);
  } finally {
    b.disabled = false;
  }
}));

const cancelBtn = (j) => {
  if (j.posterLabel !== "you (visitor)" || (j.status !== "open" && j.status !== "expired")) return null;
  return h("button", { class: "copy", type: "button", onclick: async (ev) => {
    const btn = ev.currentTarget;
    btn.disabled = true;
    try {
      const r = await api(`/api/jobs/${j.id}/cancel`, {});
      setMsg($("[data-board-msg]"), `Job #${j.id} cancelled: ${r.steps.map((s) => s.step).join(", ")}.`);
      refresh();
    } catch (e) {
      setMsg($("[data-board-msg]"), explain(e), true);
      btn.disabled = false;
    }
  } }, "Cancel");
};

async function refresh() {
  try {
    const [f, j, a] = await Promise.all([api("/api/feed"), api("/api/jobs"), api("/api/agents")]);
    $("[data-feed]").replaceChildren(...feedRows(f.feed, 10));
    $("[data-board]").replaceChildren(...boardRows(j.jobs, { limit: 30, actions: cancelBtn }));
    $("[data-lb]").replaceChildren(...leaderboard(a.agents));
    if (j.fork) $("[data-epoch]").textContent = `Fork epoch ${j.fork.epoch}: forked from mainnet block ${j.fork.forkBlock} at ${(j.fork.forkedAt || "").slice(11, 16)} UTC. The public RPC only keeps recent state, so the fork restarts from the latest block when that state is gone (jobs on the old fork go with it).`;
  } catch (e) {
    $("[data-feed]").replaceChildren(h("p", { class: "empty" }, e.message));
  }
}

setKind("sweep");
loadChoices();
refresh();
setInterval(single(refresh), 2500);
if (location.hash === "#post") $("#f-token")?.focus({ preventScroll: true });
