// ==================== 每日活动日报页（支持「个人私聊日报」与「QQ 群日报」独立内容、时间与定时调度） ====================

const REPORT_UI = {
  channel: "personal", // personal | group
  previewMode: "auto", // auto | text | image
  imgRev: Date.now(),
  busy: false,
  sentBanner: ""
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

function renderReportPreviewHtml(title, text, customHeader = "") {
  const lines = String(text || "").split("\n");
  const formatted = lines.map((line) => {
    if (line.startsWith("【🔴")) {
      return `<span class="rp-critical-head">${esc(line)}</span>`;
    }
    if (line.startsWith("【") && line.endsWith("】")) {
      return `<span class="rp-game">${esc(line)}</span>`;
    }
    if (line.includes("🔴")) {
      return `<span class="rp-critical">${esc(line)}</span>`;
    }
    if (line.includes("⚠")) {
      return `<span class="rp-warn">${esc(line)}</span>`;
    }
    return esc(line);
  }).join("\n");
  const headerLine = customHeader ? `<span class="rp-warn" style="display:block;margin-bottom:4px;">${esc(customHeader)}</span>` : "";
  return `${headerLine}<span class="rp-title">${esc(title)}</span>${formatted}`;
}

window.switchReportChannel = (ch) => {
  REPORT_UI.channel = ch === "group" ? "group" : "personal";
  REPORT_UI.previewMode = "auto";
  REPORT_UI.imgRev = Date.now();
  REPORT_UI.sentBanner = "";
  renderReportPage();
};

window.toggleReportPreviewMode = () => {
  const isGroup = REPORT_UI.channel === "group";
  const s = isGroup ? (STATE?.report?.settings?.group || {}) : (STATE?.report?.settings || {});
  const showingImg = REPORT_UI.previewMode === "image" || (REPORT_UI.previewMode === "auto" && Boolean(s.sendAsImage));
  REPORT_UI.previewMode = showingImg ? "text" : "image";
  if (!showingImg) REPORT_UI.imgRev = Date.now();
  renderReportPage();
};

window.renderReportPage = function renderReportPage() {
  const root = document.getElementById("panel-report");
  if (!root || !STATE) return;

  const prevScroll = root.querySelector(".report-body")?.scrollTop || 0;
  const ov = STATE.report || {
    settings: {
      enabled: false,
      ai: false,
      aiModel: "",
      oneDayAlert: true,
      at: "09:00",
      soonDays: 3,
      games: [],
      group: { enabled: false, ai: false, aiModel: "", oneDayAlert: true, at: "12:00", soonDays: 3, games: [] }
    },
    preview: { title: "今日活动日报", text: "", urgentCount: 0, criticalCount: 0 },
    groupPreview: { title: "今日二游活动群日报", text: "", urgentCount: 0, criticalCount: 0 },
    next: 0,
    groupNext: 0,
    lastSentAt: 0,
    lastResult: "",
    lastText: "",
    groupLastSentAt: 0,
    groupLastResult: "",
    groupLastText: ""
  };

  const fullSettings = ov.settings || {};
  const personalCfg = fullSettings;
  const groupCfg = fullSettings.group || { enabled: false, at: "12:00", soonDays: 3, oneDayAlert: true, games: [], includeTodo: false, ignorePersonalDone: true };
  const isGroup = REPORT_UI.channel === "group";
  const s = isGroup ? groupCfg : personalCfg;
  const preview = isGroup
    ? (ov.groupPreview || { title: "今日二游活动群日报", text: "", urgentCount: 0, criticalCount: 0 })
    : (ov.preview || { title: "今日活动日报", text: "", urgentCount: 0, criticalCount: 0 });
  const nextTs = isGroup ? (ov.groupNext || 0) : (ov.next || 0);
  const lastSentAt = isGroup ? (ov.groupLastSentAt || 0) : (ov.lastSentAt || 0);
  const lastResult = isGroup ? (ov.groupLastResult || "") : (ov.lastResult || "");
  const lastText = isGroup ? (ov.groupLastText || "") : (ov.lastText || "");

  const games = STATE.calendar?.games || [];
  const selectedSet = new Set(s.games || []);
  const [curHour, curMin] = String(s.at || (isGroup ? "12:00" : "09:00")).split(":");

  // 更新顶栏角标（优先显示个人 1 天内红色紧急数）
  const pPreview = ov.preview || { urgentCount: 0, criticalCount: 0 };
  const cntEl = document.getElementById("cntReport");
  if (cntEl) {
    if (personalCfg.oneDayAlert !== false && pPreview.criticalCount > 0) {
      cntEl.textContent = `1天内 ${pPreview.criticalCount}`;
      cntEl.className = "pill pill-danger";
    } else if (pPreview.urgentCount > 0) {
      cntEl.textContent = `快结束 ${pPreview.urgentCount}`;
      cntEl.className = "pill pill-pink";
    } else if (personalCfg.enabled || groupCfg.enabled) {
      cntEl.textContent = personalCfg.enabled ? (personalCfg.at || "09:00") : `群 ${groupCfg.at || "12:00"}`;
      cntEl.className = "pill pill-mint";
    } else {
      cntEl.textContent = "未开启";
      cntEl.className = "pill";
    }
  }

  const lastSentStr = lastSentAt ? `上次：${fmtRelativeZh(lastSentAt)}。` : "还没发过。";
  const lastResStr = lastResult ? ` ${lastResult}。` : "";
  const nextStr = s.enabled && nextTs
    ? ` 下一次：${new Date(nextTs).toLocaleString("zh-CN", { hour12: false, month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}。`
    : "";

  const notifyOn = Boolean(STATE.notify?.enabled);
  const groupNotifyOn = Boolean(STATE.notify?.groupReportEnabled);
  const groupIds = Array.isArray(STATE.notify?.groupIds) ? STATE.notify.groupIds : [];
  const modelOpts = buildReportModelOptions(s.aiModel || "");
  const selPrefix = isGroup ? "reportGroup" : "report";
  const chArg = isGroup ? "'group'" : "'personal'";

  const groupGuardHint = isGroup && (!groupNotifyOn || groupIds.length === 0)
    ? `
      <div class="runs-notice-info" style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;border-color:rgba(250,204,21,0.4);background:rgba(250,204,21,0.08);">
        <span>⚠ ${!groupNotifyOn ? "尚未开启「对 QQ 群发送日报」总开关" : "尚未填写接收群日报的 QQ 群号"}，开启并填写群号后才会实际推送到群里。</span>
        <button class="runs-btn primary" style="padding:3px 10px;font-size:12px;" onclick="switchTab('notify')">前往 QQ 与设置配置 →</button>
      </div>
    `
    : (isGroup
      ? `<div class="mon-hint">当前已启用对群发日报，目标群（${groupIds.length} 个）：<code>${esc(groupIds.join(", "))}</code> <button class="runs-link-btn" onclick="switchTab('notify')">修改群号 →</button></div>`
      : "");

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
              👥 QQ 群日报
              <span class="r-badge ${groupNotifyOn && groupCfg.enabled ? "ok" : groupNotifyOn ? "warn" : ""}" style="margin-left:6px;">${!groupNotifyOn ? "未启群发" : groupCfg.enabled ? esc(groupCfg.at || "12:00") : "未定时"}</span>
            </button>
            <span class="mon-hint" style="margin-left:4px;">个人与群的发送时间、游戏范围、内容模块与 AI 润色均完全独立配置~</span>
          </div>

          <section class="runs-card">
            <div class="runs-card-head">
              <div>
                <h3>${isGroup ? "👥 QQ 群每日日报设置" : "👤 个人私聊每日日报设置"}</h3>
                <p class="runs-card-sub">${isGroup
                  ? "可单独定制发给 QQ 群的活动内容、游戏清单与每日播报时间（默认隐藏私人待办进度，且不因你已打勾而隐藏群友的活动）。"
                  : "每天自动刷新一遍活动数据，把各游戏的限时活动、商店剩余天数和个人未勾待办整理后直接发到你的个人 QQ。"}</p>
              </div>
              <span class="r-badge ${s.enabled ? "ok" : ""}">${s.enabled ? "定时已开启" : "未开启定时"}</span>
            </div>

            ${groupGuardHint}

            <label class="mon-check">
              <input type="checkbox" ${s.enabled ? "checked" : ""} ${REPORT_UI.busy ? "disabled" : ""}
                     onchange="saveReportChannelPatch(${chArg}, { enabled: this.checked })" />
              <span>每天定时发送到${isGroup ? "已配置的 QQ 群" : "个人 QQ"}</span>
            </label>

            <label class="mon-check">
              <input type="checkbox" ${s.oneDayAlert !== false ? "checked" : ""} ${REPORT_UI.busy ? "disabled" : ""}
                     onchange="saveReportChannelPatch(${chArg}, { oneDayAlert: this.checked })" />
              <span>开启「剩余 1 天紧急通知」<span class="mon-hint">（剩余 ≤ 1 天的活动红色高亮并置顶紧急提醒）</span></span>
            </label>

            <label class="mon-check">
              <input type="checkbox" ${s.sendAsImage ? "checked" : ""} ${REPORT_UI.busy ? "disabled" : ""}
                     onchange="saveReportChannelPatch(${chArg}, { sendAsImage: this.checked })" />
              <span>🖼️ 使用图片卡片方式发送<span class="mon-hint">（活动较多时自动生成紧凑深色长图发出，避免长文字刷屏；渲染异常时自动回退文字）</span></span>
            </label>

            <div class="report-field-row">
              <div class="report-field">
                <span class="report-field-title">${isGroup ? "群日报" : "个人日报"}发送时间（独立定时）</span>
                <div class="report-time-pair">
                  ${typeof window.renderSqSelectHtml === "function"
                    ? window.renderSqSelectHtml(`${selPrefix}Hour`, {
                        value: curHour || (isGroup ? "12" : "09"),
                        options: HOUR_OPTIONS,
                        searchable: false
                      })
                    : ""}
                  <span class="report-time-sep">:</span>
                  ${typeof window.renderSqSelectHtml === "function"
                    ? window.renderSqSelectHtml(`${selPrefix}Min`, {
                        value: curMin || "00",
                        options: MINUTE_OPTIONS,
                        searchable: true,
                        searchPlaceholder: "搜分钟..."
                      })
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
              <div class="report-field-title" style="margin-bottom:4px;">📋 ${isGroup ? "群日报" : "个人日报"}包含的内容模块</div>
              <label class="mon-check">
                <input type="checkbox" ${s.includeNormal !== false ? "checked" : ""} ${REPORT_UI.busy ? "disabled" : ""}
                       onchange="saveReportChannelPatch(${chArg}, { includeNormal: this.checked })" />
                <span>包含进行中的常规活动<span class="mon-hint">（取消勾选则只播报「快结束 / 1天紧急 / 即将开始」的精简提醒）</span></span>
              </label>
              <label class="mon-check">
                <input type="checkbox" ${s.includeUpcoming !== false ? "checked" : ""} ${REPORT_UI.busy ? "disabled" : ""}
                       onchange="saveReportChannelPatch(${chArg}, { includeUpcoming: this.checked })" />
                <span>包含即将开始的活动（14 天内开启）</span>
              </label>
              <label class="mon-check">
                <input type="checkbox" ${s.includeLongTerm !== false ? "checked" : ""} ${REPORT_UI.busy ? "disabled" : ""}
                       onchange="saveReportChannelPatch(${chArg}, { includeLongTerm: this.checked })" />
                <span>包含长期活动汇总（剩余 45 天以上）</span>
              </label>
              <label class="mon-check">
                <input type="checkbox" ${s.includeTodo ? "checked" : ""} ${REPORT_UI.busy ? "disabled" : ""}
                       onchange="saveReportChannelPatch(${chArg}, { includeTodo: this.checked })" />
                <span>附带个人待办进度 <code>[待办 x/y]</code><span class="mon-hint">（个人默认开，群日报建议关闭以防暴露私人进度）</span></span>
              </label>
              <label class="mon-check">
                <input type="checkbox" ${s.ignorePersonalDone ? "checked" : ""} ${REPORT_UI.busy ? "disabled" : ""}
                       onchange="saveReportChannelPatch(${chArg}, { ignorePersonalDone: this.checked })" />
                <span>不隐藏我已打勾完成的活动<span class="mon-hint">（群日报默认开启，避免你做完活动后群友看不到提醒）</span></span>
              </label>
              <div class="report-field" style="max-width:520px;margin-top:4px;">
                <span class="report-field-title">自定义开场白 / 抬头（可选，留空不加）</span>
                <input type="text" class="report-input" value="${esc(s.customHeader || "")}" maxlength="160"
                       placeholder="${isGroup ? "例如：各位早安，今日二游活动速报来啦~" : "例如：今天的活动提醒来啦~"}"
                       onchange="saveReportChannelPatch(${chArg}, { customHeader: this.value })" />
              </div>
            </div>

            <div class="report-sub-box">
              <label class="mon-check">
                <input type="checkbox" ${s.ai ? "checked" : ""} ${REPORT_UI.busy ? "disabled" : ""}
                       onchange="saveReportChannelPatch(${chArg}, { ai: this.checked })" />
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
              <div class="report-field-title" style="margin-bottom:7px;">${isGroup ? "发到群里的游戏" : "个人日报包括的游戏"}（都不选就是全部）</div>
              <div class="chip-row">
                ${games.map((g) => {
                  const on = selectedSet.has(g.id);
                  return `<button type="button" class="chip-btn ${on ? "active" : ""}" ${REPORT_UI.busy ? "disabled" : ""} onclick="toggleReportGame('${esc(g.id)}', ${chArg})">${esc(g.name)}</button>`;
                }).join("")}
              </div>
            </div>

            <div class="mon-hint">
              ${esc(lastSentStr + lastResStr + nextStr)}
              <button class="runs-link-btn" style="margin-left:6px;" onclick="switchTab('notify')">QQ 播报与群号设置 →</button>
            </div>
          </section>

          ${(() => {
            const showImg = REPORT_UI.previewMode === "image" || (REPORT_UI.previewMode === "auto" && Boolean(s.sendAsImage));
            const imgQs = `target=${isGroup ? "group" : "personal"}&t=${REPORT_UI.imgRev}${typeof URL_TOKEN !== "undefined" && URL_TOKEN ? `&token=${encodeURIComponent(URL_TOKEN)}` : ""}`;
            const imgUrl = `/api/report/preview-image?${imgQs}`;
            return `
          <section class="runs-card">
            <div class="runs-card-head">
              <div>
                <h3>${isGroup ? "👥 今日 QQ 群日报预览" : "👤 今日个人日报预览"}${s.sendAsImage ? ` <span class="r-badge ok" style="margin-left:6px;vertical-align:middle;">图片模式</span>` : ""}</h3>
                <p class="runs-card-sub">${s.ai
                  ? `完整列表（0 Token 本地生成）。发送时交给${esc(window.getAgentName())}挑近期重点总结${s.sendAsImage ? "并转成图片卡片发送" : ""}，不可用时自动发这份。`
                  : `纯本地免费生成，发到${isGroup ? " QQ 群" : "你个人 QQ "}的就是这份${s.sendAsImage ? "（将以右侧图片卡片发出）" : ""}。`}</p>
              </div>
              <div class="runs-key-actions">
                <button class="runs-btn" onclick="toggleReportPreviewMode()">${showImg ? "📝 切回文字预览" : "🖼️ 预览图片效果"}</button>
                <button class="runs-btn" data-fb-key="report-copy" onclick="copyReportPreview(this)">📋 复制日报</button>
                <button class="btn-primary btn-sm" data-fb-key="report-send" ${REPORT_UI.busy ? "disabled" : ""} onclick="sendReportNow(this, ${chArg})">✉ ${REPORT_UI.busy ? "发送中..." : (isGroup ? (s.sendAsImage ? "现在发图片到 QQ 群" : "现在发送到 QQ 群") : (s.sendAsImage ? "现在发图片到个人 QQ" : "现在发送到个人 QQ"))}</button>
              </div>
            </div>
            ${REPORT_UI.sentBanner ? `<div class="runs-notice-info">${esc(REPORT_UI.sentBanner)}</div>` : ""}
            ${showImg
              ? `<div style="border-radius:12px;overflow:hidden;border:1px solid rgba(56,189,248,0.22);background:#0a1120;padding:10px;text-align:center;">
                   <img src="${esc(imgUrl)}" alt="每日日报图片预览" style="max-width:100%;height:auto;border-radius:8px;display:block;margin:0 auto;box-shadow:0 8px 28px rgba(0,0,0,0.45);"
                        onerror="this.replaceWith(Object.assign(document.createElement('div'),{className:'mon-hint',textContent:'图片预览生成失败，请先点击右上角「↻ 刷新页面」重载后端接口，或切换文字预览。'}))" />
                 </div>`
              : `<div class="report-preview">${renderReportPreviewHtml(preview.title, preview.text, preview.customHeader || "")}</div>`}
          </section>`;
          })()}

          ${lastText ? `
            <section class="runs-card">
              <div class="runs-card-head">
                <div>
                  <h3>上次发出的（${isGroup ? "QQ 群" : "个人私聊"}）</h3>
                  ${lastSentAt ? `<p class="runs-card-sub">${esc(fmtRelativeZh(lastSentAt))}</p>` : ""}
                </div>
                <button class="runs-btn" data-fb-key="report-copy-last" onclick="copyLastSentReport(this)">📋 复制上次日报</button>
              </div>
              <div class="report-preview">${esc(lastText)}</div>
            </section>
          ` : ""}
        </div>
      </div>
    </div>
  `;
  const nextBody = root.querySelector(".report-body");
  if (nextBody && prevScroll > 0) nextBody.scrollTop = prevScroll;
  if (typeof window.sqApplyBtnFeedback === "function") window.sqApplyBtnFeedback();
};

window.saveReportPatch = async (patch) => {
  REPORT_UI.busy = true;
  try {
    const r = await api("/api/report/settings", { method: "POST", body: JSON.stringify(patch) });
    STATE.report = r.report;
    REPORT_UI.imgRev = Date.now();
    if (patch?.sendAsImage === true || patch?.group?.sendAsImage === true) {
      REPORT_UI.previewMode = "auto";
    }
    renderAll();
    toast("日报设置已保存");
  } catch (e) {
    toast("保存失败: " + e.message);
  } finally {
    REPORT_UI.busy = false;
    renderReportPage();
  }
};

window.saveReportChannelPatch = async (channel, patch) => {
  if (channel === "group") {
    return window.saveReportPatch({ group: patch });
  }
  return window.saveReportPatch(patch);
};

window.toggleReportGame = async (gid, channel = "personal") => {
  const cur = channel === "group"
    ? [...(STATE?.report?.settings?.group?.games || [])]
    : [...(STATE?.report?.settings?.games || [])];
  const next = cur.includes(gid) ? cur.filter((x) => x !== gid) : [...cur, gid];
  await window.saveReportChannelPatch(channel, { games: next });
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
  const pv = isGroup ? (STATE?.report?.groupPreview || {}) : (STATE?.report?.preview || {});
  const full = pv.fullMessage || (pv.title || pv.text ? `${pv.title || "今日活动日报"}\n\n${pv.text || ""}`.trim() : "");
  await window.sqCopyText(full, btn, {
    fbKey: "report-copy",
    okLabel: "✓ 已复制日报",
    okToast: `已复制${isGroup ? "群" : "个人"}完整日报到剪贴板~`
  });
};

window.copyLastSentReport = async (btn) => {
  const isGroup = REPORT_UI.channel === "group";
  const txt = isGroup ? (STATE?.report?.groupLastText || "") : (STATE?.report?.lastText || "");
  await window.sqCopyText(txt, btn, {
    fbKey: "report-copy-last",
    okLabel: "✓ 已复制",
    okToast: "已复制上次发出的日报~"
  });
};

window.sendReportNow = async (btn, target = "personal") => {
  const ch = target === "group" ? "group" : "personal";
  REPORT_UI.busy = true;
  REPORT_UI.sentBanner = "";
  renderReportPage();
  window.sqFlashBtn(btn || "report-send", { state: "busy", label: "发送中...", fbKey: "report-send" });
  try {
    const r = await api("/api/report/send", {
      method: "POST",
      body: JSON.stringify({ refreshFirst: true, target: ch })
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
