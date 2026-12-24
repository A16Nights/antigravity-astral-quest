// ==================== 清晰双栏「脚本库」+「编排与定时」（1:1 还原 ScriptsPage + ScriptDetail + Pipelines） ====================

const STUDIO_UI = {
  subView: "scripts", // scripts | plans
  showImportPanel: false,
  importDir: "",
  importName: "",
  importBusy: false,
  selectedScriptId: null,
  inlineRunId: null,
  inlineLogsByRun: new Map(),
  inspectByScript: new Map(), // scriptId -> { exists, executables, configFiles }
  openConfigKey: null, // `${scriptId}:${file}`
  configPreviewByKey: new Map(),
  confirmRemoveId: null,
  selectedPlanId: null,
  planDraft: null,
  planDirty: false,
  addScriptPick: "",
  planPickHour: "09",
  planPickMin: "00"
};

const PLAN_HOUR_OPTS = Array.from({ length: 24 }, (_, h) => {
  const v = String(h).padStart(2, "0");
  return { value: v, label: `${v} 时` };
});

const PLAN_MIN_OPTS = Array.from({ length: 60 }, (_, m) => {
  const v = String(m).padStart(2, "0");
  return { value: v, label: `${v} 分`, tag: m % 15 === 0 ? "常用" : "", tagKind: m % 15 === 0 ? "is-new" : "" };
});

const CATCHUP_MIN_OPTS = [
  { value: "0", label: "不补跑（0 分钟）", hint: "错过定时点则跳过本次" },
  { value: "5", label: "5 分钟内" },
  { value: "10", label: "10 分钟内" },
  { value: "15", label: "15 分钟内", tag: "推荐", tagKind: "is-def" },
  { value: "30", label: "30 分钟内" },
  { value: "60", label: "1 小时（60 分钟）内" },
  { value: "120", label: "2 小时（120 分钟）内" },
  { value: "240", label: "4 小时（240 分钟）内" },
  { value: "360", label: "6 小时（360 分钟）内" },
  { value: "720", label: "12 小时（720 分钟）内" }
];

const INPUT_MODE_META = {
  adb: { label: "模拟器后台（不占鼠标）", short: "模拟器", badge: "ok" },
  window: { label: "后台窗口", short: "后台窗口", badge: "live" },
  desktop: { label: "占用鼠标键盘（前台）", short: "鼠标键盘", badge: "" }
};

const SCRIPT_COLORS = ["#4cc9f0", "#f48fb1", "#ffd584", "#4ade80", "#a78bfa", "#fb923c", "#60a5fa", "#34d399"];

function scriptAvatarColor(id) {
  let h = 0;
  for (const ch of String(id || "")) h = (h * 31 + ch.charCodeAt(0)) % SCRIPT_COLORS.length;
  return SCRIPT_COLORS[Math.abs(h) % SCRIPT_COLORS.length];
}

async function ensureScriptInspected(scriptId) {
  if (!scriptId || STUDIO_UI.inspectByScript.has(scriptId)) return;
  STUDIO_UI.inspectByScript.set(scriptId, { loading: true, exists: false, executables: [], configFiles: [] });
  try {
    const r = await api(`/api/games/inspect?id=${encodeURIComponent(scriptId)}`);
    STUDIO_UI.inspectByScript.set(scriptId, r);
    renderBoardStudio();
  } catch {
    STUDIO_UI.inspectByScript.set(scriptId, { exists: false, executables: [], configFiles: [] });
  }
}

async function ensureInlineRunLogs(runId) {
  if (!runId) return;
  try {
    const r = await api(`/api/runs/logs?runId=${encodeURIComponent(runId)}&limit=300`);
    STUDIO_UI.inlineLogsByRun.set(runId, Array.isArray(r.lines) ? r.lines : []);
    renderBoardStudio();
  } catch {}
}

function getActivePlanDraft() {
  const plans = STATE?.plans?.plans || [];
  const targetId = STUDIO_UI.selectedPlanId || STATE?.plans?.activePlanId || plans[0]?.id || null;
  if (STUDIO_UI.planDraft && STUDIO_UI.planDraft.id === targetId) return STUDIO_UI.planDraft;
  const found = plans.find((p) => p.id === targetId) || plans[0] || null;
  if (!found) return null;
  STUDIO_UI.selectedPlanId = found.id;
  STUDIO_UI.planDraft = JSON.parse(JSON.stringify(found));
  STUDIO_UI.planDirty = false;
  return STUDIO_UI.planDraft;
}

function formatScriptVersion(v) {
  return String(v || "").trim().replace(/\+[0-9a-f]{7,40}$/i, "") || "本地";
}

window.renderBoardStudio = function renderBoardStudio(opts) {
  const run = () => {
    const root = document.getElementById("panel-board");
    if (!root || !STATE) return;

    const games = STATE.games?.games || [];
    const updatableGames = games.filter((g) => g.hasUpdate);
    const runner = STATE.runner || { running: false, currentGameIds: [] };
    const activeIds = new Set(runner.currentGameIds || (runner.currentGameId ? [runner.currentGameId] : []));
    const autoIvOn = (STATE.monitor?.intervene || "act") !== "off";

    const headerHtml = `
    <header class="runs-page-header">
      <div class="runs-breadcrumb">
        <span>委托看板</span>
        <span class="runs-breadcrumb-div">/</span>
        <h2>${STUDIO_UI.subView === "scripts" ? "脚本库" : STUDIO_UI.subView === "workflow" ? "巡航工坊" : "编排与定时"}</h2>
      </div>
      <div class="studio-subtabs">
        <button class="studio-subtab ${STUDIO_UI.subView === "scripts" ? "active" : ""}" onclick="setStudioSubView('scripts')">📦 脚本库（${games.length}）</button>
        <button class="studio-subtab ${STUDIO_UI.subView === "workflow" ? "active" : ""}" onclick="setStudioSubView('workflow')">🧩 巡航工坊</button>
        <button class="studio-subtab ${STUDIO_UI.subView === "plans" ? "active" : ""}" onclick="setStudioSubView('plans')">🔀 编排与定时（${(STATE.plans?.plans || []).length}）</button>
      </div>
      <div class="runs-header-actions">
        <label class="mon-check" style="font-size:12px;" title="脚本报错、失败或卡住时自动截屏并唤起${esc(window.getAgentName())}排查">
          <input type="checkbox" ${autoIvOn ? "checked" : ""} onchange="saveMonitorSettingPatch({ intervene: this.checked ? 'act' : 'off' })" />
          <span>异常自动唤醒${esc(window.getAgentName())}</span>
        </label>
        <button class="runs-btn" onclick="openMonitorPolicyModal()">⚙ 监控策略</button>
        <button class="runs-btn" data-fb-key="check-all-updates" onclick="checkAllScriptUpdates(this)">↻ 查全部更新</button>
        <button class="runs-btn ${updatableGames.length ? "primary" : ""}" data-fb-key="agy-upd-all" title="${updatableGames.length ? `一键交给${esc(window.getAgentName())}批量更新：${esc(updatableGames.map((g) => g.name).join("、"))}` : `当前暂无待更新脚本，可先点「查全部更新」检测`}" onclick="askAgyUpdateAll(this)">✨ 让${esc(window.getAgentName())}全更${updatableGames.length ? `（${updatableGames.length}）` : ""}</button>
        <button class="runs-btn ${STUDIO_UI.showImportPanel ? "primary" : "accent-sweet"}" onclick="toggleImportLocalPanel()">＋ 导入本地项目</button>
      </div>
    </header>
  `;

    const bodyHtml = STUDIO_UI.subView === "scripts"
      ? renderScriptsLibraryHtml(games, runner, activeIds)
      : STUDIO_UI.subView === "workflow"
        ? (typeof window.renderWorkflowStudioHtml === "function" ? window.renderWorkflowStudioHtml(games, runner, activeIds) : `<div class="runs-empty">正在加载巡航工坊...</div>`)
        : renderPlansViewHtml(games, runner, activeIds);

    root.innerHTML = `<div class="studio-page">${headerHtml}${bodyHtml}</div>`;
    if (typeof window.sqApplyBtnFeedback === "function") window.sqApplyBtnFeedback();
  };
  if (typeof window.sqPreserveScroll === "function") return window.sqPreserveScroll(run, opts);
  return run();
};

function renderScriptsLibraryHtml(games, runner, activeIds) {
  const sel = games.find((g) => g.id === STUDIO_UI.selectedScriptId) || games[0] || null;
  if (sel && sel.id !== STUDIO_UI.selectedScriptId) STUDIO_UI.selectedScriptId = sel.id;
  if (sel) ensureScriptInspected(sel.id);

  const disabledSet = new Set(STATE?.pipeline?.disabled || []);
  const listHtml = games.map((g) => {
    const isSel = !STUDIO_UI.showImportPanel && sel && sel.id === g.id;
    const isLive = runner.running && activeIds.has(g.id);
    const isCruiseSkipped = disabledSet.has(g.id);
    const mode = INPUT_MODE_META[g.inputMode || "desktop"] || INPUT_MODE_META.desktop;
    const avatarText = String(g.name || g.id).slice(0, 1).toUpperCase();
    const bg = scriptAvatarColor(g.id);
    return `
      <button class="run-item-row ${isSel ? "active" : ""} ${isCruiseSkipped ? "is-cruise-skipped" : ""}" onclick="selectStudioScript('${esc(g.id)}')">
        <span class="script-avatar" style="background:${bg};">${esc(avatarText)}</span>
        <span class="run-item-main">
          <span class="run-item-name">${esc(g.name)}</span>
          <span class="run-item-meta">${esc(formatScriptVersion(g.localVersion))} · ${esc(mode.short)}</span>
        </span>
        ${isLive
          ? `<span class="run-live-dot" title="正在运行"></span>`
          : g.hasUpdate
            ? `<span class="r-badge ok">可更新</span>`
            : g.lastRunStatus === "partial"
              ? `<span class="r-badge warn">部分完成</span>`
            : g.lastRunStatus === "skipped"
              ? `<span class="r-badge">已跳过</span>`
            : g.lastRunStatus === "failed" || g.lastRunStatus === "timeout"
              ? `<span class="r-badge err">上次异常</span>`
              : ""}
        ${isCruiseSkipped ? `<span class="r-badge is-cruise-skip" title="已从全量巡航中排除，单跑仍可用">巡航跳过</span>` : ""}
      </button>
    `;
  }).join("");

  if (STUDIO_UI.showImportPanel) {
    return `
      <div class="runs-body is-studio-split">
        <aside class="runs-list" aria-label="脚本列表">
          <div class="runs-fold-head" style="cursor:default;">
            <span>我的脚本</span>
            <span class="runs-fold-count">${games.length}</span>
          </div>
          ${listHtml}
        </aside>
        <div class="sq-resizer" data-resize="studioList" role="separator" aria-orientation="vertical" title="拖动调整脚本列表宽度；双击恢复默认"></div>
        <div class="runs-detail">
          <div class="runs-detail-inner">
            <section class="runs-card" style="padding:20px 22px;gap:14px;">
              <div class="runs-card-head">
                <div>
                  <h3 style="font-size:16px;">导入本地项目</h3>
                  <p class="runs-card-sub">登记电脑上已有的脚本目录，原地使用：不移动、不复制、不修改，移除时也不会删除。</p>
                </div>
                <button class="runs-btn" onclick="STUDIO_UI.showImportPanel=false;renderBoardStudio()" title="关闭">✕</button>
              </div>

              <div class="report-field">
                <span class="report-field-title">目录路径</span>
                <div style="display:flex;gap:8px;align-items:center;">
                  <input type="text" id="importLocalDir" class="report-input" value="${esc(STUDIO_UI.importDir)}"
                         placeholder="例如 D:\\GAME TOOLS\\MAA" spellcheck="false" ${STUDIO_UI.importBusy ? "disabled" : ""}
                         oninput="STUDIO_UI.importDir=this.value"
                         onkeydown="if(event.key==='Enter'){event.preventDefault();submitImportLocalProject();}" />
                  <button type="button" class="runs-btn" style="white-space:nowrap;height:36px;" ${STUDIO_UI.importBusy ? "disabled" : ""} onclick="pickLocalProjectFolder()">选择文件夹…</button>
                </div>
              </div>

              <div class="report-field">
                <span class="report-field-title">显示名称（可选）</span>
                <input type="text" id="importLocalName" class="report-input" value="${esc(STUDIO_UI.importName)}"
                       placeholder="留空则按脚本目录名自动识别" ${STUDIO_UI.importBusy ? "disabled" : ""}
                       oninput="STUDIO_UI.importName=this.value"
                       onkeydown="if(event.key==='Enter'){event.preventDefault();submitImportLocalProject();}" />
              </div>

              <div class="runs-key-actions" style="padding-top:4px;">
                <span class="mon-hint">
                  会自动识别目录内的启动程序、本地版本、GitHub 仓库和运行模式。
                  <button type="button" class="runs-link-btn" style="margin-left:6px;" onclick="triggerImportLegacy()">从旧 .dsh 批量导入</button>
                </span>
                <span class="runs-spacer"></span>
                <button type="button" class="runs-btn primary" style="padding:7px 18px;" ${STUDIO_UI.importBusy ? "disabled" : ""} onclick="submitImportLocalProject()">
                  ${STUDIO_UI.importBusy ? "导入中..." : "导入"}
                </button>
              </div>
            </section>
          </div>
        </div>
      </div>
    `;
  }

  if (!sel) {
    return `
      <div class="runs-body">
        <aside class="runs-list"><div class="runs-fold-empty">还没有脚本，点右上角「＋ 添加游戏」或「导入 .dsh」</div></aside>
        <div class="runs-detail"><div class="runs-empty"><div class="runs-empty-icon">📦</div><div>选择左侧脚本查看详情，或添加新脚本~</div></div></div>
      </div>
    `;
  }

  const isRunningSel = runner.running && activeIds.has(sel.id);
  const mode = INPUT_MODE_META[sel.inputMode || "desktop"] || INPUT_MODE_META.desktop;
  const scriptRuns = (STATE.runItems || []).filter((r) => r.scriptId === sel.id).slice(0, 6);
  const inspect = STUDIO_UI.inspectByScript.get(sel.id) || { loading: true, executables: [], configFiles: [] };
  const isConfirmRm = STUDIO_UI.confirmRemoveId === sel.id;

  const recentRunsHtml = scriptRuns.length
    ? `
      <div class="inline-run-list">
        ${scriptRuns.map((r) => {
          const [tone, label] = (typeof RUN_STATE_META !== "undefined" && RUN_STATE_META[r.state]) || ["", r.state];
          const isOpen = STUDIO_UI.inlineRunId === r.id;
          return `
            <button class="inline-run-row ${isOpen ? "active" : ""}" onclick="toggleInlineScriptRun('${esc(r.id)}')">
              <span class="r-badge ${tone}">${esc(label)}</span>
              <span style="font-weight:600;color:var(--text);">${esc(r.taskTitle)}</span>
              <span class="mon-hint" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(r.outcome || (r.resources || []).join(" · "))}</span>
              <span class="incident-time">${esc(fmtRelativeZh(r.startedAt))}</span>
            </button>
          `;
        }).join("")}
      </div>
      ${STUDIO_UI.inlineRunId && scriptRuns.some((r) => r.id === STUDIO_UI.inlineRunId) ? renderInlineLogsBoxHtml(STUDIO_UI.inlineRunId) : ""}
    `
    : `<div class="mon-hint">还没有通过星辉委托板运行过这个脚本。点上方「▶ 立即单跑」试一次，日志和历史会自动记在这里。</div>`;

  return `
    <div class="runs-body is-studio-split">
      <aside class="runs-list" aria-label="脚本列表">
        <div class="runs-fold-head" style="cursor:default;">
          <span>我的脚本</span>
          <span class="runs-fold-count">${games.length}</span>
        </div>
        ${listHtml}
      </aside>
      <div class="sq-resizer" data-resize="studioList" role="separator" aria-orientation="vertical" title="拖动调整脚本列表宽度；双击恢复默认"></div>

      <div class="runs-detail">
        <div class="runs-detail-inner">
          <header class="script-detail-head">
            <div>
              <h2>${esc(sel.name)}</h2>
              <div class="script-meta-row">
                <span class="meta-chip">${esc(sel.id)}</span>
                <span class="r-badge ${mode.badge}">${esc(mode.label)}</span>
                ${sel.requireAdmin ? `<span class="r-badge">管理员运行</span>` : ""}
                ${sel.keepGameOpenAfterDone ? `<span class="r-badge ok">跑完保留游戏开启</span>` : ""}
                ${sel.runLast ? `<span class="r-badge live">固定排在队尾</span>` : ""}
              </div>
            </div>
            <div class="runs-key-actions">
              ${isRunningSel
                ? `<button class="runs-btn danger-outline" data-fb-key="stop-run-${esc(sel.id)}" onclick="stopAllRunner(this)">⏹ 停止当前运行</button>`
                : `<button class="btn-primary btn-sm" data-fb-key="run-one-${esc(sel.id)}" onclick="runOne('${esc(sel.id)}', this)" ${runner.running ? "disabled" : ""}>▶ 立即单跑</button>`}
              <button class="runs-btn" onclick="openEditModal('${esc(sel.id)}')">✎ 编辑设置</button>
              ${typeof window.renderSceneModelSelectHtml === "function" ? window.renderSceneModelSelectHtml("scriptFix", { compact: true, idSuffix: sel.id }) : ""}
              <button class="runs-btn accent-sweet" data-fb-key="agy-fix-${esc(sel.id)}" onclick="askAgyFix('${esc(sel.id)}', this)">🛠 让${esc(window.getAgentName())}排障</button>
            </div>
            <label class="mon-check sq-cruise-check ${disabledSet.has(sel.id) ? "is-off" : ""}" title="${disabledSet.has(sel.id) ? "当前脚本已从全量巡航中排除，勾选可重新加入" : "取消勾选后全量巡航时跳过，仍可单独运行"}">
              <input type="checkbox" ${disabledSet.has(sel.id) ? "" : "checked"} onchange="toggleGameEnabled('${esc(sel.id)}', this.checked)" />
              <span>参与全量巡航</span>
            </label>
            ${disabledSet.has(sel.id) ? `<span class="sq-cruise-check-hint">全量巡航时跳过，仍可单独运行</span>` : ""}
          </header>

          <!-- 卡片 1：位置与版本（1:1 还原 LocalUpdate） -->
          <section class="runs-card">
            <div class="runs-card-head">
              <div>
                <h3>位置与版本</h3>
                <p class="runs-card-sub">${esc(sel.dir || "（未配置目录）")}</p>
              </div>
              <div class="runs-key-actions">
                ${sel.dir ? `<button class="runs-btn" data-fb-key="copy-dir-${esc(sel.id)}" onclick="copyScriptDir(${esc(JSON.stringify(sel.dir))}, this, '${esc(sel.id)}')">📋 复制路径</button>` : ""}
                ${sel.dir ? `<button class="runs-btn" data-fb-key="open-dir-${esc(sel.id)}" onclick="openScriptDir('${esc(sel.id)}', this)">📂 打开目录</button>` : ""}
              </div>
            </div>
            <div class="kv-grid">
              <span class="kv-k">当前版本</span>
              <span class="kv-v"><strong>${esc(sel.localVersion ? formatScriptVersion(sel.localVersion) : "未探测")}</strong>${sel.latestVersion ? ` <span class="mon-hint">（GitHub 最新 ${esc(sel.latestVersion)}）</span>` : ""}</span>
              <span class="kv-k">启动程序</span>
              <span class="kv-v"><code>${esc(sel.exe || "未配置")}</code>${(sel.args || []).length ? ` <span class="mon-hint">参数：${esc(sel.args.join(" "))}</span>` : ""}</span>
              <span class="kv-k">GitHub 仓库</span>
              <span class="kv-v">${sel.github ? `<a href="https://github.com/${esc(sel.github)}/releases" target="_blank" rel="noopener">${esc(sel.github)} ↗</a>` : `<span class="mon-hint">未配置</span>`}</span>
              <span class="kv-k">卡死判定</span>
              <span class="kv-v">${Number(sel.stallMinutes) || 15} 分钟无新日志自动报警/干预</span>
              <span class="kv-k">关联日历页</span>
              <span class="kv-v" style="max-width:300px;">
                ${(() => {
                  const calGames = STATE?.calendar?.games || [];
                  const curVal = sel.sraGameId && sel.sraGameId !== "__none__" ? sel.sraGameId : "__none__";
                  const opts = [
                    { value: "__none__", label: "暂不关联活动日历页", hint: "不会在游戏日历页「自动日程」中显示" },
                    ...calGames.map((cg) => ({ value: cg.id, label: cg.name, hint: `日历 ID: ${cg.id}` }))
                  ];
                  if (curVal !== "__none__" && !opts.some((o) => o.value === curVal)) {
                    opts.push({ value: curVal, label: curVal, hint: "已配置游戏 ID" });
                  }
                  return typeof window.renderSqSelectHtml === "function"
                    ? window.renderSqSelectHtml("scriptBindCalGame", {
                        value: curVal,
                        options: opts,
                        searchable: opts.length > 8,
                        searchPlaceholder: "搜索日历游戏..."
                      })
                    : "";
                })()}
              </span>
            </div>
            <div class="runs-key-actions" style="padding-top:6px;border-top:1px solid var(--border);">
              <span class="mon-hint">
                ${sel.hasUpdate ? `发现新版本 ${esc(sel.latestVersion)}` : (sel.latestVersion ? `已是最新（${esc(sel.latestVersion)}）` : "还没有检查过更新")}
                ${sel.lastCheckedAt ? ` · ${esc(fmtRelativeZh(sel.lastCheckedAt))}检查` : ""}
              </span>
              <span class="runs-spacer"></span>
              <button class="runs-btn" data-fb-key="check-one-${esc(sel.id)}" onclick="checkOne('${esc(sel.id)}', this)">↻ 检查更新</button>
              ${typeof window.renderSceneModelSelectHtml === "function" ? window.renderSceneModelSelectHtml("scriptUpdate", { compact: true, idSuffix: sel.id }) : ""}
              <button class="runs-btn ${sel.hasUpdate ? "primary" : ""}" data-fb-key="agy-upd-${esc(sel.id)}" onclick="askAgyUpdate('${esc(sel.id)}', this)">✨ 交给${esc(window.getAgentName())}更新</button>
            </div>
          </section>

          <!-- 卡片 1.5：5 大引擎可视化任务设置与底层实现透视 -->
          ${typeof window.renderScriptEngineCardHtml === "function" ? window.renderScriptEngineCardHtml(sel) : ""}

          <!-- 卡片 2：任务与最近运行（1:1 还原 RunsCard） -->
          <section class="runs-card">
            <div class="runs-card-head">
              <div>
                <h3>任务与最近运行</h3>
                <p class="runs-card-sub">单跑此脚本，或点开历史记录直接看当时的完整日志</p>
              </div>
              <button class="runs-link-btn" onclick="switchTab('runs')">前往运行监控 →</button>
            </div>
            ${sel.preLaunchNote ? `<div class="runs-notice-info">💡 前置提醒：${esc(sel.preLaunchNote)}</div>` : ""}
            ${recentRunsHtml}
          </section>

          <!-- 卡片 3：启动方式与安全规则（吸收原版 GameCard 核心） -->
          <section class="runs-card">
            <div class="runs-card-head">
              <div>
                <h3>运行模式与安全规则</h3>
                <p class="runs-card-sub">决定脚本能否与前台 PC 游戏并行执行，以及跑完后是否保留游戏进程</p>
              </div>
            </div>
            <div class="chip-row">
              ${Object.entries(INPUT_MODE_META).map(([k, m]) => `
                <button class="chip-btn ${(sel.inputMode || "desktop") === k ? "active" : ""}" onclick="quickSaveScriptField('${esc(sel.id)}', { inputMode: '${k}' })">${esc(m.label)}</button>
              `).join("")}
            </div>
            <div class="runs-key-actions">
              <label class="mon-check"><input type="checkbox" ${sel.requireAdmin ? "checked" : ""} onchange="quickSaveScriptField('${esc(sel.id)}', { requireAdmin: this.checked })" /><span>管理员权限运行</span></label>
              <label class="mon-check"><input type="checkbox" ${sel.keepGameOpenAfterDone ? "checked" : ""} onchange="quickSaveScriptField('${esc(sel.id)}', { keepGameOpenAfterDone: this.checked })" /><span>跑完保留游戏不关闭</span></label>
              <label class="mon-check"><input type="checkbox" ${sel.runLast ? "checked" : ""} onchange="quickSaveScriptField('${esc(sel.id)}', { runLast: this.checked })" /><span>固定排在队尾</span></label>
            </div>
          </section>

          <!-- 卡片 4：目录概况与配置文件在线只读查看（吸收 ConfigCard + 目录概况） -->
          <section class="runs-card">
            <div class="runs-card-head">
              <div>
                <h3>目录概况与配置文件</h3>
                <p class="runs-card-sub">自动扫描脚本目录下的可执行文件与本地配置（只读预览，不改动原文件）</p>
              </div>
              <button class="runs-btn" data-fb-key="rescan-${esc(sel.id)}" onclick="reloadScriptInspect('${esc(sel.id)}', this)">↻ 重新扫描</button>
            </div>
            ${inspect.loading
              ? `<div class="mon-hint">正在扫描目录...</div>`
              : !inspect.exists
                ? `<div class="mon-hint">目录不存在或未配置，请点「✎ 编辑设置」检查路径。</div>`
                : `
                  <div class="kv-grid">
                    <span class="kv-k">可执行文件</span>
                    <div class="chip-row">${inspect.executables.length ? inspect.executables.map((e) => `<span class="meta-chip">${esc(e)}</span>`).join("") : `<span class="mon-hint">未发现</span>`}</div>
                    <span class="kv-k">配置文件</span>
                    <div class="chip-row">${inspect.configFiles.length ? inspect.configFiles.map((f) => {
                      const key = `${sel.id}:${f}`;
                      return `<button class="chip-btn ${STUDIO_UI.openConfigKey === key ? "active" : ""}" onclick="toggleConfigPreview('${esc(sel.id)}', '${esc(f)}')">${esc(f)}</button>`;
                    }).join("") : `<span class="mon-hint">未发现常见配置文件</span>`}</div>
                  </div>
                  ${STUDIO_UI.openConfigKey && STUDIO_UI.openConfigKey.startsWith(sel.id + ":") ? renderConfigPreviewHtml(STUDIO_UI.openConfigKey) : ""}
                `}
          </section>

          <!-- 卡片 5：移除（不删磁盘原文件） -->
          <section class="runs-card">
            <div class="runs-key-actions">
              <span class="mon-hint">从星辉委托板移除该脚本条目；你在磁盘里的脚本目录和文件不会被删除。</span>
              <span class="runs-spacer"></span>
              ${!isConfirmRm
                ? `<button class="runs-btn danger-outline" ${isRunningSel ? "disabled" : ""} onclick="STUDIO_UI.confirmRemoveId='${esc(sel.id)}';renderBoardStudio()">移除</button>`
                : `<button class="runs-btn" onclick="STUDIO_UI.confirmRemoveId=null;renderBoardStudio()">取消</button>
                   <button class="runs-btn danger-outline" onclick="confirmRemoveScript('${esc(sel.id)}')">确认移除</button>`}
            </div>
          </section>
        </div>
      </div>
    </div>
  `;
}

function renderInlineLogsBoxHtml(runId) {
  const lines = STUDIO_UI.inlineLogsByRun.get(runId) || [];
  return `
    <div class="runs-log-box" style="max-height:240px;margin-top:6px;">
      ${lines.length === 0
        ? `<div class="mon-hint">正在加载日志或暂无输出...</div>`
        : lines.map((l) => `
          <div class="r-log-line ${l.level ? "lv-" + esc(l.level) : ""} ${l.source === "adg" ? "adg" : ""}">
            <span class="r-log-time">${esc(new Date(l.at).toLocaleTimeString("zh-CN", { hour12: false }))}</span>
            <span class="r-log-src">${esc(l.source === "adg" ? "星辉委托板" : l.source)}</span>
            <span class="r-log-txt">${esc(l.text)}</span>
          </div>
        `).join("")}
    </div>
  `;
}

function renderConfigPreviewHtml(key) {
  const data = STUDIO_UI.configPreviewByKey.get(key);
  if (!data) return `<div class="mon-hint">正在读取配置文件...</div>`;
  if (data.error) return `<div class="mon-hint" style="color:var(--danger);">读取失败：${esc(data.error)}</div>`;
  return `
    <div style="margin-top:6px;">
      <div class="runs-log-bar" style="margin-bottom:6px;">
        <span class="mon-hint">📄 ${esc(data.file)}${data.truncated ? "（仅展示前 16KB）" : ""}</span>
        <span class="runs-spacer"></span>
        <button class="runs-btn" onclick="STUDIO_UI.openConfigKey=null;renderBoardStudio()">收起</button>
      </div>
      <pre class="changelog" style="max-height:240px;">${esc(data.content)}</pre>
    </div>
  `;
}

// ==================== 编排与定时子视图（多方案 + 阶段并行 + 定时自动巡航） ====================
function renderPlansViewHtml(games, runner, activeIds) {
  const plans = STATE?.plans?.plans || [];
  const draft = getActivePlanDraft();
  const byId = new Map(games.map((g) => [g.id, g]));

  const planOpts = plans.map((p) => ({
    value: p.id,
    label: p.name,
    hint: `${(p.stages || []).reduce((n, s) => n + (s.gameIds || []).length, 0)} 项脚本${p.schedule?.enabled && p.schedule.times?.length ? " · 定时 " + p.schedule.times.join("、") : ""}`,
    tag: p.schedule?.enabled ? "定时" : "",
    tagKind: "is-def"
  }));

  if (!draft) {
    return `<div class="runs-empty"><div class="runs-empty-icon">🔀</div><div>还没有流水线方案</div><button class="btn-primary btn-sm" onclick="createNewPlan()">＋ 新建方案</button></div>`;
  }

  const curMeta = plans.find((p) => p.id === draft.id);
  const check = computeDraftPlanIssues(draft, byId);
  const daysLabels = ["日", "一", "二", "三", "四", "五", "六"];
  const sched = draft.schedule || { enabled: false, times: [], days: [], catchUpMinutes: 15 };
  const nextRunStr = curMeta?.nextRunAt
    ? new Date(curMeta.nextRunAt).toLocaleString("zh-CN", { hour12: false, month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })
    : "";

  const availableAddGames = games.map((g) => ({
    value: g.id,
    label: g.name,
    hint: (INPUT_MODE_META[g.inputMode || "desktop"] || INPUT_MODE_META.desktop).label,
    tag: (INPUT_MODE_META[g.inputMode || "desktop"] || INPUT_MODE_META.desktop).short,
    tagKind: g.inputMode === "adb" ? "is-def" : ""
  }));

  const planDisabled = new Set(draft.disabledGameIds || []);
  const planTotalItems = (draft.stages || []).reduce((n, s) => n + (s.gameIds || []).length, 0);
  const planEnabledCount = (draft.stages || []).reduce((n, s) => n + (s.gameIds || []).filter((id) => !planDisabled.has(id)).length, 0);

  const stagesHtml = (draft.stages || []).map((st, idx) => {
    const isParallel = (st.gameIds || []).length > 1;
    const allSkipped = (st.gameIds || []).length > 0 && (st.gameIds || []).every((gid) => planDisabled.has(gid));
    return `
      ${idx > 0 ? `<div class="stage-arrow">↓ 上阶段全部完成后进入</div>` : ""}
      <div class="stage-card ${isParallel ? "is-parallel" : ""} ${allSkipped ? "is-all-skipped" : ""}" draggable="true" style="cursor:grab;" ondragstart="planStageDragStart(${idx},event)" ondragover="planStageDragOver(${idx},event)" ondragleave="planStageDragLeave(event)" ondrop="planStageDrop(${idx},event)" ondragend="planStageDragEnd(event)">
        <div class="stage-head">
          <span title="按住拖动调整阶段顺序" style="color:#94a3b8;cursor:grab;user-select:none;font-size:13px;">⠿</span>
          <span class="stage-no">${idx + 1}</span>
          <strong>${esc(st.name || "阶段 " + (idx + 1))}</strong>
          <span class="r-badge ${isParallel ? "live" : ""}">${isParallel ? `并行 ${st.gameIds.length} 项` : "串行"}</span>
          ${allSkipped ? `<span class="r-badge is-skip" title="本阶段所有脚本都已设为跳过，方案运行时将直接略过本阶段">本阶段全跳过</span>` : ""}
          <span class="runs-spacer"></span>
          <button class="runs-btn primary" ${runner.running || !check.ok ? "disabled" : ""} data-fb-key="plan-run-from-${idx}" onclick="runCurrentPlanFromStage(${idx}, this)" title="从阶段 ${idx + 1} 开始依次执行后续全部阶段">▶ 从此开始</button>
          ${idx > 0 ? `<button class="runs-btn" onclick="mergePlanStageUp(${idx})" title="合并进上一阶段并行执行">⇪ 并入上阶段</button>` : ""}
          <button class="runs-btn danger-outline" onclick="removePlanStage(${idx})" title="删除此阶段">✕</button>
        </div>
        <div class="stage-items">
          ${(st.gameIds || []).map((gid) => {
            const g = byId.get(gid);
            const mode = INPUT_MODE_META[g?.inputMode || "desktop"] || INPUT_MODE_META.desktop;
            const isLive = runner.running && activeIds.has(gid);
            const isSkipped = planDisabled.has(gid);
            return `
              <div class="stage-script-pill ${isLive ? "is-running" : ""} ${isSkipped ? "is-skipped" : ""}">
                <label class="stage-pill-toggle" title="勾选=本方案执行；取消勾选=临时跳过不做（保留顺序）" onclick="event.stopPropagation()">
                  <input type="checkbox" ${isSkipped ? "" : "checked"} onchange="togglePlanGameSkipped('${esc(gid)}', !this.checked)" />
                </label>
                ${isLive ? `<span class="run-live-dot"></span>` : ""}
                <strong>${esc(g?.name || gid)}</strong>
                <span class="r-badge ${mode.badge}">${esc(mode.short)}</span>
                ${isSkipped ? `<span class="r-badge is-skip">跳过</span>` : ""}
                ${st.gameIds.length > 1 ? `<button class="runs-link-btn" style="font-size:11px;" onclick="splitScriptOutOfStage(${idx}, '${esc(gid)}')" title="拆成单独串行阶段">拆分</button>` : ""}
                <button class="runs-link-btn" style="color:var(--muted);font-size:11px;" onclick="removeScriptFromStage(${idx}, '${esc(gid)}')" title="移出">✕</button>
              </div>
            `;
          }).join("")}
        </div>
      </div>
    `;
  }).join("");

  return `
    <div class="plan-body">
      <div class="sq-resizer" data-resize="planSide" role="separator" aria-orientation="vertical" title="拖动调整右侧定时栏宽度；双击恢复默认"></div>
      <div class="plan-main">
        <div class="plan-toolbar">
          <div style="min-width:220px;max-width:300px;flex:1;">
            ${typeof window.renderSqSelectHtml === "function" ? window.renderSqSelectHtml("planSwitch", { value: draft.id, options: planOpts }) : ""}
          </div>
          <input type="text" class="report-input" style="max-width:220px;" value="${esc(draft.name)}" placeholder="方案名称"
                 oninput="updateDraftPlan({ name: this.value })" />
          ${STUDIO_UI.planDirty ? `<span class="r-badge warn">未保存</span>` : ""}
          <span class="runs-spacer"></span>
          ${runner.running
            ? `<button class="runs-btn danger-outline" data-fb-key="plan-stop" onclick="stopAllRunner(this)">⏹ 停止运行</button>`
            : `<button class="btn-primary btn-sm" data-fb-key="plan-run" ${!check.ok ? "disabled" : ""} onclick="runCurrentPlan(this)">▶ 运行此方案</button>`}
          <button class="runs-btn primary" data-fb-key="plan-save" onclick="saveCurrentPlan(this)">💾 保存方案</button>
          <button class="runs-btn" onclick="createNewPlan()">＋ 新建</button>
          <button class="runs-btn" onclick="buildHybridTemplatePlan()" title="把模拟器后台脚本与 PC 前台脚本混排并行，省一半时间">⚡ 混排并行模板</button>
          ${plans.length > 1 ? `<button class="runs-btn danger-outline" data-fb-key="plan-del" onclick="deleteCurrentPlan(this)">删除</button>` : ""}
        </div>

        <div class="mon-hint plan-scope-hint">
          阶段之间按顺序执行；<strong>同一个阶段内的多个脚本会同时并行启动</strong>（建议把「模拟器后台（不占鼠标）」和 1 个「PC 前台」放同一阶段，效率翻倍~）。
          <span class="r-badge plan-scope-stat ${planTotalItems > 0 && planEnabledCount === 0 ? "err" : planDisabled.size > 0 ? "warn" : "ok"}">已启用 ${planEnabledCount} / ${planTotalItems} 项</span>
          ${planDisabled.size > 0 ? `<button type="button" class="runs-link-btn plan-restore-all" onclick="clearPlanDisabledGames()" title="重新启用本方案中所有已跳过的脚本">↺ 恢复全部启用</button>` : ""}
        </div>

        <div class="stage-list">
          ${stagesHtml || `<div class="runs-card"><div class="mon-hint">还没有步骤，在下方添加脚本到新阶段吧~</div></div>`}
        </div>

        <div class="runs-card" style="flex-direction:row;align-items:center;flex-wrap:wrap;gap:10px;">
          <div style="min-width:240px;flex:1;">
            ${typeof window.renderSqSelectHtml === "function"
              ? window.renderSqSelectHtml("planAddScript", {
                  value: STUDIO_UI.addScriptPick || (availableAddGames[0]?.value || ""),
                  options: availableAddGames,
                  searchable: availableAddGames.length > 6,
                  searchPlaceholder: "搜索要添加的脚本..."
                })
              : ""}
          </div>
          <button class="runs-btn primary" onclick="appendPickedScriptAsStage()">＋ 作为新阶段加入</button>
          ${(draft.stages || []).length ? `<button class="runs-btn" onclick="appendPickedScriptToLastStage()">⇪ 加入最后阶段并行</button>` : ""}
        </div>
      </div>

      <aside class="plan-side">
        <section class="runs-card">
          <div class="runs-card-head">
            <div>
              <h3>定时与自动巡航</h3>
              <p class="runs-card-sub">到点自动执行当前方案（需保持星辉委托板在后台运行）</p>
            </div>
            <span class="r-badge ${sched.enabled ? "ok" : ""}">${sched.enabled ? "已开启" : "未开启"}</span>
          </div>

          <label class="mon-check">
            <input type="checkbox" ${sched.enabled ? "checked" : ""} onchange="updateDraftSchedule({ enabled: this.checked })" />
            <span>按定时自动运行</span>
          </label>

          <div class="report-field">
            <span class="report-field-title">定时时间（24 小时制，可添加多个时间点）</span>
            <div class="chip-row" style="margin-bottom:4px;">
              ${(sched.times || []).length
                ? (sched.times || []).map((t) => `
                    <span class="meta-chip" style="gap:6px;padding:3px 9px;font-size:12px;">
                      <span>⏰ ${esc(t)}</span>
                      <button type="button" class="runs-link-btn" style="color:var(--muted);font-size:11px;padding:0 2px;" title="移除此时间点" onclick="removeDraftScheduleTime('${esc(t)}')">✕</button>
                    </span>
                  `).join("")
                : `<span class="mon-hint">暂未添加时间点，在下方下拉选择后点「＋ 添加」</span>`}
            </div>
            <div class="report-time-pair" style="grid-template-columns:1fr auto 1fr auto;">
              ${typeof window.renderSqSelectHtml === "function"
                ? window.renderSqSelectHtml("planHour", { value: STUDIO_UI.planPickHour || "09", options: PLAN_HOUR_OPTS, searchable: false })
                : ""}
              <span class="report-time-sep">:</span>
              ${typeof window.renderSqSelectHtml === "function"
                ? window.renderSqSelectHtml("planMin", { value: STUDIO_UI.planPickMin || "00", options: PLAN_MIN_OPTS, searchable: true, searchPlaceholder: "搜分钟..." })
                : ""}
              <button type="button" class="runs-btn primary" style="height:36px;white-space:nowrap;" onclick="addDraftScheduleTime()">＋ 添加</button>
            </div>
          </div>

          <div>
            <div class="report-field-title" style="margin-bottom:6px;">星期（都不选 = 每天）</div>
            <div class="chip-row">
              ${daysLabels.map((lbl, idx) => `
                <button type="button" class="chip-btn ${(sched.days || []).includes(idx) ? "active" : ""}" onclick="toggleDraftScheduleDay(${idx})">周${lbl}</button>
              `).join("")}
            </div>
          </div>

          <div class="report-field">
            <span class="report-field-title">错过多少分钟内仍补跑（如刚开机/休眠唤醒）</span>
            ${(() => {
              const curCatch = String(Number(sched.catchUpMinutes ?? 15));
              const opts = CATCHUP_MIN_OPTS.some((o) => o.value === curCatch)
                ? CATCHUP_MIN_OPTS
                : [...CATCHUP_MIN_OPTS, { value: curCatch, label: `${curCatch} 分钟内（自定义）` }];
              return typeof window.renderSqSelectHtml === "function"
                ? window.renderSqSelectHtml("planCatchUp", { value: curCatch, options: opts, searchable: false })
                : "";
            })()}
          </div>

          ${nextRunStr ? `<div class="runs-notice-info">⏰ 下一次定时：${esc(nextRunStr)}</div>` : ""}
        </section>

        <section class="runs-card">
          <h3>运行策略与冲突检查</h3>
          <label class="mon-check"><input type="checkbox" ${draft.continueOnError !== false ? "checked" : ""} onchange="updateDraftPlan({ continueOnError: this.checked })" /><span>某阶段失败后继续后续阶段</span></label>
          <label class="mon-check"><input type="checkbox" ${draft.notifyOnComplete !== false ? "checked" : ""} onchange="updateDraftPlan({ notifyOnComplete: this.checked })" /><span>完工后通过 SnowLuma 推 QQ</span></label>
          <label class="mon-check"><input type="checkbox" ${draft.notifyOnError !== false ? "checked" : ""} onchange="updateDraftPlan({ notifyOnError: this.checked })" /><span>出现异常时推 QQ 提醒</span></label>
          <ul class="plan-issue-list" style="padding-top:6px;border-top:1px solid var(--border);">
            ${check.issues.length === 0
              ? `<li class="ok">✓ 检查通过，没有发现键鼠冲突</li>`
              : check.issues.map((it) => `<li class="${it.level === "error" ? "error" : "warn"}">${it.level === "error" ? "✗" : "⚠"} ${esc(it.message)}</li>`).join("")}
          </ul>
        </section>
      </aside>
    </div>
  `;
}

function computeDraftPlanIssues(plan, byId) {
  const issues = [];
  const planDisabled = new Set(plan.disabledGameIds || []);
  for (let i = 0; i < (plan.stages || []).length; i++) {
    const st = plan.stages[i];
    const desk = [];
    for (const gid of st.gameIds || []) {
      const g = byId.get(gid);
      if (!g) issues.push({ level: "error", message: `阶段 ${i + 1} 存在无效脚本：${gid}` });
      else if (planDisabled.has(gid)) continue;
      else if ((g.inputMode || "desktop") === "desktop") desk.push(g.name);
    }
    if (desk.length > 1) {
      issues.push({ level: "warning", message: `阶段 ${i + 1} 同时并行了多个占用键鼠的前台脚本（${desk.join("、")}），建议拆分` });
    }
  }
  const hasSteps = (plan.stages || []).some((s) => (s.gameIds || []).length > 0);
  const enabledCount = (plan.stages || []).reduce((n, s) => n + (s.gameIds || []).filter((id) => !planDisabled.has(id)).length, 0);
  if (!hasSteps) {
    issues.push({ level: "error", message: "方案还没有添加任何脚本步骤" });
  } else if (enabledCount === 0) {
    issues.push({ level: "error", message: "方案里的脚本已全部设为跳过，请至少保留 1 项启用" });
  }
  return { ok: !issues.some((x) => x.level === "error"), issues };
}

// ==================== 方案内单脚本跳过开关（0 延迟乐观更新 + 自动保存） ====================
window.togglePlanGameSkipped = function togglePlanGameSkipped(gid, skipped) {
  const draft = getActivePlanDraft();
  if (!draft) return;
  const set = new Set(draft.disabledGameIds || []);
  if (skipped) set.add(gid); else set.delete(gid);
  draft.disabledGameIds = Array.from(set);
  STUDIO_UI.planDirty = true;
  renderBoardStudio();
  scheduleAutoSavePlan();
};

window.clearPlanDisabledGames = function clearPlanDisabledGames() {
  const draft = getActivePlanDraft();
  if (!draft || !(draft.disabledGameIds || []).length) return;
  draft.disabledGameIds = [];
  STUDIO_UI.planDirty = true;
  renderBoardStudio();
  scheduleAutoSavePlan();
};

// ==================== 脚本库 & 编排交互函数 ====================
window.setStudioSubView = (v) => {
  STUDIO_UI.subView = (v === "plans" || v === "workflow") ? v : "scripts";
  if (STUDIO_UI.subView !== "scripts") STUDIO_UI.showImportPanel = false;
  renderBoardStudio();
};

window.toggleImportLocalPanel = () => {
  if (STUDIO_UI.subView !== "scripts") {
    STUDIO_UI.subView = "scripts";
    STUDIO_UI.showImportPanel = true;
  } else {
    STUDIO_UI.showImportPanel = !STUDIO_UI.showImportPanel;
  }
  renderBoardStudio();
  if (STUDIO_UI.showImportPanel) {
    setTimeout(() => {
      const inp = document.getElementById("importLocalDir");
      if (inp) inp.focus();
    }, 20);
  }
};

window.pickLocalProjectFolder = async () => {
  STUDIO_UI.importBusy = true;
  renderBoardStudio();
  try {
    const r = await api("/api/fs/pick-folder", { method: "POST", body: JSON.stringify({ defaultPath: STUDIO_UI.importDir }) });
    if (r && r.path) STUDIO_UI.importDir = r.path;
  } catch (e) {
    toast("无法打开文件夹选择器: " + e.message);
  } finally {
    STUDIO_UI.importBusy = false;
    renderBoardStudio();
  }
};

window.submitImportLocalProject = async () => {
  const dir = String(STUDIO_UI.importDir || "").trim();
  if (!dir) { toast("请先选择或填写脚本目录路径~"); return; }
  STUDIO_UI.importBusy = true;
  renderBoardStudio();
  try {
    const r = await api("/api/games/import-local", {
      method: "POST",
      body: JSON.stringify({ dir, name: String(STUDIO_UI.importName || "").trim() })
    });
    STATE.games = r.games;
    STATE.pipeline = r.pipeline;
    if (r.plans) STATE.plans = r.plans;
    STUDIO_UI.showImportPanel = false;
    STUDIO_UI.importDir = "";
    STUDIO_UI.importName = "";
    STUDIO_UI.selectedScriptId = r.game?.id || null;
    renderAll();
    toast(r.alreadyExists ? `「${r.game.name}」已在脚本库中，已为你定位~` : `已导入「${r.game.name}」并自动识别配置~`);
  } catch (e) {
    toast("导入失败: " + e.message);
  } finally {
    STUDIO_UI.importBusy = false;
    renderBoardStudio();
  }
};

window.openMonitorPolicyModal = () => {
  const dlg = document.getElementById("monitorPolicyModal");
  const body = document.getElementById("monitorPolicyModalBody");
  if (!dlg || !body || typeof window.renderMonitorSettingsInnerHtml !== "function") return;
  body.innerHTML = window.renderMonitorSettingsInnerHtml();
  if (!dlg.open) dlg.showModal();
};

window.selectStudioScript = (id) => {
  const changed = STUDIO_UI.selectedScriptId !== id;
  STUDIO_UI.showImportPanel = false;
  STUDIO_UI.selectedScriptId = id;
  STUDIO_UI.confirmRemoveId = null;
  STUDIO_UI.openConfigKey = null;
  STUDIO_UI.inlineRunId = null;
  renderBoardStudio(changed ? { resetSelectors: ["#panel-board .runs-detail"] } : undefined);
};

window.copyScriptDir = async (dir, btn, id = "") => {
  await window.sqCopyText(dir, btn, {
    fbKey: id ? `copy-dir-${id}` : "",
    okLabel: "✓ 已复制路径",
    okToast: "已复制脚本目录路径~"
  });
};

window.openScriptDir = async (id, btn) => {
  await window.sqWithBtn(
    btn || `open-dir-${id}`,
    { fbKey: `open-dir-${id}`, busyLabel: "打开中...", okLabel: "✓ 已打开", okToast: "已在资源管理器中打开目录~", errPrefix: "打开失败" },
    async () => {
      await api("/api/games/open-dir", { method: "POST", body: JSON.stringify({ id }) });
    }
  );
};

window.reloadScriptInspect = async (id, btn) => {
  await window.sqWithBtn(
    btn || `rescan-${id}`,
    { fbKey: `rescan-${id}`, busyLabel: "扫描中...", okLabel: "✓ 已刷新", okToast: "目录概况已重新扫描完成~" },
    async () => {
      STUDIO_UI.inspectByScript.delete(id);
      await ensureScriptInspected(id);
      renderBoardStudio();
    }
  );
};

window.toggleConfigPreview = async (scriptId, file) => {
  const key = `${scriptId}:${file}`;
  if (STUDIO_UI.openConfigKey === key) {
    STUDIO_UI.openConfigKey = null;
    renderBoardStudio();
    return;
  }
  STUDIO_UI.openConfigKey = key;
  renderBoardStudio();
  if (!STUDIO_UI.configPreviewByKey.has(key)) {
    try {
      const r = await api(`/api/games/read-config?id=${encodeURIComponent(scriptId)}&file=${encodeURIComponent(file)}`);
      STUDIO_UI.configPreviewByKey.set(key, r);
    } catch (e) {
      STUDIO_UI.configPreviewByKey.set(key, { error: e.message });
    }
    renderBoardStudio();
  }
};

window.toggleInlineScriptRun = (runId) => {
  STUDIO_UI.inlineRunId = STUDIO_UI.inlineRunId === runId ? null : runId;
  renderBoardStudio();
  if (STUDIO_UI.inlineRunId) ensureInlineRunLogs(runId);
};

window.quickSaveScriptField = async (id, patch) => {
  const g = (STATE?.games?.games || []).find((x) => x.id === id);
  if (!g) return;
  try {
    const r = await api("/api/games/save", { method: "POST", body: JSON.stringify({ ...g, ...patch }) });
    STATE.games = r.games;
    STATE.pipeline = r.pipeline;
    renderAll();
    toast("脚本设置已更新");
  } catch (e) {
    toast(e.message);
  }
};

window.confirmRemoveScript = async (id) => {
  try {
    const r = await api("/api/games/delete", { method: "POST", body: JSON.stringify({ id }) });
    STATE.games = r.games;
    STATE.pipeline = r.pipeline;
    if (r.plans) STATE.plans = r.plans;
    STUDIO_UI.confirmRemoveId = null;
    STUDIO_UI.selectedScriptId = null;
    renderAll();
    toast("已从星辉委托板移除（磁盘目录未删）");
  } catch (e) {
    toast(e.message);
  }
};

window.stopAllRunner = async (btn) => {
  const fbKey = btn?.dataset?.fbKey || "plan-stop";
  await window.sqWithBtn(
    btn || fbKey,
    { fbKey, busyLabel: "停止中...", okLabel: "✓ 已停止", okToast: "已发送停止指令" },
    async () => {
      const r = await api("/api/runner/stop", { method: "POST" });
      STATE.runner = r.runner;
      renderAll();
    }
  );
};

window.triggerImportLegacy = async () => {
  try {
    const r = await api("/api/import-legacy", { method: "POST", body: JSON.stringify({ overwrite: false }) });
    STATE.games = r.games;
    STATE.pipeline = r.pipeline;
    await bootstrap();
    toast("导入完成：新增 " + r.report.importedGames + " 款游戏");
  } catch (e) { toast(e.message); }
};

// 编排方案编辑动作
window.selectPlanById = (planId) => {
  STUDIO_UI.selectedPlanId = planId;
  STUDIO_UI.planDraft = null;
  STUDIO_UI.planDirty = false;
  renderBoardStudio();
};

let _planAutoSaveTimer = null;
function scheduleAutoSavePlan() {
  if (_planAutoSaveTimer) clearTimeout(_planAutoSaveTimer);
  _planAutoSaveTimer = setTimeout(() => {
    _planAutoSaveTimer = null;
    if (typeof window.saveCurrentPlan === "function") window.saveCurrentPlan(null);
  }, 180);
}

let _planStageDragIdx = null;
window.planStageDragStart = (idx, ev) => {
  _planStageDragIdx = idx;
  if (ev.currentTarget) ev.currentTarget.style.opacity = "0.45";
  if (ev.dataTransfer) {
    ev.dataTransfer.effectAllowed = "move";
    ev.dataTransfer.setData("text/plain", String(idx));
  }
};
window.planStageDragOver = (idx, ev) => {
  if (_planStageDragIdx === null || _planStageDragIdx === idx) return;
  ev.preventDefault();
  const card = ev.currentTarget;
  if (!card) return;
  const rect = card.getBoundingClientRect();
  const isTop = (ev.clientY - rect.top) < rect.height / 2;
  card.style.boxShadow = isTop ? "inset 0 2.5px 0 0 #38bdf8" : "inset 0 -2.5px 0 0 #38bdf8";
};
window.planStageDragLeave = (ev) => {
  if (ev.currentTarget) ev.currentTarget.style.boxShadow = "";
};
window.planStageDragEnd = (ev) => {
  if (ev.currentTarget) {
    ev.currentTarget.style.opacity = "";
    ev.currentTarget.style.boxShadow = "";
  }
  _planStageDragIdx = null;
};
window.planStageDrop = (idx, ev) => {
  ev.preventDefault();
  const card = ev.currentTarget;
  if (card) card.style.boxShadow = "";
  if (_planStageDragIdx === null || _planStageDragIdx === idx) return;
  const fromIdx = _planStageDragIdx;
  _planStageDragIdx = null;
  const d = getActivePlanDraft();
  if (!d || !Array.isArray(d.stages)) return;
  const rect = card ? card.getBoundingClientRect() : { top: 0, height: 1 };
  const isTop = (ev.clientY - rect.top) < rect.height / 2;
  const [moved] = d.stages.splice(fromIdx, 1);
  let insertAt = isTop ? idx : idx + 1;
  if (fromIdx < insertAt) insertAt -= 1;
  d.stages.splice(insertAt, 0, moved);
  STUDIO_UI.planDirty = true;
  renderBoardStudio();
  scheduleAutoSavePlan();
};

window.updateDraftPlan = (patch) => {
  const d = getActivePlanDraft();
  if (!d) return;
  Object.assign(d, patch);
  STUDIO_UI.planDirty = true;
  if (!("name" in patch)) renderBoardStudio();
  scheduleAutoSavePlan();
};

window.updateDraftSchedule = (patch) => {
  const d = getActivePlanDraft();
  if (!d) return;
  d.schedule = { ...(d.schedule || { enabled: false, times: [], days: [], catchUpMinutes: 15 }), ...patch };
  STUDIO_UI.planDirty = true;
  renderBoardStudio();
  scheduleAutoSavePlan();
};

window.addDraftScheduleTime = () => {
  const d = getActivePlanDraft();
  if (!d) return;
  const hh = String(STUDIO_UI.planPickHour || "09").padStart(2, "0");
  const mm = String(STUDIO_UI.planPickMin || "00").padStart(2, "0");
  const t = `${hh}:${mm}`;
  const cur = Array.isArray(d.schedule?.times) ? d.schedule.times : [];
  if (cur.includes(t)) {
    toast(`定时时间 ${t} 已经在列表里啦~`, "warn");
    return;
  }
  const next = [...cur, t].sort();
  updateDraftSchedule({ times: next });
  toast(`已添加定时时间 ${t}（记得点「保存方案」生效）`, "ok");
};

window.removeDraftScheduleTime = (t) => {
  const d = getActivePlanDraft();
  if (!d) return;
  const next = (d.schedule?.times || []).filter((x) => x !== t);
  updateDraftSchedule({ times: next });
  toast(`已移除定时时间 ${t}`, "ok");
};

window.updateDraftScheduleTimes = (raw) => {
  const times = String(raw || "")
    .split(/[,，\s]+/)
    .map((t) => t.trim())
    .map((t) => (/^\d:\d\d$/.test(t) ? "0" + t : t))
    .filter((t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t));
  updateDraftSchedule({ times: Array.from(new Set(times)).sort() });
};

window.toggleDraftScheduleDay = (dayIdx) => {
  const d = getActivePlanDraft();
  if (!d) return;
  const cur = new Set(d.schedule?.days || []);
  if (cur.has(dayIdx)) cur.delete(dayIdx); else cur.add(dayIdx);
  updateDraftSchedule({ days: Array.from(cur).sort((a, b) => a - b) });
};

window.movePlanStage = (idx, delta) => {
  const d = getActivePlanDraft();
  const j = idx + delta;
  if (!d || j < 0 || j >= d.stages.length) return;
  [d.stages[idx], d.stages[j]] = [d.stages[j], d.stages[idx]];
  STUDIO_UI.planDirty = true;
  renderBoardStudio();
  scheduleAutoSavePlan();
};

window.mergePlanStageUp = (idx) => {
  const d = getActivePlanDraft();
  if (!d || idx <= 0 || idx >= d.stages.length) return;
  const merged = Array.from(new Set([...(d.stages[idx - 1].gameIds || []), ...(d.stages[idx].gameIds || [])]));
  d.stages[idx - 1].gameIds = merged;
  d.stages.splice(idx, 1);
  STUDIO_UI.planDirty = true;
  renderBoardStudio();
  scheduleAutoSavePlan();
};

window.removePlanStage = (idx) => {
  const d = getActivePlanDraft();
  if (!d) return;
  d.stages.splice(idx, 1);
  STUDIO_UI.planDirty = true;
  renderBoardStudio();
  scheduleAutoSavePlan();
};

window.removeScriptFromStage = (stageIdx, gid) => {
  const d = getActivePlanDraft();
  if (!d || !d.stages[stageIdx]) return;
  d.stages[stageIdx].gameIds = d.stages[stageIdx].gameIds.filter((x) => x !== gid);
  if (!d.stages[stageIdx].gameIds.length) d.stages.splice(stageIdx, 1);
  STUDIO_UI.planDirty = true;
  renderBoardStudio();
  scheduleAutoSavePlan();
};

window.splitScriptOutOfStage = (stageIdx, gid) => {
  const d = getActivePlanDraft();
  if (!d || !d.stages[stageIdx]) return;
  d.stages[stageIdx].gameIds = d.stages[stageIdx].gameIds.filter((x) => x !== gid);
  d.stages.splice(stageIdx + 1, 0, { id: "st_" + Date.now().toString(36), name: `阶段 ${stageIdx + 2}`, gameIds: [gid] });
  STUDIO_UI.planDirty = true;
  renderBoardStudio();
  scheduleAutoSavePlan();
};

window.appendPickedScriptAsStage = () => {
  const d = getActivePlanDraft();
  const gid = STUDIO_UI.addScriptPick || STATE?.games?.games?.[0]?.id;
  if (!d || !gid) { toast("请先选择要添加的脚本~", "warn"); return; }
  const gName = (STATE?.games?.games || []).find((g) => g.id === gid)?.name || gid;
  d.stages.push({ id: "st_" + Date.now().toString(36), name: `阶段 ${d.stages.length + 1}`, gameIds: [gid] });
  STUDIO_UI.planDirty = true;
  renderBoardStudio();
  scheduleAutoSavePlan();
  toast(`已将「${gName}」加入新阶段并自动保存`, "ok");
};

window.appendPickedScriptToLastStage = () => {
  const d = getActivePlanDraft();
  const gid = STUDIO_UI.addScriptPick || STATE?.games?.games?.[0]?.id;
  if (!d || !gid || !d.stages.length) { toast("请先选择脚本或先添加一个阶段~", "warn"); return; }
  const gName = (STATE?.games?.games || []).find((g) => g.id === gid)?.name || gid;
  const last = d.stages[d.stages.length - 1];
  if (last.gameIds.includes(gid)) {
    toast(`「${gName}」已经在最后一个阶段里啦~`, "warn");
    return;
  }
  last.gameIds.push(gid);
  STUDIO_UI.planDirty = true;
  renderBoardStudio();
  scheduleAutoSavePlan();
  toast(`已将「${gName}」并入最后阶段并自动保存`, "ok");
};

window.createNewPlan = () => {
  const newId = "plan_" + Date.now().toString(36);
  STUDIO_UI.selectedPlanId = newId;
  STUDIO_UI.planDraft = {
    id: newId,
    name: "新流水线方案",
    stages: [],
    continueOnError: true,
    notifyOnComplete: true,
    notifyOnError: true,
    schedule: { enabled: false, times: [], days: [], catchUpMinutes: 15 }
  };
  STUDIO_UI.planDirty = true;
  renderBoardStudio();
  toast("已新建空白方案，添加步骤后点「保存方案」生效~", "ok");
};

window.buildHybridTemplatePlan = () => {
  const games = STATE?.games?.games || [];
  const adb = games.filter((g) => g.inputMode === "adb" && !g.runLast).map((g) => g.id);
  const desk = games.filter((g) => g.inputMode !== "adb" && !g.runLast).map((g) => g.id);
  const tail = games.filter((g) => g.runLast).map((g) => g.id);
  const stages = [];
  const n = Math.max(adb.length, desk.length);
  for (let i = 0; i < n; i++) {
    const pair = [];
    if (adb[i]) pair.push(adb[i]);
    if (desk[i]) pair.push(desk[i]);
    if (pair.length) stages.push({ id: "hyb_" + (i + 1), name: `混排阶段 ${i + 1}`, gameIds: pair });
  }
  for (const id of tail) {
    stages.push({ id: "tail_" + id, name: "队尾保留阶段", gameIds: [id] });
  }
  const newId = "plan_hybrid_" + Date.now().toString(36);
  STUDIO_UI.selectedPlanId = newId;
  STUDIO_UI.planDraft = {
    id: newId,
    name: "高效混排（模拟器+前台并行）",
    stages,
    continueOnError: true,
    notifyOnComplete: true,
    notifyOnError: true,
    schedule: { enabled: false, times: ["09:00"], days: [], catchUpMinutes: 15 }
  };
  STUDIO_UI.planDirty = true;
  renderBoardStudio();
  toast("已生成模拟器与前台并行混排模板，记得点「保存方案」哦~");
};

window.saveCurrentPlan = async (btn) => {
  const d = getActivePlanDraft();
  if (!d) return;
  await window.sqWithBtn(
    btn || "plan-save",
    { fbKey: "plan-save", busyLabel: "保存中...", okLabel: "✓ 已保存", errPrefix: "保存失败" },
    async () => {
      const r = await api("/api/plans/save", { method: "POST", body: JSON.stringify(d) });
      STATE.plans = r.plans;
      STUDIO_UI.selectedPlanId = r.plan.id;
      STUDIO_UI.planDraft = JSON.parse(JSON.stringify(r.plan));
      STUDIO_UI.planDirty = false;
      renderAll();
      return { __okToast: `方案「${r.plan.name}」已保存！` };
    }
  );
};

window.deleteCurrentPlan = async (btn) => {
  const d = getActivePlanDraft();
  if (!d) return;
  await window.sqWithBtn(
    btn || "plan-del",
    { fbKey: "plan-del", busyLabel: "删除中...", okLabel: "✓ 已删除", okToast: "方案已删除" },
    async () => {
      const r = await api("/api/plans/delete", { method: "POST", body: JSON.stringify({ id: d.id }) });
      STATE.plans = r.plans;
      STUDIO_UI.selectedPlanId = r.plans.activePlanId || r.plans.plans[0]?.id || null;
      STUDIO_UI.planDraft = null;
      STUDIO_UI.planDirty = false;
      renderAll();
    }
  );
};

window.runCurrentPlanFromStage = async (startStageIndex, btn) => {
  const d = getActivePlanDraft();
  if (!d) return;
  const idx = Math.max(0, Math.floor(Number(startStageIndex) || 0));
  const fbKey = `plan-run-from-${idx}`;
  await window.sqWithBtn(
    btn || fbKey,
    { fbKey, busyLabel: "启动中...", okLabel: "✓ 已启动", errPrefix: "启动失败" },
    async () => {
      if (STUDIO_UI.planDirty) await saveCurrentPlan();
      const r = await api("/api/plans/run", {
        method: "POST",
        body: JSON.stringify({ id: STUDIO_UI.selectedPlanId || d.id, startStageIndex: idx })
      });
      STATE.runner = r.runner;
      if (r.plans) STATE.plans = r.plans;
      renderAll();
      return { __okToast: `已从「阶段 ${idx + 1}」开始启动方案「${d.name}」！` };
    }
  );
};

window.runCurrentPlan = async (btn) => {
  const d = getActivePlanDraft();
  if (!d) return;
  await window.sqWithBtn(
    btn || "plan-run",
    { fbKey: "plan-run", busyLabel: "启动中...", okLabel: "✓ 已启动", errPrefix: "启动失败" },
    async () => {
      if (STUDIO_UI.planDirty) await saveCurrentPlan();
      const r = await api("/api/plans/run", { method: "POST", body: JSON.stringify({ id: STUDIO_UI.selectedPlanId || d.id }) });
      STATE.runner = r.runner;
      if (r.plans) STATE.plans = r.plans;
      renderAll();
      return { __okToast: `已启动方案「${d.name}」！` };
    }
  );
};
