import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import http from "node:http";
import https from "node:https";
import {
  getAgyConfigState,
  listLocalAntigravityProjects,
  getPinnedSession,
  setPinnedSession,
  saveAgyConfigState
} from "./store.mjs";

/**
 * Antigravity 2.35+ 原生 ConversationService + LanguageServerService 桥接
 * 支持：
 * 1. 新建会话（CreateConversation）
 * 2. 查会话存活与归档状态（GetConversation / ListConversations）
 * 3. 向已有固定会话续发消息（SendUserCascadeMessage），实现每个游戏的异常排查 / 公告更新长期固定在同一个会话中继续
 * 4. 多游戏批量网页源更新串行排队续发（防止并发同时写入 calendar.json 发生覆盖）
 */

function isPidAlive(pid) {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e?.code === "EPERM";
  }
}

function callRpc(endpoint, fullPath, payload, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(payload || {});
    const useHttp = endpoint.protocol !== "https:";
    const mod = useHttp ? http : https;
    const req = mod.request(
      {
        hostname: endpoint.hostname || "127.0.0.1",
        port: Number(endpoint.port),
        path: fullPath,
        method: "POST",
        rejectUnauthorized: false,
        timeout: timeoutMs,
        headers: {
          "Content-Type": "application/json",
          "Connect-Protocol-Version": "1",
          "Content-Length": Buffer.byteLength(body),
          "x-antigravity-csrf-token": endpoint.csrfToken,
          "x-codeium-csrf-token": endpoint.csrfToken
        }
      },
      (res) => {
        let chunks = "";
        res.on("data", (d) => { chunks += d; });
        res.on("end", () => {
          try {
            const data = chunks ? JSON.parse(chunks) : {};
            if (res.statusCode >= 200 && res.statusCode < 300) resolve(data);
            else reject(new Error(`HTTP ${res.statusCode}: ${chunks.slice(0, 200)}`));
          } catch {
            reject(new Error(`Invalid JSON (${res.statusCode}): ${chunks.slice(0, 200)}`));
          }
        });
      }
    );
    req.on("timeout", () => {
      try { req.destroy(); } catch {}
      reject(new Error("Antigravity RPC 超时"));
    });
    req.on("error", reject);
    req.write(body);
    req.end();
  });
}

function callConversationService(endpoint, method, payload, timeoutMs = 5000) {
  return callRpc(endpoint, `/product.v1.ConversationService/${method}`, payload, timeoutMs);
}

function listCandidateEndpoints() {
  const out = [];
  const envAddr = String(process.env.ANTIGRAVITY_LS_ADDRESS || "").trim();
  const envCsrf = String(process.env.ANTIGRAVITY_CSRF_TOKEN || "").trim();
  if (envAddr && envCsrf) {
    const [hostPart, portPart] = envAddr.split(":");
    const port = Number(portPart);
    if (hostPart && Number.isFinite(port) && port > 0) {
      out.push({ hostname: hostPart, port, protocol: "http:", csrfToken: envCsrf, source: "env" });
    }
  }

  const daemonDir = path.join(os.homedir(), ".gemini", "antigravity", "daemon");
  if (fs.existsSync(daemonDir)) {
    const files = fs
      .readdirSync(daemonDir)
      .filter((f) => f.startsWith("hub_") && f.endsWith(".json"))
      .map((f) => {
        const full = path.join(daemonDir, f);
        return { f, full, mtime: fs.statSync(full).mtimeMs };
      })
      .sort((a, b) => b.mtime - a.mtime);

    for (const item of files) {
      try {
        const j = JSON.parse(fs.readFileSync(item.full, "utf8"));
        if (!isPidAlive(Number(j.pid)) || !j.csrfToken) continue;
        if (j.httpPort) {
          out.push({ hostname: "127.0.0.1", port: Number(j.httpPort), protocol: "http:", csrfToken: j.csrfToken, source: item.f });
        } else if (j.httpsPort) {
          out.push({ hostname: "127.0.0.1", port: Number(j.httpsPort), protocol: "https:", csrfToken: j.csrfToken, source: item.f });
        }
      } catch {}
    }
  }
  return out;
}

/**
 * 真探活发现当前正在响应的 Antigravity ConversationService（避免 Windows PID 复用导致打到死端口）
 */
export async function discoverAntigravityHub() {
  const candidates = listCandidateEndpoints();
  for (const ep of candidates.slice(0, 8)) {
    try {
      await callConversationService(ep, "ListConversations", { pageSize: 1 }, 2200);
      return ep;
    } catch {}
  }
  return null;
}

/**
 * 读取单个会话的存活与运行状态
 */
export async function getAntigravityConversation(conversationId, hubOverride = null) {
  const id = String(conversationId || "").trim();
  if (!id) return { ok: false, exists: false, archived: false, runState: "" };
  const hub = hubOverride || await discoverAntigravityHub();
  if (!hub) return { ok: false, exists: false, archived: false, runState: "", error: "no_hub" };
  try {
    const data = await callConversationService(hub, "GetConversation", { conversationId: id }, 4000);
    const conv = data?.conversation || data;
    if (!conv || !conv.id) return { ok: true, exists: false, archived: false, runState: "" };
    return {
      ok: true,
      exists: true,
      archived: Boolean(conv?.annotations?.archived),
      runState: String(conv?.state?.runState || ""),
      title: String(conv?.annotations?.title || conv?.state?.summary || ""),
      projectId: String(conv?.metadata?.projectId || ""),
      conversation: conv
    };
  } catch (err) {
    return { ok: false, exists: false, archived: false, runState: "", error: err?.message || String(err) };
  }
}

/**
 * 分页拉取活跃未归档会话列表
 */
export async function listAntigravityConversations({ projectId = "", maxPages = 3, pageSize = 100 } = {}, hubOverride = null) {
  const hub = hubOverride || await discoverAntigravityHub();
  if (!hub) return [];
  const all = [];
  let pageToken = "";
  for (let i = 0; i < Math.max(1, maxPages); i++) {
    try {
      const req = { pageSize: Math.min(100, Math.max(10, pageSize)), includeArchived: false };
      if (projectId) req.projectId = projectId;
      if (pageToken) req.pageToken = pageToken;
      const res = await callConversationService(hub, "ListConversations", req, 5000);
      const list = Array.isArray(res?.conversations) ? res.conversations : [];
      all.push(...list);
      pageToken = String(res?.nextPageToken || "").trim();
      if (!pageToken || list.length === 0) break;
    } catch {
      break;
    }
  }
  return all;
}

function normalizeModelOrAlias(modelOrAlias) {
  const out = {};
  const m = String(modelOrAlias?.model || "").trim();
  const a = String(modelOrAlias?.alias || "").trim();
  if (m) out.model = m;
  if (a) out.alias = a;
  return Object.keys(out).length ? out : null;
}

/**
 * 纯函数：把用户选择的模型引用（modelId / 枚举值 / alias / label / 对象）解析为可用的 modelOrAlias 对象
 */
export function resolveCascadeModelOrAlias(modelRef, models = []) {
  if (modelRef && typeof modelRef === "object") {
    return normalizeModelOrAlias(modelRef);
  }
  const ref = String(modelRef ?? "").trim();
  if (!ref) return null;
  const list = Array.isArray(models) ? models : [];
  const hit =
    list.find((m) => m?.id === ref) ||
    list.find((m) => m?.modelOrAlias?.model === ref) ||
    list.find((m) => m?.modelOrAlias?.alias === ref) ||
    list.find((m) => m?.label === ref);
  if (hit) {
    const norm = normalizeModelOrAlias(hit.modelOrAlias);
    if (norm) return norm;
  }
  if (/^MODEL_/i.test(ref)) return { model: ref };
  return null;
}

/**
 * 纯函数：根据 modelOrAlias 构造 SendUserCascadeMessage 的 cascadeConfig
 */
export function buildCascadeConfigForModel(modelOrAlias) {
  const norm = normalizeModelOrAlias(modelOrAlias);
  return norm ? { plannerConfig: { requestedModel: norm } } : undefined;
}

/**
 * 向已有 Antigravity 会话续发消息（SendUserCascadeMessage）
 */
export async function sendMessageToAntigravityConversation({ conversationId, prompt, model = "", timeoutMs = 15000 }, hubOverride = null) {
  const id = String(conversationId || "").trim();
  const text = String(prompt || "").trim();
  if (!id || !text) return { ok: false, error: "缺少 conversationId 或消息内容" };

  let requestedModel = null;
  if (String(model || "").trim()) {
    const first = await listAntigravityModels();
    requestedModel = resolveCascadeModelOrAlias(model, first?.models || []);
    if (!requestedModel) {
      const second = await listAntigravityModels({ force: true });
      requestedModel = resolveCascadeModelOrAlias(model, second?.models || []);
    }
  }

  const hubs = [];
  if (hubOverride) hubs.push(hubOverride);
  for (const ep of listCandidateEndpoints()) {
    if (!hubs.some((h) => h.port === ep.port && h.protocol === ep.protocol)) hubs.push(ep);
  }
  if (!hubs.length) return { ok: false, error: "未检测到运行中的 Antigravity 本地会话服务" };

  const payload = {
    cascadeId: id,
    items: [{ text }],
    metadata: {},
    clientType: "CHAT_CLIENT_REQUEST_STREAM_CLIENT_TYPE_IDE"
  };
  if (requestedModel) {
    payload.cascadeConfig = buildCascadeConfigForModel(requestedModel);
  }

  let lastErr = "";
  for (const ep of hubs.slice(0, 6)) {
    try {
      await callRpc(ep, "/exa.language_server_pb.LanguageServerService/SendUserCascadeMessage", payload, timeoutMs);
      return {
        ok: true,
        conversationId: id,
        source: ep.source,
        model,
        modelApplied: Boolean(requestedModel),
        requestedModel: requestedModel || null
      };
    } catch (err) {
      lastErr = err?.message || String(err);
    }
  }
  return { ok: false, error: lastErr || "向已有会话续发消息失败" };
}

function normalizeMatchText(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/：/g, ":")
    .replace(/（/g, "(")
    .replace(/）/g, ")")
    .replace(/\s+/g, " ")
    .trim();
}

function buildLabelVariants(labels = []) {
  const out = [];
  const seen = new Set();
  const push = (v) => {
    const n = normalizeMatchText(v);
    if (!n || n.length < 2 || seen.has(n)) return;
    seen.add(n);
    out.push(n);
  };
  for (const raw of labels) {
    if (!raw) continue;
    push(raw);
    // 去掉括号里的服区/说明，如 "公主连结Re:Dive (国服)" -> "公主连结re:dive" / "BetterGI（原神）" -> "bettergi" & "原神"
    const s = String(raw);
    const noParen = s.replace(/[（(][^）)]*[）)]/g, "").trim();
    if (noParen) push(noParen);
    const inside = s.match(/[（(]([^）)]+)[）)]/);
    if (inside && inside[1] && !/^(国服|日服|国际服|台服|b服|官服)$/i.test(inside[1].trim())) {
      push(inside[1].trim());
    }
  }
  // 越长越精确的优先匹配，防止 "明日方舟" 误匹配 "明日方舟：终末地"
  return out.sort((a, b) => b.length - a.length);
}

export function scoreConversationTitleForScope(title, scope, matchLabels = []) {
  return matchConversationTitle(title, scope, prepareMatchLabels(scope, matchLabels));
}

// 同名群或群名与另一群号相同的旧标题无法判定归属，跳过认领。
function uniqueReportLabels(labels, groupId, groups) {
  const ambiguous = new Set();
  for (const group of groups) {
    const id = String(group?.groupId || "").trim();
    if (!id || id === groupId) continue;
    for (const value of [id, group.groupName].filter(Boolean)) {
      ambiguous.add(normalizeMatchText(`QQ群活动日报(${String(value).trim()})`));
    }
  }
  return labels.filter(label => /^QQ群活动日报\(.+\)$/.test(label) && !ambiguous.has(normalizeMatchText(label)));
}

function prepareMatchLabels(scope, labels) {
  return scope === "report" ? labels.map(normalizeMatchText) : buildLabelVariants(labels);
}

function matchConversationTitle(title, scope, variants) {
  const norm = normalizeMatchText(title);
  if (!norm || !variants.length) return 0;

  if (scope === "report") {
    const groupLabels = variants.filter(v => v.startsWith("qq群活动日报(") && v.endsWith(")"));
    if (groupLabels.length) {
      // 匹配完整括号内容，避免相似群名或群号前缀串群。
      const subject = norm.match(/qq群活动日报\s*\((.+?)\)(?:\s*\(\d{4}-\d{2}-\d{2}\))?$/)?.[1];
      return subject && groupLabels.includes(`qq群活动日报(${subject.trim()})`) ? 100 : 0;
    }
    const personal = variants.includes("每日活动日报总结") || variants.includes("每日活动日报");
    return personal && norm.includes("每日活动日报") && !norm.includes("qq群活动日报") ? 100 : 0;
  }

  if (scope === "scriptUpdate") {
    if (/日报|活动公告|\[(?:干预|异常排查|异常专席)\]|任务完成总结/.test(norm)) return 0;
    if (norm.includes("脚本更新专席")) return 120;
    if (norm.includes("更新脚本") || (norm.includes("批量更新") && norm.includes("脚本"))) return 90;
    return 0;
  }

  if (scope === "notice") {
    const m = norm.match(/^(?:查询活动公告|按已有网页更新活动|查找并查询活动公告|更新活动公告)\s*:\s*(.+)$/);
    if (!m) return 0;
    const subject = m[1].trim();
    const subjectNoParen = subject.replace(/\([^)]*\)/g, "").trim();
    for (const v of variants) {
      if (subject === v) return 100 + v.length;
      if (subjectNoParen && subjectNoParen === v) return 85 + v.length;
    }
    return 0;
  }

  if (scope === "incident") {
    const m = norm.match(/^\[(?:干预|异常排查|异常专席)\]\s*(.+)$/);
    if (!m) return 0;
    const body = m[1].trim();
    const head = body.split("·")[0].trim();
    const headNoParen = head.replace(/\([^)]*\)/g, "").trim();
    for (const v of variants) {
      if (head === v || body === v) return 100 + v.length;
      if (headNoParen && headNoParen === v) return 85 + v.length;
      if (head.includes(v) && v.length >= 3) return 60 + v.length;
    }
    return 0;
  }

  if (scope === "summary") {
    for (const v of variants) {
      if (norm === v || norm.includes(v)) return 90 + v.length;
    }
    return 0;
  }

  return 0;
}

/**
 * 从当前已有的活跃会话中，自动寻找匹配该游戏/脚本的历史会话
 */
export async function findMatchingExistingConversation(hub, { scope, labels = [], projectId = "" } = {}, cachedList = null) {
  if (!scope || !labels.length) return null;
  const variants = prepareMatchLabels(scope, labels);
  if (!variants.length) return null;
  const list = Array.isArray(cachedList)
    ? cachedList
    : await listAntigravityConversations({ projectId, maxPages: 3 }, hub);

  let best = null;
  let bestScore = 0;
  for (const conv of list) {
    if (!conv?.id || conv?.annotations?.archived) continue;
    const title = String(conv?.annotations?.title || conv?.state?.summary || "");
    const score = matchConversationTitle(title, scope, variants);
    if (score > bestScore) {
      bestScore = score;
      best = {
        conversationId: conv.id,
        title,
        updateTime: conv?.state?.updateTime || ""
      };
    }
  }
  return best;
}

/**
 * 自动扫描 Antigravity 当前项目的活跃会话，把尚未绑定的游戏公告会话 & 异常会话一次性回填到 agy.json
 */
export async function syncPinnedSessionsFromHistory({ games = [], calGames = [], reportGroups = [], overwrite = false } = {}) {
  const hub = await discoverAntigravityHub();
  if (!hub) return { ok: false, error: "未检测到运行中的 Antigravity 会话服务", matched: 0, agyConfig: getAgyConfigState() };

  const cfg = getAgyConfigState();
  const projectId = cfg.projectId || String(process.env.ANTIGRAVITY_PROJECT_ID || "").trim();
  const list = await listAntigravityConversations({ projectId, maxPages: 3 }, hub);
  const pinned = { ...(cfg.pinnedSessions || {}) };
  let matched = 0;

  // 1. 匹配异常干预会话（按脚本 scriptId）
  for (const g of games) {
    if (!g?.id) continue;
    const sk = `incident:${g.id}`;
    if (!overwrite && pinned[sk]?.conversationId) continue;
    const hit = await findMatchingExistingConversation(
      hub,
      { scope: "incident", labels: [g.name, g.gameName, g.id].filter(Boolean), projectId },
      list
    );
    if (hit) {
      pinned[sk] = {
        conversationId: hit.conversationId,
        title: hit.title,
        label: g.name || g.id,
        scope: "incident",
        key: g.id,
        updatedAt: Date.now()
      };
      matched += 1;
    }
  }

  // 2. 匹配活动公告查询会话（按日历游戏 gameId）
  for (const cg of calGames) {
    if (!cg?.id) continue;
    const sk = `notice:${cg.id}`;
    if (!overwrite && pinned[sk]?.conversationId) continue;
    const hit = await findMatchingExistingConversation(
      hub,
      { scope: "notice", labels: [cg.name, cg.defaultName, cg.id].filter(Boolean), projectId },
      list
    );
    if (hit) {
      pinned[sk] = {
        conversationId: hit.conversationId,
        title: hit.title,
        label: cg.name || cg.id,
        scope: "notice",
        key: cg.id,
        updatedAt: Date.now()
      };
      matched += 1;
    }
  }

  // 3. 匹配任务完成总结汇报固定会话
  const sumKey = "summary:daily";
  if (overwrite || !pinned[sumKey]?.conversationId) {
    const hitSum = await findMatchingExistingConversation(
      hub,
      { scope: "summary", labels: ["日常任务完成总结汇报", "任务完成总结", "任务总结汇报"], projectId },
      list
    );
    if (hitSum) {
      pinned[sumKey] = {
        conversationId: hitSum.conversationId,
        title: hitSum.title,
        label: "日常任务完成总结汇报",
        scope: "summary",
        key: "daily",
        updatedAt: Date.now()
      };
      matched += 1;
    }
  }

  // 4. 个人日报与各群日报独立认领，群名只用于匹配，不参与固定键。
  async function claimReport(key, label, labels) {
    const sk = `report:${key}`;
    if (!overwrite && pinned[sk]?.conversationId) return;
    const hit = await findMatchingExistingConversation(hub, { scope: "report", labels, projectId }, list);
    if (!hit) return;
    pinned[sk] = {
      conversationId: hit.conversationId, title: hit.title,
      label, scope: "report", key, updatedAt: Date.now()
    };
    matched += 1;
  }
  await claimReport("personal", "每日活动日报总结（个人）", ["每日活动日报总结", "每日活动日报"]);
  for (const group of reportGroups) {
    const gid = String(group?.groupId || "").trim();
    if (!gid) continue;
    const name = String(group.groupName || gid).trim();
    const labels = uniqueReportLabels([`QQ群活动日报(${name})`, `QQ群活动日报(${gid})`], gid, reportGroups);
    await claimReport(`group:${gid}`, `QQ群活动日报（${name}）`, labels);
  }

  // 5. 单款与批量脚本更新共用一个专席。
  const updateKey = "update:all";
  if (overwrite || !pinned[updateKey]?.conversationId) {
    const hit = await findMatchingExistingConversation(hub, {
      scope: "scriptUpdate", labels: ["脚本更新专席", "批量更新", "更新脚本"], projectId
    }, list);
    if (hit) {
      pinned[updateKey] = {
        conversationId: hit.conversationId, title: hit.title,
        label: "脚本更新专席", scope: "scriptUpdate", key: "all", updatedAt: Date.now()
      };
      matched += 1;
    }
  }

  const saved = saveAgyConfigState({ ...cfg, pinnedSessions: pinned });
  return { ok: true, matched, totalPinned: Object.keys(saved.pinnedSessions || {}).length, agyConfig: saved };
}

let _modelsCache = null;
let _modelsCacheAt = 0;

/**
 * 动态读取本机 Antigravity 当前真实可用模型列表（官方原生模型 + 挂载自定义模型）
 */
export async function listAntigravityModels({ force = false } = {}) {
  const now = Date.now();
  if (!force && _modelsCache && now - _modelsCacheAt < 30000) {
    return _modelsCache;
  }
  const hub = await discoverAntigravityHub();
  if (!hub) {
    return _modelsCache || { ok: false, defaultModelId: "", defaultLabel: "", models: [] };
  }
  try {
    const data = await callRpc(hub, "/exa.language_server_pb.LanguageServerService/GetCascadeModelConfigData", {}, 4000);
    const defaultEnum = String(data?.defaultOverrideModelConfig?.modelOrAlias?.model || data?.defaultOverrideModelConfig?.modelOrAlias?.alias || "");
    const configs = Array.isArray(data?.clientModelConfigs) ? data.clientModelConfigs : [];
    const seen = new Set();
    const models = [];
    let defaultModelId = "";
    let defaultLabel = "";
    for (const c of configs) {
      const id = String(c?.modelId || "").trim();
      const label = String(c?.label || "").trim();
      const enumVal = String(c?.modelOrAlias?.model || c?.modelOrAlias?.alias || "").trim();
      if (!id || !label || seen.has(id)) continue;
      seen.add(id);
      const isDefault = Boolean(defaultEnum && enumVal && enumVal === defaultEnum);
      if (isDefault) {
        defaultModelId = id;
        defaultLabel = label;
      }
      models.push({
        id,
        label,
        tag: String(c?.tagTitle || "").trim(),
        isDefault,
        isCustom: id.startsWith("custom-"),
        modelOrAlias: c?.modelOrAlias && typeof c.modelOrAlias === "object" ? { ...c.modelOrAlias } : null
      });
    }
    _modelsCache = { ok: true, defaultModelId, defaultLabel, models };
    _modelsCacheAt = now;
    return _modelsCache;
  } catch {
    return _modelsCache || { ok: false, defaultModelId: "", defaultLabel: "", models: [] };
  }
}

export async function dispatchToAntigravity({
  title,
  prompt,
  tags = ["星辉委托板"],
  model = "",
  scene = "",
  projectId = undefined,
  conversationGroupId = undefined,
  sessionKey = "",
  sessionScope = "",
  sessionLabel = "",
  matchLabels = [],
  reportGroups = [],
  forceNew = false
}) {
  const hub = await discoverAntigravityHub();
  if (!hub) {
    return { ok: false, error: "未检测到运行中的 Antigravity 本地会话服务（已改用剪贴板复制指令）" };
  }
  const cfg = getAgyConfigState();
  const projects = listLocalAntigravityProjects();
  const resolvedProjectId = projectId !== undefined
    ? String(projectId || "").trim()
    : (cfg.projectId || String(process.env.ANTIGRAVITY_PROJECT_ID || "").trim());
  const resolvedGroupId = conversationGroupId !== undefined
    ? String(conversationGroupId || "").trim().slice(0, 64)
    : String(cfg.conversationGroupId || "").trim().slice(0, 64);
  const sceneKey = String(scene || "").trim();
  const sceneModel = sceneKey ? String(cfg?.sceneModels?.[sceneKey] || "").trim() : "";
  const resolvedModel = String(model || sceneModel || cfg.model || "").trim();
  const mergedTags = Array.from(new Set(["星辉委托板", ...(Array.isArray(tags) ? tags : [])].filter(Boolean)));
  const projectName = projects.find((p) => p.id === resolvedProjectId)?.name || "";
  const promptText = String(prompt || "").trim();
  const cleanSessionKey = String(sessionKey || "").trim();
  const shouldReuse = Boolean(cleanSessionKey && !forceNew && cfg.reusePinnedSessions !== false);

  let recreatedFrom = "";

  // 1. 如果开启按游戏固定会话续聊：优先检查已绑定会话，其次自动识别历史同名会话，通过 SendUserCascadeMessage 原地续聊
  if (shouldReuse && promptText) {
    let candidateId = getPinnedSession(cleanSessionKey)?.conversationId || "";
    let candidateTitle = getPinnedSession(cleanSessionKey)?.title || "";

    if (!candidateId && sessionScope && Array.isArray(matchLabels) && matchLabels.length > 0) {
      const hit = await findMatchingExistingConversation(hub, {
        scope: sessionScope,
        labels: cleanSessionKey.startsWith("report:group:")
          ? uniqueReportLabels(matchLabels.slice(0, 2), cleanSessionKey.slice("report:group:".length), reportGroups)
          : matchLabels,
        projectId: resolvedProjectId
      });
      if (hit?.conversationId) {
        candidateId = hit.conversationId;
        candidateTitle = hit.title;
      }
    }

    if (candidateId) {
      const check = await getAntigravityConversation(candidateId, hub);
      if (check.exists && !check.archived) {
        const sent = await sendMessageToAntigravityConversation({ conversationId: candidateId, prompt: promptText, model: resolvedModel }, hub);
        if (sent.ok) {
          setPinnedSession(cleanSessionKey, {
            conversationId: candidateId,
            title: check.title || candidateTitle || String(title || ""),
            label: sessionLabel || String(title || ""),
            scope: sessionScope || cleanSessionKey.split(":")[0] || "",
            key: cleanSessionKey.includes(":") ? cleanSessionKey.slice(cleanSessionKey.indexOf(":") + 1) : cleanSessionKey,
            updatedAt: Date.now()
          });
          return {
            ok: true,
            reused: true,
            conversationId: candidateId,
            sessionKey: cleanSessionKey,
            sessionTitle: check.title || candidateTitle || String(title || ""),
            projectId: check.projectId || resolvedProjectId,
            projectName,
            source: sent.source || hub.source,
            model: resolvedModel,
            modelApplied: Boolean(sent.modelApplied),
            agyConfig: getAgyConfigState()
          };
        }
      }
      recreatedFrom = candidateId;
    }
  }

  // 2. 新建会话（首次、原会话已被删除/归档、或关闭固定会话复用）
  const payload = {
    title: String(title || "星辉委托板任务"),
    tags: mergedTags
  };
  if (resolvedModel) payload.model = resolvedModel;
  if (resolvedProjectId) payload.projectId = resolvedProjectId;
  // 官方 ConversationService/CreateConversation 规范：prompt 必须是 [{ text: "..." }] 数组
  if (promptText) payload.prompt = [{ text: promptText }];

  try {
    const res = await callConversationService(hub, "CreateConversation", payload, 8000);
    const convId = res?.conversation?.id || res?.id || "";

    // 创建后立即通过 UpdateConversation 写入原生细分组（annotations.conversationGroupId）与标签
    let groupApplied = false;
    if (convId && resolvedGroupId) {
      try {
        await callConversationService(
          hub,
          "UpdateConversation",
          {
            conversationId: convId,
            annotations: {
              conversationGroupId: resolvedGroupId,
              tags: mergedTags
            }
          },
          4000
        );
        groupApplied = true;
      } catch {}
    }

    if (convId && cleanSessionKey && cfg.reusePinnedSessions !== false) {
      setPinnedSession(cleanSessionKey, {
        conversationId: convId,
        title: String(title || "星辉委托板任务"),
        label: sessionLabel || String(title || ""),
        scope: sessionScope || cleanSessionKey.split(":")[0] || "",
        key: cleanSessionKey.includes(":") ? cleanSessionKey.slice(cleanSessionKey.indexOf(":") + 1) : cleanSessionKey,
        updatedAt: Date.now()
      });
    }

    return {
      ok: true,
      reused: false,
      recreatedFrom,
      conversationId: convId,
      sessionKey: cleanSessionKey,
      sessionTitle: String(title || "星辉委托板任务"),
      projectId: resolvedProjectId,
      projectName,
      conversationGroupId: groupApplied ? resolvedGroupId : "",
      source: hub.source,
      model: resolvedModel,
      agyConfig: getAgyConfigState(),
      raw: res
    };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
}

// ==================== 批量更新串行排队派发（防多会话并发写 calendar.json 互相覆盖） ====================
let _batchQueue = [];
let _batchRunning = false;
let _batchStatus = { running: false, total: 0, done: 0, currentLabel: "", updatedAt: 0 };

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export async function waitConversationIdle(
  conversationId,
  maxWaitMs = 4 * 60 * 1000,
  { shouldAbort = null, pollIntervalMs = 4000, initialDelayMs = 2500 } = {}
) {
  if (!conversationId) return { finished: true, reason: "missing", elapsedSec: 0 };
  const start = Date.now();
  const checkAbort = () => {
    try { return typeof shouldAbort === "function" && Boolean(shouldAbort()); } catch { return false; }
  };
  const sleepInterruptible = async (ms) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (checkAbort()) return true;
      await sleep(Math.min(400, end - Date.now()));
    }
    return checkAbort();
  };

  // 先给 Antigravity 2.5 秒进入 RUNNING
  if (await sleepInterruptible(initialDelayMs)) {
    return { finished: false, reason: "aborted", elapsedSec: Math.round((Date.now() - start) / 1000) };
  }
  while (Date.now() - start < maxWaitMs) {
    if (checkAbort()) {
      return { finished: false, reason: "aborted", elapsedSec: Math.round((Date.now() - start) / 1000) };
    }
    const st = await getAntigravityConversation(conversationId);
    if (!st.exists || st.runState !== "RUN_STATE_RUNNING") {
      return {
        finished: true,
        reason: st.exists ? "idle" : "missing",
        elapsedSec: Math.round((Date.now() - start) / 1000)
      };
    }
    if (await sleepInterruptible(pollIntervalMs)) {
      return { finished: false, reason: "aborted", elapsedSec: Math.round((Date.now() - start) / 1000) };
    }
  }
  return { finished: false, reason: "timeout", elapsedSec: Math.round((Date.now() - start) / 1000) };
}

async function drainBatchQueue() {
  if (_batchRunning) return;
  _batchRunning = true;
  try {
    while (_batchQueue.length > 0) {
      const task = _batchQueue.shift();
      _batchStatus = {
        ..._batchStatus,
        running: true,
        currentLabel: task.sessionLabel || task.title || "",
        updatedAt: Date.now()
      };
      try {
        const res = await dispatchToAntigravity(task);
        if (res?.ok && res.conversationId && _batchQueue.length > 0) {
          await waitConversationIdle(res.conversationId);
        }
      } catch {}
      _batchStatus = {
        ..._batchStatus,
        done: _batchStatus.done + 1,
        updatedAt: Date.now()
      };
    }
  } finally {
    _batchRunning = false;
    _batchStatus = { ..._batchStatus, running: false, currentLabel: "", updatedAt: Date.now() };
  }
}

export function getBatchDispatchStatus() {
  return { ..._batchStatus, pending: _batchQueue.length };
}

/**
 * 将多款游戏的网页源更新任务按顺序逐款派发到各游戏专属固定会话（第 1 款同步派发返回结果，其余自动排队等前一款空闲后再发）
 */
export async function dispatchBatchToPinnedSessions(items = []) {
  const valid = (Array.isArray(items) ? items : []).filter((x) => x && x.prompt);
  if (!valid.length) return { ok: false, error: "没有可派发的更新任务" };

  if (valid.length === 1 && !_batchRunning) {
    const first = await dispatchToAntigravity(valid[0]);
    return {
      ok: Boolean(first.ok),
      queued: 0,
      total: 1,
      first,
      error: first.error,
      agyConfig: getAgyConfigState()
    };
  }

  // 如果当前空闲，立刻同步派发第一款，让用户立刻看到结果，后续自动入队串行执行
  if (!_batchRunning) {
    const [firstTask, ...rest] = valid;
    const first = await dispatchToAntigravity(firstTask);
    if (!first.ok) {
      return { ok: false, error: first.error || "未能连接 Antigravity 会话服务", first };
    }
    _batchStatus = {
      running: rest.length > 0,
      total: valid.length,
      done: 1,
      currentLabel: firstTask.sessionLabel || firstTask.title || "",
      updatedAt: Date.now()
    };
    if (rest.length > 0) {
      _batchQueue.push(...rest);
      // 先等第一款空闲再启动后续队列
      void (async () => {
        _batchRunning = true;
        try {
          if (first.conversationId) await waitConversationIdle(first.conversationId);
        } finally {
          _batchRunning = false;
          void drainBatchQueue();
        }
      })();
    }
    return {
      ok: true,
      total: valid.length,
      queued: rest.length,
      first,
      batchStatus: getBatchDispatchStatus(),
      agyConfig: getAgyConfigState()
    };
  }

  // 若已有批量任务正在排队，直接追加到队尾
  _batchQueue.push(...valid);
  _batchStatus = {
    ..._batchStatus,
    total: _batchStatus.total + valid.length,
    updatedAt: Date.now()
  };
  return {
    ok: true,
    total: valid.length,
    queued: _batchQueue.length,
    appended: true,
    batchStatus: getBatchDispatchStatus(),
    agyConfig: getAgyConfigState()
  };
}

export async function readConversationPreview(conversationId, { maxMessages = 14 } = {}) {
  const id = String(conversationId || "").trim();
  if (!id || !/^[a-zA-Z0-9_-]{8,80}$/.test(id)) {
    return { ok: false, error: "无效的会话 ID", messages: [] };
  }
  const meta = await getAntigravityConversation(id).catch(() => ({ exists: false }));
  const transcriptPath = path.join(os.homedir(), ".gemini", "antigravity", "brain", id, ".system_generated", "logs", "transcript.jsonl");
  const messages = [];
  try {
    if (fs.existsSync(transcriptPath)) {
      const st = fs.statSync(transcriptPath);
      const readSize = Math.min(st.size, 1536 * 1024);
      const fd = fs.openSync(transcriptPath, "r");
      const buf = Buffer.alloc(readSize);
      fs.readSync(fd, buf, 0, readSize, Math.max(0, st.size - readSize));
      fs.closeSync(fd);
      const rawLines = buf.toString("utf8").split(/\r?\n/);
      const lines = st.size > readSize ? rawLines.slice(1) : rawLines;
      for (const line of lines) {
        if (!line || !line.trim()) continue;
        let obj;
        try { obj = JSON.parse(line); } catch { continue; }
        if (obj.type === "USER_INPUT" && obj.content) {
          let txt = String(obj.content);
          const m = txt.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/);
          if (m) txt = m[1].trim();
          if (txt) {
            messages.push({ role: "user", at: obj.created_at || "", text: txt.slice(0, 1400) });
          }
        } else if (obj.type === "PLANNER_RESPONSE" && obj.content && String(obj.content).trim()) {
          const txt = String(obj.content).trim();
          messages.push({ role: "assistant", at: obj.created_at || "", text: txt.slice(0, 4000) });
        }
      }
    }
  } catch (err) {
    return {
      ok: true,
      id,
      exists: Boolean(meta?.exists),
      title: meta?.title || "",
      runState: meta?.runState || "",
      projectId: meta?.projectId || "",
      messages: [],
      transcriptError: err?.message || String(err)
    };
  }
  return {
    ok: true,
    id,
    exists: Boolean(meta?.exists || messages.length > 0),
    title: meta?.title || "",
    runState: meta?.runState || "",
    projectId: meta?.projectId || "",
    totalMessages: messages.length,
    messages: messages.slice(-Math.max(2, Math.min(30, Number(maxMessages) || 14)))
  };
}
