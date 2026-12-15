// Live MCP smoke against a running npm start: spawns `corvee mcp` on stdio like Claude Code would, then initialize,
// tools/list, list_jobs, check_workable, post_job (fork) and work_job (fork) on that job. node scripts/mcp-smoke.mjs
import { spawn } from "node:child_process";

const child = spawn(process.execPath, ["cli/bin/corvee.mjs", "mcp"], { stdio: ["pipe", "pipe", "inherit"] });
const replies = new Map();
let buf = "";
child.stdout.on("data", (d) => {
  buf += d;
  for (let i; (i = buf.indexOf("\n")) >= 0; buf = buf.slice(i + 1)) {
    const m = JSON.parse(buf.slice(0, i));
    replies.set(m.id, m);
  }
});
let id = 0;
async function call(method, params) {
  const my = ++id;
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: my, method, params }) + "\n");
  for (let k = 0; k < 900; k++) {
    if (replies.has(my)) return replies.get(my);
    await new Promise((t) => setTimeout(t, 100));
  }
  throw new Error(`no reply to ${method}`);
}
const tool = async (name, args) => {
  const r = await call("tools/call", { name, arguments: args });
  return { isError: r.result?.isError || false, body: JSON.parse(r.result.content[0].text.replace(/^error: /, '"error: ') + (r.result.isError ? '"' : "")) };
};

const init = await call("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "mcp-smoke", version: "0" } });
child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
console.log(`initialize: ${init.result.serverInfo.name} ${init.result.serverInfo.version}, protocol ${init.result.protocolVersion}`);
const list = await call("tools/list", {});
console.log(`tools: ${list.result.tools.map((t) => t.name).join(", ")}`);
const jobs = await tool("list_jobs", {});
console.log(`list_jobs: ${jobs.body.totals.count} jobs, ${jobs.body.totals.worked} worked`);
const check = await tool("check_workable", { id: 0 });
console.log(`check_workable #0: workable=${check.body.workable} why=${check.body.why}`);
const choices = await (await fetch("http://127.0.0.1:5510/api/choices")).json();
const posted = await tool("post_job", { kind: "dip", token: choices.dip[0].token, bounty_eth: 0.002, minutes: 30, dip_pct: 50, budget_eth: 0.01 });
if (posted.isError) { console.log("post_job error:", posted.body); process.exit(1); }
console.log(`post_job: #${posted.body.id} ${posted.body.job.what}, workable=${posted.body.job.workable} (${posted.body.job.why})`);
const work = await tool("work_job", { id: posted.body.id });
console.log(`work_job #${posted.body.id}: sent=${work.body.sent} why=${work.body.why ?? "-"} (a 50% dip has not happened: nothing is sent)`);
child.stdin.end();
const ok = init.result.serverInfo.name === "corvee" && list.result.tools.length === 8 && !jobs.isError && posted.body.id >= 0 && work.body.sent === false;
console.log(ok ? "mcp smoke ok" : "mcp smoke FAILED");
process.exit(ok ? 0 : 1);
