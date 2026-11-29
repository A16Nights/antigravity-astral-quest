import { FILES, readJson, writeJsonAtomic, getNotifyState, getAgentDisplayName } from "./store.mjs";
import { listCalendarActivities, refreshCalendarFromSra } from "./calendar.mjs";
import { sendQQNotify, sendQQGroupNotify } from "./snowluma.mjs";
import { dispatchToAntigravity } from "./agy-bridge.mjs";
import { renderReportCardPng } from "./report-image.mjs";

const DAY_MS = 24 * 3600 * 1000;

function localDateKey(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function normalizeChannelConfig(raw = {}, { isGroup = false } = {}) {
  return {
    enabled: Boolean(raw.enabled),
    sendAsImage: Boolean(raw.sendAsImage),
    ai: Boolean(raw.ai),
    aiModel: String(raw.aiModel || "").trim(),
    oneDayAlert: raw.oneDayAlert !== undefined ? Boolean(raw.oneDayAlert) : true,
    at: /^\d{2}:\d{2}$/.test(String(raw.at || "")) ? String(raw.at) : (isGroup ? "12:00" : "09:00"),
    soonDays: Math.max(1, Math.min(30, Math.round(Number(raw.soonDays) || 3))),
    games: Array.isArray(raw.games) ? Array.from(new Set(raw.games.map(String).filter(Boolean))) : [],
    includeNormal: raw.includeNormal !== undefined ? Boolean(raw.includeNormal) : true,
    includeUpcoming: raw.includeUpcoming !== undefined ? Boolean(raw.includeUpcoming) : true,
    includeLongTerm: raw.includeLongTerm !== undefined ? Boolean(raw.includeLongTerm) : true,
    includeTodo: raw.includeTodo !== undefined ? Boolean(raw.includeTodo) : !isGroup,
    ignorePersonalDone: raw.ignorePersonalDone !== undefined ? Boolean(raw.ignorePersonalDone) : isGroup,
    customHeader: String(raw.customHeader || "").trim().slice(0, 160),
    lastSentAt: Number(raw.lastSentAt) || 0,
    lastResult: String(raw.lastResult || ""),
    lastText: String(raw.lastText || ""),
    lastDateKey: String(raw.lastDateKey || "")
  };
}

function applyChannelPatch(cur, patch = {}) {
  if (!patch || typeof patch !== "object") return cur;
  if (typeof patch.enabled === "boolean") cur.enabled = patch.enabled;
  if (typeof patch.sendAsImage === "boolean") cur.sendAsImage = patch.sendAsImage;
  if (typeof patch.ai === "boolean") cur.ai = patch.ai;
  if (typeof patch.aiModel === "string") cur.aiModel = patch.aiModel.trim();
  if (typeof patch.oneDayAlert === "boolean") cur.oneDayAlert = patch.oneDayAlert;
  if (typeof patch.at === "string" && /^\d{2}:\d{2}$/.test(patch.at.trim())) cur.at = patch.at.trim();
  if (patch.soonDays !== undefined) cur.soonDays = Math.max(1, Math.min(30, Math.round(Number(patch.soonDays) || 3)));
  if (Array.isArray(patch.games)) cur.games = Array.from(new Set(patch.games.map(String).filter(Boolean)));
  if (typeof patch.includeNormal === "boolean") cur.includeNormal = patch.includeNormal;
  if (typeof patch.includeUpcoming === "boolean") cur.includeUpcoming = patch.includeUpcoming;
  if (typeof patch.includeLongTerm === "boolean") cur.includeLongTerm = patch.includeLongTerm;
  if (typeof patch.includeTodo === "boolean") cur.includeTodo = patch.includeTodo;
  if (typeof patch.ignorePersonalDone === "boolean") cur.ignorePersonalDone = patch.ignorePersonalDone;
  if (typeof patch.customHeader === "string") cur.customHeader = patch.customHeader.trim().slice(0, 160);
  if (patch.lastSentAt !== undefined) cur.lastSentAt = Number(patch.lastSentAt) || 0;
  if (patch.lastResult !== undefined) cur.lastResult = String(patch.lastResult || "");
  if (patch.lastText !== undefined) cur.lastText = String(patch.lastText || "");
  if (patch.lastDateKey !== undefined) cur.lastDateKey = String(patch.lastDateKey || "");
  return cur;
}

export function getReportState() {
  const raw = readJson(FILES.report, () => ({}));
  const personal = normalizeChannelConfig(raw, { isGroup: false });
  const group = normalizeChannelConfig(raw.group || {}, { isGroup: true });
  return {
    version: 2,
    ...personal,
    group
  };
}

export function saveReportState(patch = {}) {
  const cur = getReportState();
  applyChannelPatch(cur, patch);
  if (patch.group && typeof patch.group === "object") {
    applyChannelPatch(cur.group, patch.group);
  }
  return writeJsonAtomic(FILES.report, { ...cur, version: 2 });
}

export function computeNextReportMs(cfg = getReportState(), now = Date.now()) {
  if (!cfg?.enabled || !/^\d{2}:\d{2}$/.test(cfg.at || "")) return 0;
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
 * 每日活动日报文本生成（纯本地 0 Token 免费计算）
 * 支持个人私聊与 QQ 群两套完全独立的内容配置：
 * - includeNormal / includeUpcoming / includeLongTerm / includeTodo / ignorePersonalDone / customHeader
 * - 双层截止提醒：快结束（<= soonDays 天）黄色 ⚠；1天内紧急（<= 24 小时）红色 🔴 并置顶
 */
export function buildDailyReport(channelCfg = getReportState(), { channel = "personal" } = {}) {
  const cfg = normalizeChannelConfig(channelCfg, { isGroup: channel === "group" });
  const now = Date.now();
  const d = new Date(now);
  const baseTitle = channel === "group"
    ? `今日二游活动群日报（${d.getMonth() + 1}月${d.getDate()}日）`
    : `今日活动日报（${d.getMonth() + 1}月${d.getDate()}日）`;
  const title = cfg.customHeader ? `${cfg.customHeader}\n${baseTitle}` : baseTitle;
  const soonDays = Math.max(1, Math.min(30, Number(cfg.soonDays) || 3));
  const soonMs = soonDays * DAY_MS;
  const oneDayOn = cfg.oneDayAlert !== false;

  const cal = listCalendarActivities({ includeEnded: false });
  const selectedSet = new Set((cfg.games || []).filter(Boolean));
  const games = (cal.games || []).filter((g) => selectedSet.size === 0 || selectedSet.has(g.id));
  const items = (cal.items || []).filter((a) => {
    if (!cfg.ignorePersonalDone && a.progress === "done") return false;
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
      const todoHint = cfg.includeTodo && todoTotal > 0 ? ` [待办 ${todoDone}/${todoTotal}]` : "";

      if (started && remainMs > 45 * DAY_MS && effEnd) {
        if (cfg.includeLongTerm) {
          const days = Math.ceil(remainMs / DAY_MS);
          longTermParts.push(`${a.name}（还剩 ${days} 天）`);
        }
        continue;
      }

      if (!started && a.startsAt) {
        if (cfg.includeUpcoming) {
          const startInDays = Math.ceil((a.startsAt - now) / DAY_MS);
          if (startInDays <= 14) {
            normalLines.push(`· 即将开始：${a.name}（${fmtShortDateTime(a.startsAt)} 开启）`);
          }
        }
        continue;
      }

      if (actEnded && shopLeft) {
        const shopRemain = a.shopEndsAt - now;
        const isCritical = oneDayOn && shopRemain <= DAY_MS;
        const isSoon = shopRemain <= soonMs;
        if (!cfg.includeNormal && !isCritical && !isSoon) continue;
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
        if (!cfg.includeNormal && !isCritical && !isSoon) continue;
        if (isCritical) criticalCount += 1;
        else if (isSoon) urgentCount += 1;
        const prefix = isCritical ? "· 🔴 [1天内紧急] " : isSoon ? "· ⚠ " : "· ";
        const shopExtra = a.shopEndsAt && a.shopEndsAt > a.endsAt ? `，商店开到 ${fmtShortDateTime(a.shopEndsAt)}` : "";
        const body = `${a.name}：${fmtRemainDays(effEnd, now)}（${fmtShortDateTime(effEnd)} 结束）${shopExtra}${todoHint}`;
        normalLines.push(`${prefix}${body}`);
        if (isCritical) criticalSummaryLines.push(`· 🔴 【${g.name}】${body}`);
      } else if (cfg.includeNormal) {
        normalLines.push(`· ${a.name}：进行中${todoHint}`);
      }
    }

    if (cfg.includeLongTerm && longTermParts.length) {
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
    : "今天所选游戏的限时活动都已清完或暂无符合筛选条件的活动~";

  return {
    channel,
    title: baseTitle,
    customHeader: cfg.customHeader,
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
  const preview = buildDailyReport(settings, { channel: "personal" });
  const groupPreview = buildDailyReport(settings.group, { channel: "group" });
  const next = computeNextReportMs(settings);
  const groupNext = computeNextReportMs(settings.group);
  return {
    settings,
    preview,
    next,
    lastSentAt: settings.lastSentAt || 0,
    lastResult: settings.lastResult || "",
    lastText: settings.lastText || "",
    groupPreview,
    groupNext,
    groupLastSentAt: settings.group?.lastSentAt || 0,
    groupLastResult: settings.group?.lastResult || "",
    groupLastText: settings.group?.lastText || ""
  };
}

export async function renderDailyReportImage({ target = "personal" } = {}) {
  const isGroup = target === "group";
  const fullCfg = getReportState();
  const chCfg = isGroup ? fullCfg.group : fullCfg;
  const report = buildDailyReport(chCfg, { channel: isGroup ? "group" : "personal" });
  const rendered = await renderReportCardPng(report);
  return { ...rendered, report };
}

export async function sendDailyReportNow({ refreshFirst = true, trigger = "manual", target = "personal" } = {}) {
  const isGroup = target === "group";
  if (refreshFirst) {
    try {
      await refreshCalendarFromSra({});
    } catch {}
  }

  const fullCfg = getReportState();
  const chCfg = isGroup ? fullCfg.group : fullCfg;
  const report = buildDailyReport(chCfg, { channel: isGroup ? "group" : "personal" });
  const notify = getNotifyState();
  const todayKey = localDateKey();

  const saveChannelMeta = (meta) => {
    if (isGroup) saveReportState({ group: meta });
    else saveReportState(meta);
  };

  if (isGroup) {
    if (!notify.groupReportEnabled) {
      const msg = "没有发出去：还没有在「QQ 与设置」开启「启用对 QQ 群发送日报」";
      saveChannelMeta({ lastResult: msg });
      return { ok: false, target: "group", mode: "qq-group", message: msg, overview: getReportOverview() };
    }
    if (!Array.isArray(notify.groupIds) || notify.groupIds.length === 0) {
      const msg = "没有发出去：还没有在「QQ 与设置」填写接收日报的 QQ 群号";
      saveChannelMeta({ lastResult: msg });
      return { ok: false, target: "group", mode: "qq-group", message: msg, overview: getReportOverview() };
    }
  }

  const wantImage = Boolean(chCfg.sendAsImage);

  if (chCfg.ai) {
    const oneDayNote = chCfg.oneDayAlert
      ? "特别把「剩余不足 1 天（24 小时内）」的活动放在最前面标 🔴 紧急提醒，其余快结束的标 ⚠。"
      : "";
    const imageParamHint = wantImage ? `，并务必传入 asImage: true（同时传 title: "${report.title}"）以图片卡片形式发出避免刷屏` : "";
    const sendInstruction = isGroup
      ? `整理好后，直接调用星辉委托板的 sq_notify_qq 工具（传 action: "send_group"${imageParamHint}）把精简群日报发到已配置的 QQ 群（不要暴露私人待办或隐私内容）。`
      : notify.enabled
        ? `整理好后，直接调用星辉委托板的 sq_notify_qq 工具（传 action: "send"${imageParamHint}）把精简日报发到个人 QQ。`
        : `当前未开启 SnowLuma QQ 播报，直接整理后回复即可。`;
    const prompt = [
      `请用温柔简短的语气，根据下面这份《${report.title}》，只挑出「快结束（${chCfg.soonDays} 天内）、刚开启或即将开始、以及商店快关」的重点活动整理成一份清爽的${isGroup ? "群" : "今日"}提醒。${oneDayNote}`,
      chCfg.customHeader ? `开场请保留或自然融入这句自定义抬头：「${chCfg.customHeader}」。` : "",
      sendInstruction,
      `\n原始完整日报：\n${report.fullMessage}`
    ].filter(Boolean).join("\n");

    const agyRes = await dispatchToAntigravity({
      title: `${isGroup ? "QQ群" : "每日"}活动日报总结 (${todayKey})`,
      prompt,
      model: chCfg.aiModel || "",
      tags: ["星辉委托板", isGroup ? "QQ群日报" : "每日日报"]
    });

    if (agyRes.ok) {
      const msg = `已交给 ${getAgentDisplayName()} 总结并以${wantImage ? "图片" : "文字"}发送${isGroup ? "至群" : ""}${chCfg.aiModel ? `（模型 ${chCfg.aiModel}）` : ""}（会话 ${String(agyRes.conversationId || "").slice(0, 8)}）`;
      saveChannelMeta({
        lastSentAt: Date.now(),
        lastResult: msg,
        lastText: report.fullMessage,
        lastDateKey: todayKey
      });
      return { ok: true, target: isGroup ? "group" : "personal", mode: "ai", asImage: wantImage, message: msg, conversationId: agyRes.conversationId, overview: getReportOverview() };
    }
  }

  let imgBase64 = "";
  let imgFallbackNote = "";
  if (wantImage) {
    const rendered = await renderReportCardPng(report);
    if (rendered.ok && rendered.base64) {
      imgBase64 = rendered.base64;
    } else {
      imgFallbackNote = `（图片生成失败已自动改发文字：${rendered.error || "未知原因"}）`;
    }
  }

  if (isGroup) {
    let sent = await sendQQGroupNotify(report.fullMessage, imgBase64 ? { imageBase64: imgBase64, imageOnly: true } : {});
    if (!sent.ok && imgBase64) {
      const fb = await sendQQGroupNotify(report.fullMessage);
      if (fb.ok) {
        sent = fb;
        imgBase64 = "";
        imgFallbackNote = "（图片发送失败，已自动改发文字）";
      }
    }
    const modeTag = imgBase64 ? "图片" : "文字";
    const resultText = sent.ok
      ? `已通过 SnowLuma 以${modeTag}发到 ${sent.sentCount}/${sent.total} 个 QQ 群（${trigger === "schedule" ? "定时" : "手动"}）${imgFallbackNote}`
      : `QQ 群发送失败：${sent.error}`;
    saveChannelMeta({
      lastSentAt: sent.ok ? Date.now() : chCfg.lastSentAt,
      lastResult: resultText,
      lastText: sent.ok ? report.fullMessage : chCfg.lastText,
      lastDateKey: sent.ok ? todayKey : chCfg.lastDateKey
    });
    return { ok: Boolean(sent.ok), target: "group", mode: "qq-group", asImage: Boolean(imgBase64), message: resultText, overview: getReportOverview() };
  }

  if (!notify.enabled) {
    const msg = "没有发出去：还没有开启 SnowLuma QQ 播报（请在「QQ 与设置」开启）";
    saveChannelMeta({ lastResult: msg });
    return { ok: false, target: "personal", mode: "qq", message: msg, overview: getReportOverview() };
  }

  let sent = await sendQQNotify(report.fullMessage, imgBase64 ? { imageBase64: imgBase64, imageOnly: true } : {});
  if (!sent.ok && imgBase64) {
    const fb = await sendQQNotify(report.fullMessage);
    if (fb.ok) {
      sent = fb;
      imgBase64 = "";
      imgFallbackNote = "（图片发送失败，已自动改发文字）";
    }
  }
  const modeTag = imgBase64 ? "图片" : "文字";
  const resultText = sent.ok
    ? `已通过 SnowLuma 以${modeTag}发到个人 QQ（${trigger === "schedule" ? "定时" : "手动"}）${imgFallbackNote}`
    : `QQ 发送失败：${sent.error}`;
  saveChannelMeta({
    lastSentAt: sent.ok ? Date.now() : chCfg.lastSentAt,
    lastResult: resultText,
    lastText: sent.ok ? report.fullMessage : chCfg.lastText,
    lastDateKey: sent.ok ? todayKey : chCfg.lastDateKey
  });
  return { ok: Boolean(sent.ok), target: "personal", mode: "qq", asImage: Boolean(imgBase64), message: resultText, overview: getReportOverview() };
}

let _reportTimer = null;

export function startReportScheduler() {
  if (_reportTimer) return;
  _reportTimer = setInterval(async () => {
    try {
      const cfg = getReportState();
      const notify = getNotifyState();
      const now = new Date();
      const todayKey = localDateKey(now);

      const checkAndFire = async (chCfg, target) => {
        if (!chCfg?.enabled || !/^\d{2}:\d{2}$/.test(chCfg.at || "")) return;
        if (target === "group" && (!notify.groupReportEnabled || !(notify.groupIds || []).length)) return;
        if (chCfg.lastDateKey === todayKey) return;
        const [hh, mm] = chCfg.at.split(":").map(Number);
        const targetTs = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hh, mm, 0, 0).getTime();
        const diff = now.getTime() - targetTs;
        if (diff >= 0 && diff <= 30 * 60 * 1000) {
          if (target === "group") saveReportState({ group: { lastDateKey: todayKey } });
          else saveReportState({ lastDateKey: todayKey });
          await sendDailyReportNow({ refreshFirst: true, trigger: "schedule", target });
        }
      };

      await checkAndFire(cfg, "personal");
      await checkAndFire(cfg.group, "group");
    } catch {}
  }, 30000);
}
