// ==================== 运行监控双栏视图（1:1 还原原版 RunsPage.tsx + RunsCard.tsx + MonitorSettingsCard） ====================

const RUN_STATE_META = {
  starting: ["live", "启动中"],
  running: ["live", "运行中"],
  stopping: ["warn", "停止中"],
  succeeded: ["ok", "成功"],
  partial: ["warn", "部分完成"],
  skipped: ["", "已跳过"],
  failed: ["err", "失败"],
  cancelled: ["", "已停止"]
};

const INCIDENT_KIND_LABEL = {
  error: "出错",
  warning: "警告",
  failed: "失败",
  stalled: "卡住",
  overtime: "超时"
};

function getIvStateLabel(state) {
  const a = typeof window.getAgentName === "function" ? window.getAgentName() : "Agent";
  const map = {
    running: `${a}正在处理`,
    resolved: `${a}已处理`,
    done: `${a}已处理`,
    retried: `${a}处理后重新运行`,
    "gave-up": `${a}处理不了`,
    "taken-over": "已手动接管",
    timeout: `${a}处理超时`,
    failed: "未能自动唤醒"
  };
  return map[state] || state;
}

const RUNS_UI = {
  selectedId: null,
  showSettings: false,
  resolvedFilter: "all", // all | solved | ignored
  folds: {
    active: true,
    recent: true,
    openIncidents: true,
    resolvedIncidents: false,
    runLog: true,
    runIncidents: true
  },
  openShots: new Set(),
  logsByRun: new Map(), // runId -> RunLogLine[]
  loadingRunId: null,
  logFilter: "",
  copiedRunId: null,
  copiedLabel: ""
};

function fmtRelativeZh(ts) {
  if (!ts) return "";
  const diff = Math.max(0, Math.floor((Date.now() - Number(ts)) / 1000));
  if (diff < 15) return "刚刚";
  if (diff < 60) return `${diff} 秒前`;
  const m = Math.floor(diff / 60);
  if (m < 60) return `${m} 分钟前`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} 小时前`;
  const d = Math.floor(h / 24);
  if (d === 1) return "昨天";
  if (d < 30) return `${d} 天前`;
  return new Date(ts).toLocaleDateString("zh-CN");
}

async function ensureRunLogsLoaded(runId) {
  if (!runId || RUNS_UI.loadingRunId === runId) return;
  RUNS_UI.loadingRunId = runId;
  try {
    const r = await api(`/api/runs/logs?runId=${encodeURIComponent(runId)}&limit=500`);
    RUNS_UI.logsByRun.set(runId, Array.isArray(r.lines) ? r.lines : []);
    renderRunsPage();
    scrollRunLogToBottom();
  } catch {
    // 忽略瞬时网络错误
  } finally {
    if (RUNS_UI.loadingRunId === runId) RUNS_UI.loadingRunId = null;
  }
}

function scrollRunLogToBottom() {
  const box = document.getElementById("runsLogScrollBox");
  if (box) box.scrollTop = box.scrollHeight;
}

function buildInterventionByIncidentMap() {
  const map = new Map();
  const list = [...(STATE?.interventions || [])].sort((a, b) => (a.startedAt || 0) - (b.startedAt || 0));
  for (const iv of list) {
    if (iv.incidentId) map.set(iv.incidentId, iv);
  }
  return map;
}

function renderIncidentRowHtml(inc, ivByIncident, { allowOpenRun = false } = {}) {
  const iv = ivByIncident.get(inc.id);
  const kindLabel = INCIDENT_KIND_LABEL[inc.kind] || inc.kind;
  const shotOpen = RUNS_UI.openShots.has(inc.id);
  const steps = Array.isArray(inc.steps) ? inc.steps : [];
  const filteredSteps = steps.filter((s) => !iv?.summary || iv.state === "running" || !String(s.detail || "").endsWith(iv.summary));

  const titleHtml = allowOpenRun
    ? `<button class="incident-title-btn incident-title" onclick="selectRunItem('${esc(inc.runId)}')">${esc(inc.title)}</button>`
    : `<span class="incident-title">${esc(inc.title)}</span>`;

  const agentLineHtml = iv
    ? `
      <div class="agent-line ${esc(iv.state)}">
        <span class="r-badge ${iv.state === "running" ? "live" : iv.state === "resolved" || iv.state === "done" || iv.state === "retried" ? "ok" : "warn"}">
          ${esc(getIvStateLabel(iv.state))}${iv.mode === "diagnose" ? "（只诊断）" : ""}
        </span>
        ${iv.reusedSession ? `<span class="r-badge ok" title="在当前游戏的专属排障会话中继续处理">固定会话</span>` : ""}
        ${iv.summary ? `<span style="font-size:12px;color:#dce3ee;">${esc(iv.summary)}</span>` : ""}
        ${iv.paused ? `<span class="r-badge warn">脚本暂停中</span>` : ""}
        <span class="runs-spacer"></span>
        ${iv.sessionId ? `
          <button class="runs-link-btn" data-fb-key="copy-iv-${esc(iv.id)}" onclick="copyInterveneSession('${esc(iv.sessionId)}', this, '${esc(iv.id)}')">会话 ${esc(iv.sessionId.slice(0, 8))}（点此复制）</button>
          <button class="runs-btn primary" data-fb-key="jump-iv-${esc(iv.id)}" title="直接跳转到对应的 Antigravity 会话" onclick="sqJumpConversation('${esc(iv.sessionId)}', this, 'jump-iv-${esc(iv.id)}')">↗ 跳转会话</button>
        ` : ""}
        ${iv.state === "running" ? `<button class="runs-btn" data-fb-key="takeover-${esc(iv.id)}" onclick="takeoverIntervene('${esc(iv.id)}', this)">我来接管</button>` : ""}
      </div>
    `
    : "";

  const actionsHtml = inc.status === "open"
    ? `
      <div class="runs-key-actions" style="flex-wrap:wrap;">
        ${inc.screenshot ? `<button class="runs-btn" onclick="toggleIncidentShot('${esc(inc.id)}')">🖼 ${shotOpen ? "收起截图" : "查看截图"}</button>` : ""}
        ${typeof window.renderSceneModelSelectHtml === "function" ? window.renderSceneModelSelectHtml("intervene", { compact: true, idSuffix: `inc_${inc.id}` }) : ""}
        <button class="runs-btn accent-sweet" data-fb-key="iv-trig-${esc(inc.id)}" onclick="triggerManualIntervene('${esc(inc.id)}', this)">✨ 唤醒${esc(window.getAgentName())}干预</button>
        <span class="runs-spacer"></span>
        ${iv?.paused ? `<button class="runs-btn primary" data-fb-key="inc-${esc(inc.id)}-resume" onclick="actIncident('${esc(inc.id)}','resume',this)">继续</button>` : ""}
        <button class="runs-btn ok-outline" data-fb-key="inc-${esc(inc.id)}-solved" onclick="actIncident('${esc(inc.id)}','solved',this)">✓ 已解决</button>
        <button class="runs-btn danger-outline" data-fb-key="inc-${esc(inc.id)}-stop" onclick="actIncident('${esc(inc.id)}','stop',this)">停止</button>
        <button class="runs-btn" data-fb-key="inc-${esc(inc.id)}-retry" onclick="actIncident('${esc(inc.id)}','retry',this)">重试</button>
        <button class="runs-btn" data-fb-key="inc-${esc(inc.id)}-ignore" onclick="actIncident('${esc(inc.id)}','ignore',this)">忽略</button>
      </div>
    `
    : `
      <div class="runs-key-actions" style="flex-wrap:wrap;">
        ${inc.screenshot ? `<button class="runs-btn" onclick="toggleIncidentShot('${esc(inc.id)}')">🖼 ${shotOpen ? "收起截图" : "查看截图"}</button>` : ""}
        <span class="runs-spacer"></span>
        <button class="runs-btn" data-fb-key="inc-${esc(inc.id)}-reopen" onclick="actIncident('${esc(inc.id)}','reopen',this)" title="从留档重新放回待处理异常">↺ 恢复待处理</button>
      </div>
    `;

  const resolvedTagHtml = inc.status === "resolved"
    ? `<span class="r-badge ${String(inc.resolution || "").includes("忽略") ? "" : "ok"}">${esc(inc.resolution || "已处理")}</span>`
    : "";

  return `
    <div class="incident-card ${esc(inc.severity)} ${esc(inc.status)}">
      <div class="incident-head">
        <span class="r-badge ${inc.severity === "error" ? "warn" : ""}">${esc(kindLabel)}</span>
        ${resolvedTagHtml}
        ${titleHtml}
        <span class="incident-time">${esc(fmtRelativeZh(inc.updatedAt || inc.createdAt))}</span>
      </div>
      <div class="incident-detail">${esc(inc.detail)}</div>
      ${filteredSteps.length ? `
        <ul class="incident-steps">
          ${filteredSteps.map((s) => `<li class="${s.ok ? "ok" : "failed"}">${s.ok ? "✓" : "✗"} ${esc(s.detail)}</li>`).join("")}
        </ul>
      ` : ""}
      ${inc.status === "resolved" && inc.resolution ? `<div class="mon-hint">已处理：${esc(inc.resolution)}</div>` : ""}
      ${agentLineHtml}
      ${actionsHtml}
      ${shotOpen ? `<img class="incident-shot" src="${esc(apiUrl("/api/monitor/screenshot?incidentId=" + encodeURIComponent(inc.id)))}" alt="异常发生时的桌面截图" />` : ""}
    </div>
  `;
}

window.renderMonitorSettingsInnerHtml = function renderMonitorSettingsInnerHtml() {
  const s = STATE?.monitor || {
    defaultStallSeconds: 900,
    scriptStall: {},
    notifyWarnings: false,
    screenshot: true,
    intervene: "act",
    interventionsPerDay: 6
  };
  const games = STATE?.games?.games || [];
  const nameOf = (id) => games.find((g) => g.id === id)?.name || id;
  const stallEntries = Object.entries(s.scriptStall || {}).sort(([a], [b]) => a.localeCompare(b));
  const todayStr = new Date().toISOString().slice(0, 10);
  const usedToday = s.dailyStats?.date === todayStr ? Number(s.dailyStats.count || 0) : 0;
  const aName = typeof window.getAgentName === "function" ? window.getAgentName() : "Agent";

  return `
      <div class="mon-settings-grid">
        <div>
          <label class="mon-field-label">多少时间没有新日志算卡住、交给${esc(aName)}干预（默认值）</label>
          <div style="max-width:340px;">
            ${(() => {
              const curSec = String(Number(s.defaultStallSeconds) || 0);
              const baseOpts = [
                { value: "0", label: "不检测（0 秒）" },
                { value: "120", label: "2 分钟（120 秒）" },
                { value: "180", label: "3 分钟（180 秒）" },
                { value: "240", label: "4 分钟（240 秒）" },
                { value: "300", label: "5 分钟（300 秒）", tag: "默认", tagKind: "is-def" },
                { value: "360", label: "6 分钟（360 秒）" },
                { value: "600", label: "10 分钟（600 秒）" },
                { value: "900", label: "15 分钟（900 秒）" },
                { value: "1200", label: "20 分钟（1200 秒）" },
                { value: "1800", label: "30 分钟（1800 秒）" }
              ];
              const opts = baseOpts.some((o) => o.value === curSec)
                ? baseOpts
                : [...baseOpts, { value: curSec, label: `${curSec} 秒（当前值）` }];
              return typeof window.renderSqSelectHtml === "function"
                ? window.renderSqSelectHtml("monStallSec", { value: curSec, options: opts, searchable: false })
                : "";
            })()}
          </div>
          <p class="mon-hint" style="margin-top:5px;">每个脚本会从成功记录里按最长安静时间的 2.5 倍自动学习（保底 3 分钟）；手动或 Agent 设定的专属阈值不会被覆盖。</p>
        </div>

        ${stallEntries.length ? `
          <ul class="stall-list">
            ${stallEntries.map(([id, entry]) => `
              <li>
                <strong>${esc(nameOf(id))}</strong>
                <span class="mon-hint">${Number(entry.seconds)} 秒 · ${entry.by === "learned" ? "学到的" : entry.by === "agent" ? `${esc(aName)}设的` : "手动设的"}${entry.note ? "：" + esc(entry.note) : ""}</span>
                <span class="runs-spacer"></span>
                <button class="runs-link-btn" onclick="resetScriptStall('${esc(id)}')">恢复自动</button>
              </li>
            `).join("")}
          </ul>
        ` : ""}

        <label class="mon-check">
          <input type="checkbox" ${s.screenshot ? "checked" : ""} onchange="saveMonitorSettingPatch({ screenshot: this.checked })" />
          <span>出错时截取当前桌面画面，便于查看并直接附带给${esc(aName)}排障</span>
        </label>

        <div class="report-sub-box">
          <label class="mon-check">
            <input type="checkbox" ${s.summarizeOnSuccess !== false ? "checked" : ""} onchange="saveMonitorSettingPatch({ summarizeOnSuccess: this.checked })" />
            <span>任务成功完成后，自动由${esc(aName)}在固定总结会话中汇报具体完成了什么任务</span>
          </label>
          ${typeof window.renderSceneModelSelectHtml === "function" ? window.renderSceneModelSelectHtml("summary", { idSuffix: "monPolicy", title: `${aName}完工总结专用模型` }) : ""}
        </div>

        <label class="mon-check">
          <input type="checkbox" ${s.notifyWarnings ? "checked" : ""} onchange="saveMonitorSettingPatch({ notifyWarnings: this.checked })" />
          <span>警告也推送到 QQ（默认只推送出错、失败、卡住）</span>
        </label>

        <div class="report-sub-box">
          <div>
            <label class="mon-field-label">脚本出错或卡住时，自动唤醒${esc(aName)}干预</label>
            <div style="max-width:440px;">
              ${typeof window.renderSqSelectHtml === "function"
                ? window.renderSqSelectHtml("monIntervene", {
                    value: s.intervene || "act",
                    options: [
                      { value: "act", label: "诊断并处理", tag: "推荐", tagKind: "is-def", hint: `自动截屏并唤起${aName}查看日志/画面，通过苍蓝魔杖协助恢复` },
                      { value: "diagnose", label: "只诊断", hint: `唤起${aName}分析日志与截图说明原因，不擅自操作，由用户决定` },
                      { value: "off", label: "关闭", hint: `不自动唤醒${aName}，仅记录异常并按规则推送至 QQ` }
                    ]
                  })
                : ""}
            </div>
          </div>
          ${typeof window.renderSceneModelSelectHtml === "function" ? window.renderSceneModelSelectHtml("intervene", { idSuffix: "monPolicy", title: `${aName}异常干预专用模型` }) : ""}
          <label class="mon-check" style="margin-top:8px;">
            <input type="checkbox" ${s.waitInterventionInPipeline !== false ? "checked" : ""} onchange="saveMonitorSettingPatch({ waitInterventionInPipeline: this.checked })" />
            <span>巡航中途唤醒${esc(aName)}处理时，先暂停推进下一项（最多等 ${Math.max(1, Math.round((Number(s.interventionWaitMaxSeconds) || 900) / 60))} 分钟），避免与下一款游戏抢焦点</span>
          </label>
          <div style="margin:6px 0 8px 22px;max-width:320px;">
            <label class="mon-field-label" style="margin-bottom:4px;">巡航协同等待上限</label>
            ${(() => {
              const curWait = String(Number(s.interventionWaitMaxSeconds) || 900);
              const baseOpts = [
                { value: "300", label: "5 分钟（300 秒）" },
                { value: "600", label: "10 分钟（600 秒）" },
                { value: "900", label: "15 分钟（900 秒）", tag: "推荐", tagKind: "is-def" },
                { value: "1200", label: "20 分钟（1200 秒）" },
                { value: "1800", label: "30 分钟（1800 秒）" },
                { value: "2700", label: "45 分钟（2700 秒）" }
              ];
              const opts = baseOpts.some((o) => o.value === curWait)
                ? baseOpts
                : [...baseOpts, { value: curWait, label: `${Math.max(1, Math.round(Number(curWait) / 60))} 分钟（${curWait} 秒 · 当前值）` }];
              return typeof window.renderSqSelectHtml === "function"
                ? window.renderSqSelectHtml("monWaitMaxSec", { value: curWait, options: opts, searchable: false })
                : "";
            })()}
          </div>
          <label class="mon-check">
            <input type="checkbox" ${s.cleanupOnFailure !== false ? "checked" : ""} onchange="saveMonitorSettingPatch({ cleanupOnFailure: this.checked })" />
            <span>游戏失败或卡住后，切换下一项前自动清理本游戏残留客户端与脚本进程（防止大型游戏双开爆显存）</span>
          </label>
        </div>

        <div>
          <label class="mon-field-label">每天最多自动唤醒${esc(aName)}几次（防止异常循环刷会话；今日已用 ${usedToday} 次）</label>
          <div style="max-width:340px;">
            ${(() => {
              const curCap = String(Number(s.interventionsPerDay) || 0);
              const baseOpts = [
                { value: "0", label: "0 次（禁止自动唤醒）" },
                { value: "1", label: "每天最多 1 次" },
                { value: "2", label: "每天最多 2 次" },
                { value: "3", label: "每天最多 3 次" },
                { value: "5", label: "每天最多 5 次" },
                { value: "6", label: "每天最多 6 次", tag: "推荐", tagKind: "is-def" },
                { value: "10", label: "每天最多 10 次" },
                { value: "15", label: "每天最多 15 次" },
                { value: "20", label: "每天最多 20 次" },
                { value: "50", label: "每天最多 50 次" }
              ];
              const opts = baseOpts.some((o) => o.value === curCap)
                ? baseOpts
                : [...baseOpts, { value: curCap, label: `每天最多 ${curCap} 次` }];
              return typeof window.renderSqSelectHtml === "function"
                ? window.renderSqSelectHtml("monInterveneCap", { value: curCap, options: opts, searchable: false })
                : "";
            })()}
          </div>
        </div>
        <label class="mon-check">
          <input type="checkbox" ${STATE?.agyConfig?.reusePinnedSessions !== false ? "checked" : ""} onchange="toggleReusePinnedSessions(this.checked)" />
          <span>每个游戏固定在同一个会话中继续处理（异常处理与查公告都会复用各游戏原会话，不反复新建会话）</span>
        </label>

        ${(() => {
          const pinned = Object.entries(STATE?.agyConfig?.pinnedSessions || {})
            .filter(([k]) => k.startsWith("incident:"))
            .sort(([, a], [, b]) => (b.updatedAt || 0) - (a.updatedAt || 0));
          if (!pinned.length) return "";
          return `
            <div>
              <div class="mon-field-label" style="display:flex;align-items:center;gap:8px;">
                <span>已绑定的游戏固定排障会话（${pinned.length}）</span>
                <button class="runs-link-btn" data-fb-key="sync-pinned-mon" onclick="syncPinnedSessionsNow(this)">🔍 扫描已有会话</button>
              </div>
              <ul class="stall-list">
                ${pinned.map(([sk, item]) => `
                  <li>
                    <strong>${esc(item.label || nameOf(item.key))}</strong>
                    <button class="runs-link-btn" data-fb-key="copy-pin-${esc(sk)}" onclick="copyInterveneSession('${esc(item.conversationId)}', this, 'pin-${esc(sk)}')" title="${esc(item.title || "")}">会话 ${esc(String(item.conversationId || "").slice(0, 8))}（复制）</button>
                    <button class="runs-btn primary" style="padding:2px 8px;font-size:11.5px;" data-fb-key="jump-pin-${esc(sk)}" title="直接跳转到该 Antigravity 会话" onclick="sqJumpConversation('${esc(item.conversationId)}', this, 'jump-pin-${esc(sk)}')">↗ 跳转</button>
                    <span class="runs-spacer"></span>
                    <button class="runs-link-btn" style="color:var(--muted);" data-fb-key="clear-pin-${esc(sk)}" onclick="clearPinnedSession('${esc(sk)}', '${esc(item.label || item.key)}', this)">重置会话</button>
                  </li>
                `).join("")}
              </ul>
            </div>
          `;
        })()}

        <div class="mon-hint" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <span>当前唤醒的新会话自动归入项目：<b>${esc((STATE?.agyProjects || []).find((p) => p.id === STATE?.agyConfig?.projectId)?.name || "外层会话")}</b></span>
          <button class="runs-link-btn" onclick="const d=document.getElementById('monitorPolicyModal');if(d&&d.open)d.close();switchTab('notify')">去修改项目 / 模型 →</button>
        </div>
      </div>
  `;
};

function renderMonitorSettingsHtml() {
  return `
    <section class="runs-card">
      <div class="runs-card-head">
        <div>
          <h3>监控设置</h3>
          <p class="runs-card-sub">异常检测、出错截屏与自动唤醒${esc(window.getAgentName())}（Antigravity）干预策略</p>
        </div>
        <button class="runs-btn" onclick="toggleRunsSettings()">收起</button>
      </div>
      ${window.renderMonitorSettingsInnerHtml()}
    </section>
  `;
}

window.renderRunsPage = function renderRunsPage() {
  const root = document.getElementById("panel-runs");
  if (!root || !STATE) return;

  // 保留重绘前各区域滚动位置，避免展开留档/查看截图/刷新数据时页面跳回最顶部
  const prevDetailScroll = root.querySelector(".runs-detail")?.scrollTop || 0;
  const prevListScroll = root.querySelector(".runs-list")?.scrollTop || 0;
  const prevLogScroll = root.querySelector("#runsLogScrollBox")?.scrollTop || 0;
  const prevWinScroll = window.scrollY || document.documentElement.scrollTop || 0;

  const runs = [...(STATE.runItems || [])].sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0));
  const incidents = [...(STATE.incidents || [])].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  const ivByIncident = buildInterventionByIncidentMap();

  const activeRuns = runs.filter((r) => !r.endedAt);
  const recentRuns = runs.filter((r) => Boolean(r.endedAt)).slice(0, 30);
  const openIncidents = incidents.filter((i) => i.status === "open");
  const resolvedIncidents = incidents.filter((i) => i.status === "resolved");
  const filteredResolvedIncidents = resolvedIncidents.filter((i) => {
    if (RUNS_UI.resolvedFilter === "ignored") return String(i.resolution || "").includes("忽略");
    if (RUNS_UI.resolvedFilter === "solved") return !String(i.resolution || "").includes("忽略");
    return true;
  });

  const openByRun = new Map();
  for (const inc of openIncidents) {
    openByRun.set(inc.runId, (openByRun.get(inc.runId) || 0) + 1);
  }

  // 更新顶栏角标
  const badgeEl = document.getElementById("cntRuns");
  if (badgeEl) {
    if (openIncidents.length > 0) {
      badgeEl.textContent = `异常 ${openIncidents.length}`;
      badgeEl.className = "pill pill-danger";
    } else if (activeRuns.length > 0) {
      badgeEl.textContent = `运行 ${activeRuns.length}`;
      badgeEl.className = "pill pill-mint";
    } else {
      badgeEl.textContent = String(runs.length);
      badgeEl.className = "pill";
    }
  }

  const selectedRun = runs.find((r) => r.id === (RUNS_UI.selectedId || activeRuns[0]?.id || runs[0]?.id)) || null;
  if (selectedRun && !RUNS_UI.logsByRun.has(selectedRun.id)) {
    ensureRunLogsLoaded(selectedRun.id);
  }

  const renderRunRow = (r) => {
    const [tone, label] = RUN_STATE_META[r.state] || ["", r.state || "未知"];
    const errCnt = openByRun.get(r.id) || 0;
    const isLive = !r.endedAt;
    const isSel = selectedRun && selectedRun.id === r.id;
    return `
      <button class="run-item-row ${isSel ? "active" : ""}" onclick="selectRunItem('${esc(r.id)}')">
        <span class="run-item-main">
          <span class="run-item-name">
            ${isLive ? `<span class="run-live-dot"></span>` : ""}
            <span>${esc(r.scriptName)} · ${esc(r.taskTitle)}</span>
          </span>
          <span class="run-item-meta">${esc(fmtRelativeZh(r.startedAt))}${r.retryOf ? " · 重新运行" : ""}</span>
        </span>
        ${errCnt > 0 ? `<span class="r-badge warn">异常 ${errCnt}</span>` : `<span class="r-badge ${tone}">${esc(label)}</span>`}
      </button>
    `;
  };

  let runDetailHtml = "";
  if (selectedRun) {
    const [tone, label] = RUN_STATE_META[selectedRun.state] || ["", selectedRun.state];
    const allLines = RUNS_UI.logsByRun.get(selectedRun.id) || [];
    const kw = (RUNS_UI.logFilter || "").trim().toLowerCase();
    const visibleLines = kw ? allLines.filter((l) => String(l.text || "").toLowerCase().includes(kw) || String(l.source || "").toLowerCase().includes(kw)) : allLines;
    const runIncidents = incidents.filter((i) => i.runId === selectedRun.id);
    const startStr = new Date(selectedRun.startedAt).toLocaleString("zh-CN", { hour12: false });
    const endStr = selectedRun.endedAt ? ` → ${new Date(selectedRun.endedAt).toLocaleTimeString("zh-CN", { hour12: false })}` : "";
    const resStr = Array.isArray(selectedRun.resources) && selectedRun.resources.length ? ` · ${selectedRun.resources.join(" · ")}` : "";
    const isCopied = RUNS_UI.copiedRunId === selectedRun.id && RUNS_UI.copiedLabel;

    runDetailHtml = `
      <section class="runs-card">
        <div class="runs-card-head">
          <div>
            <h3>${esc(selectedRun.scriptName)} · ${esc(selectedRun.taskTitle)}</h3>
            <p class="runs-card-sub">${esc(startStr + endStr + resStr)}</p>
          </div>
          <div class="runs-key-actions">
            <span class="r-badge ${tone}">${esc(label)}</span>
            ${selectedRun.summarySessionId
              ? `<button class="runs-btn primary" data-fb-key="jump-sum-${esc(selectedRun.id)}" title="跳转到固定任务总结汇报会话" onclick="sqJumpConversation('${esc(selectedRun.summarySessionId)}', this, 'jump-sum-${esc(selectedRun.id)}')">📋 查看总结会话 ↗</button>`
              : ""}
            ${selectedRun.endedAt
              ? `${typeof window.renderSceneModelSelectHtml === "function" ? window.renderSceneModelSelectHtml("summary", { compact: true, idSuffix: `run_${selectedRun.id}` }) : ""}<button class="runs-btn accent-sweet" data-fb-key="sum-run-${esc(selectedRun.id)}" title="让${esc(window.getAgentName())}在固定总结会话中汇报本次具体完成了什么" onclick="summarizeRunNow('${esc(selectedRun.id)}', this)">📝 ${selectedRun.summarySessionId ? "重新总结" : `让${esc(window.getAgentName())}总结`}</button>`
              : ""}
            ${!selectedRun.endedAt
              ? `<button class="runs-btn danger-outline" data-fb-key="run-stop-${esc(selectedRun.id)}" onclick="stopRunById('${esc(selectedRun.id)}', this)">⏹ 停止</button>`
              : `<button class="runs-btn" data-fb-key="run-retry-${esc(selectedRun.id)}" onclick="retryRunById('${esc(selectedRun.id)}','${esc(selectedRun.scriptId)}', this)" ${STATE.runner?.running ? "disabled" : ""}>↻ 重新运行</button>`}
          </div>
        </div>

        ${selectedRun.outcome ? `<div class="runs-outcome">结果：${esc(selectedRun.outcome)}</div>` : ""}
        ${selectedRun.retryOf ? `<button class="runs-link-btn" style="align-self:flex-start;" onclick="selectRunItem('${esc(selectedRun.retryOf)}')">这是 ${esc(selectedRun.retryOf)} 的重新运行</button>` : ""}

        <div class="runs-fold ${RUNS_UI.folds.runLog ? "" : "is-closed"}">
          <button class="runs-fold-head" onclick="toggleRunsFold('runLog')">
            <span class="runs-fold-caret">▾</span>
            <span>日志</span>
            <span class="runs-fold-count">${allLines.length} 行</span>
          </button>
          ${RUNS_UI.folds.runLog ? `
            <div class="runs-log-wrap">
              ${(selectedRun.warnings || []).map((w) => `<div class="runs-notice-info">💡 ${esc(w)}</div>`).join("")}
              <div class="runs-log-bar">
                <span class="mon-hint">${visibleLines.length}${kw ? " / " + allLines.length : ""} 行${allLines.length >= 2000 ? "（保留最近 2000 行）" : ""}</span>
                <input type="text" class="runs-log-filter" placeholder="筛选日志关键字..." value="${esc(RUNS_UI.logFilter)}"
                       oninput="setRunLogFilter(this.value)" />
                <span class="runs-spacer"></span>
                <button class="runs-btn" data-fb-key="copy-log-${esc(selectedRun.id)}" ${allLines.length === 0 ? "disabled" : ""} onclick="copyRunLog('${esc(selectedRun.id)}', this)">
                  📋 ${isCopied ? esc(RUNS_UI.copiedLabel) : "复制日志"}
                </button>
              </div>
              <div class="runs-log-box" id="runsLogScrollBox" role="log" aria-label="运行日志">
                ${visibleLines.length === 0
                  ? `<div class="mon-hint">${RUNS_UI.loadingRunId === selectedRun.id ? "日志加载中..." : (kw ? "没有匹配的日志行" : "还没有日志输出")}</div>`
                  : visibleLines.map((l) => `
                    <div class="r-log-line ${l.level ? "lv-" + esc(l.level) : ""} ${l.source === "adg" ? "adg" : ""}">
                      <span class="r-log-time">${esc(new Date(l.at).toLocaleTimeString("zh-CN", { hour12: false }))}</span>
                      <span class="r-log-src" title="${esc(l.source)}">${esc(l.source === "adg" ? "星辉委托板" : l.source)}</span>
                      <span class="r-log-txt">${esc(l.text)}</span>
                    </div>
                  `).join("")}
              </div>
            </div>
          ` : ""}
        </div>

        ${runIncidents.length ? `
          <div class="runs-fold ${RUNS_UI.folds.runIncidents ? "" : "is-closed"}">
            <button class="runs-fold-head" onclick="toggleRunsFold('runIncidents')">
              <span class="runs-fold-caret">▾</span>
              <span>这次运行的异常</span>
              <span class="runs-fold-count">${runIncidents.length}</span>
            </button>
            ${RUNS_UI.folds.runIncidents ? `
              <div class="incident-list" style="margin-top:6px;">
                ${runIncidents.map((inc) => renderIncidentRowHtml(inc, ivByIncident, { allowOpenRun: false })).join("")}
              </div>
            ` : ""}
          </div>
        ` : ""}
      </section>
    `;
  }

  const emptyHtml = !selectedRun && openIncidents.length === 0
    ? `
      <div class="runs-empty">
        <div class="runs-empty-icon">📡</div>
        <div>还没有运行记录。在「委托看板」启动一个任务，或让${esc(window.getAgentName())}开始日常巡航~</div>
        <button class="runs-btn primary" onclick="switchTab('board')">前往委托看板</button>
      </div>
    `
    : "";

  const waitingIv = STATE?.runner?.waitingIntervention || null;
  const waitingBannerHtml = waitingIv
    ? `
      <section class="runs-card" style="border-color:rgba(250,204,21,0.45);background:rgba(250,204,21,0.08);">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
          <span class="r-badge warn">⏳ 巡航等待中</span>
          <span style="font-size:13px;color:#f6f8fc;">
            正在等待${esc(window.getAgentName())}处理「<strong>${esc(waitingIv.scriptName || waitingIv.scriptId)}</strong>」（上限 ${Math.max(1, Math.round((Number(waitingIv.maxWaitSec) || 900) / 60))} 分钟），处理完会自动清理残留进程再继续下一款游戏
          </span>
          <span class="runs-spacer"></span>
          <button class="runs-btn primary" data-fb-key="skip-wait-runner" onclick="skipRunnerWait(this)">⏭ 跳过等待，继续下一项</button>
        </div>
      </section>
    `
    : "";

  const openIncCardHtml = openIncidents.length > 0
    ? `
      <section class="runs-card">
        <div class="runs-fold ${RUNS_UI.folds.openIncidents ? "" : "is-closed"}">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <button class="runs-fold-head" style="padding:0;flex:1;" onclick="toggleRunsFold('openIncidents')">
              <span class="runs-fold-caret">▾</span>
              <h3 style="margin:0;font-size:15px;color:#f6f8fc;">待处理的异常（${openIncidents.length}）</h3>
            </button>
            <button class="runs-btn ok-outline" data-fb-key="inc-resolve-all" onclick="resolveAllIncidents('solved', this)" title="一键把全部待处理异常归档为已解决">✓ 全部已解决</button>
          </div>
          ${RUNS_UI.folds.openIncidents ? `
            <p class="mon-hint" style="margin:8px 0 10px;">脚本报错、启动失败或长时间卡住时会记录在这里；开启自动干预后会自动唤醒${esc(window.getAgentName())}协助处理，点「已解决」或「忽略」后会移入下方留档区。</p>
            <div class="incident-list">
              ${openIncidents.map((inc) => renderIncidentRowHtml(inc, ivByIncident, { allowOpenRun: true })).join("")}
            </div>
          ` : ""}
        </div>
      </section>
    `
    : "";

  const resolvedIncCardHtml = resolvedIncidents.length > 0
    ? `
      <section class="runs-card">
        <div class="runs-fold ${RUNS_UI.folds.resolvedIncidents ? "" : "is-closed"}">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <button class="runs-fold-head" style="padding:0;flex:1;" onclick="toggleRunsFold('resolvedIncidents')">
              <span class="runs-fold-caret">▾</span>
              <h3 style="margin:0;font-size:14.5px;color:#cbd5e1;">🗂️ 已处理异常留档（${resolvedIncidents.length}）</h3>
            </button>
            ${RUNS_UI.folds.resolvedIncidents ? `
              <div style="display:flex;gap:6px;">
                <button class="runs-btn ${RUNS_UI.resolvedFilter === "all" ? "primary" : ""}" style="padding:3px 9px;font-size:11.5px;" onclick="setResolvedFilter('all')">全部 (${resolvedIncidents.length})</button>
                <button class="runs-btn ${RUNS_UI.resolvedFilter === "solved" ? "primary" : ""}" style="padding:3px 9px;font-size:11.5px;" onclick="setResolvedFilter('solved')">已解决</button>
                <button class="runs-btn ${RUNS_UI.resolvedFilter === "ignored" ? "primary" : ""}" style="padding:3px 9px;font-size:11.5px;" onclick="setResolvedFilter('ignored')">已忽略</button>
              </div>
            ` : ""}
          </div>
          ${RUNS_UI.folds.resolvedIncidents ? `
            <div class="incident-list" style="margin-top:10px;">
              ${filteredResolvedIncidents.length
                ? filteredResolvedIncidents.slice(0, 40).map((inc) => renderIncidentRowHtml(inc, ivByIncident, { allowOpenRun: true })).join("")
                : `<div class="mon-hint">该分类下暂无留档记录~</div>`}
            </div>
          ` : ""}
        </div>
      </section>
    `
    : "";

  root.innerHTML = `
    <div class="runs-page">
      <header class="runs-page-header">
        <div class="runs-breadcrumb">
          <span>运行</span>
          <span class="runs-breadcrumb-div">/</span>
          <h2>运行监控</h2>
        </div>
        <div class="runs-header-actions">
          <button class="runs-btn ${RUNS_UI.showSettings ? "primary" : ""}" onclick="toggleRunsSettings()">⚙ 监控设置</button>
        </div>
      </header>
      <div class="runs-body">
        <div class="sq-resizer" data-resize="runsList" role="separator" aria-orientation="vertical" title="拖动调整运行列表宽度；双击恢复默认"></div>
        <aside class="runs-list" aria-label="运行列表">
          <div class="runs-fold ${RUNS_UI.folds.active ? "" : "is-closed"}">
            <button class="runs-fold-head" onclick="toggleRunsFold('active')">
              <span class="runs-fold-caret">▾</span>
              <span>正在运行</span>
              <span class="runs-fold-count">${activeRuns.length}</span>
            </button>
            ${RUNS_UI.folds.active ? (activeRuns.length ? activeRuns.map(renderRunRow).join("") : `<div class="runs-fold-empty">没有正在运行的任务</div>`) : ""}
          </div>
          ${recentRuns.length ? `
            <div class="runs-fold ${RUNS_UI.folds.recent ? "" : "is-closed"}" style="margin-top:8px;">
              <button class="runs-fold-head" onclick="toggleRunsFold('recent')">
                <span class="runs-fold-caret">▾</span>
                <span>最近</span>
                <span class="runs-fold-count">${recentRuns.length}</span>
              </button>
              ${RUNS_UI.folds.recent ? recentRuns.map(renderRunRow).join("") : ""}
            </div>
          ` : ""}
        </aside>

        <div class="runs-detail">
          <div class="runs-detail-inner">
            ${waitingBannerHtml}
            ${RUNS_UI.showSettings ? renderMonitorSettingsHtml() : ""}
            ${openIncCardHtml}
            ${resolvedIncCardHtml}
            ${emptyHtml}
            ${runDetailHtml}
          </div>
        </div>
      </div>
    </div>
  `;
  const nextDetail = root.querySelector(".runs-detail");
  const nextList = root.querySelector(".runs-list");
  const nextLog = root.querySelector("#runsLogScrollBox");
  if (nextDetail && prevDetailScroll > 0) nextDetail.scrollTop = prevDetailScroll;
  if (nextList && prevListScroll > 0) nextList.scrollTop = prevListScroll;
  if (nextLog && prevLogScroll > 0) nextLog.scrollTop = prevLogScroll;
  if (prevWinScroll > 0) window.scrollTo(0, prevWinScroll);
  if (typeof window.sqApplyBtnFeedback === "function") window.sqApplyBtnFeedback();
};

// ==================== 运行监控交互动作 ====================
window.skipRunnerWait = async (btnEl) => {
  try {
    const r = await api("/api/runner/skip-wait", { method: "POST", body: "{}" });
    if (r?.runner) STATE.runner = r.runner;
    renderRunsPage();
    if (typeof window.toast === "function") window.toast("已跳过等待，巡航即将继续下一项~");
  } catch (err) {
    if (typeof window.toast === "function") window.toast("跳过失败：" + (err?.message || err), true);
  }
};

window.selectRunItem = (runId) => {
  RUNS_UI.selectedId = runId;
  RUNS_UI.logFilter = "";
  renderRunsPage();
  ensureRunLogsLoaded(runId);
};

window.toggleRunsSettings = () => {
  RUNS_UI.showSettings = !RUNS_UI.showSettings;
  renderRunsPage();
};

window.openRunsSettingsFromBoard = () => {
  RUNS_UI.showSettings = true;
  switchTab("runs");
  renderRunsPage();
};

window.toggleRunsFold = (key) => {
  RUNS_UI.folds[key] = !RUNS_UI.folds[key];
  renderRunsPage();
};

window.setRunLogFilter = (val) => {
  RUNS_UI.logFilter = val || "";
  renderRunsPage();
  const inp = document.querySelector(".runs-log-filter");
  if (inp) {
    inp.focus();
    inp.setSelectionRange(inp.value.length, inp.value.length);
  }
};

window.saveMonitorSettingPatch = async (patch) => {
  try {
    const r = await api("/api/monitor/settings", { method: "POST", body: JSON.stringify(patch) });
    STATE.monitor = r.settings;
    renderAll();
    const dlg = document.getElementById("monitorPolicyModal");
    const body = document.getElementById("monitorPolicyModalBody");
    if (dlg && dlg.open && body && typeof window.renderMonitorSettingsInnerHtml === "function") {
      body.innerHTML = window.renderMonitorSettingsInnerHtml();
    }
    toast("监控设置已保存");
  } catch (e) {
    toast("保存失败: " + e.message);
  }
};

window.resetScriptStall = async (scriptId) => {
  const nextMap = { ...(STATE?.monitor?.scriptStall || {}) };
  delete nextMap[scriptId];
  await saveMonitorSettingPatch({ scriptStall: nextMap });
};

window.stopRunById = async (runId, btn) => {
  await window.sqWithBtn(
    btn || `run-stop-${runId}`,
    { fbKey: `run-stop-${runId}`, busyLabel: "停止中...", okLabel: "✓ 已停止", okToast: "已发送停止指令" },
    async () => {
      const r = await api("/api/runs/stop", { method: "POST", body: JSON.stringify({ runId }) });
      STATE.runner = r.runner;
      renderAll();
    }
  );
};

window.retryRunById = async (runId, scriptId, btn) => {
  await window.sqWithBtn(
    btn || `run-retry-${runId}`,
    { fbKey: `run-retry-${runId}`, busyLabel: "启动中...", okLabel: "✓ 已重启", okToast: "已重新启动该脚本" },
    async () => {
      const r = await api("/api/runs/retry", { method: "POST", body: JSON.stringify({ runId, scriptId }) });
      STATE.runner = r.runner;
      renderAll();
    }
  );
};

window.summarizeRunNow = async (runId, btn) => {
  await window.sqWithBtn(
    btn || `sum-run-${runId}`,
    { fbKey: `sum-run-${runId}`, busyLabel: "派发总结中...", okLabel: "✓ 已发送总结", errPrefix: "派发总结失败" },
    async () => {
      const r = await api("/api/runs/summarize", { method: "POST", body: JSON.stringify({ runId }) });
      if (Array.isArray(r.runItems)) STATE.runItems = r.runItems;
      if (r.agyConfig) STATE.agyConfig = r.agyConfig;
      renderAll();
      if (!r.ok) {
        toast(r.error || "未能唤醒总结会话", "err");
        return false;
      }
      return {
        __okLabel: r.reused ? "✓ 已在总结会话续报" : "✓ 已建总结会话",
        __okToast: r.reused
          ? `已让${window.getAgentName()}在固定总结会话 #${String(r.conversationId || "").slice(0, 8)} 中汇报本次完工明细~`
          : `已新建固定总结会话 #${String(r.conversationId || "").slice(0, 8)} 汇报本次完工明细~`
      };
    }
  );
};

window.copyRunLog = async (runId, btn) => {
  const run = (STATE?.runItems || []).find((x) => x.id === runId);
  if (!run) { toast("未找到该运行记录", "warn"); return; }
  let all = RUNS_UI.logsByRun.get(runId) || [];
  try {
    const r = await api(`/api/runs/logs?runId=${encodeURIComponent(runId)}&limit=2000`);
    if (Array.isArray(r.lines) && r.lines.length) all = r.lines;
  } catch {}
  const text = [
    `${run.scriptName} · ${run.taskTitle}（${run.id}）${run.outcome ? " — " + run.outcome : ""}`,
    ...all.map((l) => `${new Date(l.at).toLocaleTimeString("zh-CN", { hour12: false })} [${l.source === "adg" ? "星辉委托板" : l.source}]${l.level ? " [" + l.level + "]" : ""} ${l.text}`)
  ].join("\n");
  const ok = await window.sqCopyText(text, btn, {
    fbKey: `copy-log-${runId}`,
    okLabel: `✓ 已复制 ${all.length} 行`,
    okToast: `已复制 ${all.length} 行运行日志到剪贴板~`
  });
  RUNS_UI.copiedRunId = runId;
  RUNS_UI.copiedLabel = ok ? `已复制 ${all.length} 行` : "复制失败";
  setTimeout(() => {
    if (RUNS_UI.copiedRunId === runId) {
      RUNS_UI.copiedRunId = null;
      RUNS_UI.copiedLabel = "";
      renderRunsPage();
    }
  }, 1800);
};

window.setResolvedFilter = (mode) => {
  RUNS_UI.resolvedFilter = mode || "all";
  renderRunsPage();
};

window.resolveAllIncidents = async (action = "solved", btn) => {
  await window.sqWithBtn(
    btn || "inc-resolve-all",
    {
      fbKey: "inc-resolve-all",
      busyLabel: "处理中...",
      okLabel: "✓ 已全部归档",
      errPrefix: "批量处理失败"
    },
    async () => {
      const r = await api("/api/monitor/resolve-all", {
        method: "POST",
        body: JSON.stringify({ action })
      });
      if (Array.isArray(r.incidents)) STATE.incidents = r.incidents;
      if (Array.isArray(r.interventions)) STATE.interventions = r.interventions;
      renderAll();
      return { __okToast: `已将 ${r.count || 0} 条待处理异常归档至留档区~` };
    }
  );
};

window.actIncident = async (incidentId, action, btn) => {
  const labelMap = {
    solved: "已标记为已解决",
    resolve: "已标记为已解决",
    ignore: "已忽略该异常",
    reopen: "已恢复为待处理",
    stop: "已停止运行",
    retry: "已重新启动任务",
    resume: "已继续执行"
  };
  await window.sqWithBtn(
    btn || `inc-${incidentId}-${action}`,
    { fbKey: `inc-${incidentId}-${action}`, busyLabel: "处理中...", okLabel: action === "solved" ? "✓ 已解决" : "✓ 已完成", okToast: labelMap[action] || "操作完成", errPrefix: "操作失败" },
    async () => {
      const r = await api("/api/monitor/act", { method: "POST", body: JSON.stringify({ incidentId, action }) });
      if (Array.isArray(r.incidents)) STATE.incidents = r.incidents;
      if (Array.isArray(r.interventions)) STATE.interventions = r.interventions;
      if (r.runner) STATE.runner = r.runner;
      renderAll();
    }
  );
};

window.triggerManualIntervene = async (incidentId, btn) => {
  toast(`正在唤醒${window.getAgentName()}接手排查...`, "info");
  await window.sqWithBtn(
    btn || `iv-trig-${incidentId}`,
    { fbKey: `iv-trig-${incidentId}`, busyLabel: "唤醒中...", okLabel: "✓ 已唤醒", errPrefix: "唤醒失败" },
    async () => {
      const r = await api("/api/intervene/trigger", { method: "POST", body: JSON.stringify({ incidentId }) });
      if (Array.isArray(r.incidents)) STATE.incidents = r.incidents;
      if (Array.isArray(r.interventions)) STATE.interventions = r.interventions;
      if (r.agyConfig) STATE.agyConfig = r.agyConfig;
      renderAll();
      if (r.ok) {
        return {
          __okLabel: r.reused ? "✓ 已在原会话续聊" : "✓ 已建固定会话",
          __okToast: r.reused
            ? "已在当前游戏的固定排障会话中继续处理，请切到 Antigravity 对话查看~"
            : "已为该游戏新建固定排障会话，请切到 Antigravity 对话查看~"
        };
      }
      if (r.prompt) {
        await window.sqCopyText(r.prompt, null, { okToast: "" });
        toast("未能直连会话，已把排障上下文复制到剪贴板~", "warn");
        return { __okLabel: "✓ 已复制指令" };
      }
      toast(r.error || "唤醒未成功", "err");
      return false;
    }
  );
};

window.takeoverIntervene = async (id, btn) => {
  await window.sqWithBtn(
    btn || `takeover-${id}`,
    { fbKey: `takeover-${id}`, busyLabel: "处理中...", okLabel: "✓ 已接管", okToast: "已标记为用户手动接管" },
    async () => {
      const r = await api("/api/intervene/takeover", { method: "POST", body: JSON.stringify({ id }) });
      if (Array.isArray(r.interventions)) STATE.interventions = r.interventions;
      renderAll();
    }
  );
};

window.toggleIncidentShot = (incidentId) => {
  if (RUNS_UI.openShots.has(incidentId)) RUNS_UI.openShots.delete(incidentId);
  else RUNS_UI.openShots.add(incidentId);
  renderRunsPage();
};

window.copyInterveneSession = async (sessionId, btn, ivId = "") => {
  await window.sqCopyText(sessionId, btn, {
    fbKey: ivId ? `copy-iv-${ivId}` : "",
    okLabel: "✓ 已复制 ID",
    okToast: `已复制会话 ID: ${sessionId.slice(0, 8)}...`
  });
};

// ==================== SSE 实时事件钩子 ====================
window.onRunStateEvent = (run) => {
  if (!STATE) return;
  const list = (STATE.runItems || []).filter((x) => x.id !== run.id);
  list.unshift(run);
  list.sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0));
  STATE.runItems = list.slice(0, 100);
  if (!RUNS_UI.selectedId && !run.endedAt) RUNS_UI.selectedId = run.id;
  renderRunsPage();
};

window.onRunLogEvent = (payload) => {
  if (!payload || !payload.runId || !Array.isArray(payload.lines)) return;
  const existing = RUNS_UI.logsByRun.get(payload.runId) || [];
  const merged = [...existing, ...payload.lines].slice(-2000);
  RUNS_UI.logsByRun.set(payload.runId, merged);
  const runs = STATE?.runItems || [];
  const activeSel = RUNS_UI.selectedId || runs.find((r) => !r.endedAt)?.id || runs[0]?.id;
  if (activeSel === payload.runId) {
    renderRunsPage();
    scrollRunLogToBottom();
  }
};

window.onIncidentEvent = (inc) => {
  if (!STATE) return;
  const list = (STATE.incidents || []).filter((x) => x.id !== inc.id);
  list.unshift(inc);
  list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  STATE.incidents = list.slice(0, 200);
  renderRunsPage();
};

window.onInterventionEvent = (iv) => {
  if (!STATE) return;
  const list = (STATE.interventions || []).filter((x) => x.id !== iv.id);
  list.unshift(iv);
  list.sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0));
  STATE.interventions = list.slice(0, 100);
  renderRunsPage();
};
