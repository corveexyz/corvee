// Create (or rotate) the /admin password: node scripts/admin-hash.mjs [password]
// Writes ADMIN_HASH (scrypt) + SESSION_SECRET into .env (other .env lines are kept) and prints the password once.
// Without an argument a random password is generated and also saved to ADMIN-PASSWORD.txt (git-ignored, local only).
// Rotating changes SESSION_SECRET, so every open admin session ends.
import crypto from "node:crypto";
import fs from "node:fs";

const given = process.argv[2];
if (given !== undefined && given.length < 12) {
  console.error("password must be at least 12 characters");
  process.exit(1);
}
const pw = given || crypto.randomBytes(15).toString("base64url");
const salt = crypto.randomBytes(16);
const hash = crypto.scryptSync(pw, salt, 32, { N: 16384, r: 8, p: 1 });
const keep = fs.existsSync(".env") ? fs.readFileSync(".env", "utf8").split(/\r?\n/).filter((l) => l && !/^(ADMIN_HASH|SESSION_SECRET)=/.test(l)) : [];
const lines = [...keep, `ADMIN_HASH=scrypt$${salt.toString("hex")}$${hash.toString("hex")}`, `SESSION_SECRET=${crypto.randomBytes(32).toString("hex")}`];
fs.writeFileSync(".env", lines.join("\n") + "\n");
if (!given) fs.writeFileSync("ADMIN-PASSWORD.txt", `Arrhon admin (/admin), local copy only. Never commit or share.\npassword: ${pw}\n`);
console.log(`wrote .env${given ? "" : " and ADMIN-PASSWORD.txt"}. Restart npm start to use it.${given ? "" : `\npassword: ${pw}`}`);
