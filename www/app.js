const HISTORY_LIMIT = 30;
const historyByNode = new Map();
let latestCluster = null;
let refreshTimer = null;

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;"
  }[c]));
}

async function fetchJson(path) {
  const res = await fetch(path, { cache: "no-store" });
  if (!res.ok) throw new Error(`${path} -> HTTP ${res.status}`);
  return res.json();
}

function fmtUptime(sec) {
  if (!sec || sec < 0) return "—";
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

function fmtBytes(bytes) {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let v = bytes;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(1)} ${units[i]}`;
}

function relTime(iso) {
  if (!iso) return "—";
  const diff = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (diff < 60) return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  return `${Math.floor(diff / 3600)}h ago`;
}

function levelClass(pct, warnAt = 80, critAt = 92) {
  if (pct >= critAt) return "crit";
  if (pct >= warnAt) return "warn";
  return "ok";
}

function sparklineSvg(values, color) {
  if (!values || values.length < 2) {
    return `<svg class="spark-svg" viewBox="0 0 100 28"><line x1="0" y1="24" x2="100" y2="24" stroke="#1e2a40" stroke-width="1"/></svg>`;
  }
  const pts = values.map((v, idx) => {
    const x = (idx / (values.length - 1)) * 100;
    const y = 26 - (Math.max(0, Math.min(100, v)) / 100) * 24;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(" ");
  return `<svg class="spark-svg" viewBox="0 0 100 28" preserveAspectRatio="none">
    <polyline fill="none" stroke="${color}" stroke-width="1.8" points="${pts}" />
  </svg>`;
}

function recordHistory(nodeName, cpuPct, memPct) {
  if (!historyByNode.has(nodeName)) {
    historyByNode.set(nodeName, { cpu: [], mem: [] });
  }
  const h = historyByNode.get(nodeName);
  h.cpu.push(cpuPct);
  h.mem.push(memPct);
  if (h.cpu.length > HISTORY_LIMIT) h.cpu.shift();
  if (h.mem.length > HISTORY_LIMIT) h.mem.shift();
  return h;
}

function renderGauge(label, pct, detail, warnAt = 80, critAt = 92) {
  const cls = levelClass(pct, warnAt, critAt);
  return `
    <div class="gauge-row">
      <div class="gauge-head">
        <span>${esc(label)}</span>
        <span class="mono">${esc(detail)} (${pct}%)</span>
      </div>
      <div class="gauge-bar">
        <div class="gauge-fill ${cls}" style="width:${Math.min(100, Math.max(0, pct))}%"></div>
      </div>
    </div>`;
}

function renderNodes(nodes) {
  const grid = document.getElementById("nodes-grid");
  if (!nodes.length) {
    grid.innerHTML = `<div class="mono">No infras registered.</div>`;
    return;
  }
  grid.innerHTML = nodes.map(n => {
    const m = n.metrics;
    const ips = (n.tailscale_ips || []).join(", ") || "—";
    if (!n.reachable || !m) {
      return `
        <div class="node-card offline">
          <div class="node-head">
            <div>
              <div class="node-name">${esc(n.name)}</div>
              <div class="mono">${esc(n.magicdns || "—")} · ${esc(ips)}</div>
            </div>
            <div class="badges">
              ${n.self ? '<span class="pill accent">SELF</span>' : ""}
              <span class="pill warn">OFFLINE</span>
            </div>
          </div>
          <div class="mono">${esc(n.error || "Peer unreachable")}</div>
        </div>`;
    }
    const h = recordHistory(n.name, m.cpu.usage_pct, m.memory.usage_pct);
    const alertCount = (m.alerts || []).length;
    const hasCrit = (m.alerts || []).some(a => a.level === "crit");
    return `
      <div class="node-card">
        <div class="node-head">
          <div>
            <div class="node-name">${esc(n.name)}</div>
            <div class="mono">${esc(n.magicdns || m.hostname)} · ${esc(ips)}</div>
          </div>
          <div class="badges">
            ${n.self ? '<span class="pill accent">SELF</span>' : ""}
            <span class="pill ok">ONLINE</span>
            ${alertCount ? `<span class="pill ${hasCrit ? "crit" : "warn"}">${alertCount} alert${alertCount > 1 ? "s" : ""}</span>` : ""}
          </div>
        </div>

        <div class="gauges">
          ${renderGauge("CPU", m.cpu.usage_pct, `${m.cpu.cores} cores`, 80, 95)}
          ${renderGauge("Memory", m.memory.usage_pct, `${(m.memory.used_mb / 1024).toFixed(1)} / ${(m.memory.total_mb / 1024).toFixed(1)} GB (${(m.memory.available_mb / 1024).toFixed(1)} GB avail)`, 80, 92)}
          ${renderGauge("Disk (/)", m.disk.usage_pct, `${m.disk.used_gb} / ${m.disk.total_gb} GB`, 80, 90)}
        </div>

        <div class="spark-row">
          <div class="spark-box">
            <div class="spark-title"><span>CPU trend</span><span>${m.cpu.usage_pct}%</span></div>
            ${sparklineSvg(h.cpu, "#38bdf8")}
          </div>
          <div class="spark-box">
            <div class="spark-title"><span>RAM trend</span><span>${m.memory.usage_pct}%</span></div>
            ${sparklineSvg(h.mem, "#818cf8")}
          </div>
        </div>

        <div class="node-meta">
          <div>Load: <strong>${esc((m.cpu.load_avg || []).join(" / "))}</strong></div>
          <div>Uptime: <strong>${esc(fmtUptime(m.uptime_sec))}</strong></div>
          <div>Containers: <strong>${m.containers.running} / ${m.containers.total}</strong></div>
          <div>Net: <strong>↓${esc(fmtBytes(m.network.rx_bytes))} ↑${esc(fmtBytes(m.network.tx_bytes))}</strong></div>
          <div>Kernel: <span class="mono">${esc(m.kernel)}</span></div>
          <div>Swap: <span class="mono">${(m.memory.swap_used_mb / 1024).toFixed(1)} / ${(m.memory.swap_total_mb / 1024).toFixed(1)} GB</span></div>
        </div>
      </div>`;
  }).join("");
}

function renderContainers(nodes) {
  const nodeSelect = document.getElementById("container-node-filter");
  const prevNode = nodeSelect.value;
  const nodeNames = nodes.map(n => n.name);
  nodeSelect.innerHTML = `<option value="all">All nodes</option>` +
    nodeNames.map(name => `<option value="${esc(name)}">${esc(name)}</option>`).join("");
  if (nodeNames.includes(prevNode)) nodeSelect.value = prevNode;

  const q = (document.getElementById("container-search").value || "").toLowerCase();
  const nodeFilter = nodeSelect.value;
  const stateFilter = document.getElementById("container-state-filter").value;

  const rows = [];
  for (const n of nodes) {
    const items = n.metrics?.containers?.items || [];
    for (const c of items) {
      if (nodeFilter !== "all" && n.name !== nodeFilter) continue;
      if (stateFilter === "running" && c.state !== "running") continue;
      if (stateFilter === "exited" && c.state === "running") continue;
      if (stateFilter === "unhealthy" && c.health !== "unhealthy") continue;
      if (q && !(`${n.name} ${c.name} ${c.image} ${c.status}`.toLowerCase().includes(q))) continue;
      rows.push({ node: n.name, ...c });
    }
  }

  const body = document.getElementById("containers-body");
  body.innerHTML = rows.map(c => {
    const stCls = c.state === "running" ? "ok" : (c.state === "restarting" ? "crit" : "warn");
    const hCls = c.health === "healthy" ? "ok" : (c.health === "unhealthy" ? "crit" : "");
    return `
      <tr>
        <td class="mono">${esc(c.node)}</td>
        <td><strong>${esc(c.name)}</strong></td>
        <td class="mono">${esc(c.image)}</td>
        <td><span class="pill ${stCls}">${esc(c.state)}</span></td>
        <td>${c.health !== "none" ? `<span class="pill ${hCls}">${esc(c.health)}</span>` : '<span class="mono">—</span>'}</td>
        <td class="mono">${esc(c.status)}</td>
      </tr>`;
  }).join("") || `<tr><td colspan="6" class="mono">No matching containers.</td></tr>`;
}

function renderAlertsAndConfig(nodes, health, cfg) {
  const alerts = [];
  for (const n of nodes) {
    if (!n.reachable) {
      alerts.push({ node: n.name, level: "warn", kind: "peer", message: "Peer unreachable" });
      continue;
    }
    for (const a of (n.metrics?.alerts || [])) {
      alerts.push({ node: n.name, ...a });
    }
  }

  const list = document.getElementById("alerts-list");
  list.innerHTML = alerts.map(a => `
    <div class="alert-item ${esc(a.level)}">
      <div>
        <strong>${esc(a.node)}</strong> — ${esc(a.message)}
      </div>
      <span class="pill ${esc(a.level)}">${esc(a.level.toUpperCase())} · ${esc(a.kind)}</span>
    </div>
  `).join("") || `<div class="pill ok">All reachable infras healthy — zero active alerts</div>`;

  const sync = cfg?.sync || {};
  const snap = cfg?.snapshot || {};
  const rows = [
    ["Primary Node Identity", health.identity],
    ["Auto-Failover Enabled", String(health.auto_enabled)],
    ["Heartbeat / TTL", `${health.heartbeat_sec}s / ${health.ttl_sec}s`],
    ["Successor Window (K)", String(health.successor_window_k)],
    ["Config Reload Generation", String(health.reload_generation)],
    ["Snapshot Interval / Keep", `${snap.interval_sec ?? "—"}s / keep ${snap.keep ?? "—"}`],
  ];
  document.getElementById("config-body").innerHTML = rows.map(
    ([k, v]) => `<tr><td>${esc(k)}</td><td class="mono">${esc(v)}</td></tr>`
  ).join("");
  return alerts.length;
}

async function refresh() {
  const errBox = document.getElementById("err-box");
  try {
    const [health, cluster, leases, cont, cfg] = await Promise.all([
      fetchJson("/api/health"),
      fetchJson("/api/cluster/metrics"),
      fetchJson("/api/leases"),
      fetchJson("/api/continuous"),
      fetchJson("/api/config"),
    ]);
    errBox.style.display = "none";
    latestCluster = cluster;

    document.getElementById("node-subtitle").textContent =
      `Control node: ${health.identity} · heartbeat ${health.heartbeat_sec}s · TTL ${health.ttl_sec}s · gen ${health.reload_generation}`;

    const hp = document.getElementById("health-pill");
    hp.textContent = health.ok ? "API healthy" : "API degraded";
    hp.className = `pill ${health.ok ? "ok" : "crit"}`;

    const ap = document.getElementById("auto-pill");
    ap.textContent = `auto: ${health.auto_enabled ? "on" : "off"}`;
    ap.className = `pill ${health.auto_enabled ? "ok" : "warn"}`;

    const nodes = cluster.nodes || [];
    const online = nodes.filter(n => n.reachable).length;
    const totalRunning = nodes.reduce((s, n) => s + (n.metrics?.containers?.running || 0), 0);
    const totalContainers = nodes.reduce((s, n) => s + (n.metrics?.containers?.total || 0), 0);
    const held = Object.values(leases.held || {}).sort((a, b) => a.service.localeCompare(b.service));

    renderNodes(nodes);
    renderContainers(nodes);
    const alertCount = renderAlertsAndConfig(nodes, health, cfg);

    document.getElementById("kpi-nodes").textContent = `${online} / ${nodes.length}`;
    document.getElementById("kpi-containers").textContent = `${totalRunning} / ${totalContainers}`;
    document.getElementById("kpi-leases").textContent = String(held.length);
    document.getElementById("kpi-alerts").textContent = String(alertCount);
    document.getElementById("kpi-alerts").style.color = alertCount > 0 ? "var(--warn)" : "var(--ok)";

    document.getElementById("leases-body").innerHTML = held.map(l => `
      <tr>
        <td><strong>${esc(l.service)}</strong></td>
        <td class="mono">${esc(l.holder)}</td>
        <td><span class="pill ${l.status === "running" ? "ok" : "warn"}">${esc(l.status)}</span></td>
        <td class="mono">${esc(l.epoch)}</td>
        <td class="mono" title="${esc(l.timestamp)}">${esc(relTime(l.timestamp))}</td>
      </tr>
    `).join("") || '<tr><td colspan="5" class="mono">No active leases.</td></tr>';

    const syncStacks = cont.stacks || [];
    document.getElementById("sync-body").innerHTML = syncStacks.map(s => `
      <tr>
        <td><strong>${esc(s.stack)}</strong></td>
        <td class="mono">${esc(s.folder_id)}</td>
        <td class="mono">${esc(s.holder)}</td>
        <td class="mono">${esc((s.successors || []).join(", ") || "—")}</td>
        <td><span class="pill ${s.ok ? "ok" : "warn"}">${s.ok ? "synced" : "pending"}</span></td>
      </tr>
    `).join("") || '<tr><td colspan="5" class="mono">No continuous sync stacks.</td></tr>';

    document.getElementById("last-updated").textContent =
      `Last updated: ${new Date().toLocaleTimeString()}`;
  } catch (err) {
    errBox.textContent = `API error: ${err.message}`;
    errBox.style.display = "block";
    const hp = document.getElementById("health-pill");
    hp.textContent = "unreachable";
    hp.className = "pill crit";
  }
}

function setupTabs() {
  document.querySelectorAll("nav.tabs button.tab").forEach(btn => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("nav.tabs button.tab").forEach(b => b.classList.remove("active"));
      document.querySelectorAll(".tab-panel").forEach(p => p.classList.remove("active"));
      btn.classList.add("active");
      document.getElementById(`tab-${btn.dataset.tab}`).classList.add("active");
    });
  });
}

function setupRefreshSchedule() {
  const sel = document.getElementById("interval-select");
  const apply = () => {
    if (refreshTimer) clearInterval(refreshTimer);
    const ms = Number(sel.value);
    if (ms > 0) refreshTimer = setInterval(refresh, ms);
  };
  sel.addEventListener("change", apply);
  apply();
}

["container-search", "container-node-filter", "container-state-filter"].forEach(id => {
  document.getElementById(id).addEventListener("input", () => {
    if (latestCluster) renderContainers(latestCluster.nodes || []);
  });
});

document.getElementById("refresh-btn").addEventListener("click", refresh);
setupTabs();
setupRefreshSchedule();
refresh();
