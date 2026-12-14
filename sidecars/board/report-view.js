// ==================== 每日活动日报页（支持「个人私聊日报」与「多个 QQ 群各自独立配置」的时间、内容、图片卡片与定时调度） ====================

const REPORT_UI = {
  channel: "personal", // personal | group
  selectedGroupId: "",
  previewMode: "auto", // auto | text | image
  imgRev: Date.now(),
  busy: false,
  sentBanner: "",
  snowGroups: null,    // null | Array<{ groupId, groupName, memberCount }>
  snowGroupsOpen: false,
  snowGroupsErr: "",
  snowLoading: false,
  copyPanelOpen: false,
  copyTargets: new Set(),
  draftGroupId: "",
  draftGroupName: ""
};

const HOUR_OPTIONS = Array.from({ length: 24 }, (_, h) => {
  const v = String(h).padStart(2, "0");
  return { value: v, label: `${v} 时` };
});

const MINUTE_OPTIONS = Array.from({ length: 60 }, (_, m) => {
  const v = String(m).padStart(2, "0");
  return { value: v, label: `${v} 分`, tag: m % 15 === 0 ? "常用" : "", tagKind: m % 15 === 0 ? "is-new" : "" };
});

const SOON_DAYS_OPTIONS = [
  { value: "1", label: "1 天内" },
  { value: "2", label: "2 天内" },
  { value: "3", label: "3 天内", tag: "推荐", tagKind: "is-def" },
  { value: "4", label: "4 天内" },
  { value: "5", label: "5 天内" },
  { value: "7", label: "7 天内（一周）" },
  { value: "10", label: "10 天内" },
  { value: "14", label: "14 天内（两周）" },
  { value: "21", label: "21 天内" },
  { value: "30", label: "30 天内（一个月）" }
];

function buildReportModelOptions(curModel) {
  const info = STATE?.agyModels || { models: [], defaultLabel: "" };
  const raw = Array.isArray(info.models) ? info.models : [];
  const official = raw.filter((m) => !m.isCustom);
  const custom = raw.filter((m) => m.isCustom);
  const globalModel = STATE?.agyConfig?.model || "";
  const globalLabel = raw.find((m) => m.id === globalModel)?.label || info.defaultLabel || "Antigravity 默认";
  const opts = [
    { value: "", label: "跟随全局设置", hint: `当前：${globalLabel}`, tag: "默认", tagKind: "is-def" },
    ...official.map((m) => ({
      value: m.id,
      label: m.label,
      hint: m.id,
      group: "官方原生模型",
      tag: m.isDefault ? "默认" : m.tag || "",
      tagKind: m.isDefault ? "is-def" : m.tag === "New" ? "is-new" : ""
    })),
    ...custom.map((m) => ({
      value: m.id,
      label: m.label,
      hint: m.id,
      group: "外部自定义模型",
      tag: "自定义",
      tagKind: "is-custom"
    }))
  ];
  if (curModel && !opts.some((o) => o.value === curModel)) {
    opts.push({ value: curModel, label: curModel, group: "当前已配置" });
  }
  return opts;
}

function maskGidShort(gid) {
  const s = String(gid || "");
  return s.length > 6 ? `${s.slice(0, 3)}…${s.slice(-3)}` : s;
}

function getActiveGroupEntry() {
  const list = Array.isArray(STATE?.report?.groupProfiles) ? STATE.report.groupProfiles : [];
  if (!list.length) return null;
  const hit = list.find((x) => x.groupId === REPORT_UI.selectedGroupId);
  if (hit) return hit;
  REPORT_UI.selectedGroupId = list[0].groupId;
  return list[0];
}

function renderReportPreviewHtml(title, text, customHeader = "") {
  const lines = String(text || "").split("\n");
  const formatted = lines.map((line) => {
    if (line.startsWith("【🔴")) return `<span class="rp-critical-head">${esc(line)}</span>`;
    if (line.startsWith("【") && line.endsWith("】")) return `<span class="rp-game">${esc(line)}</span>`;
    if (line.includes("🔴")) return `<span class="rp-critical">${esc(line)}</span>`;
    if (line.includes("⚠")) return `<span class="rp-warn">${esc(line)}</span>`;
    return esc(line);
  }).join("\n");
  const headerLine = customHeader ? `<span class="rp-warn" style="display:block;margin-bottom:4px;">${esc(customHeader)}</span>` : "";
  return `${headerLine}<span class="rp-title">${esc(title)}</span>${formatted}`;
}

function renderGroupSelectorCard(groupEntries, activeEntry, groupNotifyOn) {
  const activeId = activeEntry?.groupId || "";
  const existingSet = new Set(groupEntries.map((x) => x.groupId));
  const snowList = REPORT_UI.snowGroupsOpen
    ? (Array.isArray(REPORT_UI.snowGroups)
      ? REPORT_UI.snowGroups
      : (Array.isArray(window.SQ_SNOW_GROUPS_CACHE) ? window.SQ_SNOW_GROUPS_CACHE : null))
    : null;

  return `
    <section class="runs-card" style="gap:12px;">
      <div class="runs-card-head">
        <div>
          <h3>👥 管理多个 QQ 群独立日报（已配置 ${groupEntries.length} 个群）</h3>
          <p class="runs-card-sub">每个 QQ 群都可以单独设置发送时间、游戏范围、内容板块、自定义抬头、图片/文字方式与 AI 润色模型，互不干扰。</p>
        </div>
        <div class="runs-key-actions">
          <button class="runs-btn" data-fb-key="report-fetch-groups" ${REPORT_UI.snowLoading || REPORT_UI.busy ? "disabled" : ""} onclick="fetchSnowLumaGroupsForReport(this)">
            ${REPORT_UI.snowLoading ? "拉取中..." : "🔍 从 SnowLuma 选群"}
          </button>
          ${groupEntries.length >= 2 ? `
            <button class="runs-btn" data-fb-key="report-send-all-groups" ${REPORT_UI.busy || !groupNotifyOn ? "disabled" : ""} onclick="sendAllGroupReportsNow(this)" title="按每个群各自的独立配置逐一发送">
              🚀 按各自配置发全部群
            </button>
          ` : ""}
        </div>
      </div>

      ${!groupNotifyOn ? `
        <div class="runs-notice-info" style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;border-color:rgba(250,204,21,0.4);background:rgba(250,204,21,0.08);">
          <span>⚠ 尚未开启「启用对 QQ 群发送日报」总开关，开启后各群定时与手动群发才会实际推送。</span>
          <button class="runs-btn primary" style="padding:3px 10px;font-size:12px;" onclick="switchTab('notify')">前往 QQ 与设置开启 →</button>
        </div>
      ` : ""}

      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
        ${groupEntries.length
          ? groupEntries.map((entry) => {
              const gp = entry.settings || {};
              const isAct = entry.groupId === activeId;
              const hasName = Boolean(entry.groupName && entry.groupName.trim());
              const label = hasName ? entry.groupName : `群 ${maskGidShort(entry.groupId)}`;
              const subTag = gp.enabled
                ? `${gp.at || "12:00"}${gp.sendAsImage ? " 🖼️" : ""}`
                : (gp.sendAsImage ? "未定时 🖼️" : "未定时");
              return `
                <button type="button" class="runs-btn ${isAct ? "primary" : ""}" style="padding:6px 12px;display:inline-flex;align-items:center;gap:6px;"
                        onclick="selectReportGroup('${esc(entry.groupId)}')" title="群号：${esc(entry.groupId)}">
                  <span>${esc(label)}</span>
                  ${hasName ? `<span style="font-size:11px;opacity:0.78;font-family:Consolas,monospace;">${esc(maskGidShort(entry.groupId))}</span>` : ""}
                  <span class="r-badge ${gp.enabled ? "ok" : ""}" style="padding:1px 6px;font-size:10.5px;">${esc(subTag)}</span>
                </button>
              `;
            }).join("")
          : `<span class="mon-hint">还没有配置任何 QQ 群，请在下方输入群号添加，或点右上角「🔍 从 SnowLuma 选群」一键导入~</span>`
        }
      </div>

      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;padding-top:4px;border-top:1px solid rgba(255,255,255,0.06);">
        <input type="text" class="report-input" id="inAddReportGid" style="width:165px;" maxlength="15"
               value="${esc(REPORT_UI.draftGroupId)}" placeholder="输入 QQ 群号（如 123456789）"
               oninput="REPORT_UI.draftGroupId=this.value"
               onkeydown="if(event.key==='Enter'){event.preventDefault();addReportGroupFromInput();}" />
        <input type="text" class="report-input" id="inAddReportGname" style="width:185px;" maxlength="48"
               value="${esc(REPORT_UI.draftGroupName)}" placeholder="群备注名（可选，如 方舟群）"
               oninput="REPORT_UI.draftGroupName=this.value"
               onkeydown="if(event.key==='Enter'){event.preventDefault();addReportGroupFromInput();}" />
        <button type="button" class="runs-btn primary" ${REPORT_UI.busy ? "disabled" : ""} onclick="addReportGroupFromInput()">＋ 添加独立群配置</button>
      </div>

      ${REPORT_UI.snowGroupsErr ? `<div class="mon-hint" style="color:#fda4af;">⚠ ${esc(REPORT_UI.snowGroupsErr)}</div>` : ""}
      ${snowList ? (() => {
        const hiddenArr = Array.isArray(STATE?.notify?.hiddenSnowGroups) ? STATE.notify.hiddenSnowGroups : [];
        const hiddenSet = new Set(hiddenArr.map(String));
        const visibleSnow = snowList.filter((g) => existingSet.has(g.groupId) || !hiddenSet.has(g.groupId));
        const hiddenCnt = snowList.length - visibleSnow.length;
        return `
        <div style="padding:10px 12px;border-radius:10px;background:rgba(15,23,42,0.55);border:1px solid rgba(56,189,248,0.22);display:flex;flex-direction:column;gap:8px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <span class="mon-hint">本机 SnowLuma 已加群候选（蓝色 ✓ 已添加，灰色 ＋ 未添加；点 ✕ 可隐藏不常用群）：</span>
            <div style="display:flex;gap:10px;align-items:center;">
              ${hiddenCnt > 0 ? `<button type="button" class="runs-link-btn" onclick="restoreHiddenSnowGroups()">↺ 恢复已隐藏 (${hiddenCnt})</button>` : ""}
              <button type="button" class="runs-link-btn" onclick="REPORT_UI.snowGroupsOpen=false;renderReportPage();">收起</button>
            </div>
          </div>
          <div class="chip-row">
            ${visibleSnow.length
              ? visibleSnow.map((g) => {
                  const added = existingSet.has(g.groupId);
                  const safeName = String(g.groupName || "").replace(/'/g, "\\'");
                  return `
                    <span style="display:inline-flex;align-items:center;border-radius:999px;border:1px solid ${added ? "rgba(56,189,248,0.55)" : "rgba(255,255,255,0.12)"};background:${added ? "rgba(56,189,248,0.16)" : "rgba(255,255,255,0.04)"};overflow:hidden;">
                      <button type="button" ${REPORT_UI.busy ? "disabled" : ""}
                              onclick="pickSnowGroupForReport('${esc(g.groupId)}', '${esc(safeName)}')"
                              style="border:0;background:transparent;color:${added ? "#e0f2fe" : "#cbd5e1"};padding:4px 9px;font-size:12px;cursor:pointer;"
                              title="群号 ${esc(g.groupId)}（${g.memberCount || 0} 人）">
                        ${added ? "✓ " : "＋ "}${esc(g.groupName || g.groupId)} (${esc(maskGidShort(g.groupId))})
                      </button>
                      ${!added ? `<button type="button" onclick="hideSnowCandidateGroup('${esc(g.groupId)}', '${esc(safeName)}')"
                                          style="border:0;border-left:1px solid rgba(255,255,255,0.1);background:transparent;color:#94a3b8;padding:4px 7px;font-size:11px;cursor:pointer;"
                                          title="从候选列表中隐藏此群">✕</button>` : ""}
                    </span>`;
                }).join("")
              : `<span class="mon-hint">${snowList.length ? "当前候选群已全部隐藏，可点右上角恢复。" : "当前机器人账号暂未加入任何 QQ 群。"}</span>`
            }
          </div>
        </div>`;
      })() : ""}
    </section>
  `;
}

window.renderReportPage = function renderReportPage() {
  const root = document.getElementById("panel-report");
  if (!root || !STATE) return;

  const prevScroll = root.querySelector(".report-body")?.scrollTop || 0;
  const ov = STATE.report || {
    settings: { enabled: false, sendAsImage: false, ai: false, aiModel: "", oneDayAlert: true, at: "09:00", soonDays: 3, games: [], groupProfiles: [] },
    preview: { title: "今日活动日报", text: "", urgentCount: 0, criticalCount: 0 },
    groupProfiles: [],
    next: 0,
    lastSentAt: 0,
    lastResult: "",
    lastText: ""
  };

  const fullSettings = ov.settings || {};
  const personalCfg = fullSettings;
  const groupEntries = Array.isArray(ov.groupProfiles) ? ov.groupProfiles : [];
  const enabledGroupCount = groupEntries.filter((x) => x.settings?.enabled).length;
  const isGroup = REPORT_UI.channel === "group";
  const activeGroup = isGroup ? getActiveGroupEntry() : null;

  const s = isGroup ? (activeGroup?.settings || null) : personalCfg;
  const preview = isGroup ? (activeGroup?.preview || null) : (ov.preview || { title: "今日活动日报", text: "", urgentCount: 0, criticalCount: 0 });
  const nextTs = isGroup ? (activeGroup?.next || 0) : (ov.next || 0);
  const lastSentAt = isGroup ? (activeGroup?.lastSentAt || 0) : (ov.lastSentAt || 0);
  const lastResult = isGroup ? (activeGroup?.lastResult || "") : (ov.lastResult || "");
  const lastText = isGroup ? (activeGroup?.lastText || "") : (ov.lastText || "");

  const games = STATE.calendar?.games || [];
  const notifyOn = Boolean(STATE.notify?.enabled);
  const groupNotifyOn = Boolean(STATE.notify?.groupReportEnabled);

  // 更新顶栏角标
  const pPreview = ov.preview || { urgentCount: 0, criticalCount: 0 };
  const cntEl = document.getElementById("cntReport");
  if (cntEl) {
    if (personalCfg.oneDayAlert !== false && pPreview.criticalCount > 0) {
      cntEl.textContent = `1天内 ${pPreview.criticalCount}`;
      cntEl.className = "pill pill-danger";
    } else if (pPreview.urgentCount > 0) {
      cntEl.textContent = `快结束 ${pPreview.urgentCount}`;
      cntEl.className = "pill pill-pink";
    } else if (personalCfg.enabled || (groupNotifyOn && enabledGroupCount > 0)) {
      cntEl.textContent = personalCfg.enabled ? (personalCfg.at || "09:00") : `${enabledGroupCount} 群定时`;
      cntEl.className = "pill pill-mint";
    } else {
      cntEl.textContent = "未开启";
      cntEl.className = "pill";
    }
  }

  const groupTabBadge = !groupNotifyOn
    ? "未启群发"
    : groupEntries.length === 0
      ? "未添群"
      : enabledGroupCount > 0
        ? `${enabledGroupCount}/${groupEntries.length} 群定时`
        : `${groupEntries.length} 个群`;

  let bodyCardsHtml = "";
  if (isGroup) {
    bodyCardsHtml += renderGroupSelectorCard(groupEntries, activeGroup, groupNotifyOn);
  }

  if (s && preview) {
    const selectedSet = new Set(s.games || []);
    const [curHour, curMin] = String(s.at || (isGroup ? "12:00" : "09:00")).split(":");
    const modelOpts = buildReportModelOptions(s.aiModel || "");
    const selPrefix = isGroup ? "reportGroup" : "report";
    const chArg = isGroup ? `'group'` : `'personal'`;
    const activeGid = activeGroup?.groupId || "";
    const groupDisplayTitle = activeGroup
      ? (activeGroup.groupName ? `${activeGroup.groupName}（${activeGroup.groupId}）` : `群 ${activeGroup.groupId}`)
      : "";
    const otherGroups = isGroup ? groupEntries.filter((x) => x.groupId !== activeGid) : [];

    const lastSentStr = lastSentAt ? `上次：${fmtRelativeZh(lastSentAt)}。` : "还没发过。";
    const lastResStr = lastResult ? ` ${lastResult}。` : "";
    const nextStr = s.enabled && nextTs
      ? ` 下一次：${new Date(nextTs).toLocaleString("zh-CN", { hour12: false, month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}。`
      : "";

    const showImg = REPORT_UI.previewMode === "image" || (REPORT_UI.previewMode === "auto" && Boolean(s.sendAsImage));
    const imgQs = `target=${isGroup ? "group" : "personal"}${isGroup && activeGid ? `&groupId=${encodeURIComponent(activeGid)}` : ""}&t=${REPORT_UI.imgRev}${typeof URL_TOKEN !== "undefined" && URL_TOKEN ? `&token=${encodeURIComponent(URL_TOKEN)}` : ""}`;
    const imgUrl = `/api/report/preview-image?${imgQs}`;

    bodyCardsHtml += `
      <section class="runs-card">
        <div class="runs-card-head">
          <div>
            <h3>${isGroup ? `👥 独立群设置 · ${esc(groupDisplayTitle)}` : "👤 个人私聊每日日报设置"}</h3>
            <p class="runs-card-sub">${isGroup
              ? "以下全部开关、时间、游戏与内容模块仅作用于当前选中的这个 QQ 群。"
              : "每天自动刷新一遍活动数据，把各游戏的限时活动、商店剩余天数和个人未勾待办整理后直接发到你的个人 QQ。"}</p>
          </div>
          <div class="runs-key-actions" style="align-items:center;">
            <span class="r-badge ${s.enabled ? "ok" : ""}">${s.enabled ? "定时已开启" : "未开启定时"}</span>
            ${isGroup && otherGroups.length ? `
              <button type="button" class="runs-btn" onclick="toggleCopyGroupPanel()">📋 复制配置到其他群</button>
            ` : ""}
            ${isGroup ? `
              <button type="button" class="runs-btn danger" ${REPORT_UI.busy ? "disabled" : ""} onclick="removeReportGroup('${esc(activeGid)}')">🗑 移除本群</button>
            ` : ""}
          </div>
        </div>

        ${isGroup && REPORT_UI.copyPanelOpen && otherGroups.length ? `
          <div style="padding:10px 12px;border-radius:10px;background:rgba(56,189,248,0.08);border:1px solid rgba(56,189,248,0.28);display:flex;flex-direction:column;gap:8px;">
            <div class="mon-hint">选择要同步接收当前群配置（时间、游戏、内容模块、图片模式、AI 设置）的目标群（不会覆盖目标群的名称与群号）：</div>
            <div class="chip-row">
              ${otherGroups.map((og) => {
                const checked = REPORT_UI.copyTargets.has(og.groupId);
                return `<button type="button" class="chip-btn ${checked ? "active" : ""}" onclick="toggleCopyTargetGroup('${esc(og.groupId)}')">
                          ${checked ? "✓ " : ""}${esc(og.groupName || ("群 " + maskGidShort(og.groupId)))}
                        </button>`;
              }).join("")}
            </div>
            <div style="display:flex;gap:8px;justify-content:flex-end;">
              <button type="button" class="runs-btn" onclick="REPORT_UI.copyPanelOpen=false;renderReportPage();">取消</button>
              <button type="button" class="btn-primary btn-sm" ${REPORT_UI.copyTargets.size === 0 || REPORT_UI.busy ? "disabled" : ""} onclick="applyCopyGroupConfig()">确认复制到已选群（${REPORT_UI.copyTargets.size}）</button>
            </div>
          </div>
        ` : ""}

        ${isGroup ? `
          <div class="report-field" style="max-width:440px;">
            <span class="report-field-title">群备注名（可选，展示在标签与群日报标题里）</span>
            <input type="text" class="report-input" value="${esc(activeGroup.groupName || "")}" maxlength="48"
                   placeholder="例如：明日方舟吹水群 / 二游综合群"
                   onchange="saveCurrentReportPatch({ groupName: this.value })" />
          </div>
        ` : ""}

        <label class="mon-check">
          <input type="checkbox" ${s.enabled ? "checked" : ""} ${REPORT_UI.busy ? "disabled" : ""}
                 onchange="saveCurrentReportPatch({ enabled: this.checked })" />
          <span>每天定时发送到${isGroup ? "当前 QQ 群" : "个人 QQ"}</span>
        </label>

        <label class="mon-check">
          <input type="checkbox" ${s.oneDayAlert !== false ? "checked" : ""} ${REPORT_UI.busy ? "disabled" : ""}
                 onchange="saveCurrentReportPatch({ oneDayAlert: this.checked })" />
          <span>开启「剩余 1 天紧急通知」<span class="mon-hint">（剩余 ≤ 1 天的活动红色高亮并置顶紧急提醒）</span></span>
        </label>

        <label class="mon-check">
          <input type="checkbox" ${s.sendAsImage ? "checked" : ""} ${REPORT_UI.busy ? "disabled" : ""}
                 onchange="saveCurrentReportPatch({ sendAsImage: this.checked })" />
          <span>🖼️ 使用图片卡片方式发送<span class="mon-hint">（活动较多时自动生成紧凑深色长图发出，避免长文字刷屏；渲染异常时自动回退文字）</span></span>
        </label>

        <div class="report-field-row">
          <div class="report-field">
            <span class="report-field-title">${isGroup ? "本群" : "个人日报"}发送时间（独立定时）</span>
            <div class="report-time-pair">
              ${typeof window.renderSqSelectHtml === "function"
                ? window.renderSqSelectHtml(`${selPrefix}Hour`, { value: curHour || (isGroup ? "12" : "09"), options: HOUR_OPTIONS, searchable: false })
                : ""}
              <span class="report-time-sep">:</span>
              ${typeof window.renderSqSelectHtml === "function"
                ? window.renderSqSelectHtml(`${selPrefix}Min`, { value: curMin || "00", options: MINUTE_OPTIONS, searchable: true, searchPlaceholder: "搜分钟..." })
                : ""}
            </div>
          </div>
          <div class="report-field">
            <span class="report-field-title">剩余几天以内标成「快结束」（黄色 ⚠）</span>
            ${(() => {
              const curDays = String(Number(s.soonDays) || 3);
              const opts = SOON_DAYS_OPTIONS.some((o) => o.value === curDays)
                ? SOON_DAYS_OPTIONS
                : [...SOON_DAYS_OPTIONS, { value: curDays, label: `${curDays} 天内` }];
              return typeof window.renderSqSelectHtml === "function"
                ? window.renderSqSelectHtml(`${selPrefix}SoonDays`, { value: curDays, options: opts, searchable: false })
                : "";
            })()}
          </div>
        </div>

        <div class="report-sub-box">
          <div class="report-field-title" style="margin-bottom:4px;">📋 ${isGroup ? "本群日报" : "个人日报"}包含的内容模块</div>
          <label class="mon-check">
            <input type="checkbox" ${s.includeNormal !== false ? "checked" : ""} ${REPORT_UI.busy ? "disabled" : ""}
                   onchange="saveCurrentReportPatch({ includeNormal: this.checked })" />
            <span>包含进行中的常规活动<span class="mon-hint">（取消勾选则只播报「快结束 / 1天紧急 / 即将开始」的精简提醒）</span></span>
          </label>
          <label class="mon-check">
            <input type="checkbox" ${s.includeUpcoming !== false ? "checked" : ""} ${REPORT_UI.busy ? "disabled" : ""}
                   onchange="saveCurrentReportPatch({ includeUpcoming: this.checked })" />
            <span>包含即将开始的活动（14 天内开启）</span>
          </label>
          <label class="mon-check">
            <input type="checkbox" ${s.includeLongTerm !== false ? "checked" : ""} ${REPORT_UI.busy ? "disabled" : ""}
                   onchange="saveCurrentReportPatch({ includeLongTerm: this.checked })" />
            <span>包含长期活动汇总（剩余 45 天以上）</span>
          </label>
          <label class="mon-check">
            <input type="checkbox" ${s.includeTodo ? "checked" : ""} ${REPORT_UI.busy ? "disabled" : ""}
                   onchange="saveCurrentReportPatch({ includeTodo: this.checked })" />
            <span>附带个人待办进度 <code>[待办 x/y]</code><span class="mon-hint">（个人默认开，群日报建议关闭以防暴露私人进度）</span></span>
          </label>
          <label class="mon-check">
            <input type="checkbox" ${s.ignorePersonalDone ? "checked" : ""} ${REPORT_UI.busy ? "disabled" : ""}
                   onchange="saveCurrentReportPatch({ ignorePersonalDone: this.checked })" />
            <span>不隐藏我已打勾完成的活动<span class="mon-hint">（群日报默认开启，避免你做完活动后群友看不到提醒）</span></span>
          </label>
          <div class="report-field" style="max-width:520px;margin-top:4px;">
            <span class="report-field-title">自定义开场白 / 抬头（可选，留空不加）</span>
            <input type="text" class="report-input" value="${esc(s.customHeader || "")}" maxlength="160"
                   placeholder="${isGroup ? "例如：刀客塔早安，今日活动速报来啦~" : "例如：今天的活动提醒来啦~"}"
                   onchange="saveCurrentReportPatch({ customHeader: this.value })" />
          </div>
        </div>

        <div class="report-sub-box">
          <label class="mon-check">
            <input type="checkbox" ${s.ai ? "checked" : ""} ${REPORT_UI.busy ? "disabled" : ""}
                   onchange="saveCurrentReportPatch({ ai: this.checked })" />
            <span>用${esc(window.getAgentName())}总结，只说近期的事（刚开始、快结束、即将开始）；不可用时自动发下面的免费完整列表</span>
          </label>
          <div class="report-field" style="max-width:440px;">
            <span class="report-field-title">${esc(window.getAgentName())}总结专用模型${s.ai ? "" : "（勾选上方后生效）"}</span>
            ${typeof window.renderSqSelectHtml === "function"
              ? window.renderSqSelectHtml(`${selPrefix}AiModel`, {
                  value: s.aiModel || "",
                  options: modelOpts,
                  searchable: true,
                  searchPlaceholder: "搜索日报总结用的具体模型..."
                })
              : ""}
          </div>
        </div>

        <div>
          <div class="report-field-title" style="margin-bottom:7px;">${isGroup ? "本群播报的游戏" : "个人日报包括的游戏"}（都不选就是全部）</div>
          <div class="chip-row">
            ${games.map((g) => {
              const on = selectedSet.has(g.id);
              return `<button type="button" class="chip-btn ${on ? "active" : ""}" ${REPORT_UI.busy ? "disabled" : ""} onclick="toggleReportGame('${esc(g.id)}', ${chArg})">${esc(g.name)}</button>`;
            }).join("")}
          </div>
        </div>

        <div class="mon-hint">
          ${esc(lastSentStr + lastResStr + nextStr)}
          <button class="runs-link-btn" style="margin-left:6px;" onclick="switchTab('notify')">QQ 播报总开关设置 →</button>
        </div>
      </section>

      <section class="runs-card">
        <div class="runs-card-head">
          <div>
            <h3>${isGroup ? `👥 群日报预览 · ${esc(activeGroup.groupName || maskGidShort(activeGid))}` : "👤 今日个人日报预览"}${s.sendAsImage ? ` <span class="r-badge ok" style="margin-left:6px;vertical-align:middle;">图片模式</span>` : ""}</h3>
            <p class="runs-card-sub">${s.ai
              ? `完整列表（0 Token 本地生成）。发送时交给${esc(window.getAgentName())}挑近期重点总结${s.sendAsImage ? "并转成图片卡片发送" : ""}，不可用时自动发这份。`
              : `纯本地免费生成，发到${isGroup ? "当前 QQ 群" : "你个人 QQ "}的就是这份${s.sendAsImage ? "（将以图片卡片发出）" : ""}。`}</p>
          </div>
          <div class="runs-key-actions">
            <button class="runs-btn" onclick="toggleReportPreviewMode()">${showImg ? "📝 切回文字预览" : "🖼️ 预览图片效果"}</button>
            <button class="runs-btn" data-fb-key="report-copy" onclick="copyReportPreview(this)">📋 复制日报</button>
            <button class="btn-primary btn-sm" data-fb-key="report-send" ${REPORT_UI.busy ? "disabled" : ""} onclick="sendReportNow(this, ${chArg}, '${esc(activeGid)}')">
              ✉ ${REPORT_UI.busy ? "发送中..." : (isGroup ? (s.sendAsImage ? "现在发图片到本群" : "现在发送到本群") : (s.sendAsImage ? "现在发图片到个人 QQ" : "现在发送到个人 QQ"))}
            </button>
          </div>
        </div>
        ${REPORT_UI.sentBanner ? `<div class="runs-notice-info">${esc(REPORT_UI.sentBanner)}</div>` : ""}
        ${showImg
          ? `<div style="border-radius:12px;overflow:hidden;border:1px solid rgba(56,189,248,0.22);background:#0a1120;padding:10px;text-align:center;">
               <img src="${esc(imgUrl)}" alt="每日日报图片预览" style="max-width:100%;height:auto;border-radius:8px;display:block;margin:0 auto;box-shadow:0 8px 28px rgba(0,0,0,0.45);"
                    onerror="this.replaceWith(Object.assign(document.createElement('div'),{className:'mon-hint',textContent:'图片预览生成失败，请先点击右上角「↻ 刷新页面」重载后端接口，或切换文字预览。'}))" />
             </div>`
          : `<div class="report-preview">${renderReportPreviewHtml(preview.title, preview.text, preview.customHeader || "")}</div>`}
      </section>

      ${lastText ? `
        <section class="runs-card">
          <div class="runs-card-head">
            <div>
              <h3>上次发出的（${isGroup ? esc(activeGroup.groupName || maskGidShort(activeGid)) : "个人私聊"}）</h3>
              ${lastSentAt ? `<p class="runs-card-sub">${esc(fmtRelativeZh(lastSentAt))}</p>` : ""}
            </div>
            <button class="runs-btn" data-fb-key="report-copy-last" onclick="copyLastSentReport(this)">📋 复制上次日报</button>
          </div>
          <div class="report-preview">${esc(lastText)}</div>
        </section>
      ` : ""}
    `;
  }

  root.innerHTML = `
    <div class="report-page">
      <header class="runs-page-header">
        <div class="runs-breadcrumb">
          <span>活动</span>
          <span class="runs-breadcrumb-div">/</span>
          <h2>每日日报</h2>
        </div>
        <div class="runs-header-actions">
          <button class="runs-btn" data-fb-key="report-refresh" onclick="refreshReportPreview(this)" ${REPORT_UI.busy ? "disabled" : ""}>↻ 刷新预览</button>
          <button class="runs-btn" onclick="switchTab('notify')">🔔 QQ 播报设置${notifyOn || groupNotifyOn ? "（已开启）" : "（未开启）"}</button>
        </div>
      </header>

      <div class="report-body">
        <div class="report-inner">
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
            <button class="runs-btn ${!isGroup ? "primary" : ""}" style="padding:7px 14px;" onclick="switchReportChannel('personal')">
              👤 个人私聊日报
              <span class="r-badge ${personalCfg.enabled ? "ok" : ""}" style="margin-left:6px;">${personalCfg.enabled ? esc(personalCfg.at || "09:00") : "未定时"}</span>
            </button>
            <button class="runs-btn ${isGroup ? "primary" : ""}" style="padding:7px 14px;" onclick="switchReportChannel('group')">
              👥 QQ 群日报（多群独立）
              <span class="r-badge ${groupNotifyOn && enabledGroupCount > 0 ? "ok" : groupNotifyOn ? "warn" : ""}" style="margin-left:6px;">${esc(groupTabBadge)}</span>
            </button>
            <span class="mon-hint" style="margin-left:4px;">个人与每个 QQ 群的时间、游戏、内容模块、图片卡片与 AI 润色均各自独立~</span>
          </div>

          ${bodyCardsHtml}
        </div>
      </div>
    </div>
  `;
  const nextBody = root.querySelector(".report-body");
  if (nextBody && prevScroll > 0) nextBody.scrollTop = prevScroll;
  if (typeof window.sqApplyBtnFeedback === "function") window.sqApplyBtnFeedback();
};

window.switchReportChannel = (ch) => {
  REPORT_UI.channel = ch === "group" ? "group" : "personal";
  REPORT_UI.previewMode = "auto";
  REPORT_UI.copyPanelOpen = false;
  REPORT_UI.imgRev = Date.now();
  REPORT_UI.sentBanner = "";
  renderReportPage();
};

window.openGroupReportFor = (gid) => {
  REPORT_UI.channel = "group";
  REPORT_UI.selectedGroupId = String(gid || "").trim();
  REPORT_UI.previewMode = "auto";
  REPORT_UI.copyPanelOpen = false;
  REPORT_UI.imgRev = Date.now();
  REPORT_UI.sentBanner = "";
  if (typeof window.switchTab === "function") window.switchTab("report");
  renderReportPage();
};

window.selectReportGroup = (gid) => {
  REPORT_UI.selectedGroupId = String(gid || "").trim();
  REPORT_UI.previewMode = "auto";
  REPORT_UI.copyPanelOpen = false;
  REPORT_UI.copyTargets.clear();
  REPORT_UI.imgRev = Date.now();
  REPORT_UI.sentBanner = "";
  renderReportPage();
};

window.toggleReportPreviewMode = () => {
  const isGroup = REPORT_UI.channel === "group";
  const s = isGroup ? (getActiveGroupEntry()?.settings || {}) : (STATE?.report?.settings || {});
  const showingImg = REPORT_UI.previewMode === "image" || (REPORT_UI.previewMode === "auto" && Boolean(s.sendAsImage));
  REPORT_UI.previewMode = showingImg ? "text" : "image";
  if (!showingImg) REPORT_UI.imgRev = Date.now();
  renderReportPage();
};

window.saveReportPatch = async (patch, { quietToast = false, toastMsg = "日报设置已保存" } = {}) => {
  REPORT_UI.busy = true;
  try {
    const r = await api("/api/report/settings", { method: "POST", body: JSON.stringify(patch) });
    if (r.report) STATE.report = r.report;
    if (r.notify) STATE.notify = r.notify;
    REPORT_UI.imgRev = Date.now();
    if (patch?.sendAsImage === true || patch?.groupProfile?.sendAsImage === true) {
      REPORT_UI.previewMode = "auto";
    }
    renderAll();
    if (!quietToast) toast(toastMsg);
  } catch (e) {
    toast("保存失败: " + e.message, "err");
  } finally {
    REPORT_UI.busy = false;
    renderReportPage();
  }
};

window.saveCurrentReportPatch = async (patch) => {
  if (REPORT_UI.channel === "group") {
    const active = getActiveGroupEntry();
    if (!active?.groupId) return;
    return window.saveReportPatch({ groupProfile: { groupId: active.groupId, ...patch } });
  }
  return window.saveReportPatch(patch);
};

window.handleGroupReportSelectChange = (id, val) => {
  const active = getActiveGroupEntry();
  if (!active?.groupId) return;
  const gp = active.settings || {};
  if (id === "reportGroupHour" || id === "reportGroupMin") {
    const [curH, curM] = String(gp.at || "12:00").split(":");
    const nextAt = id === "reportGroupHour" ? `${val}:${curM || "00"}` : `${curH || "12"}:${val}`;
    return window.saveCurrentReportPatch({ at: nextAt });
  }
  if (id === "reportGroupSoonDays") {
    return window.saveCurrentReportPatch({ soonDays: Math.max(1, Math.min(30, Number(val) || 3)) });
  }
  if (id === "reportGroupAiModel") {
    return window.saveCurrentReportPatch({ aiModel: val });
  }
};

window.toggleReportGame = async (gid, channel = "personal") => {
  if (channel === "group") {
    const active = getActiveGroupEntry();
    if (!active?.groupId) return;
    const cur = [...(active.settings?.games || [])];
    const next = cur.includes(gid) ? cur.filter((x) => x !== gid) : [...cur, gid];
    return window.saveCurrentReportPatch({ games: next });
  }
  const cur = [...(STATE?.report?.settings?.games || [])];
  const next = cur.includes(gid) ? cur.filter((x) => x !== gid) : [...cur, gid];
  return window.saveReportPatch({ games: next });
};

window.addReportGroupFromInput = async () => {
  const gid = String(REPORT_UI.draftGroupId || "").trim();
  const gname = String(REPORT_UI.draftGroupName || "").trim();
  if (!/^\d{5,13}$/.test(gid)) {
    toast("请输入有效的 5~13 位 QQ 群号", "warn");
    return;
  }
  const list = Array.isArray(STATE?.report?.groupProfiles) ? STATE.report.groupProfiles : [];
  if (list.some((x) => x.groupId === gid)) {
    REPORT_UI.selectedGroupId = gid;
    REPORT_UI.draftGroupId = "";
    REPORT_UI.draftGroupName = "";
    renderReportPage();
    toast("该群已在配置列表中，已帮你切换过去~", "info");
    return;
  }
  REPORT_UI.selectedGroupId = gid;
  REPORT_UI.draftGroupId = "";
  REPORT_UI.draftGroupName = "";
  await window.saveReportPatch(
    { groupProfile: { groupId: gid, groupName: gname } },
    { toastMsg: `已新增群 ${gname || gid} 的独立日报配置~` }
  );
};

window.fetchSnowLumaGroupsForReport = async (btn) => {
  REPORT_UI.snowLoading = true;
  REPORT_UI.snowGroupsErr = "";
  renderReportPage();
  try {
    const r = await api("/api/notify/groups");
    if (r.ok) {
      REPORT_UI.snowGroups = Array.isArray(r.groups) ? r.groups : [];
      REPORT_UI.snowGroupsOpen = true;
      window.SQ_SNOW_GROUPS_CACHE = REPORT_UI.snowGroups;
      if (r.report) STATE.report = r.report;
      renderAll();
      toast(`已获取 ${REPORT_UI.snowGroups.length} 个本机已加入 QQ 群并自动同步群名~`, "ok");
    } else {
      REPORT_UI.snowGroups = null;
      REPORT_UI.snowGroupsErr = r.error || "获取群列表失败";
      toast(REPORT_UI.snowGroupsErr, "warn");
    }
  } catch (e) {
    REPORT_UI.snowGroups = null;
    REPORT_UI.snowGroupsErr = e.message || "获取群列表异常";
    toast(REPORT_UI.snowGroupsErr, "err");
  } finally {
    REPORT_UI.snowLoading = false;
    renderReportPage();
  }
};

window.pickSnowGroupForReport = async (gid, gname) => {
  const cleanGid = String(gid || "").trim();
  if (!/^\d{5,13}$/.test(cleanGid)) return;
  const list = Array.isArray(STATE?.report?.groupProfiles) ? STATE.report.groupProfiles : [];
  const exist = list.find((x) => x.groupId === cleanGid);
  REPORT_UI.selectedGroupId = cleanGid;
  if (exist) {
    // 若原先没有备注名则顺手补上真实群名
    if (!exist.groupName && gname) {
      await window.saveReportPatch(
        { groupProfile: { groupId: cleanGid, groupName: gname } },
        { toastMsg: `已切到群「${gname}」并同步群名~` }
      );
    } else {
      REPORT_UI.previewMode = "auto";
      REPORT_UI.imgRev = Date.now();
      renderReportPage();
      toast(`已切换到群「${exist.groupName || cleanGid}」`, "info");
    }
    return;
  }
  await window.saveReportPatch(
    { groupProfile: { groupId: cleanGid, groupName: String(gname || "").trim() } },
    { toastMsg: `已添加群「${gname || cleanGid}」并创建独立配置~` }
  );
};

window.removeReportGroup = async (gid) => {
  const cleanGid = String(gid || "").trim();
  if (!cleanGid) return;
  const entry = (STATE?.report?.groupProfiles || []).find((x) => x.groupId === cleanGid);
  const label = entry?.groupName ? `${entry.groupName}（${cleanGid}）` : cleanGid;
  if (!await window.askPanel(`确定移除 QQ 群「${label}」的独立日报配置吗？（也会同步从接收日报群号列表中移除）`)) return;
  if (REPORT_UI.selectedGroupId === cleanGid) REPORT_UI.selectedGroupId = "";
  REPORT_UI.copyPanelOpen = false;
  REPORT_UI.copyTargets.clear();
  await window.saveReportPatch(
    { removeGroupProfile: cleanGid },
    { toastMsg: `已移除群「${label}」的日报配置` }
  );
};

window.toggleCopyGroupPanel = () => {
  REPORT_UI.copyPanelOpen = !REPORT_UI.copyPanelOpen;
  if (REPORT_UI.copyPanelOpen) REPORT_UI.copyTargets.clear();
  renderReportPage();
};

window.toggleCopyTargetGroup = (gid) => {
  if (REPORT_UI.copyTargets.has(gid)) REPORT_UI.copyTargets.delete(gid);
  else REPORT_UI.copyTargets.add(gid);
  renderReportPage();
};

window.applyCopyGroupConfig = async () => {
  const active = getActiveGroupEntry();
  const toIds = Array.from(REPORT_UI.copyTargets);
  if (!active?.groupId || !toIds.length) return;
  REPORT_UI.copyPanelOpen = false;
  REPORT_UI.copyTargets.clear();
  await window.saveReportPatch(
    { copyGroupProfile: { fromGroupId: active.groupId, toGroupIds: toIds } },
    { toastMsg: `已将当前群配置复制到 ${toIds.length} 个目标群~` }
  );
};

window.refreshReportPreview = async (btn) => {
  await window.sqWithBtn(
    btn || "report-refresh",
    { fbKey: "report-refresh", busyLabel: "刷新中...", okLabel: "✓ 已刷新", okToast: "今日日报预览已刷新~" },
    async () => {
      const r = await api("/api/report");
      STATE.report = r.report;
      REPORT_UI.imgRev = Date.now();
      renderReportPage();
    }
  );
};

window.copyReportPreview = async (btn) => {
  const isGroup = REPORT_UI.channel === "group";
  const pv = isGroup ? (getActiveGroupEntry()?.preview || {}) : (STATE?.report?.preview || {});
  const full = pv.fullMessage || (pv.title || pv.text ? `${pv.title || "今日活动日报"}\n\n${pv.text || ""}`.trim() : "");
  await window.sqCopyText(full, btn, {
    fbKey: "report-copy",
    okLabel: "✓ 已复制日报",
    okToast: `已复制${isGroup ? "当前群" : "个人"}完整日报到剪贴板~`
  });
};

window.copyLastSentReport = async (btn) => {
  const isGroup = REPORT_UI.channel === "group";
  const txt = isGroup ? (getActiveGroupEntry()?.lastText || "") : (STATE?.report?.lastText || "");
  await window.sqCopyText(txt, btn, {
    fbKey: "report-copy-last",
    okLabel: "✓ 已复制",
    okToast: "已复制上次发出的日报~"
  });
};

window.sendReportNow = async (btn, target = "personal", groupId = "") => {
  const ch = target === "group" ? "group" : "personal";
  const gid = ch === "group" ? String(groupId || getActiveGroupEntry()?.groupId || "").trim() : "";
  REPORT_UI.busy = true;
  REPORT_UI.sentBanner = "";
  renderReportPage();
  window.sqFlashBtn(btn || "report-send", { state: "busy", label: "发送中...", fbKey: "report-send" });
  try {
    const r = await api("/api/report/send", {
      method: "POST",
      body: JSON.stringify({ refreshFirst: true, target: ch, groupId: gid })
    });
    if (r.overview) STATE.report = r.overview;
    if (r.calendar) STATE.calendar = r.calendar;
    REPORT_UI.sentBanner = r.message || (r.ok ? "日报已发出~" : "发送未成功");
    REPORT_UI.busy = false;
    renderAll();
    window.sqFlashBtn("report-send", {
      state: r.ok ? "ok" : "err",
      label: r.ok ? "✓ 已发出" : "✗ 未发出",
      ms: 2200,
      fbKey: "report-send"
    });
    toast(REPORT_UI.sentBanner, r.ok ? "ok" : "warn");
  } catch (e) {
    REPORT_UI.sentBanner = "发送异常：" + e.message;
    REPORT_UI.busy = false;
    renderReportPage();
    window.sqFlashBtn("report-send", { state: "err", label: "✗ 发送失败", ms: 2200, fbKey: "report-send" });
    toast(REPORT_UI.sentBanner, "err");
  }
};

window.sendAllGroupReportsNow = async (btn) => {
  const count = (STATE?.report?.groupProfiles || []).length;
  if (!count) return;
  if (!await window.askPanel(`确定按各自独立配置向全部 ${count} 个 QQ 群立即发送今日日报吗？`)) return;
  REPORT_UI.busy = true;
  REPORT_UI.sentBanner = "";
  renderReportPage();
  window.sqFlashBtn(btn || "report-send-all-groups", { state: "busy", label: "逐群发送中...", fbKey: "report-send-all-groups" });
  try {
    const r = await api("/api/report/send", {
      method: "POST",
      body: JSON.stringify({ refreshFirst: true, target: "group", groupId: "" })
    });
    if (r.overview) STATE.report = r.overview;
    if (r.calendar) STATE.calendar = r.calendar;
    REPORT_UI.sentBanner = r.message || (r.ok ? "全部群日报已发出~" : "发送未成功");
    REPORT_UI.busy = false;
    renderAll();
    window.sqFlashBtn("report-send-all-groups", {
      state: r.ok ? "ok" : "err",
      label: r.ok ? "✓ 已发全部群" : "✗ 未全部发出",
      ms: 2200,
      fbKey: "report-send-all-groups"
    });
    toast(REPORT_UI.sentBanner, r.ok ? "ok" : "warn");
  } catch (e) {
    REPORT_UI.sentBanner = "群发异常：" + e.message;
    REPORT_UI.busy = false;
    renderReportPage();
    window.sqFlashBtn("report-send-all-groups", { state: "err", label: "✗ 发送失败", ms: 2200, fbKey: "report-send-all-groups" });
    toast(REPORT_UI.sentBanner, "err");
  }
};
