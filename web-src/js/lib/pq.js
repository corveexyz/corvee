// Home "Earnings key" demo: a real WOTS+ round trip on the local fork.
// The seed is made here (crypto.getRandomValues) and stays in this tab; the server only sees key hashes, the public
// seed and the one signature, and a fork-only keeper wallet submits them (ECDSA, gas only).
import { $, api, h, short, explain } from "./core.js";
import { keyOf, sign, keyFromSig, withdrawDigest, fromHex, toHex, SIG_BYTES } from "../../../cli/lib/wots.mjs";

const fmt = (n) => Number(n).toLocaleString("en-US");
const ms = (t0) => `${Math.max(1, Math.round(performance.now() - t0))} ms`;

export function pqDemo(root) {
  if (!root) return;
  const btn = (k) => $(`[data-pq="${k}"]`, root);
  const out = (k) => $(`[data-out="${k}"]`, root);
  const msg = $("[data-pq-msg]", root);
  const s = {}; // seed, k0, k1, account, recipient, sig, digest
  const say = (text, err = false) => {
    msg.textContent = text;
    msg.classList.toggle("err", err);
  };
  const kv = (k, v) => h("span", { class: "kv2" }, h("b", {}, k), " ", h("span", { class: "num" }, v));
  const note = (t) => h("span", { class: "note" }, t);
  const done = (k, ...nodes) => {
    out(k).replaceChildren(...nodes);
    root.querySelector(`[data-pq-step="${k}"]`).dataset.done = "1";
  };

  async function run(k, fn) {
    const b = btn(k);
    b.disabled = true;
    b.setAttribute("aria-busy", "true");
    say("");
    try {
      await fn();
    } catch (e) {
      say(explain(e), true);
      b.disabled = false;
    } finally {
      b.removeAttribute("aria-busy");
    }
  }

  btn("key").addEventListener("click", () => run("key", async () => {
    s.seed = crypto.getRandomValues(new Uint8Array(32));
    const t0 = performance.now();
    s.k0 = keyOf(s.seed, 0);
    s.k1 = keyOf(s.seed, 1);
    s.account = s.k0.key;
    // a fresh payout address, made here too: the signature names it, so nobody can redirect the money
    s.recipient = toHex(crypto.getRandomValues(new Uint8Array(20)));
    done("key", kv("Account", short(s.account)), kv("Keys #0 and #1 built in", ms(t0)), note("The seed stays in this tab. Reload and it is gone."));
    btn("open").disabled = false;
  }));

  btn("open").addEventListener("click", () => run("open", async () => {
    say("Registering on the fork…");
    const r = await api("/api/pq/register", { key: s.account });
    done("open", kv("Account", short(r.account)), kv("Gas", fmt(r.gasUsed)), note(`Sent by keeper ${short(r.keeper)}, tx ${short(r.tx)}.`));
    say("");
    btn("earn").disabled = false;
  }));

  btn("earn").addEventListener("click", () => run("earn", async () => {
    say("Trading, posting and working a job on the fork…");
    const r = await api("/api/pq/earn", { account: s.account });
    if (!r.credited) throw new Error(r.note || "Nothing was credited. Try again.");
    done("earn", kv("Job", `#${r.id} sweep $${r.symbol}`), kv("Credited", `${r.payoutEth} ETH`), kv("workFor gas", fmt(r.workGas)),
      note(`Account balance ${r.balanceEth} ETH. The keeper's wallet got nothing but the gas bill.`));
    say("");
    btn("sign").disabled = false;
  }));

  btn("sign").addEventListener("click", () => run("sign", async () => {
    const a = await api(`/api/pq/account/${s.account}`);
    s.nonce = a.nonce;
    s.digest = withdrawDigest({ chainId: a.chainId, board: a.board, account: s.account, nonce: a.nonce, recipient: s.recipient, nextKey: s.k1.key });
    const t0 = performance.now();
    s.sig = sign(s.seed, a.nonce, s.digest);
    const took = ms(t0);
    const ok = keyFromSig(s.digest, s.sig, s.k0.pubSeed, a.nonce) === s.k0.key;
    done("sign", kv("Signature", `${fmt(SIG_BYTES)} bytes, 67 chains`), kv("Signed in", took), kv("Checks out here", ok ? "yes" : "no"),
      kv("Pays", `${a.balanceEth} ETH to ${short(s.recipient)}`), note(`Next key ${short(s.k1.key)}. ${s.sig[0].slice(0, 22)}…`));
    btn("send").disabled = false;
    btn("forge").disabled = false;
  }));

  const withdraw = (sig) => api("/api/pq/withdraw", { account: s.account, recipient: s.recipient, nextKey: s.k1.key, pubSeed: s.k0.pubSeed, sig });

  btn("send").addEventListener("click", () => run("send", async () => {
    say("Sending withdrawPQ on the fork…");
    const r = await withdraw(s.sig);
    if (!r.withdrawn) throw new Error(`The contract refused: ${r.reason.name}`);
    const t = r.trace;
    done("send", kv("Verified on chain", "yes"), kv("Gas used", fmt(t.gasUsed)), kv("Calldata", `${fmt(t.calldataBytes)} bytes`),
      kv("Recipient got", `${t.recipientGotEth} ETH`), note(`Key #0 is spent; key #${r.account.nonce} now controls the account. Tx ${short(t.tx)}.`));
    say("Withdrawn by a WOTS+ signature on the local fork.");
    btn("forge").disabled = true;
    btn("replay").disabled = false;
  }));

  btn("forge").addEventListener("click", () => run("forge", async () => {
    const bad = [...s.sig];
    const b = fromHex(bad[7]);
    b[31] ^= 1;
    bad[7] = toHex(b);
    const r = await withdraw(bad);
    say(r.withdrawn ? "Unexpected: a tampered signature was accepted." : `Refused on the fork: ${r.reason.name}. Nothing was mined; the real signature still works.`, r.withdrawn);
    btn("forge").disabled = false;
  }));

  btn("replay").addEventListener("click", () => run("replay", async () => {
    const r = await withdraw(s.sig);
    say(r.withdrawn ? "Unexpected: the replay was accepted." : `Refused on the fork: ${r.reason.name}. Key #0 has signed once and is spent.`, r.withdrawn);
    btn("replay").disabled = false;
  }));
}
