// /admin: log in once, then edit CA / buy URL / socials and flip Launched (the server then serves web-launched/).
import { $, api, boot, setMsg } from "./lib/core.js";

boot();
const login = $("[data-login]"), cfg = $("[data-config]"), msg = $("[data-msg]");

function show(s) {
  login.hidden = s.loggedIn || !s.configured;
  cfg.hidden = !s.loggedIn;
  if (!s.loggedIn) cfg.reset();
  if (!s.configured) setMsg(msg, "Admin is not configured on this server: run node scripts/admin-hash.mjs, then restart.", true);
  if (s.loggedIn && s.config) {
    for (const k of ["ca", "buyUrl", "x", "github"]) cfg.elements[k].value = s.config[k] || "";
    cfg.elements.launched.checked = Boolean(s.config.launched);
  }
}
const refresh = () => api("/api/admin/session").then(show).catch((e) => setMsg(msg, e.message, true));

login.addEventListener("submit", async (ev) => {
  ev.preventDefault();
  try {
    await api("/api/admin/login", { password: login.elements.password.value });
    login.reset();
    setMsg(msg, "Logged in for 12 hours.");
    refresh();
  } catch (e) { setMsg(msg, e.message, true); }
});

cfg.addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const body = { ca: cfg.elements.ca.value.trim(), buyUrl: cfg.elements.buyUrl.value.trim(), x: cfg.elements.x.value.trim(), github: cfg.elements.github.value.trim(), launched: cfg.elements.launched.checked };
  try {
    await api("/api/admin/config", body);
    setMsg(msg, body.launched ? "Saved. The site now serves the launched build." : "Saved. The site serves the pre-launch build.");
  } catch (e) { setMsg(msg, e.message, true); }
});

$("[data-logout]").addEventListener("click", async () => {
  await api("/api/admin/logout", {}).catch(() => {});
  setMsg(msg, "Logged out.");
  refresh();
});
refresh();
