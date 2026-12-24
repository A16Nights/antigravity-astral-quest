const URL_PARAMS = new URLSearchParams(location.search);
const URL_TOKEN = URL_PARAMS.get("token") || "";

let STATE = null;

// ==================== 全站滚动位置保护与轮询变更指纹 ====================
const SQ_SCROLL_SELECTORS = [
  ".cal-main",
  "#calGameNav",
  "#panel-board .runs-list",
  "#panel-board .runs-detail",
  "#panel-board .runs-log-box",
  "#panel-board .plan-main",
  "#panel-board .plan-side",
  "#panel-board .plan-body",
  "#panel-board .wf-studio",
  "#panel-board .wf-palette",
  "#panel-board .wf-crop-stage",
  "#panel-board .eng-task-list",
  "#panel-runs .runs-list",
  "#panel-runs .runs-detail",
  "#panel-runs #runsLogScrollBox",
  "#panel-report .report-body",
  "#panel-notify",
  "#actDetailModal .ad-cols"
];

let SQ_USER_SCROLL_SEQ = 0;
let SQ_PRESERVE_DEPTH = 0;
["wheel", "touchstart", "pointerdown", "keydown"].forEach((ev) => {
  window.addEventListener(ev, () => { SQ_USER_SCROLL_SEQ += 1; }, { passive: true, capture: true });
});

window.sqCaptureScrollState = function sqCaptureScrollState() {
  const items = [];
  for (const sel of SQ_SCROLL_SELECTORS) {
    const el = document.querySelector(sel);
    if (!el) continue;
    items.push({ sel, top: el.scrollTop || 0, left: el.scrollLeft || 0 });
  }
  return {
    winX: window.scrollX || document.documentElement.scrollLeft || 0,
    winY: window.scrollY || document.documentElement.scrollTop || 0,
    items
  };
};

window.sqRestoreScrollState = function sqRestoreScrollState(snap, opts = {}) {
  if (!snap) return;
  const resetSet = new Set(Array.isArray(opts.resetSelectors) ? opts.resetSelectors : []);
  const applyOnce = () => {
    for (const item of (snap.items || [])) {
      const el = document.querySelector(item.sel);
      if (!el) continue;
      if (resetSet.has(item.sel)) {
        el.scrollTop = 0;
        el.scrollLeft = 0;
      } else {
        if (item.top > 0 || el.scrollTop !== item.top) el.scrollTop = item.top;
        if (item.left > 0 || el.scrollLeft !== item.left) el.scrollLeft = item.left;
      }
    }
    if (snap.winY > 0 || snap.winX > 0) {
      window.scrollTo(snap.winX || 0, snap.winY || 0);
    }
  };
  applyOnce();
  const seqAtRestore = SQ_USER_SCROLL_SEQ;
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(() => {
      if (SQ_USER_SCROLL_SEQ !== seqAtRestore) return;
      applyOnce();
    });
  }
};

window.sqPreserveScroll = function sqPreserveScroll(fn, opts = {}) {
  if (typeof fn !== "function") return;
  if (SQ_PRESERVE_DEPTH > 0) return fn();
  const snap = window.sqCaptureScrollState();
  SQ_PRESERVE_DEPTH += 1;
  try {
    return fn();
  } finally {
    SQ_PRESERVE_DEPTH -= 1;
    window.sqRestoreScrollState(snap, opts);
  }
};

const BOOTSTRAP_VOLATILE_KEYS = new Set(["remainMs", "now", "serverNow", "elapsedMs"]);
let LAST_BOOTSTRAP_FP = "";
let LAST_BOARD_RENDER_AT = 0;

function makeBootstrapFingerprint(data) {
  try {
    return JSON.stringify(data, (k, v) => (BOOTSTRAP_VOLATILE_KEYS.has(k) ? undefined : v));
  } catch {
    return "";
  }
}

window.getAgentName = function getAgentName() {
  const raw = STATE?.agyConfig?.agentName;
  const cleaned = String(raw ?? "").trim().slice(0, 24);
  return cleaned || "Agent";
};

function agentName() {
  return window.getAgentName();
}

function applyStaticAgentLabels() {
  const name = agentName();
  document.querySelectorAll("[data-agent-tpl]").forEach((el) => {
    const tpl = el.getAttribute("data-agent-tpl") || "";
    if (tpl) el.textContent = tpl.replaceAll("{agent}", name);
  });
}
const CAL_UI = {
  selectedGame: "all",   // "all" | gameId
  groupMode: (() => {
    try {
      const saved = localStorage.getItem("sq_cal_group_mode");
      return saved === "game" ? "game" : "time";
    } catch { return "time"; }
  })(),                  // "time" | "game"
  pendingFirst: (() => {
    try { return localStorage.getItem("sq_cal_pending_first") === "1"; }
    catch { return false; }
  })(),                  // 独立开关：未完成活动优先排在上面
  statusFilter: "all",   // "all" | "urgentPending" | "done" | "partial" | "none"
  expandedId: null       // 当前行内展开的活动 ID
};

function apiUrl(p) {
  if (!URL_TOKEN) return p;
  return p + (p.includes("?") ? "&" : "?") + "token=" + encodeURIComponent(URL_TOKEN);
}

function imgProxyUrl(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  return apiUrl("/api/img?u=" + encodeURIComponent(s));
}

async function api(p, opts = {}) {
  const headers = { "Content-Type": "application/json", ...(opts.headers || {}) };
  if (URL_TOKEN) headers["x-sidecar-token"] = URL_TOKEN;
  const res = await fetch(apiUrl(p), { ...opts, headers });
  const data = await res.json();
  if (!res.ok || data.ok === false) throw new Error(data.error || ("HTTP " + res.status));
  return data;
}

function inferToastTone(msg, explicitTone) {
  if (explicitTone) return explicitTone;
  const s = String(msg || "");
  if (/失败|异常|错误|不存在|不能为空|无法|未成功|没有可复制/.test(s)) return "err";
  if (/请先|注意|没有|暂无|未开启|冲突/.test(s)) return "warn";
  if (/已复制|已保存|已更新|已刷新|已打开|已发送|已发出|已启动|已导入|已完成|已添加|已移除|已删除|已恢复|已更换|已标记|已新建|已唤醒|已停止|已接管|已生成|已启用|已隐藏|已创建|成功/.test(s)) return "ok";
  return "info";
}

function toast(msg, tone = "") {
  const el = document.getElementById("toast");
  if (!el) return;
  const openDialogs = Array.from(document.querySelectorAll("dialog[open]"));
  const host = openDialogs.length ? openDialogs[openDialogs.length - 1] : document.body;
  if (el.parentElement !== host) host.appendChild(el);
  const resolvedTone = inferToastTone(msg, tone);
  const icon = resolvedTone === "ok" ? "✓" : resolvedTone === "err" ? "✗" : resolvedTone === "warn" ? "⚠" : "✦";
  el.className = `toast toast-${resolvedTone} show`;
  el.textContent = `${icon} ${String(msg || "")}`;
  clearTimeout(window.__tTimer);
  window.__tTimer = setTimeout(() => {
    el.classList.remove("show");
  }, resolvedTone === "err" ? 3600 : 2800);
}
window.toast = toast;

// ==================== 跨重绘按钮反馈管理器 + 三层可靠剪贴板写入 ====================
const BTN_FEEDBACK_MAP = new Map(); // key -> { state, label, timer }

function resolveBtnElement(btnOrKey) {
  if (btnOrKey && btnOrKey.nodeType === 1) return btnOrKey;
  if (typeof btnOrKey === "string" && btnOrKey) {
    return document.querySelector(`[data-fb-key="${CSS.escape(btnOrKey)}"]`);
  }
  return null;
}

function applySingleBtnFeedback(el, info) {
  if (!el) return;
  if (!el.dataset.fbOrigHtml) el.dataset.fbOrigHtml = el.innerHTML;
  el.classList.remove("sq-btn-busy", "sq-btn-ok", "sq-btn-err");
  if (!info) {
    if (el.dataset.fbOrigHtml) el.innerHTML = el.dataset.fbOrigHtml;
    el.disabled = el.dataset.fbOrigDisabled === "1";
    return;
  }
  if (info.state === "busy") {
    el.dataset.fbOrigDisabled = el.disabled ? "1" : "0";
    el.disabled = true;
    el.classList.add("sq-btn-busy");
    if (info.label) el.textContent = info.label;
  } else if (info.state === "ok") {
    el.disabled = false;
    el.classList.add("sq-btn-ok");
    if (info.label) el.textContent = info.label;
  } else if (info.state === "err") {
    el.disabled = false;
    el.classList.add("sq-btn-err");
    if (info.label) el.textContent = info.label;
  }
}

window.sqApplyBtnFeedback = function sqApplyBtnFeedback() {
  for (const [key, info] of BTN_FEEDBACK_MAP.entries()) {
    const el = resolveBtnElement(key);
    if (el) applySingleBtnFeedback(el, info);
  }
};

window.sqFlashBtn = function sqFlashBtn(btnOrKey, { state = "ok", label = "", ms = 1800, fbKey = "" } = {}) {
  const el = resolveBtnElement(btnOrKey);
  const key = fbKey || (typeof btnOrKey === "string" ? btnOrKey : (el?.dataset?.fbKey || ""));
  if (key) {
    const prev = BTN_FEEDBACK_MAP.get(key);
    if (prev?.timer) clearTimeout(prev.timer);
    const entry = { state, label, timer: null };
    if (state !== "busy" && ms > 0) {
      entry.timer = setTimeout(() => {
        BTN_FEEDBACK_MAP.delete(key);
        const curEl = resolveBtnElement(key);
        if (curEl) applySingleBtnFeedback(curEl, null);
      }, ms);
    }
    BTN_FEEDBACK_MAP.set(key, entry);
    if (el) applySingleBtnFeedback(el, entry);
    return;
  }
  if (!el) return;
  if (el._sqFbTimer) clearTimeout(el._sqFbTimer);
  applySingleBtnFeedback(el, { state, label });
  if (state !== "busy" && ms > 0) {
    el._sqFbTimer = setTimeout(() => applySingleBtnFeedback(el, null), ms);
  }
};

window.sqWithBtn = async function sqWithBtn(btnOrKey, { fbKey = "", busyLabel = "处理中...", okLabel = "✓ 已完成", errLabel = "✗ 失败", okToast = "", errPrefix = "" } = {}, fn) {
  const target = fbKey || btnOrKey;
  window.sqFlashBtn(btnOrKey, { state: "busy", label: busyLabel, fbKey });
  try {
    const res = await fn();
    if (res === false) {
      window.sqFlashBtn(target, { state: "err", label: errLabel, ms: 1800, fbKey });
      return res;
    }
    const finalOkLabel = (res && typeof res === "object" && res.__okLabel) ? res.__okLabel : okLabel;
    const finalOkToast = (res && typeof res === "object" && res.__okToast) ? res.__okToast : okToast;
    window.sqFlashBtn(target, { state: "ok", label: finalOkLabel, ms: 1800, fbKey });
    if (finalOkToast) toast(finalOkToast, "ok");
    return res;
  } catch (e) {
    window.sqFlashBtn(target, { state: "err", label: errLabel, ms: 2000, fbKey });
    toast((errPrefix ? errPrefix + ": " : "") + (e?.message || String(e)), "err");
    return null;
  }
};

function fallbackExecCommandCopy(text) {
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0;";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return Boolean(ok);
  } catch {
    return false;
  }
}

window.sqCopyText = async function sqCopyText(text, btnEl = null, { fbKey = "", okLabel = "✓ 已复制", okToast = "已复制到剪贴板~" } = {}) {
  const val = String(text ?? "");
  if (!val) {
    window.sqFlashBtn(btnEl, { state: "err", label: "✗ 无内容", ms: 1600, fbKey });
    toast("暂无可复制的内容", "warn");
    return false;
  }
  window.sqFlashBtn(btnEl, { state: "busy", label: "复制中...", fbKey });
  let copied = false;
  // 1. 优先本机后端直写 Windows 系统剪贴板（100% 穿透 MCP App / Electron iframe 权限限制）
  try {
    await api("/api/clipboard/copy", { method: "POST", body: JSON.stringify({ text: val }) });
    copied = true;
  } catch {}
  // 2. 降级浏览器 Clipboard API
  if (!copied && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    try {
      await navigator.clipboard.writeText(val);
      copied = true;
    } catch {}
  }
  // 3. 降级隐藏 textarea + execCommand
  if (!copied) {
    copied = fallbackExecCommandCopy(val);
  }
  if (copied) {
    window.sqFlashBtn(btnEl, { state: "ok", label: okLabel, ms: 1800, fbKey });
    if (okToast) toast(okToast, "ok");
    return true;
  }
  window.sqFlashBtn(btnEl, { state: "err", label: "✗ 复制失败", ms: 2000, fbKey });
  toast("复制到剪贴板失败，请稍后重试", "err");
  return false;
};

window.sqOpenExternalUrl = async function sqOpenExternalUrl(url, triggerEl = null) {
  const href = String(url || "").trim();
  if (!href) {
    toast("该条目还没有配置有效链接~", "warn");
    return false;
  }
  try {
    await api("/api/open-url", { method: "POST", body: JSON.stringify({ url: href }) });
    if (triggerEl && triggerEl.tagName === "BUTTON") {
      window.sqFlashBtn(triggerEl, { state: "ok", label: "✓ 已打开", ms: 1600 });
    }
    toast("已在默认浏览器中打开链接~", "ok");
    return true;
  } catch (e) {
    try {
      const win = window.open(href, "_blank", "noopener,noreferrer");
      if (win) {
        toast("已在浏览器新标签页打开~", "ok");
        return true;
      }
    } catch {}
    toast("打开链接失败: " + (e?.message || "请检查链接格式"), "err");
    return false;
  }
};

// 全局接管全站所有外部 http(s) <a> 链接点击，使用捕获阶段避免被内层容器 stopPropagation() 截断，穿透 MCP App / Electron iframe 沙箱限制
document.addEventListener("click", (ev) => {
  const link = ev.target?.closest?.("a[href]");
  if (!link) return;
  const href = link.getAttribute("href") || "";
  if (!/^https?:\/\//i.test(href)) return;
  ev.preventDefault();
  ev.stopPropagation();
  const innerBtn = link.querySelector("button");
  window.sqOpenExternalUrl(href, innerBtn || link);
}, true);

function esc(s) {
  return String(s || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function hexToRgba(hex, alpha) {
  const h = String(hex || "#6ea8fe").replace("#", "").trim();
  if (h.length !== 6) return `rgba(110, 168, 254, ${alpha})`;
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function fmtDateTime(ms) {
  if (!ms) return "未标注";
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fmtShortMDHM(ms) {
  if (!ms) return "";
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fmtRelativeAgo(ms) {
  if (!ms) return "";
  const diff = Math.max(0, Date.now() - ms);
  const mins = Math.floor(diff / 60000);
  if (mins < 2) return "刚刚";
  if (mins < 60) return `${mins} 分钟前`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} 小时前`;
  const days = Math.floor(hrs / 24);
  return `${days} 天前`;
}

function fmtShortRemain(a) {
  if (a.upcoming && a.startsAt) {
    const hrs = Math.max(1, Math.ceil((a.startsAt - Date.now()) / 3600000));
    const text = hrs < 24 ? `${hrs} 小时后开` : `${Math.ceil(hrs / 24)} 天后开`;
    return { text, cls: "upcoming" };
  }
  const ms = a.remainMs;
  if (ms === null || ms === undefined) return { text: "长期", cls: "" };
  if (ms <= 0) return { text: "已结束", cls: "" };
  const hrs = Math.max(1, Math.floor(ms / 3600000));
  const days = Math.floor(hrs / 24);
  const val = days < 1 ? `${hrs} 小时` : `${days} 天`;
  if (a.shopOnly) return { text: `商店 ${val}`, cls: "shop" };
  if (a.urgent) return { text: val, cls: "urgent" };
  return { text: val, cls: "" };
}

function progressLabel(p) {
  if (p === "done") return "做完";
  if (p === "partial") return "做了一部分";
  return "未记录";
}

function nextProgress(p) {
  if (p === "none") return "partial";
  if (p === "partial") return "done";
  return "none";
}

const EYE_OPEN_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 12s3.8-7 10-7 10 7 10 7-3.8 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>`;
const EYE_OFF_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17.94 17.94A10.94 10.94 0 0 1 12 19c-6.2 0-10-7-10-7a18.5 18.5 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c6.2 0 10 7 10 7a18.5 18.5 0 0 1-2.16 3.19"/><line x1="2" y1="2" x2="22" y2="22"/></svg>`;

function renderCalendar(opts) {
  return window.sqPreserveScroll(() => renderCalendarInner(), opts);
}

function renderCalendarInner() {
  const cal = STATE.calendar || { games: [], items: [], stats: {}, hiddenGames: [] };
  const games = cal.games || [];
  const allItems = cal.items || [];
  const hiddenSet = new Set(cal.hiddenGames || []);
  const selected = CAL_UI.selectedGame;
  const selGameObj = selected === "all" ? null : games.find((g) => g.id === selected);
  if (selected !== "all" && !selGameObj) CAL_UI.selectedGame = "all";

  // 1. 左侧游戏导航栏
  const navEl = document.getElementById("calGameNav");
  navEl.innerHTML = [
    `
      <button class="cal-nav-item ${CAL_UI.selectedGame === "all" ? "active" : ""}" onclick="selectCalGame('all')">
        <span class="nav-badge-wrap">
          <span class="nav-badge all-icon">▤</span>
        </span>
        <span class="nav-label">全部活动</span>
      </button>
    `,
    ...games.map((g) => {
      const active = CAL_UI.selectedGame === g.id;
      const badgeDot = g.urgentCount > 0
        ? `<span class="nav-urgent-dot ${g.urgentCount >= 3 ? "high" : ""}">${g.urgentCount}</span>`
        : "";
      return `
        <button class="cal-nav-item ${active ? "active" : ""} ${g.hidden ? "is-hidden" : ""}" onclick="selectCalGame('${esc(g.id)}')" title="${esc(g.name)}">
          <span class="nav-badge-wrap">
            <span class="nav-badge" style="color:${esc(g.color)}; background:${hexToRgba(g.color, 0.14)}; border-color:${hexToRgba(g.color, 0.28)};">${esc(g.badge)}</span>
            ${badgeDot}
          </span>
          <span class="nav-label">${esc(g.name)}</span>
        </button>
      `;
    })
  ].join("");

  // 2. 顶部主标题与按钮
  const titleWrap = document.getElementById("calMainTitleWrap");
  const actionsWrap = document.getElementById("calMainActions");
  if (!selGameObj) {
    const webSrcGames = games.filter((g) => (g.sources || []).some((s) => !s.auto && (s.homepage || s.name)));
    titleWrap.innerHTML = `<h2 class="cal-main-title">全部活动</h2>`;
    actionsWrap.innerHTML = `
      <button class="cal-refresh-btn" onclick="openActivityEditorModal('', null)">＋ 记活动</button>
      ${webSrcGames.length ? `<button class="cal-refresh-btn" data-fb-key="cal-batch-web" title="按各游戏已保存的灰点网页来源，一键交给${esc(agentName())}批量更新活动数据（不重新找来源）" onclick="openBatchWebUpdateModal()">✨ 一键更新网页源（${webSrcGames.length}）</button>` : ""}
      <button class="cal-refresh-btn" data-fb-key="cal-refresh-all" title="免费 0 Token 刷新所有绿点自动数据站" onclick="refreshCal('', this)">↻ 刷新全部</button>
    `;
  } else {
    titleWrap.innerHTML = `
      <button class="btn-sm" onclick="selectCalGame('all')">← 全部活动</button>
      <span class="g-dot" style="background:${esc(selGameObj.color)}; width:9px; height:9px;"></span>
      <h2 class="cal-main-title">${esc(selGameObj.name)}</h2>
      <button class="btn-sm" title="修改这个游戏的显示名称与圆标" onclick="openRenameCalGameModal('${esc(selGameObj.id)}')">✎ 改名</button>
    `;
    actionsWrap.innerHTML = `
      <button class="cal-refresh-btn" data-fb-key="cal-refresh-all" onclick="refreshCal('', this)">↻ 刷新全部</button>
    `;
  }

  // 3. 切换：单游戏详情页（GameView） vs 全部活动总览（Overview）
  const verGrid = document.getElementById("calVersionGrid");
  const ovCard = document.getElementById("calOverviewCard");
  const singleView = document.getElementById("calSingleView");

  if (selGameObj) {
    verGrid.style.display = "none";
    ovCard.style.display = "none";
    singleView.style.display = "block";
    if (typeof window.renderSingleGameView === "function") {
      window.renderSingleGameView(singleView, selGameObj, allItems);
    }
    return;
  }

  verGrid.style.display = "grid";
  ovCard.style.display = "flex";
  singleView.style.display = "none";

  verGrid.innerHTML = games.map((g) => {
    const v = g.version;
    let verLine = "没有版本信息";
    if (v) {
      const parts = [];
      if (v.name && v.title) parts.push(`${v.name}「${v.title}」`);
      else if (v.title) parts.push(v.title);
      else if (v.name) parts.push(v.name);
      if (v.remainDays !== null && v.remainDays !== undefined) {
        parts.push(`还剩 ${v.remainDays} 天`);
      }
      verLine = parts.join(" · ") || "没有版本信息";
    }
    const artRaw = g.banner || v?.cover || g.fallbackCover || "";
    const artSrc = typeof window.mediaUrl === "function" ? window.mediaUrl(artRaw) : imgProxyUrl(artRaw);
    const bgImg = artSrc
      ? `<img class="ver-card-bg" src="${esc(artSrc)}" alt="" loading="lazy" onerror="this.style.display='none'" />`
      : "";
    const fallbackGlow = `background: radial-gradient(240px 90px at 95% 20%, ${hexToRgba(g.color, 0.22)}, #181c24 72%);`;
    return `
      <div class="ver-card ${g.hidden ? "is-hidden" : ""}" style="${fallbackGlow}" onclick="selectCalGame('${esc(g.id)}')">
        ${bgImg}
        <div class="ver-card-scrim"></div>
        <button class="ver-eye-btn" title="${g.hidden ? "在时间轴中显示" : "在时间轴中隐藏"}" onclick="event.stopPropagation(); toggleHideGame('${esc(g.id)}', ${!g.hidden})">
          ${g.hidden ? EYE_OFF_SVG : EYE_OPEN_SVG}
        </button>
        <div class="ver-card-body">
          <div>
            <div class="ver-card-top">
              <span class="g-dot" style="background:${esc(g.color)}"></span>
              <span class="ver-card-name">${esc(g.name)}</span>
            </div>
            <div class="ver-card-ver" title="${esc(verLine)}">${esc(verLine)}</div>
          </div>
          <div class="ver-card-foot">
            <span><b>${g.ongoingCount}</b>进行中</span>
            ${g.urgentCount > 0 ? `<span class="ver-urgent-txt"><b>${g.urgentCount}</b>快结束</span>` : ""}
          </div>
        </div>
      </div>
    `;
  }).join("");

  // 4. 过滤活动列表并计算当前视图统计
  const baseItems = allItems.filter((a) => {
    if (selGameObj) return a.game === selGameObj.id;
    return !hiddenSet.has(a.game);
  });
  const ongoingBase = baseItems.filter((a) => !a.upcoming && !a.ended);
  const st = {
    ongoing: ongoingBase.length,
    urgentPending: ongoingBase.filter((a) => a.urgent && a.progress !== "done").length,
    done: ongoingBase.filter((a) => a.progress === "done").length,
    partial: ongoingBase.filter((a) => a.progress === "partial").length,
    none: ongoingBase.filter((a) => a.progress === "none").length
  };

  document.getElementById("calStatsBar").innerHTML = [
    { key: "all", num: st.ongoing, label: "进行中", cls: "" },
    { key: "urgentPending", num: st.urgentPending, label: "快结束未做完", cls: "st-urgent" },
    { key: "done", num: st.done, label: "做完", cls: "st-done" },
    { key: "partial", num: st.partial, label: "做了一部分", cls: "st-partial" },
    { key: "none", num: st.none, label: "没记录", cls: "" }
  ].map((s) => `
    <button class="tl-stat-btn ${s.cls} ${CAL_UI.statusFilter === s.key ? "active" : ""}" onclick="setCalStatusFilter('${s.key}')">
      <b>${s.num}</b><span>${s.label}</span>
    </button>
  `).join("");

  document.querySelectorAll("#calGroupSwitch .seg-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.mode === CAL_UI.groupMode);
  });
  const pendingBtn = document.getElementById("btnCalPendingFirst");
  if (pendingBtn) {
    pendingBtn.classList.toggle("active", Boolean(CAL_UI.pendingFirst));
    pendingBtn.setAttribute("aria-pressed", String(Boolean(CAL_UI.pendingFirst)));
  }

  const filtered = baseItems.filter((a) => {
    if (CAL_UI.statusFilter === "urgentPending") return !a.upcoming && a.urgent && a.progress !== "done";
    if (CAL_UI.statusFilter === "done") return a.progress === "done";
    if (CAL_UI.statusFilter === "partial") return a.progress === "partial";
    if (CAL_UI.statusFilter === "none") return a.progress === "none";
    return true;
  });

  // 5. 构建时间轴刻度窗口（今天往前 3 天 ~ 未来 31 天，共 34 天，每日短刻度齿 + 每 7 天长刻度齿）
  const now = Date.now();
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  const DAY = 86400000;
  const startOffsetDays = -3;
  const endOffsetDays = 31;
  const winStart = todayStart.getTime() + startOffsetDays * DAY;
  const winDays = endOffsetDays - startOffsetDays;
  const winSpan = winDays * DAY;
  const winEnd = winStart + winSpan;
  const nowPct = clamp(((now - winStart) / winSpan) * 100, 1, 99);

  const dayNotches = [];
  const weekTicks = [];
  for (let d = startOffsetDays + 1; d < endOffsetDays; d += 1) {
    const t = todayStart.getTime() + d * DAY;
    const pct = ((t - winStart) / winSpan) * 100;
    const isWeek = d > 0 && d % 7 === 0;
    const isToday = d === 0;
    if (isWeek) {
      const dt = new Date(t);
      weekTicks.push({ pct, label: `${dt.getMonth() + 1}/${dt.getDate()}` });
    }
    if (!isToday) {
      dayNotches.push({ pct, major: isWeek });
    }
  }

  const gridLinesHtml =
    weekTicks.map((t) => `<span class="grid-line" style="left:${t.pct.toFixed(2)}%"></span>`).join("") +
    `<span class="today-line" style="left:${nowPct.toFixed(2)}%"></span>`;

  // 分组（支持与独立开关「未完成优先」正交组合，不影响按时间 / 按游戏原有排序）
  const splitDoneLast = (arr) => {
    if (!CAL_UI.pendingFirst) return arr;
    const pending = [];
    const done = [];
    for (const item of arr) {
      if (item.progress === "done") done.push(item);
      else pending.push(item);
    }
    return pending.concat(done);
  };

  const groups = [];
  if (CAL_UI.groupMode === "game" && !selGameObj) {
    const orderIdx = new Map(games.map((g, i) => [g.id, i]));
    const byG = new Map();
    for (const a of filtered) {
      if (!byG.has(a.game)) byG.set(a.game, []);
      byG.get(a.game).push(a);
    }
    const keys = Array.from(byG.keys()).sort((a, b) => (orderIdx.get(a) ?? 99) - (orderIdx.get(b) ?? 99));
    for (const gid of keys) {
      const g = games.find((x) => x.id === gid);
      const vText = g?.version ? `${g.version.name || ""}${g.version.title ? "「" + g.version.title + "」" : ""}` : "";
      groups.push({
        gameId: gid,
        title: g?.name || gid,
        color: g?.color || "#7c8ea6",
        versionText: vText,
        hint: "",
        urgent: false,
        list: splitDoneLast(byG.get(gid))
      });
    }
  } else {
    const useGlobalDoneGroup = CAL_UI.pendingFirst && CAL_UI.statusFilter !== "done";
    const mainPool = useGlobalDoneGroup ? filtered.filter((a) => a.progress !== "done") : filtered;
    const donePool = useGlobalDoneGroup ? filtered.filter((a) => a.progress === "done") : [];
    const urgentList = mainPool.filter((a) => !a.upcoming && a.remainMs !== null && a.remainMs <= 3 * DAY);
    const weekList = mainPool.filter((a) => !a.upcoming && a.remainMs !== null && a.remainMs > 3 * DAY && a.remainMs <= 7 * DAY);
    const laterList = mainPool.filter((a) => !a.upcoming && (a.remainMs === null || a.remainMs > 7 * DAY));
    const upcomingList = mainPool.filter((a) => a.upcoming);
    if (urgentList.length) groups.push({ title: "快结束", hint: "3 天内", urgent: true, list: urgentList });
    if (weekList.length) groups.push({ title: "本周内结束", hint: "", urgent: false, list: weekList });
    if (laterList.length) groups.push({ title: "更晚结束", hint: "", urgent: false, list: laterList });
    if (upcomingList.length) groups.push({ title: "即将开始", hint: "", urgent: false, list: upcomingList });
    if (donePool.length) groups.push({ title: "已完成", hint: "已沉底", urgent: false, list: donePool });
  }

  const rulerHtml = `
    <div class="tl-ruler-row">
      <div></div>
      <div class="tl-ruler-track">
        <span class="today-chip" style="left:${nowPct.toFixed(2)}%">今天</span>
        <span class="ruler-notch today" style="left:${nowPct.toFixed(2)}%"></span>
        ${weekTicks.map((t) => `<span class="ruler-tick" style="left:${t.pct.toFixed(2)}%">${esc(t.label)}</span>`).join("")}
        ${dayNotches.map((n) => `<span class="ruler-notch ${n.major ? "major" : ""}" style="left:${n.pct.toFixed(2)}%"></span>`).join("")}
      </div>
      <div></div>
    </div>
  `;

  if (!groups.length) {
    document.getElementById("calTimelineBoard").innerHTML =
      rulerHtml + `<div class="tl-empty">当前筛选下暂无活动~ 可以点击右上角「刷新」或切换筛选条件看看</div>`;
    return;
  }

  const renderRow = (a) => {
    const rem = fmtShortRemain(a);
    const sRaw = a.startsAt || winStart;
    const eRaw = a.endsAt || a.shopEndsAt || winEnd;
    const hasShopTail = Boolean(a.shopEndsAt && a.endsAt && a.shopEndsAt > a.endsAt);

    let barHtml = "";
    const barStart = Math.max(sRaw, winStart);
    const barEnd = Math.min(eRaw, winEnd);
    const clipL = sRaw < winStart;
    const clipR = eRaw > winEnd;

    if (barEnd > winStart && barStart < winEnd) {
      const lPct = clamp(((barStart - winStart) / winSpan) * 100, 0, 100);
      const rPct = clamp(((barEnd - winStart) / winSpan) * 100, 0, 100);
      const wPct = Math.max(0.8, rPct - lPct);
      const bg = hexToRgba(a.gameColor, 0.25);
      const bd = hexToRgba(a.gameColor, 0.68);
      const endDot = (!clipR && !a.shopOnly)
        ? `<span class="gantt-end-dot" style="background:${a.urgent ? "#ffd27a" : esc(a.gameColor)}; color:${esc(a.gameColor)};"></span>`
        : "";
      const todoLen = Array.isArray(a.todo) ? a.todo.length : 0;
      const doneLen = Array.isArray(a.done) ? a.done.length : 0;
      const doneBar = todoLen > 0 && doneLen > 0
        ? `<span class="ov-bar-done" style="width:${Math.round((doneLen / todoLen) * 100)}%"></span>`
        : "";
      barHtml += `
        <div class="gantt-bar ${clipL ? "clipped-left" : ""} ${clipR ? "clipped-right" : ""} ${a.shopOnly ? "shop-ended" : ""}"
             style="left:${lPct.toFixed(2)}%; width:${wPct.toFixed(2)}%; background:${bg}; border:1px solid ${bd};"
             title="${esc(a.name)}：${fmtDateTime(a.startsAt)} ~ ${fmtDateTime(a.endsAt)}">
          ${doneBar}
          ${endDot}
        </div>
      `;
      if (a.shopOnly && !clipR) {
        barHtml += `<span class="gantt-end-node" style="left:${rPct.toFixed(2)}%"></span>`;
      }
    } else if (a.shopOnly) {
      // 主活动已结束在窗口之前，仅画起点小方框 + 商店延伸线
      barHtml += `<span class="gantt-end-node" style="left:1.2%"></span>`;
    }

    if (hasShopTail) {
      const tStart = Math.max(a.endsAt, winStart);
      const tEnd = Math.min(a.shopEndsAt, winEnd);
      if (tEnd > tStart) {
        const tlPct = clamp(((tStart - winStart) / winSpan) * 100, 0, 100);
        const trPct = clamp(((tEnd - winStart) / winSpan) * 100, 0, 100);
        barHtml += `
          <div class="gantt-shop-line"
               style="left:${tlPct.toFixed(2)}%; width:${Math.max(0.6, trPct - tlPct).toFixed(2)}%; background:${esc(a.gameColor)};"
               title="商店兑换截止：${fmtDateTime(a.shopEndsAt)}"></div>
        `;
      }
    }

    const thumbSrc = typeof window.mediaUrl === "function" ? window.mediaUrl(a.cover) : imgProxyUrl(a.cover);
    const thumbImg = thumbSrc
      ? `<img src="${esc(thumbSrc)}" alt="" loading="lazy" onerror="this.style.display='none'" />`
      : "";
    const isExpanded = CAL_UI.expandedId === a.id;
    const todoList = Array.isArray(a.todo) ? a.todo : [];
    const doneSet = new Set(Array.isArray(a.done) ? a.done : []);
    const progInner = a.progress === "done"
      ? "✓ 做完了"
      : a.progress === "partial"
        ? `<span class="prog-ring" style="--pct:${todoList.length ? Math.round((doneSet.size / todoList.length) * 100) : 50}%"></span>${todoList.length ? `${doneSet.size}/${todoList.length}` : "做了一部分"}`
        : "未记录";

    let expandHtml = "";
    if (isExpanded) {
      const startStr = a.startsAt ? `${fmtShortMDHM(a.startsAt)} 开始` : "";
      const endStr = a.endsAt ? `${fmtShortMDHM(a.endsAt)} 结束` : "";
      const shopStr = a.shopEndsAt && a.shopEndsAt > a.endsAt ? `${fmtShortMDHM(a.shopEndsAt)} 商店截止` : "";
      const ago = fmtRelativeAgo(a.sourceAt);
      const srcMeta = [a.source === "SRA 公共 API" ? "数据站" : "", ago].filter(Boolean).join(" · ");
      const srcPillInner = `<span>${esc(a.source || "本地")}</span>${srcMeta ? `<span class="src-meta">${esc(srcMeta)}</span>` : ""}`;
      const srcPill = a.url
        ? `<a class="tl-source-pill" href="${esc(a.url)}" target="_blank" rel="noopener">${srcPillInner} ↗</a>`
        : `<span class="tl-source-pill">${srcPillInner}</span>`;

      const todosHtml = todoList.length
        ? `<div class="tl-todo-list">
            ${todoList.map((t) => {
              const checked = doneSet.has(t);
              return `
                <div class="tl-todo-item ${checked ? "is-done" : ""}">
                  <label>
                    <input type="checkbox" ${checked ? "checked" : ""} onchange="toggleActTodo('${esc(a.id)}', ${esc(JSON.stringify(t))}, this.checked)" />
                    <span class="tl-todo-txt">${esc(t)}</span>
                  </label>
                  <button class="tl-todo-del" title="删除此项" onclick="removeActTodo('${esc(a.id)}', ${esc(JSON.stringify(t))})">✕</button>
                </div>
              `;
            }).join("")}
          </div>`
        : `<div class="tl-todo-empty">还没有要做的事。自己加几项（例如「活动商店换完」「剧情通关」），或者在游戏页让${esc(agentName())}进游戏读一次。</div>`;

      expandHtml = `
        <div class="tl-expand" onclick="event.stopPropagation()">
          ${a.description ? `<div class="tl-exp-desc">${esc(a.description)}</div>` : ""}
          <div class="tl-exp-times">
            ${startStr ? `<span>${esc(startStr)}</span>` : ""}
            ${endStr ? `<span>${esc(endStr)}</span>` : ""}
            ${shopStr ? `<span class="shop-time">${esc(shopStr)}</span>` : ""}
          </div>
          <div class="tl-exp-source-row">
            <span>来源</span>
            ${srcPill}
          </div>
          ${todosHtml}
          <div class="tl-todo-input-row">
            <input type="text" class="tl-todo-input" id="todo-input-${esc(a.id)}" placeholder="加一项要做的事，回车添加"
                   onkeydown="if(event.key==='Enter'){event.preventDefault(); addActTodo('${esc(a.id)}');}" />
            <button class="tl-todo-add-btn" onclick="addActTodo('${esc(a.id)}')">＋ 添加</button>
          </div>
          <div class="tl-exp-footer" style="max-width:780px;">
            <label class="tl-done-check">
              <input type="checkbox" ${a.progress === "done" ? "checked" : ""} onchange="toggleActDoneCheck('${esc(a.id)}', this.checked)" />
              <span>这个活动我做完了</span>
            </label>
            <div class="tl-exp-links">
              ${a.url ? `<a class="tl-link-btn" href="${esc(a.url)}" target="_blank" rel="noopener">活动页面 ↗</a>` : ""}
              <button class="tl-link-btn" onclick="selectCalGame('${esc(a.game)}')">去${esc(a.gameLabel)}</button>
              <button class="tl-link-btn" onclick="openActivityEditorModal('${esc(a.game)}', '${esc(a.id)}')">✎ 编辑</button>
              <button class="tl-link-btn muted" onclick="deleteAct('${esc(a.id)}')">从日历去掉</button>
            </div>
          </div>
        </div>
      `;
    }

    return `
      <div class="tl-item ${isExpanded ? "is-expanded" : ""}">
        <div class="tl-row ${a.progress === "done" ? "is-done" : ""}" onclick="toggleActExpand('${esc(a.id)}')">
          <div class="tl-left">
            <div class="act-thumb" style="--dot-color:${esc(a.gameColor)}">${thumbImg}</div>
            <div class="act-info">
              <div class="act-name" title="${esc(a.name)}">${esc(a.name)}</div>
              <div class="act-game">
                ${CAL_UI.groupMode === "time" ? `<span class="g-dot-sm" style="background:${esc(a.gameColor)}"></span><span>${esc(a.gameLabel)}</span>` : ""}
                ${a.kind ? `<span class="act-kind-tag">${esc(a.kind)}</span>` : ""}
              </div>
            </div>
          </div>
          <div class="tl-track">
            ${gridLinesHtml}
            ${barHtml}
          </div>
          <div class="tl-right">
            <span class="remain-txt ${rem.cls}">${esc(rem.text)}</span>
            <button class="prog-btn ${a.progress}" onclick="event.stopPropagation(); cycleActProgress('${esc(a.id)}', '${a.progress}')" title="点击切换进度：未记录 → 做了一部分 → 做完">
              ${progInner}
            </button>
          </div>
        </div>
        ${expandHtml}
      </div>
    `;
  };

  const groupsHtml = groups.map((grp) => `
    <div class="tl-group-head">
      <div class="tl-group-label ${grp.urgent ? "urgent" : ""}">
        ${grp.color ? `<span class="g-dot" style="background:${esc(grp.color)}"></span>` : ""}
        <span>${esc(grp.title)}</span>
        <span class="tl-group-cnt">${grp.list.length}</span>
        ${grp.hint ? `<span class="tl-group-hint">${esc(grp.hint)}</span>` : ""}
        ${grp.versionText ? `<span class="tl-group-ver" title="${esc(grp.versionText)}">${esc(grp.versionText)}</span>` : ""}
      </div>
      <div class="tl-group-grid">${gridLinesHtml}</div>
      <div style="display:flex; justify-content:flex-end;">
        ${grp.gameId ? `<button class="tl-group-open" onclick="selectCalGame('${esc(grp.gameId)}')">打开 ›</button>` : ""}
      </div>
    </div>
    ${grp.list.map(renderRow).join("")}
  `).join("");

  document.getElementById("calTimelineBoard").innerHTML = rulerHtml + groupsHtml;
}

const AGY_DRAFT = {
  projectId: null,
  model: null
};

const SQ_SELECT_REGISTRY = new Map();

window.renderSqSelectHtml = function renderSqSelectHtml(id, { value = "", options = [], searchable = false, searchPlaceholder = "搜索选项...", placeholder = "请选择" }) {
  SQ_SELECT_REGISTRY.set(id, { value, options, searchable, searchPlaceholder, placeholder });
  const cur = options.find((o) => o.value === value) || options[0] || { label: placeholder };
  const tagHtml = cur.tag
    ? `<span class="sq-select-tag ${cur.tagKind || ""}">${esc(cur.tag)}</span>`
    : "";
  return `
    <div class="sq-select" id="sqsel-${esc(id)}" data-sqsel="${esc(id)}">
      <button type="button" class="sq-select-trigger" onclick="toggleSqSelect('${esc(id)}', event)">
        <span class="sq-select-val">
          <span>${esc(cur.label || placeholder)}</span>
          ${tagHtml}
        </span>
        <span class="sq-select-caret">▾</span>
      </button>
      <div class="sq-select-menu" onclick="event.stopPropagation()">
        ${searchable ? `<input type="text" class="sq-select-search" id="sqsel-search-${esc(id)}" placeholder="${esc(searchPlaceholder)}" oninput="filterSqSelect('${esc(id)}', this.value)" />` : ""}
        <div class="sq-select-list" id="sqsel-list-${esc(id)}">
          ${buildSqSelectOptionsHtml(id, options, value, "")}
        </div>
      </div>
    </div>
  `;
};

function buildSqSelectOptionsHtml(id, options, selectedVal, query) {
  const kw = String(query || "").trim().toLowerCase();
  const filtered = kw
    ? options.filter((o) =>
        String(o.label || "").toLowerCase().includes(kw) ||
        String(o.value || "").toLowerCase().includes(kw) ||
        String(o.hint || "").toLowerCase().includes(kw) ||
        String(o.group || "").toLowerCase().includes(kw)
      )
    : options;
  if (!filtered.length) return `<div class="sq-select-empty">没有匹配项</div>`;
  let lastGroup = null;
  let html = "";
  for (const o of filtered) {
    if (o.group && o.group !== lastGroup) {
      lastGroup = o.group;
      html += `<div class="sq-select-group">${esc(o.group)}</div>`;
    }
    const isSel = o.value === selectedVal;
    const tagHtml = o.tag ? `<span class="sq-select-tag ${o.tagKind || ""}">${esc(o.tag)}</span>` : "";
    html += `
      <button type="button" class="sq-select-opt ${isSel ? "is-selected" : ""}" onclick="pickSqSelect('${esc(id)}', ${esc(JSON.stringify(o.value))})">
        <span class="sq-select-opt-main">
          <span class="sq-select-opt-line"><span>${esc(o.label)}</span>${tagHtml}</span>
          ${o.hint ? `<span class="sq-select-opt-hint">${esc(o.hint)}</span>` : ""}
        </span>
        ${isSel ? `<span class="sq-select-check">✓</span>` : ""}
      </button>
    `;
  }
  return html;
}

window.toggleSqSelect = function toggleSqSelect(id, ev) {
  if (ev) ev.stopPropagation();
  const el = document.getElementById("sqsel-" + id);
  if (!el) return;
  const willOpen = !el.classList.contains("is-open");
  document.querySelectorAll(".sq-select.is-open").forEach((x) => x.classList.remove("is-open"));
  if (willOpen) {
    el.classList.add("is-open");
    const inp = document.getElementById("sqsel-search-" + id);
    if (inp) {
      inp.value = "";
      filterSqSelect(id, "");
      setTimeout(() => inp.focus(), 10);
    }
  }
};

window.filterSqSelect = function filterSqSelect(id, query) {
  const cfg = SQ_SELECT_REGISTRY.get(id);
  const listEl = document.getElementById("sqsel-list-" + id);
  if (!cfg || !listEl) return;
  listEl.innerHTML = buildSqSelectOptionsHtml(id, cfg.options, cfg.value, query);
};

window.pickSqSelect = function pickSqSelect(id, val) {
  const el = document.getElementById("sqsel-" + id);
  if (el) el.classList.remove("is-open");
  if (id === "agyProject") {
    AGY_DRAFT.projectId = val;
    renderAgySettingsCard();
  } else if (id === "agyModel") {
    AGY_DRAFT.model = val;
    renderAgySettingsCard();
  } else if (id.startsWith("sceneModel:")) {
    const sceneKey = id.split(":")[1] || "";
    if (sceneKey && typeof window.saveSceneModel === "function") {
      window.saveSceneModel(sceneKey, val);
    }
  } else if (id === "monIntervene") {
    if (typeof window.saveMonitorSettingPatch === "function") {
      window.saveMonitorSettingPatch({ intervene: val });
    }
  } else if (id === "monStallSec") {
    if (typeof window.saveMonitorSettingPatch === "function") {
      window.saveMonitorSettingPatch({ defaultStallSeconds: Math.max(0, Number(val) || 0) });
    }
  } else if (id === "monInterveneCap") {
    if (typeof window.saveMonitorSettingPatch === "function") {
      window.saveMonitorSettingPatch({ interventionsPerDay: Math.max(0, Number(val) || 0) });
    }
  } else if (id === "monWaitMaxSec") {
    if (typeof window.saveMonitorSettingPatch === "function") {
      window.saveMonitorSettingPatch({ interventionWaitMaxSeconds: Math.max(60, Number(val) || 900) });
    }
  } else if (id === "wfGame") {
    if (typeof window.wfSelectGame === "function") window.wfSelectGame(val);
  } else if (id === "wfOverviewPlan") {
    if (typeof window.wfSelectOverviewPlan === "function") window.wfSelectOverviewPlan(val);
  } else if (id === "wfPresetAddType") {
    if (val && typeof window.wfPresetAddStep === "function") window.wfPresetAddStep(val);
  } else if (id.startsWith("wfParam:")) {
    if (typeof window.wfPickSelectParam === "function") window.wfPickSelectParam(id, val);
  } else if (id === "planSwitch") {
    if (typeof window.selectPlanById === "function") window.selectPlanById(val);
  } else if (id === "planAddScript") {
    if (typeof STUDIO_UI !== "undefined") {
      STUDIO_UI.addScriptPick = val;
      if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();
    }
  } else if (id === "planHour") {
    if (typeof STUDIO_UI !== "undefined") {
      STUDIO_UI.planPickHour = val;
      if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();
    }
  } else if (id === "planMin") {
    if (typeof STUDIO_UI !== "undefined") {
      STUDIO_UI.planPickMin = val;
      if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();
    }
  } else if (id === "planCatchUp") {
    if (typeof window.updateDraftSchedule === "function") {
      window.updateDraftSchedule({ catchUpMinutes: Math.max(0, Number(val) || 0) });
      toast("错过补跑时长已更新（记得点「保存方案」生效）", "ok");
    }
  } else if (id === "reportHour" || id === "reportMin") {
    const [curH, curM] = String(STATE?.report?.settings?.at || "09:00").split(":");
    const nextAt = id === "reportHour" ? `${val}:${curM || "00"}` : `${curH || "09"}:${val}`;
    if (typeof window.saveReportPatch === "function") window.saveReportPatch({ at: nextAt });
  } else if (id === "reportSoonDays") {
    if (typeof window.saveReportPatch === "function") {
      window.saveReportPatch({ soonDays: Math.max(1, Math.min(30, Number(val) || 3)) });
    }
  } else if (id === "reportAiModel") {
    if (typeof window.saveReportPatch === "function") window.saveReportPatch({ aiModel: val });
  } else if (id === "reportGroupHour" || id === "reportGroupMin" || id === "reportGroupSoonDays" || id === "reportGroupAiModel") {
    if (typeof window.handleGroupReportSelectChange === "function") {
      window.handleGroupReportSelectChange(id, val);
    }
  } else if (id === "gameStallMin") {
    const hidden = document.getElementById("fStall");
    if (hidden) hidden.value = String(val || "15");
    renderGameStallSelect(String(val || "15"));
  } else if (id === "gvBindScript") {
    if (typeof window.setGvBindScriptPick === "function") window.setGvBindScriptPick(val);
  } else if (id === "scriptBindCalGame") {
    const sid = typeof STUDIO_UI !== "undefined" ? STUDIO_UI.selectedScriptId : null;
    if (sid && typeof window.quickSaveScriptField === "function") {
      window.quickSaveScriptField(sid, { sraGameId: val });
    }
  }
};

document.addEventListener("click", () => {
  document.querySelectorAll(".sq-select.is-open").forEach((x) => x.classList.remove("is-open"));
});
document.addEventListener("keydown", (ev) => {
  if (ev.key === "Escape") {
    document.querySelectorAll(".sq-select.is-open").forEach((x) => x.classList.remove("is-open"));
  }
});

const SCENE_MODEL_META = [
  { key: "notice", label: "查活动 / 更新网页公告", placeholder: "搜索查活动用的模型..." },
  { key: "scriptUpdate", label: "更新脚本", placeholder: "搜索更新脚本用的模型..." },
  { key: "scriptFix", label: "脚本排障", placeholder: "搜索脚本排障用的模型..." },
  { key: "intervene", label: "异常自动/手动干预", placeholder: "搜索异常干预用的模型..." },
  { key: "summary", label: "任务完工总结汇报", placeholder: "搜索完工总结用的模型..." }
];

function getLocalSceneModelsCache() {
  try { return JSON.parse(localStorage.getItem("sq_scene_models") || "{}") || {}; }
  catch { return {}; }
}

window.getSceneModelValue = function getSceneModelValue(sceneKey) {
  const fromState = STATE?.agyConfig?.sceneModels?.[sceneKey];
  if (fromState !== undefined) return String(fromState || "").trim();
  return String(getLocalSceneModelsCache()[sceneKey] || "").trim();
};

window.buildSceneModelOptions = function buildSceneModelOptions(curModel = "") {
  const info = STATE?.agyModels || { models: [], defaultLabel: "" };
  const globalModel = String(STATE?.agyConfig?.model || "").trim();
  const raw = Array.isArray(info.models) ? info.models : [];
  const globalLabel = globalModel
    ? (raw.find((m) => m.id === globalModel)?.label || globalModel)
    : (info.defaultLabel || "Antigravity 默认");
  const official = raw.filter((m) => !m.isCustom);
  const custom = raw.filter((m) => m.isCustom);
  const opts = [
    {
      value: "",
      label: "跟随全局默认模型",
      hint: `当前全局：${globalLabel}`,
      tag: "默认",
      tagKind: "is-def"
    },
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
};

window.renderSceneModelSelectHtml = function renderSceneModelSelectHtml(sceneKey, { idSuffix = "", compact = false, title = "" } = {}) {
  const meta = SCENE_MODEL_META.find((m) => m.key === sceneKey) || { key: sceneKey, label: sceneKey, placeholder: "搜索模型..." };
  const val = window.getSceneModelValue(sceneKey);
  const opts = window.buildSceneModelOptions(val);
  const selId = `sceneModel:${sceneKey}:${idSuffix || "main"}`;
  const selHtml = renderSqSelectHtml(selId, {
    value: val,
    options: opts,
    searchable: true,
    searchPlaceholder: meta.placeholder
  });
  if (compact) {
    return `<span class="sq-scene-model-inline" title="${esc(`${agentName()}「${meta.label}」专用模型`)}">${selHtml}</span>`;
  }
  return `
    <div class="report-field" style="max-width:440px;">
      <span class="report-field-title">${esc(title || `${agentName()}${meta.label}专用模型`)}</span>
      ${selHtml}
    </div>
  `;
};

window.saveSceneModel = async function saveSceneModel(sceneKey, modelVal) {
  const cleanVal = String(modelVal || "").trim();
  const meta = SCENE_MODEL_META.find((m) => m.key === sceneKey);
  try {
    const cache = getLocalSceneModelsCache();
    cache[sceneKey] = cleanVal;
    localStorage.setItem("sq_scene_models", JSON.stringify(cache));
  } catch {}
  if (STATE) {
    STATE.agyConfig = STATE.agyConfig || {};
    STATE.agyConfig.sceneModels = { ...(STATE.agyConfig.sceneModels || {}), [sceneKey]: cleanVal };
  }
  try {
    const r = await api("/api/agy/config", {
      method: "POST",
      body: JSON.stringify({ sceneModels: { [sceneKey]: cleanVal } })
    });
    if (r?.agyConfig && STATE) {
      STATE.agyConfig = {
        ...r.agyConfig,
        sceneModels: { ...(r.agyConfig.sceneModels || {}), [sceneKey]: cleanVal }
      };
    }
    const shownLabel = window.buildSceneModelOptions(cleanVal).find((o) => o.value === cleanVal)?.label || (cleanVal || "跟随全局默认");
    toast(`「${meta?.label || sceneKey}」模型已切换为：${shownLabel}`, "ok");
  } catch (e) {
    toast("保存场景模型失败: " + e.message, "err");
  }
  renderAll();
  const actDlg = document.getElementById("actDetailModal");
  if (actDlg && actDlg.open && sceneKey === "notice" && document.querySelector('[data-fb-key="batch-web-go"]')) {
    renderBatchWebUpdateModal();
  }
};

function renderAgySettingsCard() {
  const agyCfg = STATE?.agyConfig || { projectId: "", conversationGroupId: "星辉委托板", model: "" };
  const agyProjs = STATE?.agyProjects || [];
  const agyModelsInfo = STATE?.agyModels || { models: [], defaultLabel: "" };
  const curProjectId = AGY_DRAFT.projectId !== null ? AGY_DRAFT.projectId : (agyCfg.projectId || "");
  const curModel = AGY_DRAFT.model !== null ? AGY_DRAFT.model : (agyCfg.model || "");

  const projOpts = [
    { value: "", label: "不归属项目（放外层会话）", hint: "新建会话放到最外层散装会话中" },
    ...agyProjs.map((p) => ({ value: p.id, label: p.name, group: "Antigravity 项目" }))
  ];
  const projWrap = document.getElementById("sqSelProjectWrap");
  if (projWrap) {
    projWrap.innerHTML = renderSqSelectHtml("agyProject", {
      value: curProjectId,
      options: projOpts,
      searchable: agyProjs.length > 8,
      searchPlaceholder: "搜索项目..."
    });
  }

  const rawModels = Array.isArray(agyModelsInfo.models) ? agyModelsInfo.models : [];
  const officialModels = rawModels.filter((m) => !m.isCustom);
  const customModels = rawModels.filter((m) => m.isCustom);
  const defSub = agyModelsInfo.defaultLabel ? `当前默认：${agyModelsInfo.defaultLabel}` : "使用 Antigravity 当前默认主模型";
  const modelOpts = [
    { value: "", label: "跟随 Antigravity 默认", hint: defSub, tag: agyModelsInfo.defaultLabel ? "默认" : "", tagKind: "is-def" },
    ...officialModels.map((m) => ({
      value: m.id,
      label: m.label,
      hint: m.id,
      group: "官方原生模型",
      tag: m.isDefault ? "当前默认" : m.tag || "",
      tagKind: m.isDefault ? "is-def" : m.tag === "New" ? "is-new" : ""
    })),
    ...customModels.map((m) => ({
      value: m.id,
      label: m.label,
      hint: m.id,
      group: "外部自定义模型",
      tag: "自定义",
      tagKind: "is-custom"
    }))
  ];
  if (curModel && !modelOpts.some((o) => o.value === curModel)) {
    modelOpts.push({ value: curModel, label: curModel, group: "当前已配置" });
  }
  const modelWrap = document.getElementById("sqSelModelWrap");
  if (modelWrap) {
    modelWrap.innerHTML = renderSqSelectHtml("agyModel", {
      value: curModel,
      options: modelOpts,
      searchable: true,
      searchPlaceholder: "搜索具体模型名（如 Gemini / Claude / DeepSeek / GLM）..."
    });
  }

  const agyHint = document.getElementById("agyCfgHint");
  const nameInput = document.getElementById("inAgentName");
  const previewEl = document.getElementById("agentNamePreview");
  const curAgentRaw = String(agyCfg.agentName ?? "").trim();
  if (nameInput && document.activeElement !== nameInput) {
    nameInput.value = curAgentRaw;
  }
  const shownAgent = (nameInput ? nameInput.value.trim() : curAgentRaw) || "Agent";
  if (previewEl) {
    previewEl.textContent = `按钮显示预览：让${shownAgent}去找 · 交给${shownAgent}更新 · 让${shownAgent}排障 · 唤醒${shownAgent}干预`;
  }
  if (agyHint) {
    const pName = agyProjs.find((p) => p.id === curProjectId)?.name || "外层会话";
    const mName = modelOpts.find((o) => o.value === curModel)?.label || "跟随默认";
    agyHint.textContent = `称呼：${shownAgent} · 归属项目：${pName} · 模型：${mName}`;
  }

  const sceneWrap = document.getElementById("agySceneModelsWrap");
  if (sceneWrap) {
    sceneWrap.innerHTML = `
      <div class="sq-scene-model-grid">
        <div style="grid-column:1 / -1;font-size:12px;font-weight:700;color:#dce5f4;">
          🎛️ 各「让${esc(shownAgent)}去做」按钮独立模型开关（与对应按钮旁的下拉实时同步，留默认即跟随上方全局模型）
        </div>
        ${SCENE_MODEL_META.map((m) => `
          <div class="field">
            <span>${esc(m.label)}</span>
            ${renderSqSelectHtml(`sceneModel:${m.key}:settings`, {
              value: window.getSceneModelValue(m.key),
              options: window.buildSceneModelOptions(window.getSceneModelValue(m.key)),
              searchable: true,
              searchPlaceholder: m.placeholder
            })}
          </div>
        `).join("")}
      </div>
    `;
  }

  const pinnedWrap = document.getElementById("agyPinnedWrap");
  if (pinnedWrap) {
    const reuseOn = agyCfg.reusePinnedSessions !== false;
    const entries = Object.entries(agyCfg.pinnedSessions || {}).sort(([, a], [, b]) => (b.updatedAt || 0) - (a.updatedAt || 0));
    const incList = entries.filter(([k]) => k.startsWith("incident:"));
    const noticeList = entries.filter(([k]) => k.startsWith("notice:"));
    const summaryList = entries.filter(([k]) => k.startsWith("summary:"));
    const reportList = entries.filter(([k]) => k.startsWith("report:"));
    const updatePins = entries.filter(([k]) => k.startsWith("update:"));
    const renderPinRows = (list) => list.map(([sk, item]) => `
      <div class="gv-status-fig" style="flex-direction:row;align-items:center;gap:8px;padding:6px 10px;">
        <span style="font-size:12.5px;font-weight:600;color:#eef3fa;">${esc(item.label || item.key || sk)}</span>
        <button class="runs-link-btn" style="font-size:12px;" data-fb-key="copy-agy-pin-${esc(sk)}" title="${esc(item.title || "")}" onclick="sqCopyText('${esc(item.conversationId)}', this, { fbKey: 'copy-agy-pin-${esc(sk)}', okLabel: '✓ 已复制', okToast: '已复制会话 ID' })">会话 #${esc(String(item.conversationId || "").slice(0, 8))}</button>
        <button class="runs-btn primary" style="padding:2px 8px;font-size:11.5px;" data-fb-key="jump-agy-pin-${esc(sk)}" title="直接跳转到该 Antigravity 会话" onclick="sqJumpConversation('${esc(item.conversationId)}', this, 'jump-agy-pin-${esc(sk)}')">↗ 跳转</button>
        <span style="flex:1;"></span>
        <button class="runs-link-btn" style="font-size:11.5px;color:var(--muted);" data-fb-key="clear-agy-pin-${esc(sk)}" data-pin-label="${esc(item.label || item.key || sk)}" onclick="clearPinnedSession('${esc(sk)}', this.dataset.pinLabel, this)">重置会话</button>
      </div>
    `).join("");

    pinnedWrap.innerHTML = `
      <div class="row-between" style="flex-wrap:wrap;gap:8px;">
        <label class="mon-check" style="margin:0;">
          <input type="checkbox" ${reuseOn ? "checked" : ""} onchange="toggleReusePinnedSessions(this.checked)" />
          <span><b>固定会话续聊</b>（异常排查与活动公告按游戏续聊，单款更新和一键全更共用专席，任务总结、个人日报和各群日报分别续聊）</span>
        </label>
        <button class="btn-sm" data-fb-key="sync-pinned-agy" onclick="syncPinnedSessionsNow(this)">🔍 扫描绑定已有会话</button>
      </div>
      ${entries.length === 0
        ? `<div class="muted-sm">尚未绑定固定会话，点右上角「扫描绑定已有会话」可自动认领已有的公告、干预、任务总结、日报与脚本更新会话。</div>`
        : `
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:10px;">
            <div style="display:flex;flex-direction:column;gap:5px;">
              <div class="muted-sm" style="font-weight:600;color:#dce3ee;">📌 活动公告固定会话（${noticeList.length}）</div>
              ${noticeList.length ? renderPinRows(noticeList) : `<div class="muted-sm">暂无</div>`}
            </div>
            <div style="display:flex;flex-direction:column;gap:5px;">
              <div class="muted-sm" style="font-weight:600;color:#dce3ee;">🛠 异常排查固定会话（${incList.length}）</div>
              ${incList.length ? renderPinRows(incList) : `<div class="muted-sm">暂无</div>`}
            </div>
            <div style="display:flex;flex-direction:column;gap:5px;">
              <div class="muted-sm" style="font-weight:600;color:#dce3ee;">📊 任务完成总结固定会话（${summaryList.length}）</div>
              ${summaryList.length ? renderPinRows(summaryList) : `<div class="muted-sm">首次任务成功完工后会自动创建并固定在此</div>`}
            </div>
            <div style="display:flex;flex-direction:column;gap:5px;">
              <div class="muted-sm" style="font-weight:600;color:#dce3ee;">📰 每日活动日报（${reportList.length}）</div>
              ${reportList.length ? renderPinRows(reportList) : `<div class="muted-sm">暂无</div>`}
            </div>
            <div style="display:flex;flex-direction:column;gap:5px;">
              <div class="muted-sm" style="font-weight:600;color:#dce3ee;">🔄 脚本更新固定会话（${updatePins.length}）</div>
              ${updatePins.length ? renderPinRows(updatePins) : `<div class="muted-sm">暂无</div>`}
            </div>
          </div>
        `}
    `;
  }
}

window.sqOpenConversationPreview = async function sqOpenConversationPreview(conversationId) {
  const id = String(conversationId || "").trim();
  if (!id) return;
  let dlg = document.getElementById("sqConvPreviewModal");
  if (!dlg) {
    dlg = document.createElement("dialog");
    dlg.id = "sqConvPreviewModal";
    dlg.style.cssText = "max-width:760px;width:92vw;max-height:84vh;padding:0;border:1px solid rgba(124,156,255,0.32);border-radius:14px;background:#141824;color:#edf1f7;box-shadow:0 20px 60px rgba(0,0,0,0.65);overflow:hidden;";
    document.body.appendChild(dlg);
    dlg.addEventListener("click", (e) => {
      // 禁止点击遮罩误关弹窗（防止框选文字拖出窗口时误关）
    });
  }
  const renderLoading = () => {
    dlg.innerHTML = `
      <div style="display:flex;flex-direction:column;max-height:84vh;">
        <div style="display:flex;align-items:center;gap:10px;padding:14px 18px;border-bottom:1px solid rgba(255,255,255,0.08);background:#181d2c;">
          <strong style="font-size:15px;">💬 会话内容预览 #${esc(id.slice(0, 8))}</strong>
          <span style="flex:1;"></span>
          <button class="runs-btn" onclick="document.getElementById('sqConvPreviewModal').close()">关闭</button>
        </div>
        <div style="padding:26px;text-align:center;color:#9aa7c2;font-size:13px;">正在读取 Antigravity 本机会话记录...</div>
      </div>
    `;
  };
  renderLoading();
  if (!dlg.open) dlg.showModal();

  try {
    const r = await api(`/api/agy/conversation-preview?id=${encodeURIComponent(id)}&limit=14`);
    const title = r.title || `会话 #${id.slice(0, 8)}`;
    const runningBadge = r.runState === "RUN_STATE_RUNNING"
      ? `<span class="r-badge live">处理中</span>`
      : r.exists
        ? `<span class="r-badge ok">空闲</span>`
        : `<span class="r-badge warn">未找到记录</span>`;
    const isGlobal = new URLSearchParams(location.search).get("embed") === "global";
    const tipText = isGlobal
      ? "提示：左侧全页入口受限于 Antigravity 宿主协议，无法自动切到会话标签页；可直接在此阅读最新回复，或在左侧栏点击同名会话进入（从右侧辅栏打开星辉委托板时支持一键直跳）。"
      : "可直接在此查看该会话的最新对话内容，或点击右上角复制完整 ID。";
    const msgs = Array.isArray(r.messages) ? r.messages : [];
    const bodyHtml = msgs.length
      ? msgs.map((m) => {
          const isAi = m.role === "assistant";
          const tStr = m.at ? new Date(m.at).toLocaleString("zh-CN", { hour12: false, month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "";
          return `
            <div style="padding:10px 12px;border-radius:10px;border:1px solid ${isAi ? "rgba(124,156,255,0.28)" : "rgba(255,255,255,0.08)"};background:${isAi ? "rgba(124,156,255,0.08)" : "rgba(255,255,255,0.03)"};">
              <div style="display:flex;align-items:center;gap:8px;margin-bottom:6px;font-size:12px;color:#9aa7c2;">
                <strong style="color:${isAi ? "#8ec5ff" : "#ffd584"};">${isAi ? esc(window.getAgentName()) : "委托板触发 / 用户"}</strong>
                ${tStr ? `<span>${esc(tStr)}</span>` : ""}
              </div>
              <pre style="margin:0;white-space:pre-wrap;word-break:break-word;font-family:inherit;font-size:12.5px;line-height:1.6;color:#e6ecf8;">${esc(m.text)}</pre>
            </div>
          `;
        }).join("")
      : `<div style="padding:24px;text-align:center;color:#9aa7c2;font-size:13px;">该会话暂未写入对话正文（可能刚创建或已被清理）。</div>`;

    dlg.innerHTML = `
      <div style="display:flex;flex-direction:column;max-height:84vh;">
        <div style="display:flex;align-items:center;gap:8px;padding:13px 16px;border-bottom:1px solid rgba(255,255,255,0.08);background:#181d2c;flex-wrap:wrap;">
          <strong style="font-size:14.5px;color:#f6f8fc;">💬 ${esc(title)}</strong>
          ${runningBadge}
          <span style="flex:1;"></span>
          <button class="runs-btn" onclick="sqCopyText('${esc(id)}', this, { okLabel: '✓ 已复制', okToast: '已复制完整会话 ID' })">📋 复制 ID</button>
          <button class="runs-btn" onclick="sqOpenConversationPreview('${esc(id)}')">↻ 刷新</button>
          <button class="runs-btn primary" onclick="document.getElementById('sqConvPreviewModal').close()">关闭</button>
        </div>
        <div style="padding:8px 16px;background:rgba(250,204,21,0.07);border-bottom:1px solid rgba(250,204,21,0.18);font-size:12px;color:#cbd5e1;line-height:1.5;">
          ${esc(tipText)}
        </div>
        <div id="sqConvPreviewBody" style="padding:14px 16px;overflow-y:auto;display:flex;flex-direction:column;gap:10px;flex:1;">
          ${bodyHtml}
        </div>
      </div>
    `;
    const box = document.getElementById("sqConvPreviewBody");
    if (box) box.scrollTop = box.scrollHeight;
  } catch (err) {
    dlg.innerHTML = `
      <div style="padding:20px;">
        <div style="margin-bottom:12px;color:#fca5a5;">读取会话失败：${esc(err?.message || err)}</div>
        <button class="runs-btn primary" onclick="document.getElementById('sqConvPreviewModal').close()">关闭</button>
      </div>
    `;
  }
};

window.sqJumpConversation = async function sqJumpConversation(conversationId, btn = null, fbKey = "") {
  const id = String(conversationId || "").trim();
  if (!id) {
    toast("未找到有效的会话 ID", "warn");
    return false;
  }
  const key = fbKey || btn?.dataset?.fbKey || "";
  const isGlobalMcpEmbed = new URLSearchParams(location.search).get("embed") === "global";

  // 左侧全页 MCP App 宿主不支持 toggle-conversation，直接打开内置会话预览弹窗并复制 ID，绝不弹假跳转提示
  if (isGlobalMcpEmbed) {
    window.sqOpenConversationPreview(id);
    if (btn || key) window.sqFlashBtn(key || btn, { state: "ok", label: "✓ 已打开预览", ms: 1600, fbKey: key });
    return true;
  }

  try {
    if (window.sidecar?.ui && typeof window.sidecar.ui.toggleConversation === "function") {
      window.sidecar.ui.toggleConversation(id);
      if (btn || key) window.sqFlashBtn(key || btn, { state: "ok", label: "✓ 已跳转", ms: 1600, fbKey: key });
      toast(`已跳转到会话 #${id.slice(0, 8)}~`, "ok");
      return true;
    }
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ type: "toggle-conversation", payload: { conversationId: id } }, "*");
      if (btn || key) window.sqFlashBtn(key || btn, { state: "ok", label: "✓ 已跳转", ms: 1600, fbKey: key });
      toast(`已跳转到会话 #${id.slice(0, 8)}~`, "ok");
      return true;
    }
  } catch {}
  window.sqOpenConversationPreview(id);
  await window.sqCopyText(id, btn, {
    fbKey: key,
    okLabel: "✓ 已预览并复制",
    okToast: `已打开会话预览并复制 ID #${id.slice(0, 8)}~`
  });
  return false;
};

window.toggleReusePinnedSessions = async (checked) => {
  try {
    const r = await api("/api/agy/config", {
      method: "POST",
      body: JSON.stringify({ reusePinnedSessions: Boolean(checked) })
    });
    if (r.agyConfig) STATE.agyConfig = r.agyConfig;
    renderAll();
    const dlg = document.getElementById("monitorPolicyModal");
    const body = document.getElementById("monitorPolicyModalBody");
    if (dlg && dlg.open && body && typeof window.renderMonitorSettingsInnerHtml === "function") {
      body.innerHTML = window.renderMonitorSettingsInnerHtml();
    }
    toast(checked ? "已开启按游戏固定会话续聊~" : "已关闭固定会话复用（下次将新建会话）", "ok");
  } catch (e) {
    toast("保存失败: " + e.message, "err");
  }
};

window.syncPinnedSessionsNow = async (btn = null) => {
  await window.sqWithBtn(
    btn || "sync-pinned-agy",
    { fbKey: btn?.dataset?.fbKey || "sync-pinned-agy", busyLabel: "扫描中...", okLabel: "✓ 已同步", errPrefix: "扫描失败" },
    async () => {
      const r = await api("/api/agy/pinned/sync", { method: "POST", body: JSON.stringify({ overwrite: false }) });
      if (r.agyConfig) STATE.agyConfig = r.agyConfig;
      renderAll();
      const dlg = document.getElementById("monitorPolicyModal");
      const body = document.getElementById("monitorPolicyModalBody");
      if (dlg && dlg.open && body && typeof window.renderMonitorSettingsInnerHtml === "function") {
        body.innerHTML = window.renderMonitorSettingsInnerHtml();
      }
      return {
        __okToast: r.matched > 0
          ? `已新认领 ${r.matched} 个已有会话（当前共绑定 ${r.totalPinned || 0} 个固定会话）~`
          : `扫描完成，当前已绑定 ${r.totalPinned || 0} 个固定会话~`
      };
    }
  );
};

window.clearPinnedSession = async (sessionKey, label = "", btn = null) => {
  await window.sqWithBtn(
    btn || `clear-pin-${sessionKey}`,
    { fbKey: btn?.dataset?.fbKey || `clear-pin-${sessionKey}`, busyLabel: "重置中...", okLabel: "✓ 已重置", okToast: `已重置「${label || sessionKey}」的固定会话，下次将自动新建~`, errPrefix: "重置失败" },
    async () => {
      const r = await api("/api/agy/pinned/clear", { method: "POST", body: JSON.stringify({ sessionKey }) });
      if (r.agyConfig) STATE.agyConfig = r.agyConfig;
      renderAll();
      const dlg = document.getElementById("monitorPolicyModal");
      const body = document.getElementById("monitorPolicyModalBody");
      if (dlg && dlg.open && body && typeof window.renderMonitorSettingsInnerHtml === "function") {
        body.innerHTML = window.renderMonitorSettingsInnerHtml();
      }
    }
  );
};

function renderAll() {
  if (!STATE) return;
  return window.sqPreserveScroll(() => renderAllInner());
}

function renderAllInner() {
  if (!STATE) return;
  LAST_BOARD_RENDER_AT = Date.now();
  applyStaticAgentLabels();
  const games = STATE.games?.games || [];
  const pipe = STATE.pipeline || { order: [], disabled: [] };
  const runner = STATE.runner || { running: false, logs: [] };
  const calItems = STATE.calendar?.items || [];
  const calStats = STATE.calendar?.stats || {};

  document.getElementById("dataDirHint").textContent = "独立数据目录: " + (STATE.dataDir || "~/.gemini/sweetquest");
  document.getElementById("cntGames").textContent = String(games.length);
  document.getElementById("cntCal").textContent = String(calStats.ongoing ?? calItems.length);

  // 渲染活动日历
  renderCalendar();

  // 渲染每日日报
  if (typeof window.renderReportPage === "function") window.renderReportPage();

  // 渲染运行监控
  if (typeof window.renderRunsPage === "function") window.renderRunsPage();

  // 渲染清晰双栏脚本库与编排定时
  syncCruiseScopeButtons(runner);
  if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();

  // 渲染通知设置与 Agent 会话分组设置
  const n = STATE.notify || {};
  document.getElementById("chkNotifyEnabled").checked = Boolean(n.enabled);
  document.getElementById("inOwnerQQ").value = n.ownerQQ || "";
  document.getElementById("inHttpUrl").value = n.httpUrl || "http://127.0.0.1:3000";
  document.getElementById("inSnowDir").value = n.snowlumaHomeDir || "";
  const chkGrp = document.getElementById("chkGroupReportEnabled");
  if (chkGrp) chkGrp.checked = Boolean(n.groupReportEnabled);
  document.getElementById("notifyLastStatus").textContent = n.lastStatus ? ("个人私聊最近推送：" + n.lastStatus) : "";
  const grpStatusEl = document.getElementById("notifyGroupLastStatus");
  if (grpStatusEl) grpStatusEl.textContent = n.lastGroupStatus ? ("QQ 群最近推送：" + n.lastGroupStatus) : "";
  if (typeof window.renderNotifySyncedGroups === "function") window.renderNotifySyncedGroups();
  if (typeof window.renderSnowGroupChips === "function") window.renderSnowGroupChips();

  renderAgySettingsCard();

  const hist = STATE.runs?.history || [];
  document.getElementById("runsHistory").innerHTML = hist.length
    ? hist.slice(0, 10).map((h) => {
        const ok = (h.results || []).filter((r) => r.status === "done").length;
        return `<div>• ${new Date(h.startedAt).toLocaleString("zh-CN")} | ${h.mode === "pipeline" ? "全队列" : "单游戏"} | 成功 ${ok}/${(h.results || []).length} | 耗时 ${h.totalSec}s</div>`;
      }).join("")
    : "暂无巡航历史记录";

  if (typeof window.sqApplyBtnFeedback === "function") window.sqApplyBtnFeedback();
}

window.switchTab = function switchTab(tabName) {
  document.querySelectorAll(".tab").forEach((b) => b.classList.toggle("active", b.dataset.tab === tabName));
  document.querySelectorAll(".panel").forEach((p) => p.classList.toggle("active", p.id === "panel-" + tabName));
  try { localStorage.setItem("sq_active_tab", tabName); } catch {}
};

// ==================== 活动日历交互 ====================
window.selectCalGame = (gid) => {
  const next = gid || "all";
  const changed = CAL_UI.selectedGame !== next;
  CAL_UI.selectedGame = next;
  CAL_UI.statusFilter = "all";
  renderCalendar(changed ? { resetSelectors: [".cal-main"] } : undefined);
};

window.setCalStatusFilter = (key) => {
  CAL_UI.statusFilter = CAL_UI.statusFilter === key ? "all" : key;
  renderCalendar();
};

window.toggleHideGame = async (gid, hidden) => {
  try {
    const r = await api("/api/calendar/hide-game", { method: "POST", body: JSON.stringify({ gameId: gid, hidden }) });
    STATE.calendar = r.calendar;
    renderAll();
    toast(hidden ? "已在时间轴隐藏该游戏" : "已恢复显示该游戏");
  } catch (e) { toast(e.message); }
};

window.cycleActProgress = async (id, cur) => {
  const next = nextProgress(cur);
  try {
    const r = await api("/api/calendar/progress", { method: "POST", body: JSON.stringify({ id, progress: next }) });
    STATE.calendar = r.calendar;
    renderAll();
    toast(`活动进度已更新：${progressLabel(next)}`, "ok");
  } catch (e) { toast(e.message, "err"); }
};

window.setActProgressDirect = async (id, progress) => {
  try {
    const r = await api("/api/calendar/progress", { method: "POST", body: JSON.stringify({ id, progress }) });
    STATE.calendar = r.calendar;
    renderAll();
    window.openActivityDialog(id);
    toast(`活动进度已更新：${progressLabel(progress)}`, "ok");
  } catch (e) { toast(e.message, "err"); }
};

window.refreshCal = async (gameId = "", btn = null) => {
  const fbKey = gameId ? `cal-refresh-${gameId}` : "cal-refresh-all";
  toast(gameId ? "正在同步该游戏的最新活动..." : "正在向 SRA 公共 API 刷新全部游戏活动...", "info");
  await window.sqWithBtn(
    btn || fbKey,
    { fbKey, busyLabel: "刷新中...", okLabel: "✓ 已刷新", errPrefix: "刷新失败" },
    async () => {
      const r = await api("/api/calendar/refresh", { method: "POST", body: JSON.stringify({ gameId }) });
      STATE.calendar = r.calendar;
      renderAll();
      return { __okToast: `刷新完成：同步 ${r.report.fetchedCount} 条活动，共 ${r.report.total} 项` };
    }
  );
};

window.toggleActExpand = (id) => {
  CAL_UI.expandedId = CAL_UI.expandedId === id ? null : id;
  renderCalendar();
};

window.addActTodo = async (id) => {
  const input = document.getElementById("todo-input-" + id);
  const text = input ? input.value.trim() : "";
  if (!text) { toast("请先输入要做的事情内容~", "warn"); if (input) input.focus(); return; }
  try {
    const r = await api("/api/calendar/todo", { method: "POST", body: JSON.stringify({ id, op: "add", text }) });
    STATE.calendar = r.calendar;
    CAL_UI.expandedId = id;
    renderAll();
    toast("已添加待办事项", "ok");
    const nextInput = document.getElementById("todo-input-" + id);
    if (nextInput) nextInput.focus();
  } catch (e) { toast(e.message, "err"); }
};

window.toggleActTodo = async (id, text, done) => {
  try {
    const r = await api("/api/calendar/todo", { method: "POST", body: JSON.stringify({ id, op: "toggle", text, done }) });
    STATE.calendar = r.calendar;
    renderAll();
    toast(done ? "已勾选完成" : "已取消勾选", "ok");
  } catch (e) { toast(e.message, "err"); }
};

window.removeActTodo = async (id, text) => {
  try {
    const r = await api("/api/calendar/todo", { method: "POST", body: JSON.stringify({ id, op: "remove", text }) });
    STATE.calendar = r.calendar;
    renderAll();
    toast("已删除待办项", "ok");
  } catch (e) { toast(e.message, "err"); }
};

window.toggleActDoneCheck = async (id, checked) => {
  try {
    const r = await api("/api/calendar/progress", { method: "POST", body: JSON.stringify({ id, progress: checked ? "done" : "none" }) });
    STATE.calendar = r.calendar;
    renderAll();
    toast(checked ? "已标记该活动做完~" : "已恢复为未记录", "ok");
  } catch (e) { toast(e.message, "err"); }
};

window.deleteAct = async (id) => {
  try {
    const r = await api("/api/calendar/delete", { method: "POST", body: JSON.stringify({ id }) });
    STATE.calendar = r.calendar;
    if (CAL_UI.expandedId === id) CAL_UI.expandedId = null;
    renderAll();
    toast("已移除该活动条目", "ok");
  } catch (e) { toast(e.message, "err"); }
};

async function dispatchAgyTask({
  title,
  prompt,
  okMsg,
  btn = null,
  fbKey = "",
  scene = "",
  model = "",
  sessionKey = "",
  sessionScope = "",
  sessionLabel = "",
  matchLabels = [],
  tags = ["星辉委托板"]
}) {
  if (btn || fbKey) window.sqFlashBtn(btn || fbKey, { state: "busy", label: "唤起中...", fbKey });
  const chosenModel = String(model || (scene ? window.getSceneModelValue(scene) : "") || "").trim();
  try {
    const r = await api("/api/agy/dispatch", {
      method: "POST",
      body: JSON.stringify({ title, prompt, scene, model: chosenModel, tags, sessionKey, sessionScope, sessionLabel, matchLabels })
    });
    if (r && r.ok) {
      if (r.agyConfig) {
        STATE.agyConfig = r.agyConfig;
        renderAll();
      }
      const locHint = r.projectName ? `（项目「${r.projectName}」）` : "";
      const idHint = r.conversationId ? ` #${r.conversationId.slice(0, 8)}` : "";
      const modeHint = r.reused ? "（已在原固定会话继续）" : (sessionKey ? "（已建固定会话）" : "");
      if (btn || fbKey) {
        window.sqFlashBtn(fbKey || btn, {
          state: "ok",
          label: r.reused ? "✓ 已在原会话续聊" : (sessionKey ? "✓ 已建固定会话" : "✓ 已新建会话"),
          ms: 2200,
          fbKey
        });
      }
      toast(`${okMsg}${modeHint}${locHint}${idHint}，可在 Antigravity 左侧查看~`, "ok");
      return true;
    }
    await window.sqCopyText(prompt, null, { okToast: "" });
    if (btn || fbKey) window.sqFlashBtn(fbKey || btn, { state: "ok", label: "✓ 已复制指令", ms: 2000, fbKey });
    toast(`未能直连 Antigravity 会话（${r?.error || "服务未就绪"}），已复制指令到剪贴板~`, "warn");
    return false;
  } catch (e) {
    await window.sqCopyText(prompt, null, { okToast: "" });
    if (btn || fbKey) window.sqFlashBtn(fbKey || btn, { state: "err", label: "✗ 已复制兜底", ms: 2000, fbKey });
    toast(`直连异常（${e.message}），已复制指令到剪贴板~`, "warn");
    return false;
  }
}

function getManualWebSources(gameObj) {
  const seen = new Set();
  const list = [];
  for (const s of [...(gameObj?.sources || []), ...(STATE?.calendar?.sources?.[gameObj?.id] || [])]) {
    if (!s || s.auto) continue;
    const key = String(s.homepage || s.name || "").trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    list.push({ name: s.name || key, homepage: s.homepage || "" });
  }
  return list;
}
window.getManualWebSources = getManualWebSources;

function buildSingleGameNoticePrompt(g, sourceHint = "") {
  const webSources = getManualWebSources(g);
  const srcLines = webSources.map((s) => `- ${s.name}${s.homepage ? ` (${s.homepage})` : ""}`);
  const hasKnown = Boolean(sourceHint || srcLines.length > 0);
  const srcBlock = sourceHint
    ? `\n指定读取的已有来源：\n- ${sourceHint}`
    : (srcLines.length ? `\n已保存的网页来源清单（直接读取，无需重新全网搜来源）：\n${srcLines.join("\n")}` : "");
  const nowStr = new Date().toLocaleString("zh-CN", { hour12: false });
  const calPath = STATE?.dataDir ? `${String(STATE.dataDir).replace(/[\\/]+$/, "")}\\calendar.json` : "~/.gemini/sweetquest/calendar.json";
  const prompt = hasKnown
    ? [
        `【定期更新 · ${nowStr}】请直接根据下面已保存的网页来源，读取「${g.name}」当前最新限时活动、卡池与起止时间，增量更新到星辉委托板日历文件 ${calPath}（game="${g.id}"）。${srcBlock}`,
        `执行要求：`,
        `1. **不要从头全网重找来源**，直接从上面列出的已有网页里优先读最实时的一手源（如 B站官号动态 / 官网公告 / Wiki 活动一览），仅在某个网址失效打不开时才补充替换；`,
        `2. 每条活动包含 id、game("${g.id}")、name、kind、startsAt/endsAt（毫秒时间戳）、description、url、source、sourceAt；如有商店延后截止填 shopEndsAt，如有封面图填 cover；`,
        `3. 保留已有未过期条目与用户已勾选的 todo/done/progressMap，严禁覆盖其他游戏数据，结束后简明汇报新增或变更的活动。`
      ].join("\n")
    : [
        `【首次查找 · ${nowStr}】请帮我上网寻找「${g.name}」稳定的官方活动公告/Wiki 网页来源，查询当前最新限时活动与起止时间，并整理写入星辉委托板日历文件 ${calPath}（game="${g.id}"）。`,
        `写入要求：`,
        `1. 每条活动包含 id、game("${g.id}")、name、kind、startsAt/endsAt（毫秒时间戳）、description、url、source、sourceAt；如有商店延后截止可填 shopEndsAt，如有封面图可填 cover；`,
        `2. 保留已有未过期条目与用户已勾选的 todo/done/progressMap，不要覆盖其他游戏数据；`,
        `3. 把找到的稳定官方公告站 / B站官号 / Wiki 网址保存进 calendar.json 的 sources["${g.id}"]，方便以后直接按已有网页更新。`
      ].join("\n");
  return { prompt, hasKnown };
}

window.askAgyReadNotices = async (gid, sourceHint = "", btn = null) => {
  const g = (STATE.calendar?.games || []).find((x) => x.id === gid);
  if (!g) return;
  const { prompt, hasKnown } = buildSingleGameNoticePrompt(g, sourceHint);
  await dispatchAgyTask({
    title: `查询活动公告: ${g.name}`,
    prompt,
    scene: "notice",
    okMsg: hasKnown ? `已让${agentName()}按已有网页更新「${g.name}」` : `已让${agentName()}查询「${g.name}」活动公告`,
    btn,
    fbKey: btn?.dataset?.fbKey || "",
    sessionKey: `notice:${g.id}`,
    sessionScope: "notice",
    sessionLabel: g.name,
    matchLabels: [g.name, g.defaultName, g.id].filter(Boolean),
    tags: ["星辉委托板", "活动公告"]
  });
};

const BATCH_WEB_UI = { selected: new Set() };

window.openBatchWebUpdateModal = () => {
  const games = (STATE?.calendar?.games || []).filter((g) => getManualWebSources(g).length > 0);
  if (!games.length) {
    toast("目前还没有保存任何灰点网页来源哦~", "warn");
    return;
  }
  BATCH_WEB_UI.selected = new Set(games.map((g) => g.id));
  renderBatchWebUpdateModal();
  const dlg = document.getElementById("actDetailModal");
  if (dlg && !dlg.open) dlg.showModal();
};

window.toggleBatchWebGame = (gid, checked) => {
  if (checked) BATCH_WEB_UI.selected.add(gid);
  else BATCH_WEB_UI.selected.delete(gid);
  renderBatchWebUpdateModal();
};

window.pickBatchWebPreset = (mode) => {
  const games = (STATE?.calendar?.games || []).filter((g) => getManualWebSources(g).length > 0);
  if (mode === "noAuto") {
    BATCH_WEB_UI.selected = new Set(games.filter((g) => !g.hasAutoSource).map((g) => g.id));
  } else {
    BATCH_WEB_UI.selected = new Set(games.map((g) => g.id));
  }
  renderBatchWebUpdateModal();
};

function renderBatchWebUpdateModal() {
  const games = (STATE?.calendar?.games || []).filter((g) => getManualWebSources(g).length > 0);
  const noAutoCount = games.filter((g) => !g.hasAutoSource).length;
  const selCount = Array.from(BATCH_WEB_UI.selected).filter((id) => games.some((g) => g.id === id)).length;
  const pinnedMap = STATE?.agyConfig?.pinnedSessions || {};
  const reuseOn = STATE?.agyConfig?.reusePinnedSessions !== false;

  document.getElementById("actDetailBody").innerHTML = `
    <div class="ae-wrap" style="max-width:640px;margin:0 auto;">
      <div class="row-between">
        <div>
          <h3 style="margin:0; font-size:15.5px; color:#fff;">✨ 一键按已有网页源更新活动</h3>
          <div class="muted-sm" style="margin-top:3px;">${reuseOn ? "将按顺序在每款游戏对应的固定公告会话中继续更新（自动串行排队，不新建多余会话、不互相覆盖日历）~" : `将按已保存的 ⚪ 灰点网页清单交给${esc(agentName())}更新，不重新全网找来源~`}</div>
        </div>
        <button class="mg-close-btn" onclick="document.getElementById('actDetailModal').close()">✕</button>
      </div>

      <div class="btn-row" style="gap:8px;flex-wrap:wrap;align-items:center;">
        <button type="button" class="chip-btn ${selCount === games.length ? "active" : ""}" onclick="pickBatchWebPreset('all')">全部有网页源的（${games.length} 款）</button>
        ${noAutoCount > 0 ? `<button type="button" class="chip-btn ${selCount === noAutoCount && games.filter((g) => !g.hasAutoSource).every((g) => BATCH_WEB_UI.selected.has(g.id)) ? "active" : ""}" onclick="pickBatchWebPreset('noAuto')">仅无绿点自动源（${noAutoCount} 款，省时）</button>` : ""}
        <span style="flex:1;"></span>
        ${window.renderSceneModelSelectHtml("notice", { compact: true, idSuffix: "batchModal" })}
      </div>

      <div style="display:flex;flex-direction:column;gap:6px;max-height:46vh;overflow-y:auto;padding-right:4px;">
        ${games.map((g) => {
          const srcs = getManualWebSources(g);
          const checked = BATCH_WEB_UI.selected.has(g.id);
          const preview = srcs.slice(0, 2).map((s) => s.name).join(" / ") + (srcs.length > 2 ? ` 等 ${srcs.length} 个` : "");
          const pin = pinnedMap[`notice:${g.id}`];
          return `
            <label class="gv-status-fig" style="flex-direction:row;align-items:center;gap:10px;padding:9px 12px;cursor:pointer;">
              <input type="checkbox" ${checked ? "checked" : ""} onchange="toggleBatchWebGame('${esc(g.id)}', this.checked)" style="accent-color:var(--cyan);" />
              <span class="g-dot" style="background:${esc(g.color)};flex-shrink:0;"></span>
              <span style="flex:1;min-width:0;display:flex;flex-direction:column;gap:2px;">
                <span style="font-size:13px;font-weight:700;color:#f1f5fb;">${esc(g.name)}</span>
                <span class="muted-sm" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${esc(srcs.map((s) => s.name + (s.homepage ? " " + s.homepage : "")).join("\n"))}">${esc(preview)}</span>
              </span>
              ${reuseOn && pin ? `<span class="meta-chip" title="将在原会话继续">📌 #${esc(String(pin.conversationId).slice(0, 8))}</span>` : ""}
              <span class="r-badge ${g.hasAutoSource ? "ok" : "live"}">${g.hasAutoSource ? "含自动源" : "纯网页源"}</span>
              <span class="meta-chip">${srcs.length} 网页</span>
            </label>
          `;
        }).join("")}
      </div>

      <div class="dlg-footer" style="margin-top:4px;">
        <button type="button" onclick="document.getElementById('actDetailModal').close()">取消</button>
        <button type="button" class="btn-primary" data-fb-key="batch-web-go" ${selCount === 0 ? "disabled" : ""} onclick="submitBatchWebUpdate(this)">✨ 逐款在原会话更新（${selCount} 款）</button>
      </div>
    </div>
  `;
}

window.submitBatchWebUpdate = async (btn = null) => {
  const games = (STATE?.calendar?.games || []).filter((g) => BATCH_WEB_UI.selected.has(g.id) && getManualWebSources(g).length > 0);
  if (!games.length) {
    toast("请至少勾选一款游戏哦~", "warn");
    return;
  }
  const reuseOn = STATE?.agyConfig?.reusePinnedSessions !== false;
  if (reuseOn) {
    const noticeModel = window.getSceneModelValue("notice");
    const items = games.map((g) => {
      const { prompt } = buildSingleGameNoticePrompt(g, "");
      return {
        title: `查询活动公告: ${g.name}`,
        prompt,
        scene: "notice",
        model: noticeModel,
        tags: ["星辉委托板", "活动公告"],
        sessionKey: `notice:${g.id}`,
        sessionScope: "notice",
        sessionLabel: g.name,
        matchLabels: [g.name, g.defaultName, g.id].filter(Boolean)
      };
    });
    const ok = await window.sqWithBtn(
      btn || "batch-web-go",
      { fbKey: "batch-web-go", busyLabel: "派发中...", okLabel: "✓ 已开始排队续聊", errPrefix: "派发失败" },
      async () => {
        const r = await api("/api/agy/dispatch-batch", { method: "POST", body: JSON.stringify({ items, scene: "notice", model: noticeModel }) });
        if (!r || !r.ok) {
          toast(r?.error || "派发失败，请确认 Antigravity 本地服务在线", "err");
          return false;
        }
        if (r.agyConfig) {
          STATE.agyConfig = r.agyConfig;
          renderAll();
        }
        const firstNote = r.first?.reused ? "原固定会话" : "新固定会话";
        const msg = games.length === 1
          ? `已在「${games[0].name}」的${firstNote}继续更新活动~`
          : `已先启动第 1 款「${games[0].name}」（${firstNote}），其余 ${games.length - 1} 款将等前一款写完后自动依次在各自原会话继续~`;
        return { __okToast: msg };
      }
    );
    if (ok !== false) {
      const dlg = document.getElementById("actDetailModal");
      if (dlg && dlg.open) dlg.close();
    }
    return;
  }

  // 未开启固定会话复用时，沿用单会话打包模式
  const blocks = games.map((g, idx) => {
    const srcs = getManualWebSources(g)
      .map((s) => `  - ${s.name}${s.homepage ? ` (${s.homepage})` : ""}`)
      .join("\n");
    return `${idx + 1}. **${g.name}**（game="${g.id}"${g.hasAutoSource ? "，已有自动源，仅补漏官方新活动/商店截止" : "，无自动源，需完整更新活动"}）：\n${srcs}`;
  }).join("\n\n");

  const calPath = STATE?.dataDir ? `${String(STATE.dataDir).replace(/[\\/]+$/, "")}\\calendar.json` : "~/.gemini/sweetquest/calendar.json";
  const prompt = [
    `请帮我一次性按下面各游戏**已保存的网页来源清单**，批量更新星辉委托板日历文件 ${calPath} 中这 ${games.length} 款游戏的最新限时活动与起止时间：`,
    ``,
    blocks,
    ``,
    `严格执行要求：`,
    `1. **不要从头全网重找来源**！直接读取上面已列出的网址，每款游戏优先挑 1~2 个最实时的一手源（例如 B站官号动态 / 官网公告 / Wiki 活动一览）核对即可；`,
    `2. 增量写入 ${calPath}，每条活动填齐 id、game、name、kind、startsAt/endsAt（毫秒时间戳）、description、url、source、sourceAt（有商店延期填 shopEndsAt，有封面填 cover）；`,
    `3. 完整保留原有未过期条目与用户已勾选的 todo / done / progressMap / sources / banners / gameOverrides，严禁覆盖未勾选的其他游戏数据；`,
    `4. 全部更新完后，用一张简洁清单汇总每款游戏新增或更新了哪些活动，以及是否有失效需要更换的链接。`
  ].join("\n");

  const ok = await dispatchAgyTask({
    title: `批量更新 ${games.length} 款游戏网页源活动`,
    prompt,
    scene: "notice",
    okMsg: `已打包 ${games.length} 款游戏的已有网页源交给${agentName()}批量更新`,
    btn,
    fbKey: "batch-web-go"
  });
  if (ok) {
    const dlg = document.getElementById("actDetailModal");
    if (dlg && dlg.open) dlg.close();
  }
};

function renderMoreGamesDialog() {
  const catalog = STATE?.calendar?.sraCatalog || [];
  const grid = document.getElementById("sraCatalogGrid");
  if (!grid) return;
  grid.innerHTML = catalog.map((g) => `
    <label class="mg-sra-item" id="mg-item-${esc(g.id)}">
      <input type="checkbox" ${g.followed ? "checked" : ""} onchange="toggleSraFollow('${esc(g.id)}', this.checked)" />
      <span class="mg-sra-name" title="${esc(g.name)}">${esc(g.name)}</span>
    </label>
  `).join("");
}

window.toggleSraFollow = async (id, followed) => {
  const row = document.getElementById("mg-item-" + id);
  if (row) row.classList.add("is-busy");
  try {
    const r = await api("/api/calendar/follow-sra", { method: "POST", body: JSON.stringify({ id, followed }) });
    STATE.calendar = r.calendar;
    if (!followed && CAL_UI.selectedGame === id) CAL_UI.selectedGame = "all";
    renderAll();
    renderMoreGamesDialog();
    const item = (STATE.calendar.sraCatalog || []).find((x) => x.id === id);
    toast(followed ? `已添加「${item?.name || id}」并同步最新活动` : `已隐藏「${item?.name || id}」（数据仍保留）`);
  } catch (e) {
    toast("操作失败: " + e.message);
    renderMoreGamesDialog();
  } finally {
    if (row) row.classList.remove("is-busy");
  }
};

window.removeCustomGamePage = async (id, name) => {
  try {
    const r = await api("/api/calendar/remove-game", { method: "POST", body: JSON.stringify({ id }) });
    STATE.calendar = r.calendar;
    CAL_UI.selectedGame = "all";
    renderAll();
    toast(`已移除「${name}」游戏页`);
  } catch (e) { toast(e.message); }
};

// ==================== 委托看板 / QQ 交互 ====================
async function savePipelineFlags() {
  const pipe = STATE.pipeline;
  pipe.continueOnError = document.getElementById("chkContinueErr").checked;
  pipe.notifyOnComplete = document.getElementById("chkNotifyDone").checked;
  pipe.notifyOnError = document.getElementById("chkNotifyErr").checked;
  const r = await api("/api/pipeline/save", { method: "POST", body: JSON.stringify(pipe) });
  STATE.pipeline = r.pipeline;
  toast("队列规则已保存");
}

// ==================== 全量巡航范围（分裂按钮 + 范围勾选弹层） ====================
function getCruiseOrderedGames() {
  const games = (STATE.games?.games || []).slice();
  const order = STATE.pipeline?.order || [];
  const disabledSet = new Set(STATE.pipeline?.disabled || []);
  const rank = new Map(order.map((id, i) => [id, i]));
  const ordered = games
    .map((g, i) => ({ g, key: rank.has(g.id) ? rank.get(g.id) : order.length + i }))
    .sort((a, b) => a.key - b.key)
    .map((x) => x.g);
  const enabledGames = ordered.filter((g) => !disabledSet.has(g.id));
  return { orderedGames: ordered, disabledSet, enabledGames, totalGames: ordered.length };
}

function syncCruiseScopeButtons(runner) {
  const main = document.getElementById("btnStartAll");
  const caret = document.getElementById("btnStartAllFilter");
  const stop = document.getElementById("btnStop");
  const split = document.getElementById("sqSplitRun");
  if (!main || !caret || !stop) return;
  const running = Boolean(runner?.running);
  const { orderedGames, disabledSet, enabledGames, totalGames } = getCruiseOrderedGames();
  const disabledCount = disabledSet.size;
  if (split) split.classList.toggle("is-running", running);
  const skippedNames = orderedGames.filter((g) => disabledSet.has(g.id)).map((g) => g.name);
  if (disabledCount === 0) {
    main.textContent = "▶ 巡航全部委托";
    main.title = "一键启动全部委托的巡航";
  } else {
    main.textContent = `▶ 巡航委托 (${enabledGames.length}/${totalGames})`;
    main.title = skippedNames.length ? `本次全量巡航将跳过：${skippedNames.join("、")}` : "";
  }
  caret.classList.toggle("is-filtered", disabledCount > 0);
  caret.title = disabledCount > 0
    ? `已跳过 ${disabledCount} 款：${skippedNames.join("、")}（点击调整范围）`
    : "选择全量巡航要跳过/包含的委托";
  const allSkipped = enabledGames.length === 0;
  main.disabled = running || allSkipped;
  if (allSkipped) main.title = "当前全量巡航已全部跳过，请点右侧 ▾ 勾选至少 1 款";
  caret.disabled = running;
  stop.style.display = running ? "inline-flex" : "none";
  if (running) window.closeCruiseScopePopover();
}

function isCruiseScopePopoverOpen() {
  const pop = document.getElementById("cruiseScopePopover");
  return Boolean(pop && !pop.hidden);
}

function renderCruiseScopePopover() {
  const pop = document.getElementById("cruiseScopePopover");
  if (!pop) return;
  const { orderedGames, disabledSet, enabledGames, totalGames } = getCruiseOrderedGames();
  const rowsHtml = orderedGames.map((g) => {
    const skipped = disabledSet.has(g.id);
    const isEmu = String(g.inputMode || "desktop").toLowerCase() === "emulator";
    return `
      <label class="sq-cruise-row ${skipped ? "is-skipped" : ""}" title="${skipped ? "已跳过：全量巡航时不会运行，仍可单独运行" : "参与全量巡航"}">
        <input type="checkbox" ${skipped ? "" : "checked"} onchange="toggleGameEnabled('${esc(g.id)}', this.checked)" />
        <span class="sq-cruise-row-main">
          <span class="sq-cruise-row-name">${esc(g.name)}</span>
          <span class="sq-cruise-row-mode ${isEmu ? "emulator" : "desktop"}">${isEmu ? "模拟器" : "鼠标键盘"}</span>
        </span>
        <span class="sq-cruise-row-state ${skipped ? "skipped" : ""}">${skipped ? "已跳过" : "参与"}</span>
      </label>`;
  }).join("");

  pop.innerHTML = `
    <div class="sq-cruise-head">
      <div class="sq-cruise-head-main">
        <strong>全量巡航范围</strong>
        <span class="sq-cruise-count">已选 ${enabledGames.length} / ${totalGames}</span>
        ${disabledSet.size > 0 ? `<span class="sq-cruise-count is-skip">跳过 ${disabledSet.size} 项</span>` : ""}
      </div>
      <div class="sq-cruise-quick">
        <button type="button" class="btn-sm" onclick="setCruiseScopeAll(true)">全选</button>
        <button type="button" class="btn-sm" onclick="setCruiseScopeInvert()">反选</button>
        <button type="button" class="btn-sm" onclick="setCruiseScopeAll(false)">全不选</button>
      </div>
    </div>
    <div class="sq-cruise-list">${rowsHtml || `<div class="sq-cruise-empty">暂无可巡航的委托</div>`}</div>
    <div class="sq-cruise-foot">
      <span class="sq-cruise-hint">取消勾选的游戏在全量巡航时将跳过，随时可重新勾选</span>
      <button type="button" class="btn-primary btn-sm sq-cruise-run" ${enabledGames.length === 0 ? "disabled" : ""} onclick="runCruiseFromScopePopover()">▶ 立即巡航 (${enabledGames.length})</button>
    </div>`;
}

function positionCruiseScopePopover() {
  const pop = document.getElementById("cruiseScopePopover");
  const caret = document.getElementById("btnStartAllFilter");
  if (!pop || !caret || pop.hidden) return;
  const r = caret.getBoundingClientRect();
  const width = 340;
  let left = Math.round(r.right - width);
  left = Math.max(8, Math.min(left, window.innerWidth - width - 8));
  pop.style.top = `${Math.round(r.bottom + 8)}px`;
  pop.style.left = `${left}px`;
  pop.style.width = `${width}px`;
  pop.style.setProperty("--arrow-left", `${Math.round(r.left + r.width / 2 - left)}px`);
}

window.toggleCruiseScopePopover = function toggleCruiseScopePopover() {
  if (isCruiseScopePopoverOpen()) window.closeCruiseScopePopover();
  else window.openCruiseScopePopover();
};

window.openCruiseScopePopover = function openCruiseScopePopover() {
  const pop = document.getElementById("cruiseScopePopover");
  const caret = document.getElementById("btnStartAllFilter");
  if (!pop || !caret || caret.disabled) return;
  renderCruiseScopePopover();
  pop.hidden = false;
  caret.classList.add("is-open");
  caret.setAttribute("aria-expanded", "true");
  positionCruiseScopePopover();
};

window.closeCruiseScopePopover = function closeCruiseScopePopover() {
  const pop = document.getElementById("cruiseScopePopover");
  const caret = document.getElementById("btnStartAllFilter");
  if (pop) pop.hidden = true;
  if (caret) {
    caret.classList.remove("is-open");
    caret.setAttribute("aria-expanded", "false");
  }
};

// 0 延迟乐观更新 STATE.pipeline.disabled + 立刻重绘；后台持久化，失败回滚并 toast
async function persistCruiseDisabled(nextSet) {
  const prev = (STATE.pipeline?.disabled || []).slice();
  const nextList = Array.from(nextSet);
  STATE.pipeline = { ...(STATE.pipeline || {}), disabled: nextList };
  renderAll();
  if (isCruiseScopePopoverOpen()) {
    renderCruiseScopePopover();
    positionCruiseScopePopover();
  }
  try {
    const r = await api("/api/pipeline/save", { method: "POST", body: JSON.stringify({ disabled: nextList }) });
    if (r?.pipeline) STATE.pipeline = r.pipeline;
  } catch (e) {
    STATE.pipeline = { ...(STATE.pipeline || {}), disabled: prev };
    renderAll();
    if (isCruiseScopePopoverOpen()) renderCruiseScopePopover();
    toast("保存巡航范围失败：" + (e?.message || String(e)), "err");
  }
}

window.setCruiseScopeAll = function setCruiseScopeAll(on) {
  const { orderedGames } = getCruiseOrderedGames();
  persistCruiseDisabled(on ? new Set() : new Set(orderedGames.map((g) => g.id)));
};

window.setCruiseScopeInvert = function setCruiseScopeInvert() {
  const { orderedGames, disabledSet } = getCruiseOrderedGames();
  persistCruiseDisabled(new Set(orderedGames.map((g) => g.id).filter((id) => !disabledSet.has(id))));
};

window.runCruiseFromScopePopover = async function runCruiseFromScopePopover() {
  window.closeCruiseScopePopover();
  const btn = document.getElementById("btnStartAll");
  if (btn && !btn.disabled) btn.click();
};

window.toggleGameEnabled = async (id, enabled) => {
  const set = new Set(STATE.pipeline?.disabled || []);
  if (enabled) set.delete(id); else set.add(id);
  await persistCruiseDisabled(set);
};

window.moveOrder = async (id, delta) => {
  const arr = [...(STATE.pipeline.order || [])];
  const i = arr.indexOf(id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= arr.length) return;
  [arr[i], arr[j]] = [arr[j], arr[i]];
  const r = await api("/api/pipeline/save", { method: "POST", body: JSON.stringify({ order: arr }) });
  STATE.pipeline = r.pipeline;
  renderAll();
};

window.runOne = async (id, btn = null) => {
  const fbKey = btn?.dataset?.fbKey || `run-one-${id}`;
  await window.sqWithBtn(
    btn || fbKey,
    { fbKey, busyLabel: "启动中...", okLabel: "✓ 已启动", okToast: "已启动单游戏委托~" },
    async () => {
      const r = await api("/api/runner/start-one", { method: "POST", body: JSON.stringify({ id }) });
      STATE.runner = r.runner;
      renderAll();
    }
  );
};

window.checkOne = async (id, btn = null) => {
  toast("正在检测 GitHub 最新版本...", "info");
  const fbKey = `check-one-${id}`;
  await window.sqWithBtn(
    btn || fbKey,
    { fbKey, busyLabel: "检查中...", okLabel: "✓ 已检查" },
    async () => {
      const r = await api("/api/updates/check-one", { method: "POST", body: JSON.stringify({ id }) });
      STATE.games = r.games;
      renderAll();
      return {
        __okLabel: r.result.hasUpdate ? "✓ 发现新版本" : "✓ 已是最新",
        __okToast: r.result.hasUpdate ? ("发现新版本: " + r.result.latestVersion) : "当前已是最新或无可用更新"
      };
    }
  );
};

window.askAgyUpdate = async (id, btn = null) => {
  const g = (STATE.games?.games || []).find((x) => x.id === id);
  if (!g) return;
  const prompt = `请帮我更新星辉委托板里的「${g.name}」（目录：${g.dir}），当前本地版本 ${g.localVersion || "未知"}，GitHub（${g.github}）最新版本 ${g.latestVersion}（${g.latestReleaseUrl}）。请先做好配置备份再安全升级并校验。`;
  await dispatchAgyTask({
    title: "[星辉委托板] 脚本更新专席",
    prompt,
    scene: "scriptUpdate",
    sessionKey: "update:all",
    sessionScope: "scriptUpdate",
    sessionLabel: "脚本更新专席",
    matchLabels: ["脚本更新专席", "批量更新", "更新脚本"],
    okMsg: `已发送「${g.name}」更新任务至${agentName()}脚本更新固定会话`,
    btn,
    fbKey: `agy-upd-${id}`
  });
};

window.askAgyUpdateAll = async (btn = null) => {
  const updatable = (STATE.games?.games || []).filter((x) => x.hasUpdate);
  if (!updatable.length) {
    toast("当前没有检测到可更新的脚本，请先点「↻ 查全部更新」检测最新版本~", "info");
    return;
  }
  const lines = updatable.map((g, idx) => {
    const verInfo = `当前本地版本 ${g.localVersion || "未知"} → GitHub（${g.github || "未配置"}）最新版本 ${g.latestVersion || "未知"}${g.latestReleaseUrl ? `（${g.latestReleaseUrl}）` : ""}`;
    const note = g.preLaunchNote ? `\n   - 特别备注：${g.preLaunchNote}` : "";
    return `${idx + 1}. **${g.name}**（id: ${g.id}，目录：${g.dir || "未配置"}）\n   - 版本：${verInfo}${note}`;
  });
  const prompt = [
    `请帮我一次性安全更新星辉委托板里以下 ${updatable.length} 款有新版本的脚本：`,
    "",
    lines.join("\n"),
    "",
    "要求：",
    "1. 逐个脚本在升级前先做好现有配置与自定义文件的备份，再安全下载并更新到对应的 GitHub 最新版本；",
    "2. 若某个脚本有特别备注（如自定义模块恢复脚本等），升级后按备注核对并恢复；",
    "3. 每款升级完成后校验可执行文件、本地版本与关键配置完整性，并在全部完成后用简洁清单汇总每款脚本的原版本 → 新版本、备份位置及校验结果。"
  ].join("\n");
  await dispatchAgyTask({
    title: "[星辉委托板] 脚本更新专席",
    prompt,
    scene: "scriptUpdate",
    sessionKey: "update:all",
    sessionScope: "scriptUpdate",
    sessionLabel: "脚本更新专席",
    matchLabels: ["脚本更新专席", "批量更新", "更新脚本"],
    okMsg: `已将 ${updatable.length} 款待更新脚本发送至${agentName()}脚本更新固定会话`,
    btn,
    fbKey: "agy-upd-all"
  });
};

window.askAgyFix = async (id, btn = null) => {
  const g = (STATE.games?.games || []).find((x) => x.id === id);
  if (!g) return;
  const prompt = `星辉委托板里的「${g.name}」（目录：${g.dir}，最近状态：${g.lastRunStatus} ${g.lastRunDetail || ""}）需要你帮我排查一下日志和配置问题。`;
  await dispatchAgyTask({ title: "排障: " + g.name, prompt, scene: "scriptFix", okMsg: `已新建 ${agentName()} 排障会话`, btn, fbKey: `agy-fix-${id}` });
};

function renderGameStallSelect(val) {
  const wrap = document.getElementById("fStallWrap");
  if (!wrap) return;
  const cur = String(val || "15");
  const base = [
    { value: "2", label: "2 分钟" },
    { value: "3", label: "3 分钟" },
    { value: "4", label: "4 分钟" },
    { value: "5", label: "5 分钟", tag: "默认", tagKind: "is-def" },
    { value: "6", label: "6 分钟" },
    { value: "8", label: "8 分钟" },
    { value: "10", label: "10 分钟" },
    { value: "15", label: "15 分钟" },
    { value: "20", label: "20 分钟" },
    { value: "30", label: "30 分钟" },
    { value: "45", label: "45 分钟" },
    { value: "60", label: "60 分钟" }
  ];
  const opts = base.some((o) => o.value === cur) ? base : [...base, { value: cur, label: `${cur} 分钟` }];
  wrap.innerHTML = renderSqSelectHtml("gameStallMin", { value: cur, options: opts, searchable: false });
}

window.openEditModal = (id) => {
  const g = id ? (STATE.games?.games || []).find((x) => x.id === id) : null;
  document.getElementById("modalTitle").textContent = g ? ("编辑委托：" + g.name) : "添加新游戏委托";
  document.getElementById("fId").value = g?.id || "";
  document.getElementById("fId").disabled = Boolean(g);
  document.getElementById("fName").value = g?.name || "";
  document.getElementById("fDir").value = g?.dir || "";
  document.getElementById("fExe").value = g?.exe || "";
  document.getElementById("fGithub").value = g?.github || "";
  const stallVal = String(g?.stallMinutes || 15);
  document.getElementById("fStall").value = stallVal;
  renderGameStallSelect(stallVal);
  document.getElementById("fArgs").value = (g?.args || []).join(" ");
  document.getElementById("fNote").value = g?.preLaunchNote || "";
  document.getElementById("fAdmin").checked = g ? Boolean(g.requireAdmin) : true;
  document.getElementById("fKeepOpen").checked = Boolean(g?.keepGameOpenAfterDone);
  document.getElementById("fRunLast").checked = Boolean(g?.runLast);
  document.getElementById("gameModal").showModal();
};

// ==================== 事件绑定 ====================
document.querySelectorAll(".tab").forEach((btn) => {
  btn.addEventListener("click", () => switchTab(btn.dataset.tab));
});

document.querySelectorAll("#calGroupSwitch .seg-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    CAL_UI.groupMode = btn.dataset.mode;
    try { localStorage.setItem("sq_cal_group_mode", CAL_UI.groupMode); } catch {}
    renderCalendar();
  });
});

document.getElementById("btnCalPendingFirst")?.addEventListener("click", () => {
  CAL_UI.pendingFirst = !CAL_UI.pendingFirst;
  try { localStorage.setItem("sq_cal_pending_first", CAL_UI.pendingFirst ? "1" : "0"); } catch {}
  renderCalendar();
});

document.getElementById("btnCalMoreGames").onclick = () => {
  renderMoreGamesDialog();
  document.getElementById("mgName").value = "";
  document.getElementById("moreGamesModal").showModal();
};
document.getElementById("btnCancelMoreGames").onclick = () => document.getElementById("moreGamesModal").close();

async function submitCustomGameName() {
  const name = document.getElementById("mgName").value.trim();
  if (!name) { toast("请先输入游戏名称~"); return; }
  try {
    const r = await api("/api/calendar/add-game", { method: "POST", body: JSON.stringify({ name }) });
    STATE.calendar = r.calendar;
    document.getElementById("mgName").value = "";
    document.getElementById("moreGamesModal").close();
    CAL_UI.selectedGame = r.game.id;
    renderAll();
    toast(r.game.isSra ? `已启用「${r.game.name}」并同步活动` : `已创建「${r.game.name}」空白页，可让${agentName()}找来源~`);
  } catch (e) { toast(e.message); }
}
document.getElementById("btnSaveMoreGame").onclick = submitCustomGameName;
document.getElementById("mgName").addEventListener("keydown", (ev) => {
  if (ev.key === "Enter") { ev.preventDefault(); submitCustomGameName(); }
});

document.getElementById("btnStartAll").onclick = async function () {
  await window.sqWithBtn(
    this,
    { busyLabel: "启动中...", okLabel: "✓ 已启动", okToast: "星辉委托板全队列巡航已启动！" },
    async () => {
      const r = await api("/api/runner/start-all", { method: "POST" });
      STATE.runner = r.runner;
      renderAll();
    }
  );
};
document.getElementById("btnStop").onclick = async function () {
  await window.sqWithBtn(
    this,
    { busyLabel: "停止中...", okLabel: "✓ 已停止", okToast: "已发送停止巡航指令" },
    async () => {
      const r = await api("/api/runner/stop", { method: "POST" });
      STATE.runner = r.runner;
      renderAll();
    }
  );
};
window.checkAllScriptUpdates = async (btn = null) => {
  toast("正在批量检测全部游戏的 GitHub Releases...", "info");
  await window.sqWithBtn(
    btn || "check-all-updates",
    { fbKey: "check-all-updates", busyLabel: "检测中...", okLabel: "✓ 检测完成" },
    async () => {
      const r = await api("/api/updates/check-all", { method: "POST" });
      STATE.games = r.games;
      renderAll();
      const n = (r.results || []).filter((x) => x.hasUpdate).length;
      return { __okToast: "检测完成：发现 " + n + " 款脚本有新版本" };
    }
  );
};
const btnAddGameEl = document.getElementById("btnAddGame");
if (btnAddGameEl) btnAddGameEl.onclick = () => openEditModal(null);
document.getElementById("btnCancelModal").onclick = () => document.getElementById("gameModal").close();
document.getElementById("btnSaveGame").onclick = async function () {
  await window.sqWithBtn(
    this,
    { busyLabel: "保存中...", okLabel: "✓ 已保存", okToast: "委托配置已保存", errPrefix: "保存失败" },
    async () => {
      const payload = {
        id: document.getElementById("fId").value,
        name: document.getElementById("fName").value,
        dir: document.getElementById("fDir").value,
        exe: document.getElementById("fExe").value,
        github: document.getElementById("fGithub").value,
        stallMinutes: Number(document.getElementById("fStall").value || 15),
        args: document.getElementById("fArgs").value,
        preLaunchNote: document.getElementById("fNote").value,
        requireAdmin: document.getElementById("fAdmin").checked,
        keepGameOpenAfterDone: document.getElementById("fKeepOpen").checked,
        runLast: document.getElementById("fRunLast").checked
      };
      const r = await api("/api/games/save", { method: "POST", body: JSON.stringify(payload) });
      STATE.games = r.games;
      STATE.pipeline = r.pipeline;
      document.getElementById("gameModal").close();
      renderAll();
    }
  );
};

document.getElementById("btnProbeSnow").onclick = async function () {
  const el = document.getElementById("snowStatus");
  el.textContent = "正在探测本机 SnowLuma...";
  await window.sqWithBtn(
    this,
    { busyLabel: "探测中...", okLabel: "✓ 连通正常", errLabel: "✗ 未连通" },
    async () => {
      const r = await api("/api/notify/probe");
      const p = r.probe;
      el.textContent = p.online
        ? ("✅ SnowLuma 在线 (" + p.url + ") · 当前账号: " + (p.nickname || p.loginUin))
        : ("⚠ " + (p.error || "离线"));
      if (p.online) return { __okToast: `SnowLuma 连通正常（${p.nickname || p.loginUin}）` };
      toast("SnowLuma 暂未在线：" + (p.error || "离线"), "warn");
      return false;
    }
  );
};
window.SQ_SNOW_GROUPS_CACHE = [];
window.SQ_NOTIFY_SNOW_OPEN = false;

function getHiddenSnowGroupSet() {
  const arr = Array.isArray(STATE?.notify?.hiddenSnowGroups) ? STATE.notify.hiddenSnowGroups : [];
  return new Set(arr.map((x) => String(x || "").trim()).filter((x) => /^\d{5,13}$/.test(x)));
}

window.hideSnowCandidateGroup = async function hideSnowCandidateGroup(gid, gname = "") {
  const cleanGid = String(gid || "").trim();
  if (!/^\d{5,13}$/.test(cleanGid)) return;
  const set = getHiddenSnowGroupSet();
  set.add(cleanGid);
  try {
    const r = await api("/api/notify/save", {
      method: "POST",
      body: JSON.stringify({ hiddenSnowGroups: Array.from(set) })
    });
    if (r.notify) STATE.notify = r.notify;
    renderAll();
    toast(`已隐藏候选群「${gname || cleanGid}」（可随时恢复）`, "info");
  } catch (e) {
    toast("隐藏失败: " + e.message, "err");
  }
};

window.restoreHiddenSnowGroups = async function restoreHiddenSnowGroups() {
  try {
    const r = await api("/api/notify/save", {
      method: "POST",
      body: JSON.stringify({ hiddenSnowGroups: [] })
    });
    if (r.notify) STATE.notify = r.notify;
    renderAll();
    toast("已恢复全部隐藏的候选群~", "ok");
  } catch (e) {
    toast("恢复失败: " + e.message, "err");
  }
};

function getConfiguredGroupEntries() {
  const profiles = Array.isArray(STATE?.report?.groupProfiles) ? STATE.report.groupProfiles : [];
  if (profiles.length) return profiles;
  const gids = Array.isArray(STATE?.notify?.groupIds) ? STATE.notify.groupIds : [];
  return gids.map((gid) => ({ groupId: String(gid), groupName: "", settings: {} }));
}

function getConfiguredGroupIdSet() {
  return new Set(getConfiguredGroupEntries().map((x) => String(x.groupId || "").trim()).filter((x) => /^\d{5,13}$/.test(x)));
}

window.renderNotifySyncedGroups = function renderNotifySyncedGroups() {
  const wrap = document.getElementById("notifySyncedGroups");
  if (!wrap) return;
  const list = getConfiguredGroupEntries();
  if (!list.length) {
    wrap.innerHTML = `<span class="muted-sm">还没有添加接收日报的 QQ 群，可在下方输入群号添加，或点右上角「📋 读取已加群列表」一键挑选~</span>`;
    return;
  }
  wrap.innerHTML = list.map((entry) => {
    const gp = entry.settings || {};
    const gid = String(entry.groupId || "");
    const shortId = gid.length > 6 ? `${gid.slice(0, 3)}…${gid.slice(-3)}` : gid;
    const hasName = Boolean(entry.groupName && entry.groupName.trim());
    const label = hasName ? entry.groupName : `群 ${shortId}`;
    const tag = gp.enabled ? `${gp.at || "12:00"}${gp.sendAsImage ? " 🖼️" : ""}` : (gp.sendAsImage ? "未定时 🖼️" : "未定时");
    return `
      <span style="display:inline-flex;align-items:center;border-radius:999px;border:1px solid rgba(56,189,248,0.34);background:rgba(56,189,248,0.11);overflow:hidden;">
        <button type="button" onclick="openGroupReportFor('${esc(gid)}')"
                style="border:0;background:transparent;color:#e0f2fe;padding:5px 9px 5px 11px;font-size:12px;cursor:pointer;display:inline-flex;align-items:center;gap:6px;"
                title="点击前往「每日日报」单独配置该群（群号：${esc(gid)}）">
          <span>👥 ${esc(label)}</span>
          ${hasName ? `<span style="font-size:11px;opacity:0.75;font-family:Consolas,monospace;">${esc(shortId)}</span>` : ""}
          <span class="r-badge ${gp.enabled ? "ok" : ""}" style="padding:1px 6px;font-size:10.5px;">${esc(tag)}</span>
        </button>
        <button type="button" onclick="removeNotifyGroupId('${esc(gid)}')"
                style="border:0;border-left:1px solid rgba(255,255,255,0.12);background:transparent;color:#94a3b8;padding:5px 8px;font-size:11.5px;cursor:pointer;"
                title="移除群 ${esc(gid)}">✕</button>
      </span>
    `;
  }).join("");
};

window.renderSnowGroupChips = function renderSnowGroupChips() {
  const wrap = document.getElementById("snowGroupChips");
  if (!wrap) return;
  const cache = Array.isArray(window.SQ_SNOW_GROUPS_CACHE) ? window.SQ_SNOW_GROUPS_CACHE : [];
  if (!window.SQ_NOTIFY_SNOW_OPEN || !cache.length) {
    wrap.style.display = "none";
    wrap.innerHTML = "";
    return;
  }
  const picked = getConfiguredGroupIdSet();
  const hiddenSet = getHiddenSnowGroupSet();
  const visible = cache.filter((g) => picked.has(g.groupId) || !hiddenSet.has(g.groupId));
  const hiddenCount = cache.length - visible.length;

  wrap.style.display = "flex";
  wrap.style.flexDirection = "column";
  wrap.style.gap = "8px";
  wrap.style.padding = "10px 12px";
  wrap.style.borderRadius = "10px";
  wrap.style.background = "rgba(15,23,42,0.55)";
  wrap.style.border = "1px solid rgba(56,189,248,0.22)";

  wrap.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
      <span class="muted-sm">本机 SnowLuma 已加群候选（蓝色 ✓ 已启用日报，灰色 ＋ 未启用；点 ✕ 可隐藏不常用群）：</span>
      <div style="display:flex;gap:10px;align-items:center;">
        ${hiddenCount > 0 ? `<button type="button" class="runs-link-btn" onclick="restoreHiddenSnowGroups()">↺ 恢复已隐藏 (${hiddenCount})</button>` : ""}
        <button type="button" class="runs-link-btn" onclick="window.SQ_NOTIFY_SNOW_OPEN=false;renderSnowGroupChips();">收起</button>
      </div>
    </div>
    <div class="chip-row">
      ${visible.length
        ? visible.map((g) => {
            const on = picked.has(g.groupId);
            const safeName = String(g.groupName || "").replace(/'/g, "\\'");
            return `
              <span style="display:inline-flex;align-items:center;border-radius:999px;border:1px solid ${on ? "rgba(56,189,248,0.55)" : "rgba(255,255,255,0.12)"};background:${on ? "rgba(56,189,248,0.16)" : "rgba(255,255,255,0.04)"};overflow:hidden;">
                <button type="button" onclick="toggleSnowGroupId('${esc(g.groupId)}', '${esc(safeName)}')"
                        style="border:0;background:transparent;color:${on ? "#e0f2fe" : "#cbd5e1"};padding:4px 9px;font-size:12px;cursor:pointer;"
                        title="群号：${esc(g.groupId)}${g.memberCount ? ` · ${g.memberCount}人` : ""}">${on ? "✓ " : "＋ "}${esc(g.groupName)} (${esc(g.groupId)})</button>
                ${!on ? `<button type="button" onclick="hideSnowCandidateGroup('${esc(g.groupId)}', '${esc(safeName)}')"
                                style="border:0;border-left:1px solid rgba(255,255,255,0.1);background:transparent;color:#94a3b8;padding:4px 7px;font-size:11px;cursor:pointer;"
                                title="从候选列表中隐藏此群">✕</button>` : ""}
              </span>
            `;
          }).join("")
        : `<span class="muted-sm">当前候选群已全部隐藏，可点右上角「恢复已隐藏」。</span>`
      }
    </div>
  `;
};

window.addNotifyGroupFromInput = async function addNotifyGroupFromInput() {
  const idEl = document.getElementById("inAddNotifyGroupId");
  const nameEl = document.getElementById("inAddNotifyGroupName");
  const gid = String(idEl?.value || "").trim();
  const gname = String(nameEl?.value || "").trim();
  if (!/^\d{5,13}$/.test(gid)) {
    toast("请输入有效的 5~13 位 QQ 群号", "warn");
    return;
  }
  try {
    const r = await api("/api/report/settings", {
      method: "POST",
      body: JSON.stringify({ groupProfile: { groupId: gid, groupName: gname } })
    });
    if (r.report) STATE.report = r.report;
    if (r.notify) STATE.notify = r.notify;
    if (idEl) idEl.value = "";
    if (nameEl) nameEl.value = "";
    renderAll();
    toast(`已添加群「${gname || gid}」，并与每日日报同步~`, "ok");
  } catch (e) {
    toast("添加群失败: " + e.message, "err");
  }
};

window.removeNotifyGroupId = async function removeNotifyGroupId(gid) {
  const cleanGid = String(gid || "").trim();
  if (!cleanGid) return;
  const entry = getConfiguredGroupEntries().find((x) => x.groupId === cleanGid);
  const label = entry?.groupName ? `${entry.groupName}（${cleanGid}）` : cleanGid;
  if (!await window.askPanel(`确定移除 QQ 群「${label}」吗？（将同步移除其在「每日日报」的独立配置）`)) return;
  try {
    const r = await api("/api/report/settings", {
      method: "POST",
      body: JSON.stringify({ removeGroupProfile: cleanGid })
    });
    if (r.report) STATE.report = r.report;
    if (r.notify) STATE.notify = r.notify;
    renderAll();
    toast(`已移除群「${label}」`, "ok");
  } catch (e) {
    toast("移除群失败: " + e.message, "err");
  }
};

window.toggleSnowGroupId = async (gid, gname = "") => {
  const cleanGid = String(gid || "").trim();
  if (!/^\d{5,13}$/.test(cleanGid)) return;
  const picked = getConfiguredGroupIdSet();
  try {
    const payload = picked.has(cleanGid)
      ? { removeGroupProfile: cleanGid }
      : { groupProfile: { groupId: cleanGid, groupName: String(gname || "").trim() } };
    const r = await api("/api/report/settings", {
      method: "POST",
      body: JSON.stringify(payload)
    });
    if (r.report) STATE.report = r.report;
    if (r.notify) STATE.notify = r.notify;
    renderAll();
    toast(picked.has(cleanGid) ? `已取消群「${gname || cleanGid}」` : `已添加群「${gname || cleanGid}」并同步群名~`, "ok");
  } catch (e) {
    toast("更新群失败: " + e.message, "err");
  }
};

const btnAddNotifyGroupEl = document.getElementById("btnAddNotifyGroup");
if (btnAddNotifyGroupEl) {
  btnAddNotifyGroupEl.onclick = () => window.addNotifyGroupFromInput();
}
for (const inputId of ["inAddNotifyGroupId", "inAddNotifyGroupName"]) {
  const el = document.getElementById(inputId);
  if (el) {
    el.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        window.addNotifyGroupFromInput();
      }
    });
  }
}

const btnFetchGroups = document.getElementById("btnFetchSnowGroups");
if (btnFetchGroups) {
  btnFetchGroups.onclick = async function () {
    await window.sqWithBtn(
      this,
      { busyLabel: "读取中...", okLabel: "✓ 已拉取", errPrefix: "读取群列表失败" },
      async () => {
        const r = await api("/api/notify/groups");
        if (!r.ok) {
          toast(r.error || "读取群列表失败", "warn");
          return false;
        }
        window.SQ_SNOW_GROUPS_CACHE = Array.isArray(r.groups) ? r.groups : [];
        window.SQ_NOTIFY_SNOW_OPEN = true;
        if (r.report) STATE.report = r.report;
        renderAll();
        return { __okToast: `已读取 ${window.SQ_SNOW_GROUPS_CACHE.length} 个已加 QQ 群，点击即可添加或取消~` };
      }
    );
  };
}

document.getElementById("btnSaveNotify").onclick = async function () {
  await window.sqWithBtn(
    this,
    { busyLabel: "保存中...", okLabel: "✓ 已保存", okToast: "SnowLuma 播报设置已保存", errPrefix: "保存失败" },
    async () => {
      const r = await api("/api/notify/save", {
        method: "POST",
        body: JSON.stringify({
          enabled: document.getElementById("chkNotifyEnabled").checked,
          ownerQQ: document.getElementById("inOwnerQQ").value,
          httpUrl: document.getElementById("inHttpUrl").value,
          snowlumaHomeDir: document.getElementById("inSnowDir").value,
          groupReportEnabled: Boolean(document.getElementById("chkGroupReportEnabled")?.checked)
        })
      });
      STATE.notify = r.notify;
      if (r.report) STATE.report = r.report;
      renderAll();
    }
  );
};
document.getElementById("btnTestNotify").onclick = async function () {
  await window.sqWithBtn(
    this,
    { busyLabel: "发送中...", okLabel: "✓ 已发往 QQ", okToast: "测试消息已发往个人 QQ！", errPrefix: "发送失败" },
    async () => {
      const r = await api("/api/notify/test", { method: "POST", body: JSON.stringify({}) });
      STATE.notify = r.notify;
      renderAll();
    }
  );
};
const btnTestGroup = document.getElementById("btnTestGroupNotify");
if (btnTestGroup) {
  btnTestGroup.onclick = async function () {
    await window.sqWithBtn(
      this,
      { busyLabel: "群发测试中...", okLabel: "✓ 已发往群", errPrefix: "群测试失败" },
      async () => {
        const gids = Array.from(getConfiguredGroupIdSet());
        if (!gids.length) {
          toast("请先添加至少一个 QQ 群再测试发送~", "warn");
          return false;
        }
        const r = await api("/api/notify/test-group", {
          method: "POST",
          body: JSON.stringify({ groupIds: gids })
        });
        STATE.notify = r.notify;
        renderAll();
        if (!r.ok) {
          toast(r.result?.error || "发送测试消息到群失败", "warn");
          return false;
        }
        return { __okToast: `测试消息已发往 ${r.result?.sentCount || 1} 个 QQ 群！` };
      }
    );
  };
}
const inAgentNameEl = document.getElementById("inAgentName");
if (inAgentNameEl) {
  inAgentNameEl.addEventListener("input", () => {
    const previewEl = document.getElementById("agentNamePreview");
    const v = inAgentNameEl.value.trim() || "Agent";
    if (previewEl) {
      previewEl.textContent = `按钮显示预览：让${v}去找 · 交给${v}更新 · 让${v}排障 · 唤醒${v}干预`;
    }
  });
}
const btnSaveAgy = document.getElementById("btnSaveAgyCfg");
if (btnSaveAgy) {
  btnSaveAgy.onclick = async function () {
    await window.sqWithBtn(
      this,
      { busyLabel: "保存中...", okLabel: "✓ 已保存", okToast: "Agent 称呼与会话设置已保存！", errPrefix: "保存失败" },
      async () => {
        const curProjectId = AGY_DRAFT.projectId !== null ? AGY_DRAFT.projectId : (STATE?.agyConfig?.projectId || "");
        const curModel = AGY_DRAFT.model !== null ? AGY_DRAFT.model : (STATE?.agyConfig?.model || "");
        const curAgentName = document.getElementById("inAgentName") ? document.getElementById("inAgentName").value.trim() : (STATE?.agyConfig?.agentName || "");
        const r = await api("/api/agy/config", {
          method: "POST",
          body: JSON.stringify({
            projectId: curProjectId,
            model: curModel,
            agentName: curAgentName
          })
        });
        STATE.agyConfig = r.agyConfig;
        STATE.agyProjects = r.agyProjects || STATE.agyProjects;
        if (r.agyModels) STATE.agyModels = r.agyModels;
        AGY_DRAFT.projectId = null;
        AGY_DRAFT.model = null;
        renderAll();
      }
    );
  };
}

// ==================== 1:1 还原 DSH NavRail 左右拖拽分栏（支持吸附极简图标栏 + 双击切宽 + 记忆宽度） ====================
(function initResizableSplits() {
  const CAL_MIN = 68;
  const CAL_WIDE = 150;
  const CAL_MAX = 380;
  const CFG = {
    calRail: { key: "sq.calRailWidth", cssVar: "--cal-rail-w", def: 210, min: CAL_MIN, max: CAL_MAX, dir: 1, snapCompact: true },
    studioList: { key: "sq.studioListWidth", cssVar: "--studio-list-w", def: 280, min: 200, max: 440, dir: 1 },
    runsList: { key: "sq.runsListWidth", cssVar: "--runs-list-w", def: 280, min: 200, max: 440, dir: 1 },
    planSide: { key: "sq.planSideWidth", cssVar: "--plan-side-w", def: 330, min: 260, max: 480, dir: -1 }
  };

  function clampWidth(mode, raw) {
    const c = CFG[mode];
    if (!c || !Number.isFinite(raw)) return c ? c.def : 210;
    const w = Math.min(c.max, Math.max(c.min, Math.round(raw)));
    if (c.snapCompact && w < CAL_WIDE) {
      return w < (CAL_MIN + CAL_WIDE) / 2 ? CAL_MIN : CAL_WIDE;
    }
    return w;
  }

  const widths = {};
  function applyWidth(mode, w, persist = false) {
    const c = CFG[mode];
    if (!c) return;
    const next = clampWidth(mode, w);
    widths[mode] = next;
    document.documentElement.style.setProperty(c.cssVar, next + "px");
    if (mode === "calRail") {
      const sb = document.getElementById("calSidebar");
      if (sb) sb.classList.toggle("is-compact", next < CAL_WIDE);
    }
    if (persist) {
      try { localStorage.setItem(c.key, String(next)); } catch {}
    }
  }

  // 启动即刻恢复各分栏记忆宽度
  for (const mode of Object.keys(CFG)) {
    let saved = CFG[mode].def;
    try {
      const v = localStorage.getItem(CFG[mode].key);
      if (v !== null && v !== "") saved = Number(v);
    } catch {}
    applyWidth(mode, saved, false);
  }

  let drag = null;
  document.addEventListener("pointerdown", (e) => {
    const handle = e.target?.closest?.(".sq-resizer[data-resize]");
    if (!handle) return;
    const mode = handle.dataset.resize;
    if (!CFG[mode]) return;
    e.preventDefault();
    drag = { mode, handle, pointerId: e.pointerId, startX: e.clientX, startW: widths[mode] ?? CFG[mode].def };
    handle.classList.add("is-dragging");
    document.body.classList.add("is-col-resizing");
    try { handle.setPointerCapture(e.pointerId); } catch {}
  });

  document.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const c = CFG[drag.mode];
    const delta = (e.clientX - drag.startX) * c.dir;
    applyWidth(drag.mode, drag.startW + delta, false);
  });

  function finishDrag() {
    if (!drag) return;
    const { mode, handle } = drag;
    handle.classList.remove("is-dragging");
    document.body.classList.remove("is-col-resizing");
    applyWidth(mode, widths[mode], true);
    drag = null;
  }
  document.addEventListener("pointerup", finishDrag);
  document.addEventListener("pointercancel", finishDrag);

  document.addEventListener("dblclick", (e) => {
    const handle = e.target?.closest?.(".sq-resizer[data-resize]");
    if (!handle) return;
    const mode = handle.dataset.resize;
    const c = CFG[mode];
    if (!c) return;
    if (mode === "calRail") {
      const next = (widths.calRail ?? c.def) >= CAL_WIDE ? CAL_MIN : 220;
      applyWidth("calRail", next, true);
      toast(next < CAL_WIDE ? "左侧游戏栏已收起为极简图标栏" : "左侧游戏栏已展开", "ok");
    } else {
      applyWidth(mode, c.def, true);
      toast("分栏宽度已恢复默认", "ok");
    }
  });
})();

const btnReloadPageEl = document.getElementById("btnReloadPage");
if (btnReloadPageEl) {
  btnReloadPageEl.onclick = function () {
    window.sqFlashBtn(this, { state: "busy", label: "↻ 刷新中...", fbKey: "page-reload" });
    toast("正在刷新星辉委托板页面...", "info");
    try {
      sessionStorage.setItem("sq_just_reloaded", "1");
      sessionStorage.setItem("sq_reload_view_state", JSON.stringify({
        scroll: window.sqCaptureScrollState(),
        selectedGame: CAL_UI.selectedGame,
        studioSubView: typeof STUDIO_UI !== "undefined" ? STUDIO_UI.subView : "",
        selectedScriptId: typeof STUDIO_UI !== "undefined" ? STUDIO_UI.selectedScriptId : ""
      }));
    } catch {}
    setTimeout(() => { location.reload(); }, 60);
  };
}

function getCurrentPluginVersion() {
  return String(STATE?.pluginVersion || "0.1.0").replace(/^v/i, "");
}

function syncPluginVersionBadge() {
  const btn = document.getElementById("btnPluginVersion");
  if (btn) btn.textContent = `v${getCurrentPluginVersion()}`;
}

function positionPluginVersionPopover() {
  const pop = document.getElementById("pluginVersionPopover");
  const btn = document.getElementById("btnPluginVersion");
  if (!pop || !btn || pop.hidden) return;
  const br = btn.getBoundingClientRect();
  const popW = pop.offsetWidth || Math.min(372, window.innerWidth - 24);
  const margin = 12;
  const centerX = br.left + br.width / 2;
  let left = Math.round(centerX - popW / 2);
  if (left < margin) left = margin;
  if (left + popW > window.innerWidth - margin) {
    left = Math.max(margin, window.innerWidth - margin - popW);
  }
  const top = Math.round(br.bottom + 10);
  const arrowLeft = Math.max(18, Math.min(popW - 18, Math.round(centerX - left)));
  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;
  pop.style.setProperty("--arrow-left", `${arrowLeft}px`);
}

window.closePluginVersionPopover = function closePluginVersionPopover() {
  const pop = document.getElementById("pluginVersionPopover");
  const btn = document.getElementById("btnPluginVersion");
  if (pop) pop.hidden = true;
  if (btn) btn.classList.remove("is-open");
};

window.openPluginVersionModal = function openPluginVersionModal(forceOpen = false) {
  const pop = document.getElementById("pluginVersionPopover");
  const sub = document.getElementById("pluginVersionSub");
  const body = document.getElementById("pluginVersionBody");
  const btn = document.getElementById("btnPluginVersion");
  if (!pop || !body) return;
  if (!forceOpen && !pop.hidden) {
    window.closePluginVersionPopover();
    return;
  }
  const ver = getCurrentPluginVersion();
  const gameCnt = (STATE?.games?.games || []).length;
  const calCnt = (STATE?.calendar?.activities || []).length;
  if (sub) sub.textContent = `当前版本 v${ver}`;
  body.innerHTML = `
    <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;">
      <div style="padding:9px 11px;border-radius:10px;background:rgba(255,255,255,0.035);border:1px solid var(--border);">
        <div style="font-size:11px;color:var(--muted);">插件版本</div>
        <div style="font-size:15px;font-weight:700;color:#8ce1fc;margin-top:2px;">v${esc(ver)}</div>
      </div>
      <div style="padding:9px 11px;border-radius:10px;background:rgba(255,255,255,0.035);border:1px solid var(--border);">
        <div style="font-size:11px;color:var(--muted);">已管理数据</div>
        <div style="font-size:13px;font-weight:600;color:var(--text);margin-top:3px;">${gameCnt} 款脚本 · ${calCnt} 条活动</div>
      </div>
    </div>
    <div style="padding:8px 10px;border-radius:9px;background:rgba(0,0,0,0.24);border:1px solid var(--border);font-size:11px;color:var(--muted);word-break:break-all;">
      数据目录：<code>${esc(STATE?.dataDir || "~/.gemini/sweetquest")}</code>
    </div>
    <div id="pluginUpdateStatus" style="font-size:12px;color:var(--muted);min-height:16px;">支持侧栏一键安全更新（更新前自动备份配置）</div>
    <div style="display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap;">
      <button type="button" class="btn-primary btn-sm" id="btnApplyPluginUpdate" style="display:none;" data-fb-key="plugin-apply-upd" onclick="applyPluginSelfUpdate(this)">⚡ 立即更新</button>
      <button type="button" class="btn-sm" id="btnCheckPluginUpdate" data-fb-key="plugin-check-upd" onclick="checkPluginSelfUpdate(this)">↻ 检查更新</button>
      <button type="button" class="btn-primary btn-sm" onclick="closePluginVersionPopover()">收起</button>
    </div>
  `;
  pop.hidden = false;
  if (btn) btn.classList.add("is-open");
  requestAnimationFrame(positionPluginVersionPopover);
};

window.checkPluginSelfUpdate = async function checkPluginSelfUpdate(btn = null) {
  const statusEl = document.getElementById("pluginUpdateStatus");
  const applyBtn = document.getElementById("btnApplyPluginUpdate");
  await window.sqWithBtn(
    btn || "plugin-check-upd",
    { fbKey: "plugin-check-upd", busyLabel: "检查中...", okLabel: "✓ 已检查" },
    async () => {
      try {
        const r = await api("/api/plugin/check-update?force=1");
        if (applyBtn) {
          applyBtn.style.display = r.hasUpdate && r.canSelfUpdate ? "inline-flex" : "none";
        }
        if (statusEl) {
          statusEl.style.color = r.hasUpdate ? "#ffe3a8" : "#86efac";
          const modeTxt = r.installMethod === "git" ? "Git 模式" : "归档模式";
          statusEl.innerHTML = r.releaseUrl && r.hasUpdate
            ? `${esc(r.message)}（${modeTxt}） · <a href="${esc(r.releaseUrl)}" target="_blank" style="color:var(--cyan);">前往 Release ↗</a>`
            : esc(r.message || `当前已是最新版本 v${getCurrentPluginVersion()}`);
        }
        toast(r.message || `当前版本 v${getCurrentPluginVersion()}`, r.hasUpdate ? "warn" : "ok");
      } catch {
        const msg = `当前版本 v${getCurrentPluginVersion()}（重载插件后可启用线上更新检测）`;
        if (statusEl) { statusEl.style.color = "var(--muted)"; statusEl.textContent = msg; }
        toast(msg, "info");
      }
    }
  );
};

window.applyPluginSelfUpdate = async function applyPluginSelfUpdate(btn = null) {
  const statusEl = document.getElementById("pluginUpdateStatus");
  await window.sqWithBtn(
    btn || "plugin-apply-upd",
    { fbKey: "plugin-apply-upd", busyLabel: "更新中...", okLabel: "✓ 已更新" },
    async () => {
      try {
        if (statusEl) { statusEl.style.color = "var(--muted)"; statusEl.textContent = "⏳ 正在自动备份数据并拉取更新..."; }
        const r = await api("/api/plugin/apply-update", { method: "POST", body: JSON.stringify({}) });
        if (!r || !r.ok) throw new Error(r?.error || "更新失败");
        if (btn) btn.style.display = "none";
        const msg = r.updated
          ? `✅ 已更新至 v${r.newVersion || r.latestVersion}（已自动备份配置，按 Ctrl+R 或重启 Antigravity 生效）`
          : (r.message || "当前已是最新版本");
        if (statusEl) { statusEl.style.color = "#86efac"; statusEl.textContent = msg; }
        toast(msg, "ok");
      } catch (e) {
        const msg = e?.message || "更新失败";
        if (statusEl) { statusEl.style.color = "#fca5a5"; statusEl.textContent = `更新失败：${msg}`; }
        toast(`更新失败：${msg}`, "err");
      }
    }
  );
};

const btnPluginVersionEl = document.getElementById("btnPluginVersion");
if (btnPluginVersionEl) {
  btnPluginVersionEl.onclick = (e) => {
    e.stopPropagation();
    window.openPluginVersionModal();
  };
}
const btnCloseVersionPopEl = document.getElementById("btnCloseVersionPop");
if (btnCloseVersionPopEl) {
  btnCloseVersionPopEl.onclick = () => window.closePluginVersionPopover();
}
document.addEventListener("click", (e) => {
  const pop = document.getElementById("pluginVersionPopover");
  const btn = document.getElementById("btnPluginVersion");
  if (!pop || pop.hidden) return;
  if (pop.contains(e.target) || (btn && btn.contains(e.target))) return;
  window.closePluginVersionPopover();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") window.closePluginVersionPopover();
});
window.addEventListener("resize", positionPluginVersionPopover);

// 巡航范围弹层：caret 点击切换、点击外部 / Escape 关闭、窗口缩放时重新定位
const btnStartAllFilterEl = document.getElementById("btnStartAllFilter");
if (btnStartAllFilterEl) {
  btnStartAllFilterEl.onclick = (e) => {
    e.stopPropagation();
    window.toggleCruiseScopePopover();
  };
}
document.addEventListener("click", (e) => {
  const pop = document.getElementById("cruiseScopePopover");
  const caret = document.getElementById("btnStartAllFilter");
  if (!pop || pop.hidden) return;
  if (pop.contains(e.target) || (caret && caret.contains(e.target))) return;
  window.closeCruiseScopePopover();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") window.closeCruiseScopePopover();
});
window.addEventListener("resize", () => {
  if (isCruiseScopePopoverOpen()) positionCruiseScopePopover();
});

function isUserInteractingForAutoRefresh() {
  if (document.hidden) return true;
  if (document.querySelector('dialog[open], [role="dialog"]:not([hidden]), #aqGuideBackdrop, .sq-select.is-open')) return true;
  const focus = document.activeElement;
  if (focus?.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(focus?.tagName)) return true;

  const tab = document.querySelector(".tab.active")?.dataset.tab;
  if (tab === "notify" || tab === "report") return true;
  if (tab === "board" && typeof STUDIO_UI !== "undefined") {
    if (STUDIO_UI.subView === "workflow" || STUDIO_UI.planDirty || STUDIO_UI.showImportPanel || STUDIO_UI.openConfigKey) return true;
    if (document.querySelector('#panel-board [data-fb-key^="eng-save-"]:enabled')) return true;
  }
  return false;
}

let autoRefreshBusy = false;
async function autoRefreshBoard() {
  if (!STATE || autoRefreshBusy || isUserInteractingForAutoRefresh()) return;
  autoRefreshBusy = true;
  try {
    const next = await api("/api/bootstrap");
    // 请求期间可能已打开弹窗或开始编辑，重绘前再次检查。
    if (isUserInteractingForAutoRefresh()) return;
    const nextFp = makeBootstrapFingerprint(next);
    const countdownStale = Date.now() - LAST_BOARD_RENDER_AT >= 60 * 1000;
    // 数据无变化且倒计时无需分钟级更新时，跳过重绘，避免无意义重建 DOM。
    if (nextFp && nextFp === LAST_BOOTSTRAP_FP && !countdownStale) {
      return;
    }
    STATE = next;
    LAST_BOOTSTRAP_FP = nextFp;
    renderAll();
  } catch {
    // 静默失败，等待下一轮轮询。
  } finally {
    autoRefreshBusy = false;
  }
}

async function bootstrap() {
  try {
    STATE = await api("/api/bootstrap");
    LAST_BOOTSTRAP_FP = makeBootstrapFingerprint(STATE);
    syncPluginVersionBadge();
    let reloadViewState = null;
    try {
      const rawReload = sessionStorage.getItem("sq_reload_view_state");
      if (rawReload) {
        sessionStorage.removeItem("sq_reload_view_state");
        reloadViewState = JSON.parse(rawReload);
        if (reloadViewState?.selectedGame) CAL_UI.selectedGame = reloadViewState.selectedGame;
        if (typeof STUDIO_UI !== "undefined") {
          if (reloadViewState?.studioSubView) STUDIO_UI.subView = reloadViewState.studioSubView;
          if (reloadViewState?.selectedScriptId) STUDIO_UI.selectedScriptId = reloadViewState.selectedScriptId;
        }
      }
    } catch {}
    renderAll();
    if (reloadViewState?.scroll) {
      window.sqRestoreScrollState(reloadViewState.scroll);
    }
    try {
      if (sessionStorage.getItem("sq_just_reloaded") === "1") {
        sessionStorage.removeItem("sq_just_reloaded");
        window.sqFlashBtn("page-reload", { state: "ok", label: "✓ 已刷新", ms: 1800, fbKey: "page-reload" });
        toast("页面已刷新~", "ok");
      }
    } catch {}
    // 超过 24 小时未刷新 SRA 公共 API 时，后台静默同步一次（免费、不阻塞首屏）
    const lastUpd = Number(STATE?.calendar?.updatedAt || 0);
    if (!lastUpd || Date.now() - lastUpd > 24 * 3600 * 1000) {
      api("/api/calendar/refresh", { method: "POST", body: JSON.stringify({}) })
        .then((r) => {
          if (r?.calendar && STATE) {
            STATE.calendar = r.calendar;
            renderAll();
          }
        })
        .catch(() => {});
    }
  } catch (e) {
    toast("加载失败: " + e.message);
  }
}

// 默认标签页：支持 URL ?tab= 覆盖，否则优先记住上次位置，首次默认打开妈妈最喜欢的「活动日历」
const initTab = URL_PARAMS.get("tab") || (() => { try { return localStorage.getItem("sq_active_tab"); } catch { return null; } })() || "calendar";
switchTab(initTab);

const es = new EventSource(apiUrl("/api/events"));
es.addEventListener("runner", (ev) => {
  if (!STATE) return;
  STATE.runner = JSON.parse(ev.data);
  renderAll();
});
es.addEventListener("run-state", (ev) => {
  if (typeof window.onRunStateEvent === "function") window.onRunStateEvent(JSON.parse(ev.data));
});
es.addEventListener("run-log", (ev) => {
  if (typeof window.onRunLogEvent === "function") window.onRunLogEvent(JSON.parse(ev.data));
});
es.addEventListener("incident", (ev) => {
  if (typeof window.onIncidentEvent === "function") window.onIncidentEvent(JSON.parse(ev.data));
});
es.addEventListener("intervention", (ev) => {
  if (typeof window.onInterventionEvent === "function") window.onInterventionEvent(JSON.parse(ev.data));
});

bootstrap();
setInterval(autoRefreshBoard, 5000);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) autoRefreshBoard();
});
