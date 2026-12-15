// Secret scan over the files git would commit (staged + tracked), or over the whole history with --history.
// Flags private keys, 32-byte hex secrets, admin hashes, session secrets, common API key shapes and committed .env
// files. Known public values are allowed: tx hashes / event topics in docs output and anvil's published test keys.
// node scripts/secret-scan.mjs [--history]
import { execSync } from "node:child_process";

const PATTERNS = [
  ["32-byte hex (private key?)", /(?<![0-9a-fA-Fx])(?:0x)?[0-9a-fA-F]{64}(?![0-9a-fA-F])/g],
  ["admin scrypt hash", /scrypt\$[0-9a-f]{8,}\$[0-9a-f]{8,}/g],
  ["session secret", /SESSION_SECRET=[0-9a-f]{16,}/g],
  ["PEM private key", /BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY/g],
  ["AWS key", /AKIA[0-9A-Z]{16}/g],
  ["OpenAI/Anthropic key", /sk-(?:ant-)?[A-Za-z0-9_-]{20,}/g],
  ["Google API key", /AIza[0-9A-Za-z_-]{30,}/g],
  ["GitHub token", /gh[pousr]_[A-Za-z0-9]{30,}/g],
];
// pq-vector.json is a public WOTS+ test vector: its seeds are keccak256("corvee js vector seed") and
// keccak256("corvee js cancel seed"), written in scripts/pq-vector.mjs, so every 32-byte value in it is derivable by anyone
const SKIP_FILES = /^(package-lock\.json|docs\/forge-test\.txt|docs\/gas\.txt|contracts\/test\/fixtures\/pq-vector\.json)$/;
// tx hashes, block hashes, event topics and storage slots are public 32-byte values: allow them where they are labelled
const PUBLIC_CONTEXT = /tx|hash|topic|slot|keccak|selector|bytes32|0x[0-9a-f]{64}\s*\/\/\s*public/i;

const history = process.argv.includes("--history");
const sh = (c) => execSync(c, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
const files = history
  ? [...new Set(sh("git log --all --pretty=format: --name-only").split("\n").filter(Boolean))]
  : [...new Set(sh("git ls-files --cached").split("\n").filter(Boolean))];

const hits = [];
for (const f of files) {
  if (/(^|\/)\.env(\..*)?$/.test(f) && !f.endsWith(".env.example")) hits.push(`${f}: .env file is tracked`);
  if (/ADMIN-PASSWORD/.test(f)) hits.push(`${f}: admin password file is tracked`);
  if (SKIP_FILES.test(f)) continue;
  const revs = history ? sh(`git log --all --pretty=format:%H -- "${f}"`).split("\n").filter(Boolean) : [":"];
  for (const rev of revs) {
    let text;
    try { text = sh(`git show "${rev === ":" ? ":" : rev + ":"}${f}"`); } catch { continue; }
    if (text.includes("\0")) continue;
    text.split("\n").forEach((line, i) => {
      for (const [name, re] of PATTERNS) {
        for (const m of line.matchAll(re)) {
          if (name.startsWith("32-byte") && PUBLIC_CONTEXT.test(line)) continue;
          hits.push(`${f}${rev === ":" ? "" : "@" + rev.slice(0, 7)}:${i + 1}: ${name}: ${m[0].slice(0, 14)}...`);
        }
      }
    });
  }
}
if (hits.length) { console.log(hits.join("\n")); console.log(`${hits.length} possible secret(s)`); process.exit(1); }
console.log(`secret scan clean: ${files.length} files${history ? " across all history" : ""}`);
