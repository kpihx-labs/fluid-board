/* Fluid Control Plane UI - Zero-dependency ES Module SPA
 * Full CLI parity via /api/v1/ops + Sentinel multi-infra telemetry + Live SSE Jobs + Audit + Settings.
 */

const LOGO_SVG = `<svg viewBox="0 0 64 64" fill="none" aria-hidden="true">
  <path d="M32 7C23 19 14.5 29.5 14.5 39.5c0 9.4 7.4 16.5 16.8 16.5 7.4 0 13.2-5 13.2-12 0-4.2-2.2-8.2-6-12.5" stroke="var(--logo-ink, currentColor)" stroke-width="4.4" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M33.5 57C43 56.5 49.5 49 49.5 39.5c0-9.2-7.5-18.8-14.5-26.5-5.5 7-11 14.8-11 23 0 5 3.4 8.5 7.5 8.5" stroke="var(--logo-accent, #d4a15e)" stroke-width="4.4" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;
const ICON_SUN = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41m11.32-11.32 1.41-1.41"/></svg>`;
const ICON_MOON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.5 14.2A8.5 8.5 0 1 1 9.8 3.5a6.6 6.6 0 0 0 10.7 10.7Z"/></svg>`;

const state = {
  auth: null, // { authenticated, user, role, csrf, mock }
  settings: { theme: "system", density: "compact", refresh_sec: 5, notifications_enabled: true },
  view: "overview",
  sidebarOpen: false,
  targetInfra: "", // "" = local daemon
  infras: [],
  identity: "",
  stacks: [],
  leases: { held: {}, signals: {}, auto_enabled: true },
  containers: [],
  ops: [],
  jobs: [],
  activeJobId: null,
  activeJobLogs: [],
  activeSSE: null,
  replication: { continuous: [], snapshot_cfg: {} },
  backups: { files: [] },
  ciContracts: [],
  configFile: "fluid.jsonc",
  configContent: "",
  notifyStatus: { configured: false },
  notifyEvents: [],
  lastNotifyEventId: null,
  audit: [],
  lastRefresh: null,
  refreshTimer: null,
  error: "",
};

const DEMO_MODE = window.location.pathname.startsWith("/demo");
const DEMO_BANNER_TEXT = "Demo Mode (Read-only) - Sign in for live actions";

// Strict static preview: ONLY the theme toggle (#tb-theme) stays local;
// EVERY other click on any button, link, tab, log, select, or control redirects to /login.
const DEMO_ALLOW_SELECTOR = "#tb-theme";

let demoRedirecting = false;

function redirectToLogin() {
  if (!DEMO_MODE || demoRedirecting) return;
  demoRedirecting = true;
  window.location.assign("/login");
}

function guardDemoAction() {
  if (!DEMO_MODE) return false;
  redirectToLogin();
  return true;
}

// Map all SPA data fetches onto the unauthenticated, GET-only /api/demo/* namespace.
function apiPath(path) {
  if (!DEMO_MODE || path.startsWith("/api/auth/")) return path;
  if (path.startsWith("/api/v1")) return "/api/demo" + path.slice("/api/v1".length);
  if (path.startsWith("/api/settings") || path.startsWith("/api/audit")) {
    return "/api/demo" + path.slice("/api".length);
  }
  return path.startsWith("/api/") ? "/api/demo/" + path.slice("/api/".length) : path;
}

function installDemoInterceptor() {
  if (!DEMO_MODE) return;
  const handler = (e) => {
    const el = e.target instanceof Element
      ? e.target.closest("button, a, input, select, textarea, label, [role='button'], [data-nav], [data-job], [data-clog], [data-op], [data-action]")
      : null;
    if (!el) return;
    if (el.matches(DEMO_ALLOW_SELECTOR) || el.closest(DEMO_ALLOW_SELECTOR)) return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    redirectToLogin();
  };
  document.addEventListener("click", handler, true);
  document.addEventListener("change", handler, true);
}

installDemoInterceptor();

const $app = () => document.getElementById("app");
const $modal = () => document.getElementById("modal-root");
const $toast = () => document.getElementById("toast-root");

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fmtBytes(b) {
  if (!b || b < 0) return "0 B";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let v = Number(b), i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

function fmtGiB(mb) {
  return `${(Number(mb || 0) / 1024).toFixed(1)} GiB`;
}

function fmtUptime(sec) {
  const s = Number(sec || 0);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

function toast(msg, kind = "info") {
  const el = document.createElement("div");
  el.className = `toast ${kind}`;
  el.textContent = msg;
  $toast().appendChild(el);
  setTimeout(() => el.remove(), 4200);
}

const NOTIFY_EMOJI = {
  OK: "✅", SUCCESS: "✅", ERROR: "❌", ERR: "❌", WARN: "⚠️", WARNING: "⚠️",
  LOCK: "🔒", CLEAN: "🧹", PURGE: "🧹", INFO: "ℹ️",
};

// Mirror the notifier.sh / Telegram feed in the UI. Success events are already
// throttled server-side; here we additionally dedupe by id and cap bursts.
async function pollNotifyFeed() {
  if (DEMO_MODE || !state.settings.notifications_enabled || !state.auth?.authenticated) return;
  const r = await apiFetch("/api/v1/notify/feed?limit=10");
  if (!r.ok) return;
  const events = r.data.events || [];
  state.notifyEvents = events;
  if (!events.length) return;
  const newestId = events[0]?.id || null;
  if (state.lastNotifyEventId === null) {
    state.lastNotifyEventId = newestId; // no toast storm on first load
    return;
  }
  const fresh = events.filter((e) => e?.id && e.status === "sent" && e.id !== state.lastNotifyEventId);
  state.lastNotifyEventId = newestId;
  if (!fresh.length) return;
  for (const e of fresh.slice(0, 2).reverse()) {
    const lvl = String(e.level || "INFO").toUpperCase();
    const icon = NOTIFY_EMOJI[lvl] || "🤖";
    const kind = lvl === "ERR" || lvl === "ERROR" ? "err" : lvl === "WARN" ? "warn" : "info";
    const body = e.body ? ` - ${String(e.body).slice(0, 140)}` : "";
    toast(`${icon} ${e.title}${body}`, kind);
  }
}

const THEME_KEY = "pi-ui-theme";
const COLOR_MQ = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;

function readSavedTheme() {
  try {
    const s = localStorage.getItem(THEME_KEY);
    return s === "light" || s === "dark" ? s : null;
  } catch (_) { return null; }
}
function osTheme() { return COLOR_MQ && !COLOR_MQ.matches ? "light" : "dark"; }
function resolveTheme(mode) {
  if (mode === "light" || mode === "dark") return mode;
  return readSavedTheme() || osTheme();
}

function themeToggleHtml(id) {
  const next = resolveTheme(state.settings.theme) === "dark" ? "light" : "dark";
  const label = next === "light" ? "Switch to light theme" : "Switch to dark theme";
  return `<button type="button" id="${id}" class="k-icon-btn" aria-label="${label}" title="${label}">${next === "light" ? ICON_SUN : ICON_MOON}</button>`;
}

// Canonical pi-ui login theme toggle (sun in Obsidienne, moon in Brume).
const LOGIN_SUN = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41m11.32-11.32 1.41-1.41"/></svg>`;
const LOGIN_MOON = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.5 14.2A8.5 8.5 0 0 1 9.8 3.5a8.5 8.5 0 1 0 10.7 10.7Z"/></svg>`;

function cycleTheme() {
  const next = resolveTheme(state.settings.theme) === "dark" ? "light" : "dark";
  state.settings.theme = next;
  applyAppearance(true);
  return next;
}

function applyAppearance(persist = false) {
  const theme = resolveTheme(state.settings.theme);
  document.documentElement.setAttribute("data-theme", theme);
  if (persist) { try { localStorage.setItem(THEME_KEY, theme); } catch (_) {} }
  document.body.classList.toggle("density-normal", state.settings.density === "normal");
  const loginBtn = document.getElementById("login-theme");
  if (loginBtn) loginBtn.innerHTML = theme === "dark" ? LOGIN_SUN : LOGIN_MOON;
}
if (COLOR_MQ) {
  const onOsChange = () => {
    if (!readSavedTheme() && (state.settings.theme === "system" || !state.settings.theme)) applyAppearance(false);
  };
  if (COLOR_MQ.addEventListener) COLOR_MQ.addEventListener("change", onOsChange);
  else if (COLOR_MQ.addListener) COLOR_MQ.addListener(onOsChange);
}

function infraQuery() {
  return state.targetInfra ? `?infra=${encodeURIComponent(state.targetInfra)}` : "";
}

async function apiFetch(path, opts = {}) {
  if (DEMO_MODE && opts.method && opts.method !== "GET") {
    guardDemoAction();
    throw new Error("Sign in for live actions");
  }
  const url = apiPath(path);
  const headers = { ...(opts.headers || {}) };
  if (opts.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  if (opts.method && opts.method !== "GET" && state.auth?.csrf) {
    headers["X-CSRF-Token"] = state.auth.csrf;
  }
  const resp = await fetch(url, {
    ...opts,
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    credentials: "same-origin",
  });
  let data = {};
  try {
    data = await resp.json();
  } catch (_) {}
  if (resp.status === 401 && !DEMO_MODE && !path.startsWith("/api/auth/")) {
    state.auth = null;
    stopRefresh();
    render();
    throw new Error("Session expired");
  }
  return { ok: resp.ok, status: resp.status, data };
}

function isAdmin() {
  return state.auth?.role === "admin";
}

async function runOp(name, params = {}, { infra = state.targetInfra, openJob = true } = {}) {
  if (guardDemoAction()) return null;
  if (!isAdmin()) {
    toast("Admin role required for mutating operations", "warn");
    return null;
  }
  const q = infra ? `?infra=${encodeURIComponent(infra)}` : "";
  const res = await apiFetch(`/api/v1/ops/${encodeURIComponent(name)}${q}`, {
    method: "POST",
    body: { params },
  });
  if (!res.ok) {
    toast(`${name} failed: ${res.data.error || res.status}`, "err");
    return res;
  }
  if (res.status === 202 && res.data.job) {
    toast(`Job ${res.data.job.id} queued (${name})`);
    await refreshData();
    if (openJob) {
      state.view = "jobs";
      selectJob(res.data.job.id);
    }
  } else {
    toast(`${name} OK`);
    await refreshData();
  }
  return res;
}

async function containerAction(name, action) {
  if (guardDemoAction()) return null;
  if (!isAdmin()) return toast("Admin role required", "warn");
  const res = await apiFetch(`/api/v1/containers/${encodeURIComponent(name)}/${action}${infraQuery()}`, {
    method: "POST",
    body: {},
  });
  if (res.ok) {
    toast(`container ${name}: ${action} OK`);
    await refreshData();
  } else {
    toast(`container ${name}: ${res.data.error || res.data.detail || res.status}`, "err");
  }
}

async function showContainerLogs(name) {
  const res = await apiFetch(`/api/v1/containers/${encodeURIComponent(name)}/logs${infraQuery() ? infraQuery() + "&tail=250" : "?tail=250"}`);
  const text = res.ok ? (res.data.logs || "(empty)") : `Error: ${res.data.error || res.status}`;
  openModal({
    title: `Container Logs · ${name}`,
    wide: true,
    bodyHtml: `<pre class="term">${esc(text)}</pre>`,
    actions: [{ label: "Close", cls: "btn", onClick: closeModal }],
  });
}

function selectJob(jobId) {
  if (state.activeSSE) {
    state.activeSSE.close();
    state.activeSSE = null;
  }
  state.activeJobId = jobId;
  state.activeJobLogs = [];
  render();

  if (DEMO_MODE) {
    apiFetch(`/api/demo/jobs/${encodeURIComponent(jobId)}`).then((res) => {
      if (res.ok && Array.isArray(res.data.logs)) {
        state.activeJobLogs = res.data.logs;
        render();
      }
    }).catch(() => {});
    return;
  }

  const es = new EventSource(`/api/v1/jobs/${encodeURIComponent(jobId)}/stream${infraQuery()}`);
  state.activeSSE = es;
  es.addEventListener("log", (ev) => {
    try {
      const entry = JSON.parse(ev.data);
      state.activeJobLogs.push(entry);
      const term = document.getElementById("job-sse-term");
      if (term) {
        const line = document.createElement("div");
        if (entry.stream === "stderr") line.className = "term-line-err";
        if (entry.stream === "meta") line.className = "term-line-meta";
        line.textContent = `[${entry.ts}] ${entry.line}`;
        term.appendChild(line);
        term.scrollTop = term.scrollHeight;
      }
    } catch (_) {}
  });
  es.addEventListener("state", (ev) => {
    try {
      const job = JSON.parse(ev.data);
      const idx = state.jobs.findIndex((j) => j.id === job.id);
      if (idx >= 0) state.jobs[idx] = job;
      else state.jobs.unshift(job);
      if (["succeeded", "failed", "cancelled"].includes(job.status)) {
        es.close();
        state.activeSSE = null;
      }
      render();
    } catch (_) {}
  });
  es.onerror = () => {
    es.close();
    state.activeSSE = null;
  };
}

function openModal({ title, bodyHtml, actions = [], wide = false }) {
  const root = $modal();
  root.innerHTML = `
    <div class="modal-backdrop" id="modal-bg">
      <div class="modal ${wide ? "modal-wide" : ""}">
        <div class="modal-head">
          <span class="panel-title">${esc(title)}</span>
          <button class="btn btn-xs" id="modal-x">✕</button>
        </div>
        <div class="modal-body">${bodyHtml}</div>
        <div class="modal-foot" id="modal-foot"></div>
      </div>
    </div>
  `;
  document.getElementById("modal-x").onclick = closeModal;
  document.getElementById("modal-bg").onclick = (e) => {
    if (e.target.id === "modal-bg") closeModal();
  };
  const foot = document.getElementById("modal-foot");
  actions.forEach((a) => {
    const b = document.createElement("button");
    b.className = a.cls || "btn";
    b.textContent = a.label;
    if (a.id) b.id = a.id;
    b.onclick = a.onClick;
    foot.appendChild(b);
  });
}

function closeModal() {
  $modal().innerHTML = "";
}

function openMoveWizard(stack) {
  if (guardDemoAction()) return;
  const carriers = stack.carriers || [];
  const options = carriers
    .map((c) => `<option value="${esc(c)}" ${c !== stack.holder ? "selected" : ""}>${esc(c)}${c === stack.holder ? " (current holder)" : ""}</option>`)
    .join("");
  openModal({
    title: `Move Stack · ${stack.name}`,
    bodyHtml: `
      <div class="alert alert-warn">
        Destructive placement transfer: stops <b>${esc(stack.name)}</b> on <code>${esc(stack.holder || "current")}</code> and starts it on target infra with epoch++.
      </div>
      <div class="field">
        <label>Target Infra</label>
        <select id="mv-target">${options}</select>
      </div>
      <div class="field">
        <label>Type stack name to confirm: <code>${esc(stack.name)}</code></label>
        <input type="text" id="mv-confirm" placeholder="${esc(stack.name)}" autocomplete="off" />
      </div>
      <pre class="term" id="mv-plan">Click "Dry-Run Plan" to preview steps before executing.</pre>
    `,
    actions: [
      { label: "Cancel", cls: "btn", onClick: closeModal },
      {
        label: "Dry-Run Plan",
        cls: "btn",
        onClick: async () => {
          const target = document.getElementById("mv-target").value;
          const res = await apiFetch(`/api/v1/ops/move?infra=${encodeURIComponent(target)}`, {
            method: "POST",
            body: { sync: true, params: { stack: stack.name, from_peer: stack.holder || "", dry_run: true } },
          });
          const pre = document.getElementById("mv-plan");
          if (res.ok && res.data.plan) {
            pre.textContent = res.data.plan.join("\n");
          } else {
            pre.textContent = `Dry-run error: ${res.data.error || res.status}`;
          }
        },
      },
      {
        label: "Execute Move →",
        cls: "btn btn-danger",
        onClick: async () => {
          const typed = (document.getElementById("mv-confirm").value || "").trim();
          if (typed !== stack.name) {
            toast(`Type "${stack.name}" exactly to confirm`, "warn");
            return;
          }
          const target = document.getElementById("mv-target").value;
          closeModal();
          await runOp("move", { stack: stack.name, from_peer: stack.holder || "", force: true }, { infra: target });
        },
      },
    ],
  });
}

function confirmAction(title, msg, dangerWord, onConfirm) {
  if (guardDemoAction()) return;
  openModal({
    title,
    bodyHtml: `
      <div class="alert alert-warn">${esc(msg)}</div>
      ${dangerWord ? `
        <div class="field">
          <label>Type <code>${esc(dangerWord)}</code> to confirm</label>
          <input type="text" id="cf-input" placeholder="${esc(dangerWord)}" autocomplete="off" />
        </div>
      ` : ""}
    `,
    actions: [
      { label: "Cancel", cls: "btn", onClick: closeModal },
      {
        label: "Confirm",
        cls: "btn btn-danger",
        onClick: async () => {
          if (dangerWord) {
            const val = (document.getElementById("cf-input").value || "").trim();
            if (val !== dangerWord) {
              toast(`Type "${dangerWord}" to confirm`, "warn");
              return;
            }
          }
          closeModal();
          await onConfirm();
        },
      },
    ],
  });
}

async function refreshData() {
  if (!state.auth?.authenticated) return;
  const q = infraQuery();
  try {
    const [infrasR, stacksR, leasesR, jobsR, containersR] = await Promise.all([
      apiFetch("/api/v1/infras"),
      apiFetch(`/api/v1/stacks${q}`),
      apiFetch(`/api/v1/leases${q}`),
      apiFetch(`/api/v1/jobs${q}`),
      apiFetch(`/api/v1/containers${q}`),
    ]);
    if (infrasR.ok) {
      state.infras = infrasR.data.infras || [];
      state.identity = infrasR.data.identity || "";
    }
    if (stacksR.ok) state.stacks = stacksR.data.stacks || [];
    if (leasesR.ok) state.leases = leasesR.data || state.leases;
    if (jobsR.ok) state.jobs = jobsR.data.jobs || [];
    if (containersR.ok) state.containers = containersR.data.containers || [];

    // View-specific data
    if (state.view === "ops" && state.ops.length === 0) {
      const r = await apiFetch("/api/v1/ops");
      if (r.ok) state.ops = r.data.ops || [];
    } else if (state.view === "replication") {
      const [repR, bakR] = await Promise.all([
        apiFetch(`/api/v1/replication${q}`),
        apiFetch(`/api/v1/backups${q}`),
      ]);
      if (repR.ok) state.replication = repR.data;
      if (bakR.ok) state.backups = bakR.data;
    } else if (state.view === "ci") {
      const r = await apiFetch(`/api/v1/ci/contracts${q}`);
      if (r.ok) state.ciContracts = r.data.contracts || [];
    } else if (state.view === "config") {
      const r = await apiFetch(`/api/v1/config/${encodeURIComponent(state.configFile)}${q}`);
      state.configContent = r.ok ? (r.data.content || "") : `Error: ${r.data.error || r.status}`;
    } else if (state.view === "settings") {
      const r = await apiFetch("/api/v1/notify/status");
      if (r.ok) state.notifyStatus = r.data;
    } else if (state.view === "audit") {
      const r = await apiFetch("/api/audit?limit=200");
      if (r.ok) state.audit = r.data.entries || [];
    }
    state.lastRefresh = new Date().toLocaleTimeString();
    state.error = "";
    await pollNotifyFeed();
  } catch (err) {
    state.error = String(err.message || err);
  }
  render();
}

function startRefresh() {
  stopRefresh();
  const sec = Math.max(2, Number(state.settings.refresh_sec || 5));
  state.refreshTimer = setInterval(refreshData, sec * 1000);
}

function stopRefresh() {
  if (state.refreshTimer) {
    clearInterval(state.refreshTimer);
    state.refreshTimer = null;
  }
}

/* ---------- Views ---------- */

function renderLogin() {
  document.body.classList.add("k-login-active");
  const loginIcon = resolveTheme(state.settings.theme) === "dark" ? LOGIN_SUN : LOGIN_MOON;
  $app().innerHTML = `
    <button type="button" class="k-login-theme-btn" id="login-theme" aria-label="Switch theme" title="Obsidienne / Brume">${loginIcon}</button>
    <main class="k-login-card">
      <div class="k-login-head">
        <h1 class="k-login-title">Fluid</h1>
      </div>
      <p class="k-login-sub">P2P Control Plane</p>
      <div id="login-err" class="k-login-error" role="alert"></div>
      <form id="login-form" method="post" action="/api/auth/login">
        <div class="k-login-field">
          <label for="l-user">Username</label>
          <input type="text" id="l-user" name="username" value="admin" autocomplete="username" required />
        </div>
        <div class="k-login-field">
          <label for="l-pass">Password</label>
          <input type="password" id="l-pass" name="password" autocomplete="current-password" autofocus required />
        </div>
        <button type="submit" class="k-login-submit">Sign in</button>
      </form>
    </main>
    <footer class="k-login-footer">KπX</footer>
  `;
  document.getElementById("login-theme").onclick = () => { cycleTheme(); };
  document.getElementById("login-form").onsubmit = async (e) => {
    e.preventDefault();
    const err = document.getElementById("login-err");
    err.className = "k-login-error";
    err.textContent = "";
    const username = document.getElementById("l-user").value.trim();
    const password = document.getElementById("l-pass").value;
    const res = await apiFetch("/api/auth/login", { method: "POST", body: { username, password } });
    if (!res.ok) {
      err.className = "k-login-error show";
      err.textContent = res.data.error || "Authentication failed";
      return;
    }
    state.auth = res.data;
    await bootAuthenticated();
  };
}

function isClientNode(n) {
  return n && (n.peer === false || n.role === "client");
}

function buildAsciiTopology() {
  const lines = ["  [π FLUID MESH TOPOLOGY]"];
  state.infras.forEach((n, idx) => {
    const branch = idx === state.infras.length - 1 ? "└──" : "├──";
    const client = isClientNode(n);
    const status = client ? "◎ CLNT" : n.reachable ? "● UP  " : "✕ DOWN";
    const ip = (n.tailscale_ips || [])[0] || "-";
    const held = state.stacks.filter((s) => s.holder === n.name).map((s) => s.name);
    const m = n.metrics || {};
    const mem = m.memory || {};
    const ram = client
      ? `client (${n.os || "mobile"}, no Docker)`
      : n.reachable
        ? `RAM ${fmtGiB(mem.used_mb)}/${fmtGiB(mem.total_mb)} (+${fmtGiB(mem.cache_mb)} cache)`
        : "unreachable";
    lines.push(`  ${branch} ${status} ${n.name.padEnd(18)} ${ip.padEnd(15)} ${ram}`);
    if (held.length) {
      const pad = idx === state.infras.length - 1 ? "      " : "  │   ";
      lines.push(`${pad}└─ stacks(${held.length}): ${held.join(", ")}`);
    }
  });
  return lines.join("\n");
}

function renderOverview() {
  const peerNodes = state.infras.filter((n) => !isClientNode(n));
  const clientCount = state.infras.length - peerNodes.length;
  const upNodes = peerNodes.filter((n) => n.reachable).length;
  const totalRunning = state.infras.reduce((a, n) => a + (n.metrics?.containers?.running ?? n.metrics?.docker?.running ?? 0), 0);
  const runningJobs = state.jobs.filter((j) => j.status === "running" || j.status === "queued").length;

  const infraRows = state.infras.map((n) => {
    const client = isClientNode(n);
    const m = n.metrics || {};
    const cpu = m.cpu || {};
    const mem = m.memory || {};
    const disk = m.disk || {};
    const usedPct = mem.total_mb ? Math.min(100, (mem.used_mb / mem.total_mb) * 100) : 0;
    const cachePct = mem.total_mb ? Math.min(100 - usedPct, (mem.cache_mb / mem.total_mb) * 100) : 0;
    const statusBadge = client
      ? '<span class="st" style="color:var(--accent)">◎ client</span>'
      : n.reachable
        ? '<span class="st st-ok">● online</span>'
        : '<span class="st st-err">✕ offline</span>';
    return `
      <tr>
        <td class="mono"><b>${esc(n.name)}</b> ${n.self ? '<span class="faint">(local)</span>' : ""}</td>
        <td>${statusBadge}</td>
        <td class="mono">${n.reachable ? `${(cpu.usage_pct ?? 0).toFixed(1)}% <span class="muted">(${cpu.cores || "?"}c)</span>` : client ? `<span class="muted">${esc(n.os || "client")}</span>` : "-"}</td>
        <td>
          ${n.reachable ? `
            <div class="bar-track" title="Used ${fmtGiB(mem.used_mb)} + Cache ${fmtGiB(mem.cache_mb)} / Total ${fmtGiB(mem.total_mb)}">
              <div class="bar-fill ${usedPct > 85 ? "err" : usedPct > 70 ? "warn" : ""}" style="width:${usedPct.toFixed(1)}%"></div>
              <div class="bar-fill cache" style="width:${cachePct.toFixed(1)}%"></div>
            </div>
            <div class="mono" style="font-size:11px;margin-top:2px;">
              Used <b>${fmtGiB(mem.used_mb)}</b> + Cache ${fmtGiB(mem.cache_mb)} · Avail ${fmtGiB(mem.available_mb)} / ${fmtGiB(mem.total_mb)}
            </div>
          ` : client ? `<span class="muted">${esc(n.note || "Remote CLI client (no Docker)")}</span>` : "-"}
        </td>
        <td class="mono">${n.reachable ? `${disk.used_gb ?? 0}/${disk.total_gb ?? 0} GB (${disk.usage_pct ?? 0}%)` : "-"}</td>
        <td class="mono">${n.reachable ? `${m.containers?.running ?? m.docker?.running ?? 0}/${m.containers?.total ?? m.docker?.total ?? 0}` : "-"}</td>
      </tr>
    `;
  }).join("");

  const recentJobs = state.jobs.slice(0, 5).map((j) => `
    <tr>
      <td class="mono"><a href="#" data-job="${esc(j.id)}" style="color:var(--accent)">${esc(j.id)}</a></td>
      <td class="mono">${esc(j.op)}</td>
      <td class="mono">${esc(j.infra)}</td>
      <td>${jobStatusGlyph(j.status)}</td>
      <td class="mono muted">${esc(j.created_at)}</td>
    </tr>
  `).join("") || `<tr><td colspan="5" class="muted mono">No jobs recorded yet.</td></tr>`;

  return `
    <div class="page-head">
      <div>
        <h1 class="page-title">Overview</h1>
      </div>
      <div class="btn-row">
        <button class="btn" id="ov-watch">↻ Watch Sweep</button>
        <button class="btn" id="ov-reload">↻ Reload Mesh</button>
        <button class="btn btn-primary" id="ov-deploy">Deploy</button>
      </div>
    </div>

    <div class="kpi-grid">
      <div class="kpi">
        <div class="kpi-label">Peers Online</div>
        <div class="kpi-value">${upNodes} / ${peerNodes.length}</div>
        <div class="kpi-sub">Tailscale P2P mesh${clientCount ? ` · ${clientCount} client${clientCount > 1 ? "s" : ""}` : ""}</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">Managed Stacks</div>
        <div class="kpi-value">${state.stacks.length}</div>
        <div class="kpi-sub">single-writer &amp; replicated</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">Containers Up</div>
        <div class="kpi-value">${totalRunning}</div>
        <div class="kpi-sub">across online nodes</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">Auto-Failover</div>
        <div class="kpi-value">${state.leases.auto_enabled ? '<span class="st-ok">ON</span>' : '<span class="st-warn">OFF</span>'}</div>
        <div class="kpi-sub">sync.auto_enabled</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">Active Jobs</div>
        <div class="kpi-value">${runningJobs}</div>
        <div class="kpi-sub">${state.jobs.length} retained</div>
      </div>
    </div>

    <div class="panel">
      <div class="panel-head">
        <span class="panel-title">Fleet Telemetry</span>
      </div>
      <div class="panel-body flush table-wrap">
        <table>
          <thead><tr><th>Infra</th><th>State</th><th>CPU</th><th>Memory Breakdown</th><th>Disk /</th><th>Docker</th></tr></thead>
          <tbody>${infraRows}</tbody>
        </table>
      </div>
    </div>

    <div class="grid-2">
      <div class="panel">
        <div class="panel-head"><span class="panel-title">Mesh Topology</span></div>
        <pre class="topo-pre">${esc(buildAsciiTopology())}</pre>
      </div>
      <div class="panel">
        <div class="panel-head">
          <span class="panel-title">Recent Jobs</span>
          <button class="btn btn-xs" data-nav="jobs">All Jobs →</button>
        </div>
        <div class="panel-body flush table-wrap">
          <table>
            <thead><tr><th>ID</th><th>Op</th><th>Infra</th><th>Status</th><th>Created</th></tr></thead>
            <tbody>${recentJobs}</tbody>
          </table>
        </div>
      </div>
    </div>
  `;
}

function renderInfras() {
  const cards = state.infras.map((n) => {
    const client = isClientNode(n);
    const m = n.metrics || {};
    const cpu = m.cpu || {};
    const mem = m.memory || {};
    const disk = m.disk || {};
    const badge = client
      ? '<span class="st" style="color:var(--accent)">◎ client</span>'
      : n.reachable
        ? '<span class="st st-ok">● reachable</span>'
        : '<span class="st st-err">✕ unreachable</span>';
    return `
      <div class="panel">
        <div class="panel-head">
          <span class="panel-title">${esc(n.name)} ${n.self ? "· LOCAL" : client ? "· CLIENT" : ""}</span>
          <span>${badge}</span>
        </div>
        <div class="panel-body">
          <div class="mono" style="font-size:11.5px;margin-bottom:8px;">
            DNS: <b>${esc(n.magicdns || "-")}</b> · IP: <b>${esc((n.tailscale_ips || []).join(", ") || "-")}</b>
          </div>
          ${n.reachable ? `
            <div class="kpi-grid" style="margin-bottom:0;">
              <div class="kpi">
                <div class="kpi-label">CPU / Load</div>
                <div class="kpi-value" style="font-size:16px;">${(m.cpu?.usage_pct ?? 0).toFixed(1)}%</div>
                <div class="kpi-sub">load ${(m.cpu?.load_avg || []).join(" / ")} · ${m.cpu?.cores || "?"}c</div>
              </div>
              <div class="kpi">
                <div class="kpi-label">RAM Used / Cache</div>
                <div class="kpi-value" style="font-size:16px;">${fmtGiB(mem.used_mb)}</div>
                <div class="kpi-sub">+${fmtGiB(mem.cache_mb)} cache · ${fmtGiB(mem.available_mb)} avail / ${fmtGiB(mem.total_mb)}</div>
              </div>
              <div class="kpi">
                <div class="kpi-label">Disk /</div>
                <div class="kpi-value" style="font-size:16px;">${disk.usage_pct ?? 0}%</div>
                <div class="kpi-sub">${disk.used_gb ?? 0} / ${disk.total_gb ?? 0} GB</div>
              </div>
              <div class="kpi">
                <div class="kpi-label">Uptime</div>
                <div class="kpi-value" style="font-size:16px;">${fmtUptime(m.uptime_sec)}</div>
                <div class="kpi-sub">${m.containers?.running ?? m.docker?.running ?? 0}/${m.containers?.total ?? m.docker?.total ?? 0} containers</div>
              </div>
            </div>
          ` : client
            ? `<div class="muted" style="font-size:12.5px;">${esc(n.note || "Remote CLI client - no Docker stacks hosted on this device.")}</div>`
            : `<div class="alert alert-err">${esc(n.error || "Peer unreachable")}</div>`}
        </div>
      </div>
    `;
  }).join("");

  const cRows = state.containers.map((c) => `
    <tr>
      <td class="mono"><b>${esc(c.name)}</b></td>
      <td class="mono muted">${esc(c.project || "-")}</td>
      <td class="mono muted">${esc(c.image)}</td>
      <td>${c.state === "running" ? '<span class="st st-ok">● running</span>' : `<span class="st st-warn">○ ${esc(c.state)}</span>`}</td>
      <td class="mono muted">${esc(c.status)}</td>
      <td>
        <div class="btn-row">
          <button class="btn btn-xs" data-clog="${esc(c.name)}">Logs</button>
          <button class="btn btn-xs" data-cact="restart" data-cname="${esc(c.name)}">Restart</button>
          ${c.state === "running"
            ? `<button class="btn btn-xs btn-warn" data-cact="stop" data-cname="${esc(c.name)}">Stop</button>`
            : `<button class="btn btn-xs btn-primary" data-cact="start" data-cname="${esc(c.name)}">Start</button>`
          }
        </div>
      </td>
    </tr>
  `).join("") || `<tr><td colspan="6" class="muted mono">No containers returned for target infra.</td></tr>`;

  return `
    <div class="page-head">
      <div>
        <h1 class="page-title">Infras &amp; Containers</h1>
      </div>
    </div>
    ${cards}
    <div class="panel">
      <div class="panel-head">
        <span class="panel-title">Docker Containers (${state.containers.length})</span>
      </div>
      <div class="panel-body flush table-wrap">
        <table>
          <thead><tr><th>Container</th><th>Project</th><th>Image</th><th>State</th><th>Status</th><th>Actions</th></tr></thead>
          <tbody>${cRows}</tbody>
        </table>
      </div>
    </div>
  `;
}

function renderStacks() {
  const rows = state.stacks.map((s) => `
    <tr>
      <td class="mono"><b>${esc(s.name)}</b></td>
      <td class="mono">${esc(s.placement)}</td>
      <td class="mono"><b>${esc(s.holder || "-")}</b> <span class="faint">e${esc(s.epoch ?? 0)}</span></td>
      <td>${s.status === "running" || s.status === "replicated" ? `<span class="st st-ok">● ${esc(s.status)}</span>` : `<span class="st st-muted">○ ${esc(s.status)}</span>`}</td>
      <td class="mono muted">${esc((s.carriers || []).join(", "))}</td>
      <td class="mono muted">${esc(s.replication?.mode || "-")} ${s.backup ? "· bak" : ""}</td>
      <td>
        <div class="btn-row">
          <button class="btn btn-xs" data-sop="place" data-stack="${esc(s.name)}">Place</button>
          <button class="btn btn-xs" data-sop="place.adopt" data-stack="${esc(s.name)}">Adopt</button>
          <button class="btn btn-xs" data-sop="move" data-stack="${esc(s.name)}">Move →</button>
          <button class="btn btn-xs" data-sop="snapshot" data-stack="${esc(s.name)}">Snap</button>
          ${s.backup ? `<button class="btn btn-xs" data-sop="backup" data-stack="${esc(s.name)}">Backup</button>` : ""}
          <button class="btn btn-xs btn-danger" data-sop="release" data-stack="${esc(s.name)}">Release</button>
        </div>
      </td>
    </tr>
  `).join("");

  return `
    <div class="page-head">
      <div>
        <h1 class="page-title">Stacks</h1>
      </div>
      <div class="btn-row">
        <button class="btn" id="st-place-all">Place All</button>
        <button class="btn btn-danger" id="st-release-all">Release All</button>
      </div>
    </div>
    <div class="panel">
      <div class="panel-body flush table-wrap">
        <table>
          <thead><tr><th>Stack</th><th>Mode</th><th>Holder / Epoch</th><th>Status</th><th>Carriers</th><th>Repl / Bak</th><th>Actions</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    </div>
  `;
}

function renderOpsConsole() {
  const rows = state.ops.map((op) => `
    <tr>
      <td class="mono"><b>${esc(op.name)}</b></td>
      <td class="mono muted">${esc(op.group)}</td>
      <td>${esc(op.summary)}</td>
      <td class="mono muted">${esc(op.cli_usage)}</td>
      <td class="mono">${op.danger === "destructive" ? '<span class="st-err">destructive</span>' : op.danger === "confirm" ? '<span class="st-warn">confirm</span>' : '<span class="st-ok">safe</span>'}</td>
      <td class="mono muted">${esc(op.kind)}</td>
      <td><button class="btn btn-xs btn-primary" data-run-op="${esc(op.name)}">Run →</button></td>
    </tr>
  `).join("");

  return `
    <div class="page-head">
      <div>
        <h1 class="page-title">Operations</h1>
      </div>
    </div>
    <div class="panel">
      <div class="panel-body flush table-wrap">
        <table>
          <thead><tr><th>Operation</th><th>Group</th><th>Summary</th><th>CLI Equivalent</th><th>Danger</th><th>Kind</th><th></th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    </div>
  `;
}

function jobStatusGlyph(st) {
  if (st === "succeeded") return '<span class="st st-ok">● succeeded</span>';
  if (st === "running") return '<span class="st st-accent"><span class="pi-spin">π</span> running</span>';
  if (st === "queued") return '<span class="st st-muted">◐ queued</span>';
  if (st === "cancelled") return '<span class="st st-warn">○ cancelled</span>';
  return `<span class="st st-err">✕ ${esc(st)}</span>`;
}

function renderJobs() {
  const rows = state.jobs.map((j) => `
    <tr class="${j.id === state.activeJobId ? "active-row" : ""}">
      <td class="mono"><a href="#" data-job="${esc(j.id)}" style="color:var(--accent)">${esc(j.id)}</a></td>
      <td class="mono"><b>${esc(j.op)}</b></td>
      <td class="mono">${esc(j.infra)}</td>
      <td>${jobStatusGlyph(j.status)}</td>
      <td class="mono">${j.rc ?? "-"}</td>
      <td class="mono muted">${esc(j.created_at)}</td>
      <td>
        ${j.status === "running" || j.status === "queued"
          ? `<button class="btn btn-xs btn-danger" data-jcancel="${esc(j.id)}">Cancel</button>`
          : `<button class="btn btn-xs" data-job="${esc(j.id)}">Logs</button>`}
      </td>
    </tr>
  `).join("") || `<tr><td colspan="7" class="muted mono">No jobs yet.</td></tr>`;

  const logsHtml = state.activeJobLogs.map((l) => {
    const cls = l.stream === "stderr" ? "term-line-err" : l.stream === "meta" ? "term-line-meta" : "";
    return `<div class="${cls}">[${esc(l.ts)}] ${esc(l.line)}</div>`;
  }).join("");

  return `
    <div class="page-head">
      <div>
        <h1 class="page-title">Jobs</h1>
      </div>
    </div>
    <div class="grid-2">
      <div class="panel">
        <div class="panel-head"><span class="panel-title">Job Queue (${state.jobs.length})</span></div>
        <div class="panel-body flush table-wrap">
          <table>
            <thead><tr><th>Job ID</th><th>Op</th><th>Infra</th><th>Status</th><th>RC</th><th>Created</th><th></th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      </div>
      <div class="panel">
        <div class="panel-head">
          <span class="panel-title">Live · ${esc(state.activeJobId || "-")}</span>
        </div>
        <div class="panel-body">
          <div class="term" id="job-sse-term">${logsHtml || '<span class="muted">Select a job on the left to stream logs.</span>'}</div>
        </div>
      </div>
    </div>
  `;
}

function renderReplication() {
  const contRows = (state.replication.continuous || []).map((c) => `
    <tr>
      <td class="mono"><b>${esc(c.service || c.stack || "-")}</b></td>
      <td class="mono">${esc(c.mode || "-")}</td>
      <td class="mono">${esc(c.state || "-")}</td>
      <td class="mono">${c.synced_pct != null ? `${c.synced_pct}%` : "-"}</td>
    </tr>
  `).join("") || `<tr><td colspan="4" class="muted mono">No continuous Syncthing folders reported.</td></tr>`;

  const bakRows = (state.backups.files || []).map((f) => `
    <tr>
      <td class="mono">${esc(f.name)}</td>
      <td class="mono">${fmtBytes(f.size_bytes)}</td>
      <td class="mono muted">${esc(f.modified_at)}</td>
    </tr>
  `).join("") || `<tr><td colspan="3" class="muted mono">No local backup archives found.</td></tr>`;

  return `
    <div class="page-head">
      <div>
        <h1 class="page-title">Replication</h1>
      </div>
      <div class="btn-row">
        <button class="btn" id="rep-apply">Apply Syncthing</button>
        <button class="btn btn-primary" id="bak-all">Run Backup All</button>
      </div>
    </div>
    <div class="grid-2">
      <div class="panel">
        <div class="panel-head"><span class="panel-title">Replication</span></div>
        <div class="panel-body flush table-wrap">
          <table>
            <thead><tr><th>Stack</th><th>Mode</th><th>State</th><th>Synced</th></tr></thead>
            <tbody>${contRows}</tbody>
          </table>
        </div>
      </div>
      <div class="panel">
        <div class="panel-head">
          <span class="panel-title">Backups (${(state.backups.files || []).length})</span>
          <span class="mono muted" style="font-size:11px;">GPG=${state.backups.gpg_enabled ? "ON" : "OFF"} · rclone=${state.backups.rclone_enabled ? "ON" : "OFF"}</span>
        </div>
        <div class="panel-body flush table-wrap">
          <table>
            <thead><tr><th>Archive</th><th>Size</th><th>Modified</th></tr></thead>
            <tbody>${bakRows}</tbody>
          </table>
        </div>
      </div>
    </div>
  `;
}

function renderCI() {
  const rows = state.ciContracts.map((c) => `
    <tr>
      <td class="mono"><b>${esc(c.name)}</b></td>
      <td class="mono">${esc(c.placement || "-")}</td>
      <td class="mono muted">${esc((c.carriers || []).join(", "))}</td>
      <td class="mono muted">${esc(c.description || "-")}</td>
    </tr>
  `).join("") || `<tr><td colspan="4" class="muted mono">No external CI contracts found.</td></tr>`;

  return `
    <div class="page-head">
      <div>
        <h1 class="page-title">CI</h1>
      </div>
      <div class="btn-row">
        <button class="btn" id="ci-val">Validate CI Contracts</button>
        <button class="btn" id="ci-setup">Setup Status</button>
      </div>
    </div>
    <div class="panel">
      <div class="panel-body flush table-wrap">
        <table>
          <thead><tr><th>Stack</th><th>Placement</th><th>Carriers</th><th>Description</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    </div>
  `;
}

function renderConfig() {
  const files = ["fluid.jsonc", "stacks.jsonc", "infras.json", "external-stacks.jsonc"];
  return `
    <div class="page-head">
      <div>
        <h1 class="page-title">Configuration</h1>
      </div>
      <div class="btn-row">
        <select class="inline-select" id="cfg-select">
          ${files.map((f) => `<option value="${f}" ${f === state.configFile ? "selected" : ""}>${f}</option>`).join("")}
        </select>
        <button class="btn" id="cfg-reload">↻ Reload Mesh</button>
      </div>
    </div>
    <div class="panel">
      <div class="panel-head"><span class="panel-title">${esc(state.configFile)}</span></div>
      <div class="panel-body"><pre class="term" style="max-height:68vh;">${esc(state.configContent)}</pre></div>
    </div>
  `;
}

function renderSettings() {
  const s = state.settings;
  const ns = state.notifyStatus;
  return `
    <div class="page-head">
      <div>
        <h1 class="page-title">Settings</h1>
      </div>
    </div>
    <div class="grid-2">
      <div class="panel">
        <div class="panel-head"><span class="panel-title">Appearance</span></div>
        <div class="panel-body">
          <div class="field">
            <label>Theme</label>
            <select id="set-theme">
              <option value="dark" ${s.theme === "dark" ? "selected" : ""}>Dark</option>
              <option value="light" ${s.theme === "light" ? "selected" : ""}>Light</option>
              <option value="system" ${s.theme === "system" ? "selected" : ""}>Default</option>
            </select>
          </div>
          <div class="field">
            <label>Density</label>
            <select id="set-density">
              <option value="compact" ${s.density === "compact" ? "selected" : ""}>Compact</option>
              <option value="normal" ${s.density === "normal" ? "selected" : ""}>Normal</option>
            </select>
          </div>
          <div class="field">
            <label>Refresh Interval (seconds)</label>
            <input type="number" id="set-refresh" min="2" max="60" value="${esc(s.refresh_sec)}" />
          </div>
          <button class="btn btn-primary" id="set-save">Save Settings</button>
        </div>
      </div>
      <div class="panel">
        <div class="panel-head"><span class="panel-title">Notifier</span></div>
        <div class="panel-body">
          <div class="alert ${ns.configured ? "" : "alert-warn"}">
            Status: <b>${ns.configured ? "● CONFIGURED" : "○ NOT CONFIGURED"}</b><br/>
            <code>TELEGRAM_FLUID_TOKEN</code>: ${ns.token_present ? "present" : "missing"} ·
            <code>TELEGRAM_CHAT_ID</code>: ${ns.chat_id_present ? esc(ns.chat_id_hint) : "missing"}
          </div>
          <div class="field">
            <label>Test Message</label>
            <input type="text" id="tg-msg" value="Test notification from Fluid Board" />
          </div>
          <button class="btn btn-primary" id="tg-test">Send Test Notification →</button>
          <div class="field" style="margin-top:14px">
            <label>Recent events (UI + Telegram)</label>
            <div class="mono muted" style="max-height:150px;overflow:auto">
              ${(state.notifyEvents || []).map((e) => `${esc(NOTIFY_EMOJI[String(e.level || "INFO").toUpperCase()] || "🤖")} ${esc(e.ts || "")} ${esc(e.level || "")} ${esc(e.title || "")} <small>(${esc(e.status || "")})</small>`).join("<br/>") || "No events yet"}
            </div>
          </div>
        </div>
      </div>
    </div>
  `;
}

function renderAudit() {
  const rows = state.audit.map((e) => `
    <tr>
      <td class="mono muted">${esc(e.ts)}</td>
      <td class="mono"><b>${esc(e.user)}</b> <span class="faint">(${esc(e.role)})</span></td>
      <td class="mono">${esc(e.op || e.path)}</td>
      <td class="mono muted">${esc(e.infra || "-")}</td>
      <td class="mono">${e.status < 400 ? `<span class="st-ok">${e.status}</span>` : `<span class="st-err">${e.status}</span>`}</td>
      <td class="mono muted" style="max-width:260px;overflow:hidden;text-overflow:ellipsis;">${esc(JSON.stringify(e.params || {}))}</td>
    </tr>
  `).join("") || `<tr><td colspan="6" class="muted mono">No audit entries yet.</td></tr>`;

  return `
    <div class="page-head">
      <div>
        <h1 class="page-title">Audit</h1>
      </div>
    </div>
    <div class="panel">
      <div class="panel-body flush table-wrap">
        <table>
          <thead><tr><th>Timestamp</th><th>User</th><th>Operation</th><th>Infra</th><th>HTTP</th><th>Params (redacted)</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    </div>
  `;
}

function render() {
  applyAppearance();
  if (!state.auth?.authenticated) {
    renderLogin();
    return;
  }
  document.body.classList.remove("k-login-active");
  document.body.classList.toggle("demo-mode", DEMO_MODE);

  const navItems = [
    { id: "overview", label: "Overview", section: "Fleet" },
    { id: "infras", label: "Infras & Containers", count: state.infras.length },
    { id: "stacks", label: "Stacks & Placement", count: state.stacks.length },
    { id: "ops", label: "Operations" },
    { id: "jobs", label: "Jobs", count: state.jobs.length },
    { id: "replication", label: "Replication" },
    { id: "ci", label: "CI" },
    { id: "config", label: "Config" },
    { id: "settings", label: "Settings" },
    { id: "audit", label: "Audit" },
  ];

  const navHtml = navItems.map((it) => `
    <button class="nav-item ${state.view === it.id ? "active" : ""}" data-nav="${it.id}">
      <span>${esc(it.label)}</span>
      ${it.count != null ? `<span class="nav-count">${it.count}</span>` : ""}
    </button>
  `).join("");

  let bodyHtml = "";
  if (state.view === "overview") bodyHtml = renderOverview();
  else if (state.view === "infras") bodyHtml = renderInfras();
  else if (state.view === "stacks") bodyHtml = renderStacks();
  else if (state.view === "ops") bodyHtml = renderOpsConsole();
  else if (state.view === "jobs") bodyHtml = renderJobs();
  else if (state.view === "replication") bodyHtml = renderReplication();
  else if (state.view === "ci") bodyHtml = renderCI();
  else if (state.view === "config") bodyHtml = renderConfig();
  else if (state.view === "settings") bodyHtml = renderSettings();
  else if (state.view === "audit") bodyHtml = renderAudit();

  const infraOpts = [
    `<option value="">Local (${esc(state.identity || "self")})</option>`,
    ...state.infras.filter((n) => !n.self && !isClientNode(n)).map((n) => `<option value="${esc(n.name)}" ${state.targetInfra === n.name ? "selected" : ""}>${esc(n.name)}</option>`),
  ].join("");

  $app().innerHTML = `
    ${DEMO_MODE ? `
      <div class="demo-banner" id="demo-banner" role="status">
        <span>${esc(DEMO_BANNER_TEXT)}</span>
        <a href="/login" class="demo-banner-link">Sign in →</a>
      </div>
    ` : ""}
    <div class="shell">
      <header class="topbar">
        <button type="button" class="k-icon-btn menu-toggle" id="tb-menu" aria-label="Open navigation" aria-expanded="${String(state.sidebarOpen)}">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg>
        </button>
        <div class="brand">
          <span class="brand-mark">${LOGO_SVG}</span>
          <span class="brand-name">Fluid</span>
          ${DEMO_MODE ? `<span class="brand-tag">DEMO</span>` : state.auth.mock ? `<span class="brand-tag">MOCK</span>` : ""}
        </div>
        <div class="topbar-controls">
          <span class="mono muted" style="font-size:11px;">Target:</span>
          <select class="inline-select" id="tb-infra">${infraOpts}</select>
          <button class="btn btn-xs ${state.leases.auto_enabled ? "" : "btn-warn"}" id="tb-auto">
            Auto: ${state.leases.auto_enabled ? "ON" : "OFF"}
          </button>
          <button class="btn btn-xs" id="tb-refresh">↻</button>
        </div>
        <div class="topbar-right">
          ${themeToggleHtml("tb-theme")}
          <span class="mono muted" style="font-size:11.5px;">${esc(state.auth.user)} <span class="faint">[${esc(state.auth.role)}]</span></span>
          ${DEMO_MODE
            ? `<button class="btn btn-xs" id="tb-signin">Sign in</button>`
            : `<button class="btn btn-xs" id="tb-logout">Sign out</button>`}
        </div>
      </header>
      <div class="sidebar-backdrop" id="sidebar-backdrop" data-open="${String(state.sidebarOpen)}"></div>
      <aside class="sidebar" id="sidebar" data-open="${String(state.sidebarOpen)}" aria-label="Navigation">
        <div>${navHtml}</div>
      </aside>
      <main class="main">
        ${state.error ? `<div class="alert alert-err">${esc(state.error)}</div>` : ""}
        ${bodyHtml}
      </main>
    </div>
  `;

  bindEvents();
}

function setSidebar(open) {
  state.sidebarOpen = open;
  const sidebar = document.getElementById("sidebar");
  const backdrop = document.getElementById("sidebar-backdrop");
  const menu = document.getElementById("tb-menu");
  if (sidebar) sidebar.dataset.open = String(open);
  if (backdrop) backdrop.dataset.open = String(open);
  if (menu) menu.setAttribute("aria-expanded", String(open));
}

function bindEvents() {
  document.querySelectorAll("[data-nav]").forEach((el) => {
    el.onclick = () => {
      state.view = el.getAttribute("data-nav");
      setSidebar(false);
      refreshData();
    };
  });
  document.getElementById("tb-menu")?.addEventListener("click", () => setSidebar(!state.sidebarOpen));
  document.getElementById("sidebar-backdrop")?.addEventListener("click", () => setSidebar(false));
  if (!bindEvents.escapeBound) {
    window.addEventListener("keydown", (e) => { if (e.key === "Escape") setSidebar(false); });
    bindEvents.escapeBound = true;
  }
  document.querySelectorAll("[data-job]").forEach((el) => {
    el.onclick = (e) => {
      e.preventDefault();
      state.view = "jobs";
      selectJob(el.getAttribute("data-job"));
    };
  });

  const tbInfra = document.getElementById("tb-infra");
  if (tbInfra) tbInfra.onchange = () => { state.targetInfra = tbInfra.value; refreshData(); };

  const tbAuto = document.getElementById("tb-auto");
  if (tbAuto) tbAuto.onclick = () => runOp("auto", { action: state.leases.auto_enabled ? "off" : "on" }, { openJob: false });

  const tbRef = document.getElementById("tb-refresh");
  if (tbRef) tbRef.onclick = () => refreshData();

  const tbTheme = document.getElementById("tb-theme");
  if (tbTheme) tbTheme.onclick = async () => {
    const next = cycleTheme();
    render();
    if (isAdmin()) {
      await apiFetch("/api/settings", { method: "PUT", body: { theme: next } });
    }
  };

  const tbSignIn = document.getElementById("tb-signin");
  if (tbSignIn) tbSignIn.onclick = () => window.location.assign("/login");

  const tbLogout = document.getElementById("tb-logout");
  if (tbLogout) tbLogout.onclick = async () => {
    await apiFetch("/api/auth/logout", { method: "POST", body: {} });
    state.auth = null;
    stopRefresh();
    render();
  };

  // Overview buttons
  const ovWatch = document.getElementById("ov-watch");
  if (ovWatch) ovWatch.onclick = () => runOp("watch", {});
  const ovReload = document.getElementById("ov-reload");
  if (ovReload) ovReload.onclick = () => runOp("reload", {}, { openJob: false });
  const ovDeploy = document.getElementById("ov-deploy");
  if (ovDeploy) ovDeploy.onclick = () => runOp("deploy", {});

  // Container controls
  document.querySelectorAll("[data-clog]").forEach((el) => {
    el.onclick = () => showContainerLogs(el.getAttribute("data-clog"));
  });
  document.querySelectorAll("[data-cact]").forEach((el) => {
    el.onclick = () => containerAction(el.getAttribute("data-cname"), el.getAttribute("data-cact"));
  });

  // Stack controls
  document.querySelectorAll("[data-sop]").forEach((el) => {
    el.onclick = () => {
      const op = el.getAttribute("data-sop");
      const name = el.getAttribute("data-stack");
      const st = state.stacks.find((s) => s.name === name);
      if (op === "move" && st) return openMoveWizard(st);
      if (op === "release") {
        return confirmAction(
          `Release Stack · ${name}`,
          `This stops "${name}" on ${state.targetInfra || state.identity} and releases its lease.`,
          name,
          () => runOp("release", { stack: name })
        );
      }
      if (op === "backup") return runOp("backup", { target: name });
      return runOp(op, { stack: name });
    };
  });

  const stPlaceAll = document.getElementById("st-place-all");
  if (stPlaceAll) stPlaceAll.onclick = () => confirmAction("Place All Stacks", "Place all eligible stacks on target infra?", "place-all", () => runOp("place.all", { force: true }));
  const stRelAll = document.getElementById("st-release-all");
  if (stRelAll) stRelAll.onclick = () => confirmAction("Release All Stacks", "Stop ALL local stacks and release all leases?", "release-all", () => runOp("release.all", {}));

  // Operations Console
  document.querySelectorAll("[data-run-op]").forEach((el) => {
    el.onclick = () => {
      const name = el.getAttribute("data-run-op");
      const spec = state.ops.find((o) => o.name === name);
      const defaults = {};
      Object.entries(spec?.params || {}).forEach(([k, v]) => {
        if (v.default !== undefined) defaults[k] = v.default;
      });
      openModal({
        title: `Run Operation · ${name}`,
        bodyHtml: `
          <div class="alert">CLI equivalent: <code>${esc(spec?.cli_usage || name)}</code></div>
          <div class="field">
            <label>JSON Parameters</label>
            <textarea id="op-json" rows="6">${esc(JSON.stringify(defaults, null, 2))}</textarea>
          </div>
        `,
        actions: [
          { label: "Cancel", cls: "btn", onClick: closeModal },
          {
            label: `Execute ${name} →`,
            cls: spec?.danger === "destructive" ? "btn btn-danger" : "btn btn-primary",
            onClick: async () => {
              let params = {};
              try {
                params = JSON.parse(document.getElementById("op-json").value || "{}");
              } catch (err) {
                return toast("Invalid JSON parameters", "err");
              }
              closeModal();
              await runOp(name, params);
            },
          },
        ],
      });
    };
  });

  // Job cancel
  document.querySelectorAll("[data-jcancel]").forEach((el) => {
    el.onclick = async () => {
      const id = el.getAttribute("data-jcancel");
      const res = await apiFetch(`/api/v1/jobs/${encodeURIComponent(id)}/cancel${infraQuery()}`, { method: "POST", body: {} });
      if (res.ok) { toast(`Job ${id} cancelled`); refreshData(); }
    };
  });

  // Replication & Backups
  const repApply = document.getElementById("rep-apply");
  if (repApply) repApply.onclick = () => runOp("continuous", { action: "apply" });
  const bakAll = document.getElementById("bak-all");
  if (bakAll) bakAll.onclick = () => runOp("backup", { target: "all" });

  // CI
  const ciVal = document.getElementById("ci-val");
  if (ciVal) ciVal.onclick = () => runOp("ci", { action: "validate" }, { openJob: false });
  const ciSetup = document.getElementById("ci-setup");
  if (ciSetup) ciSetup.onclick = () => runOp("setup", { action: "status" });

  // Config
  const cfgSel = document.getElementById("cfg-select");
  if (cfgSel) cfgSel.onchange = () => { state.configFile = cfgSel.value; refreshData(); };
  const cfgRel = document.getElementById("cfg-reload");
  if (cfgRel) cfgRel.onclick = () => runOp("reload", {}, { openJob: false });

  // Settings
  const setSave = document.getElementById("set-save");
  if (setSave) setSave.onclick = async () => {
    const patch = {
      theme: document.getElementById("set-theme").value,
      density: document.getElementById("set-density").value,
      refresh_sec: Number(document.getElementById("set-refresh").value || 5),
    };
    const res = await apiFetch("/api/settings", { method: "PUT", body: patch });
    if (res.ok) {
      state.settings = res.data;
      try {
        if (state.settings.theme === "light" || state.settings.theme === "dark") {
          localStorage.setItem(THEME_KEY, state.settings.theme);
        } else {
          localStorage.removeItem(THEME_KEY);
        }
      } catch (_) {}
      applyAppearance();
      startRefresh();
      toast("Settings saved");
      render();
    } else {
      toast(res.data.error || "Failed to save settings", "err");
    }
  };
  const tgTest = document.getElementById("tg-test");
  if (tgTest) tgTest.onclick = async () => {
    const body = document.getElementById("tg-msg").value.trim();
    const res = await apiFetch("/api/v1/notify/test", { method: "POST", body: { body } });
    if (res.ok && res.data.ok) toast("Telegram test notification sent");
    else toast(`Telegram notify: ${res.data.reason || res.data.error || res.status}`, "warn");
  };
}

async function bootAuthenticated() {
  const setR = await apiFetch("/api/settings");
  if (setR.ok) state.settings = setR.data;
  applyAppearance();
  await refreshData();
  startRefresh();
}

async function boot() {
  applyAppearance();
  if (DEMO_MODE) {
    state.auth = { authenticated: true, user: "demo", role: "viewer", csrf: "", mock: true, demo: true };
    document.body.classList.add("demo-mode");
    const setR = await apiFetch("/api/settings");
    if (setR.ok) state.settings = setR.data;
    applyAppearance();
    await refreshData();
    return;
  }
  const me = await apiFetch("/api/auth/me");
  if (me.ok && me.data.authenticated) {
    state.auth = me.data;
    await bootAuthenticated();
  } else {
    state.auth = null;
    renderLogin();
  }
}

if (document.getElementById("pi-canvas")) {
  import("/pi-field.js").then(({ initPiField }) => initPiField(document.getElementById("pi-canvas"))).catch(() => {});
}

boot();
