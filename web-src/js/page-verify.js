// /verify: forge output, gas report, fork deployment (incl. the one fork-only change to Pons), contract source.
import { $, api, boot, h, utc } from "./lib/core.js";

boot();
api("/api/verify").then((v) => {
  $("[data-verify-note]").textContent = v.note;
  $("[data-forge]").textContent = v.forge || "No forge output on the server yet. Run npm run test:forge.";
  $("[data-forge-at]").textContent = v.forgeRanAt ? `Output written ${utc(v.forgeRanAt)}.` : "";
  $("[data-gas]").textContent = v.gas || "No gas report yet.";
  const d = v.deployment;
  const rows = d
    ? [["CorveeBoard", d.board], ["Reserve", d.reserve], ["PonsBurner", d.burner], ["SweepFeesJob", d.adapters.sweep], ["DipBuybackJob", d.adapters.dip],
      ["BondSlashJob", d.adapters.slash], ["ArrhonBond (copy)", d.arrhon.bond], ["Deployer (fork)", d.deployer], ["Forked at block", String(d.forkBlock)], ["Deployed", utc(d.deployedAt)]]
    : [["Status", "the local fork is not ready yet"]];
  $("[data-deploy]").replaceChildren(...rows.flatMap(([k, val]) => [h("dt", {}, k), h("dd", { class: "num" }, val)]));
  $("[data-changes]").replaceChildren(...(d?.forkOnlyChanges || []).map((c) => h("li", {},
    `${c.what}. Hook ${c.hook}, owner ${c.hookOwner}. Operator on mainnet: ${c.mainnetOperator}; on the fork: ${c.newOperator}. Tx ${c.tx}.`)));
  $("[data-sources]").replaceChildren(...v.contracts.map((c) =>
    h("details", { class: "src" }, h("summary", {}, c.name), h("pre", { class: "out", tabindex: "0" }, c.source))));
}).catch((e) => { $("[data-verify-note]").textContent = e.message; });
