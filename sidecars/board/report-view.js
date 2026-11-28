// ==================== 每日活动日报页（1:1 还原原版 ReportPage.tsx + 下拉时间 + 1天紧急红标 + 独立总结模型） ====================

const REPORT_UI = {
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
      group: "已挂载自定义模型（OFM）",
      tag: "OFM",
      tagKind: "is-custom"
    }))
  ];
  if (curModel && !opts.some((o) => o.value === curModel)) {
    opts.push({ value: curModel, label: curModel, group: "当前已配置" });
  }
  return opts;
}

function renderReportPreviewHtml(title, text) {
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
  return `<span class="rp-title">${esc(title)}</span>${formatted}`;
}

window.renderReportPage = function renderReportPage() {
  const root = document.getElementById("panel-report");
  if (!root || !STATE) return;

  const ov = STATE.report || {
    settings: { enabled: false, ai: false, aiModel: "", oneDayAlert: true, at: "09:00", soonDays: 3, games: [] },
    preview: { title: "今日活动日报", text: "", urgentCount: 0, criticalCount: 0 },
    next: 0,
    lastSentAt: 0,
    lastResult: "",
    lastText: ""
  };
  const s = ov.settings || {};
  const preview = ov.preview || { title: "今日活动日报", text: "", urgentCount: 0, criticalCount: 0 };
  const games = STATE.calendar?.games || [];
  const selectedSet = new Set(s.games || []);
  const [curHour, curMin] = String(s.at || "09:00").split(":");

  // 更新顶栏角标（优先显示 1 天内红色紧急数）
  const cntEl = document.getElementById("cntReport");
  if (cntEl) {
    if (s.oneDayAlert !== false && preview.criticalCount > 0) {
      cntEl.textContent = `1天内 ${preview.criticalCount}`;
      cntEl.className = "pill pill-danger";
    } else if (preview.urgentCount > 0) {
      cntEl.textContent = `快结束 ${preview.urgentCount}`;
      cntEl.className = "pill pill-pink";
    } else if (s.enabled) {
      cntEl.textContent = s.at || "09:00";
      cntEl.className = "pill pill-mint";
    } else {
      cntEl.textContent = "未开启";
      cntEl.className = "pill";
    }
  }

  const lastSentStr = ov.lastSentAt ? `上次：${fmtRelativeZh(ov.lastSentAt)}。` : "还没发过。";
  const lastResStr = ov.lastResult ? ` ${ov.lastResult}。` : "";
  const nextStr = s.enabled && ov.next
    ? ` 下一次：${new Date(ov.next).toLocaleString("zh-CN", { hour12: false, month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}。`
    : "";

  const notifyOn = Boolean(STATE.notify?.enabled);
  const modelOpts = buildReportModelOptions(s.aiModel || "");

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
          <button class="runs-btn" onclick="switchTab('notify')">🔔 QQ 播报设置${notifyOn ? "（已开启）" : "（未开启）"}</button>
        </div>
      </header>

      <div class="report-body">
        <div class="report-inner">
          <section class="runs-card">
            <div class="runs-card-head">
              <div>
                <h3>每日日报</h3>
                <p class="runs-card-sub">每天先自动刷新一遍 SRA 数据站，再把各游戏的限时活动、商店剩余天数和未勾待办整理后直接发到你 QQ。</p>
              </div>
              <span class="r-badge ${s.enabled ? "ok" : ""}">${s.enabled ? "已开启" : "未开启"}</span>
            </div>

            <label class="mon-check">
              <input type="checkbox" ${s.enabled ? "checked" : ""} ${REPORT_UI.busy ? "disabled" : ""}
                     onchange="saveReportPatch({ enabled: this.checked })" />
              <span>每天定时发送</span>
            </label>

            <label class="mon-check">
              <input type="checkbox" ${s.oneDayAlert !== false ? "checked" : ""} ${REPORT_UI.busy ? "disabled" : ""}
                     onchange="saveReportPatch({ oneDayAlert: this.checked })" />
              <span>开启「剩余 1 天紧急通知」<span class="mon-hint">（在「快结束」基础上，剩余 ≤ 1 天的活动正文红色高亮并置顶紧急提醒）</span></span>
            </label>

            <div class="report-sub-box">
              <label class="mon-check">
                <input type="checkbox" ${s.ai ? "checked" : ""} ${REPORT_UI.busy ? "disabled" : ""}
                       onchange="saveReportPatch({ ai: this.checked })" />
                <span>用${esc(window.getAgentName())}总结，只说近期的事（刚开始、快结束、即将开始）；不可用时自动发下面的免费完整列表</span>
              </label>
              <div class="report-field" style="max-width:440px;">
                <span class="report-field-title">${esc(window.getAgentName())}总结专用模型${s.ai ? "" : "（勾选上方后生效）"}</span>
                ${typeof window.renderSqSelectHtml === "function"
                  ? window.renderSqSelectHtml("reportAiModel", {
                      value: s.aiModel || "",
                      options: modelOpts,
                      searchable: true,
                      searchPlaceholder: "搜索日报总结用的具体模型..."
                    })
                  : ""}
              </div>
            </div>

            <div class="report-field-row">
              <div class="report-field">
                <span class="report-field-title">发送时间（下拉选择）</span>
                <div class="report-time-pair">
                  ${typeof window.renderSqSelectHtml === "function"
                    ? window.renderSqSelectHtml("reportHour", {
                        value: curHour || "09",
                        options: HOUR_OPTIONS,
                        searchable: false
                      })
                    : ""}
                  <span class="report-time-sep">:</span>
                  ${typeof window.renderSqSelectHtml === "function"
                    ? window.renderSqSelectHtml("reportMin", {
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
                    ? window.renderSqSelectHtml("reportSoonDays", { value: curDays, options: opts, searchable: false })
                    : "";
                })()}
              </div>
            </div>

            <div>
              <div class="report-field-title" style="margin-bottom:7px;">包括的游戏（都不选就是全部）</div>
              <div class="chip-row">
                ${games.map((g) => {
                  const on = selectedSet.has(g.id);
                  return `<button type="button" class="chip-btn ${on ? "active" : ""}" ${REPORT_UI.busy ? "disabled" : ""} onclick="toggleReportGame('${esc(g.id)}')">${esc(g.name)}</button>`;
                }).join("")}
              </div>
            </div>

            <div class="mon-hint">
              ${esc(lastSentStr + lastResStr + nextStr)}
              <button class="runs-link-btn" style="margin-left:6px;" onclick="switchTab('notify')">QQ 播报连接 →</button>
            </div>
          </section>

          <section class="runs-card">
            <div class="runs-card-head">
              <div>
                <h3>今天的日报</h3>
                <p class="runs-card-sub">${s.ai ? `完整列表（0 Token 本地生成）。发送时交给${esc(window.getAgentName())}挑近期重点总结，不可用时自动发这份。` : "纯本地免费生成，发到你 QQ 的就是这份。"}</p>
              </div>
              <div class="runs-key-actions">
                <button class="runs-btn" data-fb-key="report-copy" onclick="copyReportPreview(this)">📋 复制日报</button>
                <button class="btn-primary btn-sm" data-fb-key="report-send" ${REPORT_UI.busy ? "disabled" : ""} onclick="sendReportNow(this)">✉ ${REPORT_UI.busy ? "发送中..." : "现在发送到 QQ"}</button>
              </div>
            </div>
            ${REPORT_UI.sentBanner ? `<div class="runs-notice-info">${esc(REPORT_UI.sentBanner)}</div>` : ""}
            <div class="report-preview">${renderReportPreviewHtml(preview.title, preview.text)}</div>
          </section>

          ${ov.lastText ? `
            <section class="runs-card">
              <div class="runs-card-head">
                <div>
                  <h3>上次发出的</h3>
                  ${ov.lastSentAt ? `<p class="runs-card-sub">${esc(fmtRelativeZh(ov.lastSentAt))}</p>` : ""}
                </div>
                <button class="runs-btn" data-fb-key="report-copy-last" onclick="copyLastSentReport(this)">📋 复制上次日报</button>
              </div>
              <div class="report-preview">${esc(ov.lastText)}</div>
            </section>
          ` : ""}
        </div>
      </div>
    </div>
  `;
  if (typeof window.sqApplyBtnFeedback === "function") window.sqApplyBtnFeedback();
};

window.saveReportPatch = async (patch) => {
  REPORT_UI.busy = true;
  try {
    const r = await api("/api/report/settings", { method: "POST", body: JSON.stringify(patch) });
    STATE.report = r.report;
    renderAll();
    toast("日报设置已保存");
  } catch (e) {
    toast("保存失败: " + e.message);
  } finally {
    REPORT_UI.busy = false;
    renderReportPage();
  }
};

window.toggleReportGame = async (gid) => {
  const cur = [...(STATE?.report?.settings?.games || [])];
  const next = cur.includes(gid) ? cur.filter((x) => x !== gid) : [...cur, gid];
  await saveReportPatch({ games: next });
};

window.refreshReportPreview = async (btn) => {
  await window.sqWithBtn(
    btn || "report-refresh",
    { fbKey: "report-refresh", busyLabel: "刷新中...", okLabel: "✓ 已刷新", okToast: "今日日报预览已刷新~" },
    async () => {
      const r = await api("/api/report");
      STATE.report = r.report;
      renderReportPage();
    }
  );
};

window.copyReportPreview = async (btn) => {
  const pv = STATE?.report?.preview || {};
  const full = pv.fullMessage || (pv.title || pv.text ? `${pv.title || "今日活动日报"}\n\n${pv.text || ""}`.trim() : "");
  await window.sqCopyText(full, btn, {
    fbKey: "report-copy",
    okLabel: "✓ 已复制日报",
    okToast: "已复制完整日报到剪贴板~"
  });
};

window.copyLastSentReport = async (btn) => {
  const txt = STATE?.report?.lastText || "";
  await window.sqCopyText(txt, btn, {
    fbKey: "report-copy-last",
    okLabel: "✓ 已复制",
    okToast: "已复制上次发出的日报~"
  });
};

window.sendReportNow = async (btn) => {
  REPORT_UI.busy = true;
  REPORT_UI.sentBanner = "";
  renderReportPage();
  window.sqFlashBtn(btn || "report-send", { state: "busy", label: "发送中...", fbKey: "report-send" });
  try {
    const r = await api("/api/report/send", { method: "POST", body: JSON.stringify({ refreshFirst: true }) });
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
