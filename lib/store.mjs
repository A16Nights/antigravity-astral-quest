import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { resolvePluginDataDir, getStorageInfo, migratePluginDataDir } from "./storage-path.mjs";

export const RAW_DEFAULT_DATA_DIR = path.join(os.homedir(), ".gemini", "sweetquest");
export let DATA_DIR = resolvePluginDataDir("sweetquest", "SWEETQUEST_DATA_DIR", RAW_DEFAULT_DATA_DIR);
export const LEGACY_DSH_ADG_DIR = path.join(os.homedir(), ".dsh", "adg", "data");

function buildFilesMap(baseDir) {
  return {
    games: path.join(baseDir, "games.json"),
    pipeline: path.join(baseDir, "pipeline.json"),
    calendar: path.join(baseDir, "calendar.json"),
    notify: path.join(baseDir, "notify.json"),
    runs: path.join(baseDir, "runs.json"),
    monitor: path.join(baseDir, "monitor.json"),
    incidents: path.join(baseDir, "incidents.json"),
    interventions: path.join(baseDir, "interventions.json"),
    agy: path.join(baseDir, "agy.json"),
    report: path.join(baseDir, "report.json"),
    plans: path.join(baseDir, "pipelines.json"),
    runtime: path.join(baseDir, "runtime.json")
  };
}

export const FILES = buildFilesMap(DATA_DIR);

export let RUN_LOGS_DIR = path.join(DATA_DIR, "run-logs");
export let SCREENSHOTS_DIR = path.join(DATA_DIR, "screenshots");

export function refreshSweetquestPaths() {
  DATA_DIR = resolvePluginDataDir("sweetquest", "SWEETQUEST_DATA_DIR", RAW_DEFAULT_DATA_DIR);
  Object.assign(FILES, buildFilesMap(DATA_DIR));
  RUN_LOGS_DIR = path.join(DATA_DIR, "run-logs");
  SCREENSHOTS_DIR = path.join(DATA_DIR, "screenshots");
  return DATA_DIR;
}

export function getSweetquestStorageInfo() {
  return getStorageInfo("sweetquest", "SWEETQUEST_DATA_DIR", RAW_DEFAULT_DATA_DIR);
}

export async function migrateSweetquestStorage({ targetDir, migrate = true } = {}) {
  return migratePluginDataDir({
    pluginKey: "sweetquest",
    envVarName: "SWEETQUEST_DATA_DIR",
    defaultDir: RAW_DEFAULT_DATA_DIR,
    targetDir,
    migrate,
    afterSwitch: () => {
      refreshSweetquestPaths();
    }
  });
}

export async function resetSweetquestStorage({ migrate = false } = {}) {
  return migratePluginDataDir({
    pluginKey: "sweetquest",
    envVarName: "SWEETQUEST_DATA_DIR",
    defaultDir: RAW_DEFAULT_DATA_DIR,
    targetDir: RAW_DEFAULT_DATA_DIR,
    migrate,
    afterSwitch: () => {
      refreshSweetquestPaths();
    }
  });
}

// 已知游戏脚本的默认 GitHub 仓库与特殊运行规则补充
const KNOWN_GAME_HINTS = {
  maa: {
    github: "MaaAssistantArknights/MaaAssistantArknights",
    sraGameId: "ak",
    exe: "powershell.exe",
    workingDir: "多账号串联日常",
    args: ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "D:\\GAME TOOLS\\MAA\\多账号串联日常\\RunMultiAccountMAA.ps1"],
    requireAdmin: true,
    preLaunchNote: "默认跑 B 服双号串联（十六夜 + 国库高科技），启动前确保原 MAA 窗口未开启",
    orderWeight: 10
  },
  "maa-pcr": {
    github: "shiwandehongbai/Maa-PCR",
    sraGameId: "pcr",
    exe: "MFAAvalonia.exe",
    logDirs: ["logs"],
    requireAdmin: true,
    preLaunchNote: "运行前需先点掉 PCR 开屏公告进入主界面，再点开始",
    orderWeight: 20
  },
  "ok-ww": {
    github: "ok-oldking/ok-wuthering-waves",
    sraGameId: "ww",
    exe: "data/apps/ok-ww/python/python.exe",
    workingDir: "data/apps/ok-ww/working",
    requireAdmin: true,
    orderWeight: 30
  },
  "ok-ef": {
    github: "AliceJump/ok-end-field",
    sraGameId: "end",
    exe: "data/apps/ok-ef/python/python.exe",
    workingDir: "data/apps/ok-ef/working",
    requireAdmin: true,
    orderWeight: 40
  },
  "ok-nte": {
    github: "BnanZ0/ok-nte",
    sraGameId: "nte",
    exe: "data/apps/ok-nte/python/python.exe",
    workingDir: "data/apps/ok-nte/working",
    args: ["main.py", "-t", "MultiAccountDailyTask", "-e"],
    requireAdmin: true,
    preLaunchNote: "默认运行多账号插件 v1.0.2（独立登录弹窗使用桌面截帧+SendInput），运行期间请勿遮挡游戏中央登录框",
    orderWeight: 50
  },
  "ok-gf2": {
    github: "AliceJump/ok-gf2",
    sraGameId: "gf2",
    exe: "data/apps/ok-gf2/python/python.exe",
    workingDir: "data/apps/ok-gf2/working",
    requireAdmin: true,
    orderWeight: 60
  },
  "zenlesszonezero-onedragon": {
    github: "OneDragon-Anything/ZenlessZoneZero-OneDragon",
    sraGameId: "zzz",
    exe: "OneDragon-Launcher.exe",
    requireAdmin: true,
    preLaunchNote: "已配置多账号自动切换，日志位于 .log/log.txt",
    orderWeight: 70
  },
  maanikke: {
    github: "Shinarin/MaaNikke",
    sraGameId: "nikke",
    exe: "MaaNikke.exe",
    logDirs: ["logs"],
    requireAdmin: true,
    preLaunchNote: "需管理员权限运行以匹配 WeGame 启动的 nikke.exe（防止 UIPI 拦截点击）；已内置『每日免费单抽』模块，更新若覆盖可双击 custom_backup_每日免费单抽\\恢复每日免费单抽模块.bat 一键恢复",
    orderWeight: 80
  },
  "maa-hbr": {
    github: "KarylDAZE/Maa-HBR",
    sraGameId: "hbr",
    exe: "MFAAvalonia.exe",
    logDirs: ["logs"],
    requireAdmin: true,
    preLaunchNote: "DesktopWindowName 需设为 HeavenBurnsRed，且以管理员权限运行",
    orderWeight: 90
  },
  maanikki: {
    github: "architect9331/MaaNikki",
    exe: "MaaNikki.exe",
    requireAdmin: true,
    preLaunchNote: "推荐游戏分辨率 1920×1080；可在设置→游戏键位点自动读取键位，支持后台运行",
    orderWeight: 95
  },
  maabang: {
    github: "hiaatcnd/MaaBanG",
    exe: "MaaBanG.exe",
    requireAdmin: true,
    preLaunchNote: "MuMu 模拟器横屏 1280×720，资源选中国服；建议只勾选日常收菜与官方清火自动演出，不开启代打与冲榜",
    orderWeight: 96
  },
  bettergi: {
    github: "babalae/better-genshin-impact",
    sraGameId: "ys",
    exe: "BetterGI.exe",
    args: ["startOneDragon"],
    donePatterns: ["一条龙和配置组任务结束", "配置组 .+ 执行结束"],
    errorPatterns: ["执行脚本时发生异常:", "没有配置,退出执行", "没有一条龙任务!", "未找到，请检查"],
    requireAdmin: true,
    keepGameOpenAfterDone: false,
    runLast: true,
    preLaunchNote: "排在最后执行，默认启动一条龙（默认配置）并在完成后关闭原神与 BetterGI；运行前建议关闭/静默 Outlook (olk) 避免弹窗抢焦点",
    orderWeight: 999
  }
};

export function ensureDataDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

export function readJson(filePath, fallback) {
  try {
    if (fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, "utf8"));
    }
  } catch {}
  return typeof fallback === "function" ? fallback() : fallback;
}

export function writeJsonAtomic(filePath, data) {
  ensureDataDir();
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, filePath);
  return data;
}

function parseSimplePackYaml(text) {
  const result = {
    github: "",
    homepage: "",
    exe: "",
    args: [],
    gameName: "",
    donePatterns: [],
    errorPatterns: [],
    stallMinutes: 15
  };
  if (!text) return result;
  const gh = text.match(/^\s+github:\s*([^\s#]+)/m);
  if (gh) result.github = gh[1].replace(/^['"]|['"]$/g, "");
  const hp = text.match(/^\s+homepage:\s*([^\s#]+)/m);
  if (hp) result.homepage = hp[1].replace(/^['"]|['"]$/g, "");
  const launchBlock = text.match(/^launch:\s*\n((?:\s+.*\n?)*)/m);
  if (launchBlock) {
    const exeM = launchBlock[1].match(/^\s+exe:\s*([^\n#]+)/m);
    if (exeM) result.exe = exeM[1].trim().replace(/^['"]|['"]$/g, "");
    const argsM = launchBlock[1].match(/^\s+args:\s*\[([^\]]*)\]/m);
    if (argsM) {
      result.args = argsM[1]
        .split(",")
        .map((s) => s.trim().replace(/^['"]|['"]$/g, ""))
        .filter(Boolean);
    }
  }
  const gameBlock = text.match(/^game:\s*\n((?:\s+.*\n?)*)/m);
  if (gameBlock) {
    const nm = gameBlock[1].match(/^\s+name:\s*([^\n#]+)/m);
    if (nm) result.gameName = nm[1].trim().replace(/^['"]|['"]$/g, "");
  }
  for (const m of text.matchAll(/match:\s*['"]([^'"]+)['"]\s*,\s*level:\s*(\w+)/g)) {
    if (m[2] === "done") result.donePatterns.push(m[1]);
    if (m[2] === "error") result.errorPatterns.push(m[1]);
  }
  const stall = text.match(/stallAfter:\s*(\d+)m/);
  if (stall) result.stallMinutes = Number(stall[1]) || 15;
  return result;
}

export function getGamesState() {
  return readJson(FILES.games, () => ({
    version: 1,
    updatedAt: Date.now(),
    games: []
  }));
}

export function saveGamesState(state) {
  state.version = 1;
  state.updatedAt = Date.now();
  return writeJsonAtomic(FILES.games, state);
}

export function getPipelineState() {
  return readJson(FILES.pipeline, () => ({
    version: 1,
    updatedAt: Date.now(),
    order: [],
    disabled: [],
    notifyOnComplete: true,
    notifyOnError: true,
    continueOnError: true
  }));
}

export function savePipelineState(state) {
  state.version = 1;
  state.updatedAt = Date.now();
  return writeJsonAtomic(FILES.pipeline, state);
}

export function getCalendarState() {
  return readJson(FILES.calendar, () => ({
    version: 3,
    updatedAt: 0,
    soonDays: 3,
    sraApiBase: "https://starrailassistant.top/api/v1",
    trackedSraGames: ["ys", "ak", "end", "ww", "zzz", "gf2", "nte"],
    games: [],
    versions: {},
    pools: {},
    notices: {},
    sources: {},
    banners: {},
    refreshed: {},
    hiddenGames: [],
    activities: [],
    progressMap: {},
    checkedIds: []
  }));
}

export function saveCalendarState(state) {
  state.version = 3;
  return writeJsonAtomic(FILES.calendar, state);
}

export function getNotifyState() {
  const raw = readJson(FILES.notify, () => ({}));
  const groupIds = Array.isArray(raw.groupIds)
    ? Array.from(new Set(raw.groupIds.map((x) => String(x || "").trim()).filter((x) => /^\d{5,13}$/.test(x))))
    : [];
  const hiddenSnowGroups = Array.isArray(raw.hiddenSnowGroups)
    ? Array.from(new Set(raw.hiddenSnowGroups.map((x) => String(x || "").trim()).filter((x) => /^\d{5,13}$/.test(x))))
    : [];
  return {
    version: 1,
    enabled: Boolean(raw.enabled),
    snowlumaHomeDir: String(raw.snowlumaHomeDir || ""),
    httpUrl: String(raw.httpUrl || "http://127.0.0.1:3000"),
    ownerQQ: String(raw.ownerQQ || ""),
    groupReportEnabled: Boolean(raw.groupReportEnabled),
    groupIds,
    hiddenSnowGroups,
    lastSentAt: Number(raw.lastSentAt) || 0,
    lastStatus: String(raw.lastStatus || ""),
    lastGroupSentAt: Number(raw.lastGroupSentAt) || 0,
    lastGroupStatus: String(raw.lastGroupStatus || "")
  };
}

export function saveNotifyState(state) {
  state.version = 1;
  return writeJsonAtomic(FILES.notify, state);
}

export function getRunsState() {
  const st = readJson(FILES.runs, () => ({
    version: 2,
    history: [],
    items: []
  }));
  if (!Array.isArray(st.history)) st.history = [];
  if (!Array.isArray(st.items)) st.items = [];
  return st;
}

export function appendRunHistory(entry) {
  const st = getRunsState();
  st.version = 2;
  st.history = [entry, ...(st.history || [])].slice(0, 50);
  return writeJsonAtomic(FILES.runs, st);
}

export function upsertRunItem(runInfo) {
  const st = getRunsState();
  st.version = 2;
  const list = (st.items || []).filter((r) => r.id !== runInfo.id);
  list.unshift(runInfo);
  list.sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0));
  st.items = list.slice(0, 100);
  writeJsonAtomic(FILES.runs, st);
  return runInfo;
}

export function listRunItems(scriptId = "") {
  const st = getRunsState();
  const items = st.items || [];
  return scriptId ? items.filter((r) => r.scriptId === scriptId) : items;
}

export function saveRunLogLines(runId, lines) {
  if (!runId) return;
  fs.mkdirSync(RUN_LOGS_DIR, { recursive: true });
  const safe = String(runId).replace(/[^a-zA-Z0-9._-]/g, "_");
  const fp = path.join(RUN_LOGS_DIR, `${safe}.json`);
  const clipped = Array.isArray(lines) ? lines.slice(-2000) : [];
  writeJsonAtomic(fp, clipped);
}

export function getRunLogLines(runId, limit = 500) {
  if (!runId) return [];
  const safe = String(runId).replace(/[^a-zA-Z0-9._-]/g, "_");
  const fp = path.join(RUN_LOGS_DIR, `${safe}.json`);
  const lines = readJson(fp, []);
  if (!Array.isArray(lines)) return [];
  const n = Math.max(1, Math.min(2000, Number(limit) || 500));
  return lines.slice(-n);
}

export function getMonitorSettingsState() {
  const raw = readJson(FILES.monitor, () => ({}));
  return {
    version: 1,
    defaultStallSeconds: Number.isFinite(Number(raw.defaultStallSeconds)) ? Math.max(0, Math.min(86400, Math.round(Number(raw.defaultStallSeconds)))) : 300,
    scriptStall: raw.scriptStall && typeof raw.scriptStall === "object" ? raw.scriptStall : {},
    notifyWarnings: Boolean(raw.notifyWarnings),
    screenshot: raw.screenshot !== undefined ? Boolean(raw.screenshot) : true,
    summarizeOnSuccess: raw.summarizeOnSuccess !== undefined ? Boolean(raw.summarizeOnSuccess) : true,
    intervene: ["off", "diagnose", "act"].includes(raw.intervene) ? raw.intervene : "act",
    interventionsPerDay: Number.isFinite(Number(raw.interventionsPerDay)) ? Math.max(0, Math.min(200, Math.round(Number(raw.interventionsPerDay)))) : 6,
    waitInterventionInPipeline: raw.waitInterventionInPipeline !== undefined ? Boolean(raw.waitInterventionInPipeline) : true,
    interventionWaitMaxSeconds: Number.isFinite(Number(raw.interventionWaitMaxSeconds))
      ? Math.max(60, Math.min(3600, Math.round(Number(raw.interventionWaitMaxSeconds))))
      : 900,
    cleanupOnFailure: raw.cleanupOnFailure !== undefined ? Boolean(raw.cleanupOnFailure) : true,
    dailyStats: raw.dailyStats && typeof raw.dailyStats === "object" ? raw.dailyStats : { date: "", count: 0 }
  };
}

export function saveMonitorSettingsState(settings) {
  return writeJsonAtomic(FILES.monitor, { ...settings, version: 1 });
}

export function getIncidentsState() {
  const st = readJson(FILES.incidents, () => ({ version: 1, items: [] }));
  if (!Array.isArray(st.items)) st.items = [];
  return st;
}

export function saveIncidentsState(state) {
  state.version = 1;
  state.items = (state.items || []).slice(0, 200);
  return writeJsonAtomic(FILES.incidents, state);
}

export function getInterventionsState() {
  const st = readJson(FILES.interventions, () => ({ version: 1, items: [] }));
  if (!Array.isArray(st.items)) st.items = [];
  return st;
}

export function saveInterventionsState(state) {
  state.version = 1;
  state.items = (state.items || []).slice(0, 100);
  return writeJsonAtomic(FILES.interventions, state);
}

export function listLocalAntigravityProjects() {
  const dir = path.join(os.homedir(), ".gemini", "config", "projects");
  if (!fs.existsSync(dir)) return [];
  const items = [];
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith(".json")) continue;
    try {
      const j = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
      // 跳过插件侧栏虚拟项目（含 sidecar 字段或带斜杠的插件路径）
      if (j.sidecar || !j.name || String(j.name).includes("/")) continue;
      const folderUri = j?.projectResources?.resources?.[0]?.folderUri || "";
      items.push({
        id: String(j.id || f.replace(/\.json$/, "")),
        name: String(j.name),
        folderUri
      });
    } catch {}
  }
  return items.sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
}

const SCENE_MODEL_KEYS = ["notice", "scriptUpdate", "scriptFix", "intervene", "summary"];

function normalizeSceneModels(raw) {
  const out = {};
  for (const k of SCENE_MODEL_KEYS) {
    out[k] = String(raw?.[k] ?? "").trim();
  }
  return out;
}

export function getAgyConfigState() {
  const raw = readJson(FILES.agy, null);
  const pinnedRaw = raw && typeof raw.pinnedSessions === "object" && raw.pinnedSessions ? raw.pinnedSessions : {};
  if (raw && typeof raw === "object") {
    return {
      version: 1,
      projectId: String(raw.projectId ?? ""),
      model: String(raw.model ?? "").trim(),
      agentName: String(raw.agentName ?? "").trim().slice(0, 24),
      reusePinnedSessions: raw.reusePinnedSessions !== undefined ? Boolean(raw.reusePinnedSessions) : true,
      sceneModels: normalizeSceneModels(raw.sceneModels),
      pinnedSessions: pinnedRaw
    };
  }
  // 首次默认归属到名为「星辉委托板」或「二游」的现有项目（若存在）
  const projects = listLocalAntigravityProjects();
  const preferred =
    projects.find((p) => p.name === "星辉委托板" || p.name === "苍蓝委托板" || p.name === "甜心委托板") ||
    projects.find((p) => p.name === "二游") ||
    projects.find((p) => /二游|游戏/i.test(p.name));
  return {
    version: 1,
    projectId: preferred ? preferred.id : "",
    model: "",
    agentName: "",
    reusePinnedSessions: true,
    sceneModels: normalizeSceneModels({}),
    pinnedSessions: {}
  };
}

export function getSceneModel(scene, cfg = null) {
  const key = String(scene || "").trim();
  if (!key) return "";
  const state = cfg && typeof cfg === "object" ? cfg : getAgyConfigState();
  return String(state?.sceneModels?.[key] ?? "").trim();
}

export function getAgentDisplayName(cfg = null) {
  const raw = cfg && typeof cfg === "object" ? cfg.agentName : getAgyConfigState().agentName;
  const cleaned = String(raw ?? "").trim().slice(0, 24);
  return cleaned || "Agent";
}

export function saveAgyConfigState(cfg) {
  const prev = getAgyConfigState();
  const mergedSceneModels = normalizeSceneModels({
    ...(prev.sceneModels || {}),
    ...(cfg?.sceneModels && typeof cfg.sceneModels === "object" ? cfg.sceneModels : {})
  });
  const clean = {
    version: 1,
    projectId: cfg?.projectId !== undefined ? String(cfg.projectId ?? "").trim() : prev.projectId,
    model: cfg?.model !== undefined ? String(cfg.model ?? "").trim() : prev.model,
    agentName: cfg?.agentName !== undefined ? String(cfg.agentName ?? "").trim().slice(0, 24) : prev.agentName,
    reusePinnedSessions: cfg?.reusePinnedSessions !== undefined ? Boolean(cfg.reusePinnedSessions) : prev.reusePinnedSessions,
    sceneModels: mergedSceneModels,
    pinnedSessions: cfg?.pinnedSessions && typeof cfg.pinnedSessions === "object" ? cfg.pinnedSessions : prev.pinnedSessions
  };
  return writeJsonAtomic(FILES.agy, clean);
}

export function getPinnedSession(sessionKey) {
  if (!sessionKey) return null;
  const cfg = getAgyConfigState();
  const item = cfg.pinnedSessions?.[sessionKey];
  return item && item.conversationId ? item : null;
}

export function setPinnedSession(sessionKey, entry) {
  if (!sessionKey || !entry?.conversationId) return getAgyConfigState();
  const cfg = getAgyConfigState();
  const next = { ...(cfg.pinnedSessions || {}) };
  next[sessionKey] = {
    conversationId: String(entry.conversationId).trim(),
    title: String(entry.title || "").trim(),
    label: String(entry.label || "").trim(),
    scope: String(entry.scope || "").trim(),
    key: String(entry.key || "").trim(),
    updatedAt: Number(entry.updatedAt) || Date.now()
  };
  return saveAgyConfigState({ ...cfg, pinnedSessions: next });
}

export function removePinnedSession(sessionKey) {
  const cfg = getAgyConfigState();
  const next = { ...(cfg.pinnedSessions || {}) };
  if (sessionKey === "__all__") {
    return saveAgyConfigState({ ...cfg, pinnedSessions: {} });
  }
  delete next[sessionKey];
  return saveAgyConfigState({ ...cfg, pinnedSessions: next });
}

export function writeRuntimeInfo({ port, url, token = "" }) {
  return writeJsonAtomic(FILES.runtime, {
    pluginId: "sweetquest",
    port: Number(port) || 0,
    url: String(url || ""),
    hasToken: Boolean(token),
    pid: process.pid,
    updatedAt: Date.now()
  });
}

export function readRuntimeInfo() {
  const rt = readJson(FILES.runtime, null);
  if (!rt || !rt.pid || !rt.port) return { alive: false, port: 0, url: "" };
  let alive = false;
  try {
    process.kill(Number(rt.pid), 0);
    alive = true;
  } catch (e) {
    alive = e?.code === "EPERM";
  }
  return { ...rt, alive };
}

/**
 * 从旧的 ~/.dsh/adg/data 单向导入已有游戏脚本与活动日历到独立数据目录（幂等合并，不覆盖用户后续手工修改）。
 */
export function importFromLegacyDsh({ overwrite = false } = {}) {
  const report = { importedGames: 0, skippedGames: 0, importedActivities: 0, sourceFound: false };
  const scriptsPath = path.join(LEGACY_DSH_ADG_DIR, "scripts.json");
  if (!fs.existsSync(scriptsPath)) return report;
  report.sourceFound = true;

  const raw = readJson(scriptsPath, { scripts: [] });
  const list = Array.isArray(raw?.scripts) ? raw.scripts : [];
  const current = getGamesState();
  const byId = new Map((current.games || []).map((g) => [g.id, g]));

  for (const item of list) {
    const id = String(item.id || "").trim();
    if (!id) continue;
    if (byId.has(id) && !overwrite) {
      report.skippedGames += 1;
      continue;
    }
    const hint = KNOWN_GAME_HINTS[id] || {};
    const packPath = path.join(LEGACY_DSH_ADG_DIR, "packs", id, "adg.script.yaml");
    const pack = fs.existsSync(packPath) ? parseSimplePackYaml(fs.readFileSync(packPath, "utf8")) : {};

    const dirPath = String(item?.source?.path || item?.versions?.[0]?.dir || "").trim();
    const exeName = pack.exe || (Array.isArray(item?.probe?.executables) ? item.probe.executables[0] : "") || hint.exe || "";

    byId.set(id, {
      id,
      name: String(item.name || id),
      gameName: pack.gameName || String(item.name || id),
      dir: dirPath,
      workingDir: hint.workingDir || "",
      exe: exeName,
      args: Array.isArray(hint.args) && hint.args.length ? hint.args : (Array.isArray(pack.args) ? pack.args : []),
      github: pack.github || hint.github || "",
      homepage: pack.homepage || (pack.github || hint.github ? `https://github.com/${pack.github || hint.github}` : ""),
      sraGameId: hint.sraGameId || "",
      requireAdmin: hint.requireAdmin !== undefined ? hint.requireAdmin : true,
      keepGameOpenAfterDone: Boolean(hint.keepGameOpenAfterDone),
      runLast: Boolean(hint.runLast),
      preLaunchNote: hint.preLaunchNote || "",
      donePatterns: Array.isArray(hint.donePatterns) && hint.donePatterns.length ? hint.donePatterns : (pack.donePatterns || []),
      errorPatterns: Array.isArray(hint.errorPatterns) && hint.errorPatterns.length ? hint.errorPatterns : (pack.errorPatterns || []),
      stallMinutes: pack.stallMinutes || 15,
      localVersion: String(item?.localVersion?.version || ""),
      latestVersion: String(item?.update?.latest || ""),
      latestReleaseUrl: "",
      latestReleaseNotes: "",
      hasUpdate: false,
      lastCheckedAt: 0,
      lastRunAt: 0,
      lastRunStatus: "idle",
      orderWeight: hint.orderWeight || 100
    });
    report.importedGames += 1;
  }

  const gamesArr = Array.from(byId.values()).sort((a, b) => (a.orderWeight || 100) - (b.orderWeight || 100));
  saveGamesState({ version: 1, games: gamesArr });

  // 同步初始化流水线顺序（确保 BetterGI 在末尾）
  const pipe = getPipelineState();
  const existingOrder = Array.isArray(pipe.order) ? pipe.order.filter((id) => byId.has(id)) : [];
  for (const g of gamesArr) {
    if (!existingOrder.includes(g.id)) existingOrder.push(g.id);
  }
  // 把标记了 runLast 的排在最后
  const normal = existingOrder.filter((id) => !byId.get(id)?.runLast);
  const last = existingOrder.filter((id) => byId.get(id)?.runLast);
  pipe.order = [...normal, ...last];
  savePipelineState(pipe);

  // 顺手导入已有活动日历缓存（含版本横幅、卡池、商店延后截止时间）
  const legacyCalPath = path.join(LEGACY_DSH_ADG_DIR, "games", "calendar.json");
  if (fs.existsSync(legacyCalPath)) {
    const legacyCal = readJson(legacyCalPath, null);
    const cal = getCalendarState();
    const needsUpgrade = cal.activities.length === 0 || overwrite || !cal.versions || Object.keys(cal.versions).length === 0;
    if (Array.isArray(legacyCal?.activities) && needsUpgrade) {
      const existingById = new Map((cal.activities || []).map((a) => [a.id, a]));
      for (const a of legacyCal.activities) {
        const id = String(a.id || `${a.game}/${a.name}`);
        if (existingById.has(id) && !overwrite && existingById.get(id).shopEndsAt) continue;
        existingById.set(id, {
          id,
          game: String(a.game || "unknown"),
          name: String(a.name || "未命名活动"),
          kind: String(a.kind || "活动"),
          startsAt: Number(a.startsAt) || 0,
          endsAt: Number(a.endsAt) || 0,
          shopEndsAt: Number(a.shopEndsAt) || 0,
          cover: String(a.cover || ""),
          url: String(a.url || ""),
          description: String(a.description || ""),
          source: String(a?.site?.name || "本地导入"),
          sourceAt: Number(a?.site?.at) || Date.now(),
          todo: Array.isArray(a.todo) ? a.todo.map(String) : [],
          done: Array.isArray(a.done) ? a.done.map(String) : []
        });
      }
      cal.activities = Array.from(existingById.values());
      if (legacyCal.versions && typeof legacyCal.versions === "object") {
        cal.versions = { ...(legacyCal.versions || {}), ...(cal.versions || {}) };
      }
      if (legacyCal.pools && typeof legacyCal.pools === "object") {
        cal.pools = { ...(legacyCal.pools || {}), ...(cal.pools || {}) };
      }
      if (legacyCal.notices && typeof legacyCal.notices === "object") {
        cal.notices = { ...(legacyCal.notices || {}), ...(cal.notices || {}) };
      }
      cal.updatedAt = Date.now();
      saveCalendarState(cal);
      report.importedActivities = cal.activities.length;
    } else if (legacyCal?.notices && (!cal.notices || Object.keys(cal.notices).length === 0)) {
      cal.notices = legacyCal.notices;
      saveCalendarState(cal);
    }
  }

  // 顺手补全旧自定义游戏包（nikke / pcr）里的数据来源网址
  const calAfter = getCalendarState();
  calAfter.sources = calAfter.sources && typeof calAfter.sources === "object" ? calAfter.sources : {};
  let sourcesChanged = false;
  for (const [sub, targetId] of [["nikke", "nikke"], ["game-661b3de9", "pcr"], ["game-fe3099fb", "hbr"]]) {
    if (Array.isArray(calAfter.sources[targetId]) && calAfter.sources[targetId].length > 0) continue;
    const yp = path.join(LEGACY_DSH_ADG_DIR, "games", sub, "game.yaml");
    if (!fs.existsSync(yp)) continue;
    try {
      const cleaned = fs.readFileSync(yp, "utf8").replace(/^\s*#.*$/gm, "").trim();
      const parsed = JSON.parse(cleaned);
      if (Array.isArray(parsed.sources) && parsed.sources.length > 0) {
        calAfter.sources[targetId] = parsed.sources.map((s) => ({
          id: String(s.id || s.name || Date.now()),
          name: String(s.name || s.homepage || "网页来源"),
          homepage: String(s.homepage || ""),
          auto: false,
          added: false
        }));
        sourcesChanged = true;
      }
    } catch {}
  }
  if (sourcesChanged) saveCalendarState(calAfter);

  return report;
}
