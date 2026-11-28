import { FILES, readJson, writeJsonAtomic, getNotifyState, getAgentDisplayName } from "./store.mjs";
import { listCalendarActivities, refreshCalendarFromSra } from "./calendar.mjs";
import { sendQQNotify } from "./snowluma.mjs";
import { dispatchToAntigravity } from "./agy-bridge.mjs";

const DAY_MS = 24 * 3600 * 1000;

export function getReportState() {
  const raw = readJson(FILES.report, () => ({}));
  return {
    version: 1,
    enabled: Boolean(raw.enabled),
    ai: Boolean(raw.ai),
    aiModel: String(raw.aiModel || "").trim(),
    oneDayAlert: raw.oneDayAlert !== undefined ? Boolean(raw.oneDayAlert) : true,
    at: /^\d{2}:\d{2}$/.test(String(raw.at || "")) ? String(raw.at) : "09:00",
    soonDays: Math.max(1, Math.min(30, Math.round(Number(raw.soonDays) || 3))),
    games: Array.isArray(raw.games) ? raw.games.map(String) : [],
    lastSentAt: Number(raw.lastSentAt) || 0,
    lastResult: String(raw.lastResult || ""),
    lastText: String(raw.lastText || ""),
    lastDateKey: String(raw.lastDateKey || "")
  };
}

export function saveReportState(patch = {}) {
  const cur = getReportState();
  if (typeof patch.enabled === "boolean") cur.enabled = patch.enabled;
  if (typeof patch.ai === "boolean") cur.ai = patch.ai;
  if (typeof patch.aiModel === "string") cur.aiModel = patch.aiModel.trim();
  if (typeof patch.oneDayAlert === "boolean") cur.oneDayAlert = patch.oneDayAlert;
  if (typeof patch.at === "string" && /^\d{2}:\d{2}$/.test(patch.at.trim())) cur.at = patch.at.trim();
  if (patch.soonDays !== undefined) cur.soonDays = Math.max(1, Math.min(30, Math.round(Number(patch.soonDays) || 3)));
  if (Array.isArray(patch.games)) cur.games = Array.from(new Set(patch.games.map(String).filter(Boolean)));
  if (patch.lastSentAt !== undefined) cur.lastSentAt = Number(patch.lastSentAt) || 0;
  if (patch.lastResult !== undefined) cur.lastResult = String(patch.lastResult || "");
  if (patch.lastText !== undefined) cur.lastText = String(patch.lastText || "");
  if (patch.lastDateKey !== undefined) cur.lastDateKey = String(patch.lastDateKey || "");
  return writeJsonAtomic(FILES.report, cur);
}

export function computeNextReportMs(cfg = getReportState(), now = Date.now()) {
  if (!cfg.enabled || !/^\d{2}:\d{2}$/.test(cfg.at)) return 0;
  const [hh, mm] = cfg.at.split(":").map(Number);
  const d = new Date(now);
  const target = new Date(d.getFullYear(), d.getMonth(), d.getDate(), hh, mm, 0, 0);
  if (target.getTime() <= now) {
    target.setDate(target.getDate() + 1);
  }
  return target.getTime();
}

function fmtShortDateTime(ms) {
  if (!ms) return "";
  const d = new Date(ms);
  const mo = String(d.getMonth() + 1).padStart(2, "0");
  const da = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mi = String(d.getMinutes()).padStart(2, "0");
  return `${mo}/${da} ${hh}:${mi}`;
}

function fmtRemainDays(ms, now) {
  const diff = ms - now;
  if (diff <= 0) return "已结束";
  const hours = Math.ceil(diff / 3600000);
  if (hours < 24) return `还剩 ${hours} 小时`;
  return `还剩 ${Math.ceil(diff / DAY_MS)} 天`;
}

/**
 * 1:1 对齐原版 ReportPage 的每日活动日报文本生成（纯本地 0 Token 免费计算）
 * 支持双层截止提醒：
 * - 普通「快结束」（<= soonDays 天）：黄色 ⚠ 标注
 * - 开启「1 天紧急通知」时（<= 24 小时）：红色 🔴 [1天内紧急] 标注 + 顶部紧急置顶区
 */
export function buildDailyReport(cfg = getReportState()) {
  const now = Date.now();
  const d = new Date(now);
  const title = `今日活动日报（${d.getMonth() + 1}月${d.getDate()}日）`;
  const soonDays = Math.max(1, Math.min(30, Number(cfg.soonDays) || 3));
  const soonMs = soonDays * DAY_MS;
  const oneDayOn = cfg.oneDayAlert !== false;

  const cal = listCalendarActivities({ includeEnded: false });
  const selectedSet = new Set((cfg.games || []).filter(Boolean));
  const games = (cal.games || []).filter((g) => selectedSet.size === 0 || selectedSet.has(g.id));
  const items = (cal.items || []).filter((a) => {
    if (a.progress === "done") return false;
    if (selectedSet.size > 0 && !selectedSet.has(a.game)) return false;
    const effEnd = Math.max(Number(a.endsAt) || 0, Number(a.shopEndsAt) || 0);
    return !effEnd || effEnd > now;
  });

  const sections = [];
  const criticalSummaryLines = [];
  let urgentCount = 0;
  let criticalCount = 0;

  for (const g of games) {
    const gActs = items.filter((a) => a.game === g.id);
    if (!gActs.length) continue;

    const normalLines = [];
    const longTermParts = [];

    gActs.sort((a, b) => {
      const ea = (a.endsAt && a.endsAt > now ? a.endsAt : a.shopEndsAt) || Number.MAX_SAFE_INTEGER;
      const eb = (b.endsAt && b.endsAt > now ? b.endsAt : b.shopEndsAt) || Number.MAX_SAFE_INTEGER;
      return ea - eb;
    });

    for (const a of gActs) {
      const started = !a.startsAt || a.startsAt <= now;
      const actEnded = Boolean(a.endsAt && a.endsAt <= now);
      const shopLeft = Boolean(a.shopEndsAt && a.shopEndsAt > now);
      const effEnd = actEnded && shopLeft ? a.shopEndsAt : (a.endsAt || a.shopEndsAt || 0);
      const remainMs = effEnd ? effEnd - now : Infinity;
      const todoTotal = Array.isArray(a.todo) ? a.todo.length : 0;
      const todoDone = Array.isArray(a.done) ? a.done.length : 0;
      const todoHint = todoTotal > 0 ? ` [待办 ${todoDone}/${todoTotal}]` : "";

      if (started && remainMs > 45 * DAY_MS && effEnd) {
        const days = Math.ceil(remainMs / DAY_MS);
        longTermParts.push(`${a.name}（还剩 ${days} 天）`);
        continue;
      }

      if (!started && a.startsAt) {
        const startInDays = Math.ceil((a.startsAt - now) / DAY_MS);
        if (startInDays <= 14) {
          normalLines.push(`· 即将开始：${a.name}（${fmtShortDateTime(a.startsAt)} 开启）`);
        }
        continue;
      }

      if (actEnded && shopLeft) {
        const shopRemain = a.shopEndsAt - now;
        const isCritical = oneDayOn && shopRemain <= DAY_MS;
        const isSoon = shopRemain <= soonMs;
        if (isCritical) criticalCount += 1;
        else if (isSoon) urgentCount += 1;
        const prefix = isCritical ? "· 🔴 [1天内紧急] " : isSoon ? "· ⚠ " : "· ";
        const body = `${a.name}：活动已结束，商店${fmtRemainDays(a.shopEndsAt, now)}（${fmtShortDateTime(a.shopEndsAt)} 关）${todoHint}`;
        normalLines.push(`${prefix}${body}`);
        if (isCritical) criticalSummaryLines.push(`· 🔴 【${g.name}】${body}`);
        continue;
      }

      if (effEnd) {
        const isCritical = oneDayOn && remainMs <= DAY_MS;
        const isSoon = remainMs <= soonMs;
        if (isCritical) criticalCount += 1;
        else if (isSoon) urgentCount += 1;
        const prefix = isCritical ? "· 🔴 [1天内紧急] " : isSoon ? "· ⚠ " : "· ";
        const shopExtra = a.shopEndsAt && a.shopEndsAt > a.endsAt ? `，商店开到 ${fmtShortDateTime(a.shopEndsAt)}` : "";
        const body = `${a.name}：${fmtRemainDays(effEnd, now)}（${fmtShortDateTime(effEnd)} 结束）${shopExtra}${todoHint}`;
        normalLines.push(`${prefix}${body}`);
        if (isCritical) criticalSummaryLines.push(`· 🔴 【${g.name}】${body}`);
      } else {
        normalLines.push(`· ${a.name}：进行中${todoHint}`);
      }
    }

    if (longTermParts.length) {
      normalLines.push(`· 长期：${longTermParts.join("、")}`);
    }
    if (normalLines.length) {
      sections.push(`【${g.name}】\n${normalLines.join("\n")}`);
    }
  }

  const allBlocks = [];
  if (oneDayOn && criticalSummaryLines.length) {
    allBlocks.push(`【🔴 剩余 1 天内紧急截止（${criticalSummaryLines.length} 项）】\n${criticalSummaryLines.join("\n")}`);
  }
  allBlocks.push(...sections);

  const text = allBlocks.length
    ? allBlocks.join("\n\n")
    : "今天所有已关注游戏的限时活动都已清完或暂无进行中活动~";

  return {
    title,
    text,
    fullMessage: `${title}\n\n${text}`,
    criticalCount,
    urgentCount: urgentCount + criticalCount,
    gameCount: sections.length,
    generatedAt: now
  };
}

export function getReportOverview() {
  const settings = getReportState();
  const preview = buildDailyReport(settings);
  const next = computeNextReportMs(settings);
  return {
    settings,
    preview,
    next,
    lastSentAt: settings.lastSentAt || 0,
    lastResult: settings.lastResult || "",
    lastText: settings.lastText || ""
  };
}

export async function sendDailyReportNow({ refreshFirst = true, trigger = "manual" } = {}) {
  if (refreshFirst) {
    try {
      await refreshCalendarFromSra({});
    } catch {}
  }

  const cfg = getReportState();
  const report = buildDailyReport(cfg);
  const notify = getNotifyState();
  const todayKey = new Date().toISOString().slice(0, 10);

  if (cfg.ai) {
    const oneDayNote = cfg.oneDayAlert
      ? "特别把「剩余不足 1 天（24 小时内）」的活动放在最前面标 🔴 紧急提醒，其余快结束的标 ⚠。"
      : "";
    const prompt = [
      `请用温柔简短的语气，根据下面这份《${report.title}》，只挑出「快结束（${cfg.soonDays} 天内）、刚开启或即将开始、以及商店快关」的重点活动整理成一份清爽的今日提醒。${oneDayNote}`,
      notify.enabled
        ? `整理好后，直接调用星辉委托板的 sq_notify_qq 工具把精简日报发到 QQ。`
        : `当前未开启 SnowLuma QQ 播报，直接整理后回复即可。`,
      `\n原始完整日报：\n${report.fullMessage}`
    ].join("\n");

    const agyRes = await dispatchToAntigravity({
      title: `每日活动日报总结 (${todayKey})`,
      prompt,
      model: cfg.aiModel || "",
      tags: ["星辉委托板", "每日日报"]
    });

    if (agyRes.ok) {
      const msg = `已交给 ${getAgentDisplayName()} 总结并发送${cfg.aiModel ? `（模型 ${cfg.aiModel}）` : ""}（会话 ${String(agyRes.conversationId || "").slice(0, 8)}）`;
      saveReportState({
        lastSentAt: Date.now(),
        lastResult: msg,
        lastText: report.fullMessage,
        lastDateKey: todayKey
      });
      return { ok: true, mode: "ai", message: msg, conversationId: agyRes.conversationId, overview: getReportOverview() };
    }
  }

  if (!notify.enabled) {
    const msg = "没有发出去：还没有开启 SnowLuma QQ 播报（请在「QQ 与设置」开启）";
    saveReportState({ lastResult: msg });
    return { ok: false, mode: "qq", message: msg, overview: getReportOverview() };
  }

  const sent = await sendQQNotify(report.fullMessage);
  const resultText = sent.ok
    ? `已通过 SnowLuma 发到 QQ（${trigger === "schedule" ? "定时" : "手动"}）`
    : `QQ 发送失败：${sent.error}`;
  saveReportState({
    lastSentAt: sent.ok ? Date.now() : cfg.lastSentAt,
    lastResult: resultText,
    lastText: sent.ok ? report.fullMessage : cfg.lastText,
    lastDateKey: sent.ok ? todayKey : cfg.lastDateKey
  });
  return { ok: Boolean(sent.ok), mode: "qq", message: resultText, overview: getReportOverview() };
}

let _reportTimer = null;

export function startReportScheduler() {
  if (_reportTimer) return;
  _reportTimer = setInterval(async () => {
    try {
      const cfg = getReportState();
      if (!cfg.enabled || !/^\d{2}:\d{2}$/.test(cfg.at)) return;
      const now = new Date();
      const todayKey = now.toISOString().slice(0, 10);
      if (cfg.lastDateKey === todayKey) return;
      const [hh, mm] = cfg.at.split(":").map(Number);
      const target = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hh, mm, 0, 0).getTime();
      const diff = now.getTime() - target;
      if (diff >= 0 && diff <= 30 * 60 * 1000) {
        saveReportState({ lastDateKey: todayKey });
        await sendDailyReportNow({ refreshFirst: true, trigger: "schedule" });
      }
    } catch {}
  }, 30000);
}
