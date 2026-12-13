import path from "node:path";
import { DATA_DIR, FILES, readJson, writeJsonAtomic, getNotifyState, saveNotifyState, getAgentDisplayName } from "./store.mjs";
import { listCalendarActivities, refreshCalendarFromSra } from "./calendar.mjs";
import { sendQQNotify, sendQQGroupNotify } from "./snowluma.mjs";
import { dispatchToAntigravity } from "./agy-bridge.mjs";
import { renderReportCardPng } from "./report-image.mjs";

const DAY_MS = 24 * 3600 * 1000;
const VALID_GID_RE = /^\d{5,13}$/;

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

function normalizeGroupProfile(raw = {}, fallbackTemplate = {}) {
  const gid = String(raw.groupId || "").trim();
  if (!VALID_GID_RE.test(gid)) return null;
  const merged = {
    ...fallbackTemplate,
    ...raw,
    lastSentAt: raw.lastSentAt !== undefined ? raw.lastSentAt : 0,
    lastResult: raw.lastResult !== undefined ? raw.lastResult : "",
    lastText: raw.lastText !== undefined ? raw.lastText : "",
    lastDateKey: raw.lastDateKey !== undefined ? raw.lastDateKey : ""
  };
  return {
    groupId: gid,
    groupName: String(raw.groupName || "").trim().slice(0, 48),
    ...normalizeChannelConfig(merged, { isGroup: true })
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

function stripRuntimeMeta(cfg) {
  const copy = { ...cfg };
  delete copy.lastSentAt;
  delete copy.lastResult;
  delete copy.lastText;
  delete copy.lastDateKey;
  delete copy.groupId;
  delete copy.groupName;
  return copy;
}

function syncNotifyGroupIds({ add = [], remove = [] } = {}) {
  const n = getNotifyState();
  const set = new Set((n.groupIds || []).filter((x) => VALID_GID_RE.test(String(x))));
  let changed = false;
  for (const g of add) {
    const s = String(g || "").trim();
    if (VALID_GID_RE.test(s) && !set.has(s)) {
      set.add(s);
      changed = true;
    }
  }
  for (const g of remove) {
    const s = String(g || "").trim();
    if (set.delete(s)) changed = true;
  }
  if (changed) {
    saveNotifyState({ ...n, groupIds: Array.from(set) });
  }
}

export function getReportState() {
  const raw = readJson(FILES.report, () => ({}));
  const personal = normalizeChannelConfig(raw, { isGroup: false });
  const group = normalizeChannelConfig(raw.group || {}, { isGroup: true });
  const notify = getNotifyState();

  const seen = new Set();
  const groupProfiles = [];
  const rawProfiles = Array.isArray(raw.groupProfiles) ? raw.groupProfiles : [];
  for (const item of rawProfiles) {
    const p = normalizeGroupProfile(item, {});
    if (p && !seen.has(p.groupId)) {
      seen.add(p.groupId);
      groupProfiles.push(p);
    }
  }

  // 自动将「QQ 与设置」里已有但尚未建档的群号纳入独立群配置（继承 group 默认配置，确保平滑升级零丢配置）
  const notifyGids = Array.isArray(notify.groupIds) ? notify.groupIds : [];
  const defaultTpl = stripRuntimeMeta(group);
  for (const gid of notifyGids) {
    const clean = String(gid || "").trim();
    if (!VALID_GID_RE.test(clean) || seen.has(clean)) continue;
    const p = normalizeGroupProfile({ groupId: clean }, defaultTpl);
    if (p) {
      seen.add(clean);
      groupProfiles.push(p);
    }
  }

  return {
    version: 3,
    ...personal,
    group,
    groupProfiles
  };
}

export function saveReportState(patch = {}) {
  const cur = getReportState();
  applyChannelPatch(cur, patch);
  if (patch.group && typeof patch.group === "object") {
    applyChannelPatch(cur.group, patch.group);
  }

  // 新增或更新单个 QQ 群独立配置
  if (patch.groupProfile && typeof patch.groupProfile === "object") {
    const gid = String(patch.groupProfile.groupId || "").trim();
    if (VALID_GID_RE.test(gid)) {
      const idx = cur.groupProfiles.findIndex((p) => p.groupId === gid);
      if (idx >= 0) {
        if (typeof patch.groupProfile.groupName === "string") {
          cur.groupProfiles[idx].groupName = patch.groupProfile.groupName.trim().slice(0, 48);
        }
        applyChannelPatch(cur.groupProfiles[idx], patch.groupProfile);
      } else {
        const cloneId = String(patch.groupProfile.cloneFromGroupId || "").trim();
        const cloneSrc = cloneId ? cur.groupProfiles.find((p) => p.groupId === cloneId) : null;
        const tpl = stripRuntimeMeta(cloneSrc || cur.group);
        const created = normalizeGroupProfile(patch.groupProfile, tpl);
        if (created) {
          cur.groupProfiles.push(created);
        }
      }
      syncNotifyGroupIds({ add: [gid] });
    }
  }

  // 批量复制某群配置到其他群（保留各目标群自己的群号、群名与历史发送状态）
  if (patch.copyGroupProfile && typeof patch.copyGroupProfile === "object") {
    const fromId = String(patch.copyGroupProfile.fromGroupId || "").trim();
    const toIds = Array.isArray(patch.copyGroupProfile.toGroupIds) ? patch.copyGroupProfile.toGroupIds : [];
    const src = cur.groupProfiles.find((p) => p.groupId === fromId);
    if (src && toIds.length) {
      const tpl = stripRuntimeMeta(src);
      for (const rawTid of toIds) {
        const tid = String(rawTid || "").trim();
        if (!VALID_GID_RE.test(tid) || tid === fromId) continue;
        const target = cur.groupProfiles.find((p) => p.groupId === tid);
        if (target) {
          applyChannelPatch(target, tpl);
        }
      }
    }
  }

  // 移除单个 QQ 群独立配置（并同步从 notify.groupIds 移除，防止下次读取又被自动补回）
  if (patch.removeGroupProfile) {
    const gid = String(patch.removeGroupProfile || "").trim();
    if (VALID_GID_RE.test(gid)) {
      cur.groupProfiles = cur.groupProfiles.filter((p) => p.groupId !== gid);
      syncNotifyGroupIds({ remove: [gid] });
    }
  }

  return writeJsonAtomic(FILES.report, { ...cur, version: 3 });
}

/**
 * 与「QQ 与设置」中的 notify.groupIds 严格双向同步：
 * - 保留仍在列表中的群及其全部独立设置（时间/游戏/内容/图片/AI），缺失群名时按 groupNameMap 自动补齐；
 * - 新增群号按 group 默认模板建档并带上群名；
 * - 从 notify.groupIds 移除的群号同步清理，避免两边列表脱节。
 */
export function syncGroupProfilesFromNotify(groupIds = [], groupNameMap = {}) {
  const cur = getReportState();
  const cleanIds = Array.from(
    new Set((Array.isArray(groupIds) ? groupIds : []).map((x) => String(x || "").trim()).filter((x) => VALID_GID_RE.test(x)))
  );
  const nameMap = groupNameMap && typeof groupNameMap === "object" ? groupNameMap : {};
  const existingMap = new Map((cur.groupProfiles || []).map((p) => [p.groupId, p]));
  const defaultTpl = stripRuntimeMeta(cur.group);

  const nextProfiles = [];
  for (const gid of cleanIds) {
    const knownName = String(nameMap[gid] || "").trim().slice(0, 48);
    const old = existingMap.get(gid);
    if (old) {
      if (!old.groupName && knownName) old.groupName = knownName;
      nextProfiles.push(old);
    } else {
      const created = normalizeGroupProfile({ groupId: gid, groupName: knownName }, defaultTpl);
      if (created) nextProfiles.push(created);
    }
  }

  cur.groupProfiles = nextProfiles;
  return writeJsonAtomic(FILES.report, { ...cur, version: 3 });
}

/**
 * 从 SnowLuma 群列表自动回填已有群配置里缺失的真实群名（绝不覆盖用户手动填过的自定义备注名）。
 */
export function backfillGroupNames(groupNameMap = {}) {
  if (!groupNameMap || typeof groupNameMap !== "object") return false;
  const cur = getReportState();
  let changed = false;
  for (const p of (cur.groupProfiles || [])) {
    const realName = String(groupNameMap[p.groupId] || "").trim().slice(0, 48);
    if (!p.groupName && realName) {
      p.groupName = realName;
      changed = true;
    }
  }
  if (changed) {
    writeJsonAtomic(FILES.report, { ...cur, version: 3 });
  }
  return changed;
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
 * 支持个人私聊与多个独立 QQ 群各自完全不同的内容配置：
 * - includeNormal / includeUpcoming / includeLongTerm / includeTodo / ignorePersonalDone / customHeader / games / soonDays / oneDayAlert
 */
export function buildDailyReport(channelCfg = getReportState(), { channel = "personal", groupId = "", groupName = "" } = {}) {
  const isGroup = channel === "group";
  const cfg = normalizeChannelConfig(channelCfg, { isGroup });
  const now = Date.now();
  const d = new Date(now);
  const dateLabel = `${d.getMonth() + 1}月${d.getDate()}日`;
  const cleanGroupName = String(groupName || channelCfg?.groupName || "").trim();
  const baseTitle = isGroup
    ? (cleanGroupName ? `${cleanGroupName} · 活动日报（${dateLabel}）` : `今日二游活动群日报（${dateLabel}）`)
    : `今日活动日报（${dateLabel}）`;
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
    groupId: String(groupId || channelCfg?.groupId || ""),
    groupName: cleanGroupName,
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
  const next = computeNextReportMs(settings);

  const groupProfiles = (settings.groupProfiles || []).map((gp) => ({
    groupId: gp.groupId,
    groupName: gp.groupName || "",
    settings: gp,
    preview: buildDailyReport(gp, { channel: "group", groupId: gp.groupId, groupName: gp.groupName }),
    next: computeNextReportMs(gp),
    lastSentAt: gp.lastSentAt || 0,
    lastResult: gp.lastResult || "",
    lastText: gp.lastText || ""
  }));

  const firstGrp = groupProfiles[0] || null;
  const fallbackGroupPreview = firstGrp
    ? firstGrp.preview
    : buildDailyReport(settings.group, { channel: "group" });

  return {
    settings,
    preview,
    next,
    lastSentAt: settings.lastSentAt || 0,
    lastResult: settings.lastResult || "",
    lastText: settings.lastText || "",
    groupProfiles,
    // 兼容保留旧字段
    groupPreview: fallbackGroupPreview,
    groupNext: firstGrp ? firstGrp.next : computeNextReportMs(settings.group),
    groupLastSentAt: firstGrp ? firstGrp.lastSentAt : (settings.group?.lastSentAt || 0),
    groupLastResult: firstGrp ? firstGrp.lastResult : (settings.group?.lastResult || ""),
    groupLastText: firstGrp ? firstGrp.lastText : (settings.group?.lastText || "")
  };
}

export async function renderDailyReportImage({ target = "personal", groupId = "" } = {}) {
  const isGroup = target === "group";
  const fullCfg = getReportState();
  if (isGroup) {
    const cleanGid = String(groupId || "").trim();
    const gp = cleanGid
      ? (fullCfg.groupProfiles || []).find((p) => p.groupId === cleanGid)
      : (fullCfg.groupProfiles || [])[0];
    const chCfg = gp || fullCfg.group;
    const gidTag = gp?.groupId || cleanGid || "default";
    const report = buildDailyReport(chCfg, {
      channel: "group",
      groupId: gp?.groupId || cleanGid,
      groupName: gp?.groupName || ""
    });
    const outFile = path.join(DATA_DIR, "cache", `report-card-group-${gidTag.replace(/[^\w-]/g, "")}.png`);
    const rendered = await renderReportCardPng(report, { outFile });
    return { ...rendered, report };
  }
  const report = buildDailyReport(fullCfg, { channel: "personal" });
  const rendered = await renderReportCardPng(report);
  return { ...rendered, report };
}

async function sendSingleGroupProfile(profile, { trigger = "manual", todayKey, profiles }) {
  const gid = profile.groupId;
  const label = profile.groupName ? `${profile.groupName}(${gid.slice(0, 3)}***${gid.slice(-2)})` : `${gid.slice(0, 3)}***${gid.slice(-2)}`;
  const report = buildDailyReport(profile, { channel: "group", groupId: gid, groupName: profile.groupName });
  const wantImage = Boolean(profile.sendAsImage);

  const saveMeta = (meta) => saveReportState({ groupProfile: { groupId: gid, ...meta } });

  if (profile.ai) {
    const oneDayNote = profile.oneDayAlert
      ? "特别把「剩余不足 1 天（24 小时内）」的活动放在最前面标 🔴 紧急提醒，其余快结束的标 ⚠。"
      : "";
    const imageParamHint = wantImage ? `，并务必传入 asImage: true（同时传 title: "${report.title}"）以图片卡片形式发出避免刷屏` : "";
    const prompt = [
      `请用温柔简短的语气，根据下面这份《${report.title}》，只挑出「快结束（${profile.soonDays} 天内）、刚开启或即将开始、以及商店快关」的重点活动整理成一份清爽的群提醒。${oneDayNote}`,
      profile.customHeader ? `开场请保留或自然融入这句自定义抬头：「${profile.customHeader}」。` : "",
      `整理好后，直接调用星辉委托板的 sq_notify_qq 工具（若通过 call_mcp_tool 调用，ServerName 务必填 "sweetquest_sq"，ToolName 填 "sq_notify_qq"；参数传 action: "send_group", groupId: "${gid}", message: "<精简日报正文>"${imageParamHint}）把精简群日报发到该 QQ 群（不要暴露私人待办或隐私内容）。`,
      `\n原始完整日报：\n${report.fullMessage}`
    ].filter(Boolean).join("\n");

    const gLabel = String(profile.groupName || gid).trim();
    const agyRes = await dispatchToAntigravity({
      title: `[星辉委托板] QQ群活动日报(${gLabel})`,
      sessionKey: `report:group:${String(gid)}`,
      reportGroups: profiles,
      sessionScope: "report",
      sessionLabel: `QQ群活动日报（${gLabel}）`,
      matchLabels: Array.from(new Set([`QQ群活动日报(${gLabel})`, `QQ群活动日报(${gid})`, gLabel, String(gid)].filter(Boolean))),
      prompt,
      model: profile.aiModel || "",
      tags: ["星辉委托板", "QQ群日报"]
    });

    if (agyRes.ok) {
      const msg = `已交给 ${getAgentDisplayName()} 总结并以${wantImage ? "图片" : "文字"}发往 ${label}${profile.aiModel ? `（模型 ${profile.aiModel}）` : ""}（会话 ${String(agyRes.conversationId || "").slice(0, 8)}）`;
      saveMeta({
        lastSentAt: Date.now(),
        lastResult: msg,
        lastText: report.fullMessage,
        lastDateKey: todayKey
      });
      return { ok: true, groupId: gid, mode: "ai", asImage: wantImage, message: msg, conversationId: agyRes.conversationId };
    }
  }

  let imgBase64 = "";
  let imgFallbackNote = "";
  if (wantImage) {
    const outFile = path.join(DATA_DIR, "cache", `report-card-group-${gid}.png`);
    const rendered = await renderReportCardPng(report, { outFile });
    if (rendered.ok && rendered.base64) {
      imgBase64 = rendered.base64;
    } else {
      imgFallbackNote = `（图片生成失败已自动改发文字：${rendered.error || "未知原因"}）`;
    }
  }

  let sent = await sendQQGroupNotify(report.fullMessage, {
    groupIds: [gid],
    ...(imgBase64 ? { imageBase64: imgBase64, imageOnly: true } : {})
  });
  if (!sent.ok && imgBase64) {
    const fb = await sendQQGroupNotify(report.fullMessage, { groupIds: [gid] });
    if (fb.ok) {
      sent = fb;
      imgBase64 = "";
      imgFallbackNote = "（图片发送失败，已自动改发文字）";
    }
  }
  const modeTag = imgBase64 ? "图片" : "文字";
  const resultText = sent.ok
    ? `已通过 SnowLuma 以${modeTag}发到 ${label}（${trigger === "schedule" ? "定时" : "手动"}）${imgFallbackNote}`
    : `发送到 ${label} 失败：${sent.error}`;
  saveMeta({
    lastSentAt: sent.ok ? Date.now() : profile.lastSentAt,
    lastResult: resultText,
    lastText: sent.ok ? report.fullMessage : profile.lastText,
    lastDateKey: sent.ok ? todayKey : profile.lastDateKey
  });
  return { ok: Boolean(sent.ok), groupId: gid, mode: "qq-group", asImage: Boolean(imgBase64), message: resultText };
}

export async function sendDailyReportNow({
  refreshFirst = true,
  trigger = "manual",
  target = "personal",
  groupId = "",
  onlyEnabledGroups = false
} = {}) {
  const isGroup = target === "group";
  if (refreshFirst) {
    try {
      await refreshCalendarFromSra({});
    } catch {}
  }

  const fullCfg = getReportState();
  const notify = getNotifyState();
  const todayKey = localDateKey();

  if (isGroup) {
    if (!notify.groupReportEnabled) {
      const msg = "没有发出去：还没有在「QQ 与设置」开启「启用对 QQ 群发送日报」";
      if (groupId && VALID_GID_RE.test(String(groupId))) {
        saveReportState({ groupProfile: { groupId: String(groupId), lastResult: msg } });
      }
      return { ok: false, target: "group", groupId, mode: "qq-group", message: msg, overview: getReportOverview() };
    }

    const profiles = fullCfg.groupProfiles || [];
    const cleanGid = String(groupId || "").trim();
    if (cleanGid) {
      const targetProfile = profiles.find((p) => p.groupId === cleanGid);
      if (!targetProfile) {
        const msg = `未找到群 ${cleanGid} 的独立日报配置`;
        return { ok: false, target: "group", groupId: cleanGid, mode: "qq-group", message: msg, overview: getReportOverview() };
      }
      const resOne = await sendSingleGroupProfile(targetProfile, { trigger, todayKey, profiles });
      return { ...resOne, target: "group", overview: getReportOverview() };
    }

    // 未指定单个群时：按各自独立配置逐群发送
    const targets = onlyEnabledGroups ? profiles.filter((p) => p.enabled) : profiles;
    if (!targets.length) {
      const msg = onlyEnabledGroups
        ? "没有发出去：当前没有开启定时的 QQ 群配置"
        : "没有发出去：还没有添加任何接收日报的 QQ 群配置";
      return { ok: false, target: "group", mode: "qq-group", message: msg, overview: getReportOverview() };
    }

    const results = [];
    for (const p of targets) {
      results.push(await sendSingleGroupProfile(p, { trigger, todayKey, profiles }));
    }
    const okCount = results.filter((r) => r.ok).length;
    const summaryMsg = okCount === targets.length
      ? `已按各自独立配置完成全部 ${okCount} 个 QQ 群日报推送`
      : okCount > 0
        ? `部分成功：${okCount}/${targets.length} 个 QQ 群推送成功`
        : `全部群推送失败：${results[0]?.message || "未知原因"}`;
    return {
      ok: okCount > 0,
      target: "group",
      mode: "qq-group",
      results,
      message: summaryMsg,
      overview: getReportOverview()
    };
  }

  // ==================== 个人私聊日报 ====================
  const chCfg = fullCfg;
  const report = buildDailyReport(chCfg, { channel: "personal" });
  const wantImage = Boolean(chCfg.sendAsImage);

  if (chCfg.ai) {
    const oneDayNote = chCfg.oneDayAlert
      ? "特别把「剩余不足 1 天（24 小时内）」的活动放在最前面标 🔴 紧急提醒，其余快结束的标 ⚠。"
      : "";
    const imageParamHint = wantImage ? `，并务必传入 asImage: true（同时传 title: "${report.title}"）以图片卡片形式发出避免刷屏` : "";
    const sendInstruction = notify.enabled
      ? `整理好后，直接调用星辉委托板的 sq_notify_qq 工具（若通过 call_mcp_tool 调用，ServerName 务必填 "sweetquest_sq"，ToolName 填 "sq_notify_qq"；参数传 action: "send", message: "<精简日报正文>"${imageParamHint}）把精简日报发到个人 QQ。`
      : `当前未开启 SnowLuma QQ 播报，直接整理后回复即可。`;
    const prompt = [
      `请用温柔简短的语气，根据下面这份《${report.title}》，只挑出「快结束（${chCfg.soonDays} 天内）、刚开启或即将开始、以及商店快关」的重点活动整理成一份清爽的今日提醒。${oneDayNote}`,
      chCfg.customHeader ? `开场请保留或自然融入这句自定义抬头：「${chCfg.customHeader}」。` : "",
      sendInstruction,
      `\n原始完整日报：\n${report.fullMessage}`
    ].filter(Boolean).join("\n");

    const agyRes = await dispatchToAntigravity({
      title: "[星辉委托板] 每日活动日报总结",
      sessionKey: "report:personal",
      sessionScope: "report",
      sessionLabel: "每日活动日报总结（个人）",
      matchLabels: ["每日活动日报总结", "每日活动日报"],
      prompt,
      model: chCfg.aiModel || "",
      tags: ["星辉委托板", "每日日报"]
    });

    if (agyRes.ok) {
      const msg = `已交给 ${getAgentDisplayName()} 总结并以${wantImage ? "图片" : "文字"}发送${chCfg.aiModel ? `（模型 ${chCfg.aiModel}）` : ""}（会话 ${String(agyRes.conversationId || "").slice(0, 8)}）`;
      saveReportState({
        lastSentAt: Date.now(),
        lastResult: msg,
        lastText: report.fullMessage,
        lastDateKey: todayKey
      });
      return { ok: true, target: "personal", mode: "ai", asImage: wantImage, message: msg, conversationId: agyRes.conversationId, overview: getReportOverview() };
    }
  }

  if (!notify.enabled) {
    const msg = "没有发出去：还没有开启 SnowLuma QQ 播报（请在「QQ 与设置」开启）";
    saveReportState({ lastResult: msg });
    return { ok: false, target: "personal", mode: "qq", message: msg, overview: getReportOverview() };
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
  saveReportState({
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
      let refreshedThisTick = false;

      const isDue = (chCfg) => {
        if (!chCfg?.enabled || !/^\d{2}:\d{2}$/.test(chCfg.at || "")) return false;
        if (chCfg.lastDateKey === todayKey) return false;
        const [hh, mm] = chCfg.at.split(":").map(Number);
        const targetTs = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hh, mm, 0, 0).getTime();
        const diff = now.getTime() - targetTs;
        return diff >= 0 && diff <= 30 * 60 * 1000;
      };

      // 1. 个人私聊定时日报
      if (isDue(cfg)) {
        saveReportState({ lastDateKey: todayKey });
        await sendDailyReportNow({ refreshFirst: true, trigger: "schedule", target: "personal" });
        refreshedThisTick = true;
      }

      // 2. 各个 QQ 群按各自独立配置与独立时间点触发
      if (notify.groupReportEnabled) {
        for (const gp of (cfg.groupProfiles || [])) {
          if (!isDue(gp)) continue;
          saveReportState({ groupProfile: { groupId: gp.groupId, lastDateKey: todayKey } });
          await sendDailyReportNow({
            refreshFirst: !refreshedThisTick,
            trigger: "schedule",
            target: "group",
            groupId: gp.groupId
          });
          refreshedThisTick = true;
        }
      }
    } catch {}
  }, 30000);
}
