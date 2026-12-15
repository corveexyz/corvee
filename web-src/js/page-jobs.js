// /jobs: the full board and the demo leaderboard, refreshed every 4 s while visible.
import { $, api, boot, h } from "./lib/core.js";
import { boardRows, leaderboard, single } from "./lib/race.js";

boot();
async function load() {
  try {
    const [j, a] = await Promise.all([api("/api/jobs"), api("/api/agents")]);
    const t = j.totals;
    $("[data-totals]").textContent = `${j.network}: ${t.count} jobs (newest ${t.listed} listed): ${t.open} open (${t.workable} workable now), ${t.worked} worked, ${t.cancelled} cancelled, ${t.expired} expired. Board ${j.board}. Reserve ${j.reserveEth} ETH.`;
    $("[data-board]").replaceChildren(...boardRows(j.jobs, { limit: 120 }));
    $("[data-lb]").replaceChildren(...leaderboard(a.agents));
  } catch (e) {
    $("[data-totals]").textContent = e.message;
    $("[data-board]").replaceChildren(h("tr", {}, h("td", { colspan: 4, class: "dim" }, e.message)));
  }
}
load();
setInterval(single(load), 4000);
