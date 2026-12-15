// /status: every data source, last answer and error, plus the mainnet fees-waiting sample; refreshes every 15 s.
import { $, api, boot, h, setMsg, utc } from "./lib/core.js";

boot();
async function load() {
  try {
    const s = await api("/api/status");
    $("[data-now]").textContent = `checked ${utc(s.now)}`;
    $("[data-status-rows]").replaceChildren(...s.sources.map((x) => h("tr", {},
      h("td", {}, x.name, h("span", { class: "sub num" }, x.url)),
      h("td", {}, h("span", { class: x.ok ? "pill ok" : "pill bad" }, x.ok ? "ok" : "down")),
      h("td", { class: "num hide-s" }, utc(x.lastOkAt)),
      h("td", { class: "num" }, x.error ? `error: ${x.error}` : x.detail || "-"))));
    setMsg($("[data-msg]"), "");
  } catch (e) {
    setMsg($("[data-msg]"), e.message, true);
  }
  try {
    const w = await api("/api/waiting");
    $("[data-method]").textContent = `${w.coinsWithFees} of ${w.coinsScanned} curve-stage coins had fees waiting, ${w.totalFeesEth} ETH in total, at block ${w.block} (${utc(w.blockTime)}), sampled ${utc(w.computedAt)} in ${w.seconds} s, ${w.errors} read errors${w.listComplete ? "" : " (scan capped at the newest pages of the Pons list)"}. Method: ${w.method}`;
    $("[data-top]").replaceChildren(...w.top.slice(0, 15).map((r) => h("tr", {},
      h("td", {}, `$${r.symbol}`, h("span", { class: "sub num" }, r.token)),
      h("td", { class: "num" }, `${r.feesEth} ETH`),
      h("td", { class: "num hide-s" }, `${(Number(r.quoteFee) / 1e18).toFixed(6)}`),
      h("td", { class: "num hide-s" }, `${(Number(r.creatorTax) / 1e18).toFixed(6)}`))));
  } catch (e) {
    $("[data-method]").textContent = e.message;
  }
}
load();
setInterval(() => { if (!document.hidden) load(); }, 15_000);
