import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
const execFileAsync = promisify(execFile);
import { fileURLToPath } from "node:url";
import { checkGithubUpdate, applyPluginUpdate } from "../../lib/update-checker.mjs";
import {
  DATA_DIR,
  FILES,
  ensureDataDir,
  getGamesState,
  saveGamesState,
  getPipelineState,
  savePipelineState,
  getNotifyState,
  saveNotifyState,
  getRunsState,
  listRunItems,
  getAgyConfigState,
  saveAgyConfigState,
  removePinnedSession,
  listLocalAntigravityProjects,
  writeRuntimeInfo,
  importFromLegacyDsh,
  getSweetquestStorageInfo,
  migrateSweetquestStorage,
  resetSweetquestStorage
} from "../../lib/store.mjs";
import { monitorManager } from "../../lib/monitor.mjs";
import {
  checkGameUpdate,
  checkAllGamesUpdates
} from "../../lib/version-check.mjs";
import {
  LOCAL_MEDIA_DIR,
  listCalendarActivities,
  refreshCalendarFromSra,
  setActivityProgress,
  toggleActivityChecked,
  toggleGameHidden,
  toggleSraGameFollowed,
  addCalendarGame,
  removeCalendarGame,
  renameCalendarGame,
  setGameBanner,
  addGameSourceUrl,
  removeGameSourceUrl,
  upsertCalendarActivity,
  updateActivityTodo,
  deleteCalendarActivity
} from "../../lib/calendar.mjs";
import {
  probeSnowLuma,
  sendQQNotify,
  sendQQGroupNotify,
  listSnowLumaGroups,
  parseGroupIdsInput,
  detectDefaultOwnerQQ
} from "../../lib/snowluma.mjs";
import {
  dispatchToAntigravity,
  dispatchBatchToPinnedSessions,
  getBatchDispatchStatus,
  syncPinnedSessionsFromHistory,
  listAntigravityModels,
  readConversationPreview
} from "../../lib/agy-bridge.mjs";
import { questRunner, DEFAULT_PRELAUNCH_CLEANUP } from "../../lib/runner.mjs";
import {
  getReportOverview,
  getReportState,
  saveReportState,
  syncGroupProfilesFromNotify,
  backfillGroupNames,
  sendDailyReportNow,
  renderDailyReportImage,
  startReportScheduler
} from "../../lib/report.mjs";
import { getPlansOverview, savePlan, deletePlan, getPlansState, startPipelineScheduler, inferScriptInputMode } from "../../lib/pipelines.mjs";
import { inspectScriptEngine, saveScriptSection, restoreScriptBackup } from "../../lib/script-adapters.mjs";
import { buildAllEffectiveWorkflows } from "../../lib/workflow-overview.mjs";
import {
  getWorkflowsState,
  getGameWorkflow,
  saveGameWorkflow,
  getWorkflowStudioMeta,
  describeStepImplementation,
  saveWorkflowPreset,
  deleteWorkflowPreset,
  resetBuiltinPresets,
  listTemplates,
  getTemplateImagePath,
  saveTemplateFromDataUrl,
  deleteTemplate,
  captureScreenBase64,
  matchTemplateOnScreen,
  executeWorkflowStep
} from "../../lib/workflow-engine.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const INDEX_HTML_PATH = path.join(__dirname, "index.html");
const PLUGIN_JSON_PATH = path.resolve(__dirname, "..", "..", "plugin.json");

function getReportGroupsForSync() {
  return getReportState().groupProfiles.map(({ groupId, groupName }) => ({ groupId, groupName }));
}

function readPluginMeta() {
  try {
    const raw = JSON.parse(fs.readFileSync(PLUGIN_JSON_PATH, "utf8"));
    return {
      name: String(raw.name || "sweetquest"),
      displayName: String(raw.displayName || "星辉委托板"),
      version: String(raw.version || "0.1.0"),
      repository: String(raw.repository || raw.homepage || "").trim()
    };
  } catch {
    return { name: "sweetquest", displayName: "星辉委托板", version: "0.1.0", repository: "" };
  }
}
const PORT = Number(process.env.ANTIGRAVITY_SIDECAR_WEB_PORT || process.env.PORT || 19940);
const HOST = "127.0.0.1";
const TOKEN = (
  process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN ||
  process.env.ANTIGRAVITY_SIDECAR_AUTH_TOKEN ||
  process.env.ANTIGRAVITY_SIDECAR_WEB_TOKEN ||
  ""
).trim();

ensureDataDir();
// 首次启动时若独立库为空，自动从旧 .dsh/adg/data 单向导入一次
if ((getGamesState().games || []).length === 0) {
  importFromLegacyDsh();
}

function isAllowedLocalOrigin(req) {
  const origin = String(req.headers?.origin || "").trim();
  if (!origin || origin === "null") return true;
  try {
    const u = new URL(origin);
    const h = u.hostname.toLowerCase();
    return h === "127.0.0.1" || h === "localhost" || h === "::1" || h === "[::1]";
  } catch {
    return false;
  }
}

function safeTokenEqual(a, b) {
  const ba = Buffer.from(String(a || ""), "utf8");
  const bb = Buffer.from(String(b || ""), "utf8");
  if (ba.length !== bb.length || ba.length === 0) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function checkAuth(req, url) {
  if (!isAllowedLocalOrigin(req)) return false;
  if (!TOKEN) return true;
  const hdr = req.headers["x-codeium-sidecar-token"] || req.headers["x-sidecar-token"];
  const q = url.searchParams.get("token");
  return safeTokenEqual(hdr, TOKEN) || safeTokenEqual(q, TOKEN);
}

function sendJson(res, status, data) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (c) => {
      total += c.length;
      if (total > 12 * 1024 * 1024) {
        req.destroy();
        reject(new Error("Body too large"));
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8").trim();
      if (!text) return resolve({});
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new Error("Invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

const sseClients = new Set();
function broadcastSse(event, payload) {
  const frame = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(frame);
    } catch {
      sseClients.delete(res);
    }
  }
}

questRunner.on("state", (snap) => broadcastSse("runner", snap));
questRunner.on("log", (entry) => broadcastSse("log", entry));
questRunner.on("run-state", (run) => broadcastSse("run-state", run));
questRunner.on("run-log", (payload) => broadcastSse("run-log", payload));
monitorManager.on("incident", (inc) => broadcastSse("incident", inc));
monitorManager.on("intervention", (iv) => broadcastSse("intervention", iv));

const IMG_CACHE_DIR = path.join(DATA_DIR, "images");
fs.mkdirSync(IMG_CACHE_DIR, { recursive: true });

function isSafeRemoteImageUrl(raw) {
  try {
    const u = new URL(String(raw || ""));
    if (u.protocol !== "https:" && u.protocol !== "http:") return false;
    const h = u.hostname.toLowerCase();
    if (
      h === "localhost" ||
      h === "127.0.0.1" ||
      h === "::1" ||
      h === "0.0.0.0" ||
      h.startsWith("10.") ||
      h.startsWith("192.168.") ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(h) ||
      h.endsWith(".local")
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function handleImageProxy(res, rawUrl) {
  if (!isSafeRemoteImageUrl(rawUrl)) {
    res.writeHead(400);
    return res.end("bad image url");
  }
  const hash = crypto.createHash("md5").update(rawUrl).digest("hex");
  const exts = [".jpg", ".png", ".webp", ".gif", ".jpeg"];
  for (const ext of exts) {
    const p = path.join(IMG_CACHE_DIR, hash + ext);
    if (fs.existsSync(p)) {
      const mime = ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : ext === ".gif" ? "image/gif" : "image/jpeg";
      res.writeHead(200, { "Content-Type": mime, "Cache-Control": "public, max-age=86400" });
      return fs.createReadStream(p).pipe(res);
    }
  }
  try {
    const r = await fetch(rawUrl, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36",
        Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8"
      },
      redirect: "follow",
      signal: AbortSignal.timeout(9000)
    });
    if (!r.ok) {
      res.writeHead(404);
      return res.end("upstream " + r.status);
    }
    const ct = (r.headers.get("content-type") || "image/jpeg").split(";")[0].trim().toLowerCase();
    if (!ct.startsWith("image/")) {
      res.writeHead(415);
      return res.end("not an image");
    }
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > 6 * 1024 * 1024) {
      res.writeHead(413);
      return res.end("image too large");
    }
    const ext = ct.includes("png") ? ".png" : ct.includes("webp") ? ".webp" : ct.includes("gif") ? ".gif" : ".jpg";
    try {
      fs.writeFileSync(path.join(IMG_CACHE_DIR, hash + ext), buf);
    } catch {}
    res.writeHead(200, { "Content-Type": ct, "Cache-Control": "public, max-age=86400" });
    return res.end(buf);
  } catch {
    res.writeHead(502);
    return res.end("fetch failed");
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${HOST}:${PORT}`);
  const pathname = url.pathname;

  if (pathname === "/healthz") {
    return sendJson(res, 200, { ok: true, plugin: "sweetquest", dataDir: DATA_DIR });
  }

  if (!checkAuth(req, url)) {
    return sendJson(res, 401, { ok: false, error: "unauthorized" });
  }

  try {
    // 首页 HTML 与静态资源（注入 token query 以兼容鉴权加载）
    if (req.method === "GET" && (pathname === "/" || pathname === "/index.html")) {
      const qs = TOKEN ? `?token=${encodeURIComponent(TOKEN)}` : "";
      const html = fs.readFileSync(INDEX_HTML_PATH, "utf8").replaceAll("{{TOKEN_QS}}", qs);
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      return res.end(html);
    }
    if (req.method === "GET" && pathname === "/app.css") {
      const css = fs.readFileSync(path.join(__dirname, "app.css"), "utf8");
      res.writeHead(200, { "Content-Type": "text/css; charset=utf-8", "Cache-Control": "no-store" });
      return res.end(css);
    }
    if (req.method === "GET" && pathname === "/game-view.css") {
      const css = fs.readFileSync(path.join(__dirname, "game-view.css"), "utf8");
      res.writeHead(200, { "Content-Type": "text/css; charset=utf-8", "Cache-Control": "no-store" });
      return res.end(css);
    }
    if (req.method === "GET" && pathname === "/runs-view.css") {
      const css = fs.readFileSync(path.join(__dirname, "runs-view.css"), "utf8");
      res.writeHead(200, { "Content-Type": "text/css; charset=utf-8", "Cache-Control": "no-store" });
      return res.end(css);
    }
    if (req.method === "GET" && pathname === "/v14-views.css") {
      const css = fs.readFileSync(path.join(__dirname, "v14-views.css"), "utf8");
      res.writeHead(200, { "Content-Type": "text/css; charset=utf-8", "Cache-Control": "no-store" });
      return res.end(css);
    }
    if (req.method === "GET" && pathname === "/workflow-studio.css") {
      const css = fs.readFileSync(path.join(__dirname, "workflow-studio.css"), "utf8");
      res.writeHead(200, { "Content-Type": "text/css; charset=utf-8", "Cache-Control": "no-store" });
      return res.end(css);
    }
    if (req.method === "GET" && pathname === "/onboarding.css") {
      const css = fs.readFileSync(path.join(__dirname, "onboarding.css"), "utf8");
      res.writeHead(200, { "Content-Type": "text/css; charset=utf-8", "Cache-Control": "no-store" });
      return res.end(css);
    }
    if (req.method === "GET" && pathname === "/cal-views.js") {
      const js = fs.readFileSync(path.join(__dirname, "cal-views.js"), "utf8");
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8", "Cache-Control": "no-store" });
      return res.end(js);
    }
    if (req.method === "GET" && pathname === "/runs-view.js") {
      const js = fs.readFileSync(path.join(__dirname, "runs-view.js"), "utf8");
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8", "Cache-Control": "no-store" });
      return res.end(js);
    }
    if (req.method === "GET" && pathname === "/report-view.js") {
      const js = fs.readFileSync(path.join(__dirname, "report-view.js"), "utf8");
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8", "Cache-Control": "no-store" });
      return res.end(js);
    }
    if (req.method === "GET" && pathname === "/scripts-view.js") {
      const js = fs.readFileSync(path.join(__dirname, "scripts-view.js"), "utf8");
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8", "Cache-Control": "no-store" });
      return res.end(js);
    }
    if (req.method === "GET" && pathname === "/script-config-view.js") {
      const js = fs.readFileSync(path.join(__dirname, "script-config-view.js"), "utf8");
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8", "Cache-Control": "no-store" });
      return res.end(js);
    }
    if (req.method === "GET" && pathname === "/workflow-studio.js") {
      const js = fs.readFileSync(path.join(__dirname, "workflow-studio.js"), "utf8");
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8", "Cache-Control": "no-store" });
      return res.end(js);
    }
    if (req.method === "GET" && pathname === "/onboarding.js") {
      const js = fs.readFileSync(path.join(__dirname, "onboarding.js"), "utf8");
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8", "Cache-Control": "no-store" });
      return res.end(js);
    }
    if (req.method === "GET" && pathname === "/app.js") {
      const js = fs.readFileSync(path.join(__dirname, "app.js"), "utf8");
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8", "Cache-Control": "no-store" });
      return res.end(js);
    }
    if (req.method === "GET" && pathname === "/storage-card.js") {
      const js = fs.readFileSync(path.join(__dirname, "storage-card.js"), "utf8");
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8", "Cache-Control": "no-store" });
      return res.end(js);
    }

    // 本地上传的自定义横幅与活动封面图
    if (req.method === "GET" && pathname.startsWith("/api/media/")) {
      const safeName = path.basename(pathname.slice("/api/media/".length));
      if (!safeName || safeName.includes("..")) {
        res.writeHead(400);
        return res.end("bad file");
      }
      const fp = path.join(LOCAL_MEDIA_DIR, safeName);
      if (!fs.existsSync(fp)) {
        res.writeHead(404);
        return res.end("not found");
      }
      const ext = path.extname(safeName).toLowerCase();
      const mime = ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : ext === ".gif" ? "image/gif" : ext === ".avif" ? "image/avif" : "image/jpeg";
      res.writeHead(200, { "Content-Type": mime, "Cache-Control": "public, max-age=86400" });
      return fs.createReadStream(fp).pipe(res);
    }

    // 图片本地缓存代理（规避 B站/TapTap/PRTS 防盗链 Referer 限制）
    if (req.method === "GET" && pathname === "/api/img") {
      const target = url.searchParams.get("u") || "";
      return await handleImageProxy(res, target);
    }

    // SSE 实时推送
    if (req.method === "GET" && pathname === "/api/events") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache",
        Connection: "keep-alive"
      });
      res.write(`event: runner\ndata: ${JSON.stringify(questRunner.getSnapshot())}\n\n`);
      sseClients.add(res);
      req.on("close", () => sseClients.delete(res));
      return;
    }

    // 存储路径管理与一键迁移
    if (req.method === "GET" && pathname === "/api/storage") {
      return sendJson(res, 200, { ok: true, ...getSweetquestStorageInfo() });
    }
    if (req.method === "POST" && pathname === "/api/storage/migrate") {
      const body = await readBody(req);
      const result = await migrateSweetquestStorage({
        targetDir: body.targetDir,
        migrate: body.migrate !== false
      });
      return sendJson(res, 200, result);
    }
    if (req.method === "POST" && pathname === "/api/storage/reset") {
      const body = await readBody(req);
      const result = await resetSweetquestStorage({
        migrate: Boolean(body.migrate)
      });
      return sendJson(res, 200, result);
    }
    if (req.method === "POST" && pathname === "/api/storage/open") {
      const dir = path.resolve(getSweetquestStorageInfo().currentDir);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const cmd = process.platform === "win32" ? "explorer.exe" : process.platform === "darwin" ? "open" : "xdg-open";
      const ch = spawn(cmd, [dir], { detached: true, stdio: "ignore" });
      ch.on("error", () => {});
      ch.unref();
      return sendJson(res, 200, { ok: true, path: dir });
    }

    // 总览数据
    if (req.method === "GET" && pathname === "/api/bootstrap") {
      const notify = getNotifyState();
      if (!notify.ownerQQ) notify.ownerQQ = detectDefaultOwnerQQ(notify);
      const agyModels = await listAntigravityModels();
      const gamesSt = getGamesState();
      gamesSt.games = (gamesSt.games || []).map((g) => ({ ...g, inputMode: inferScriptInputMode(g) }));
      const pluginMeta = readPluginMeta();
      return sendJson(res, 200, {
        ok: true,
        pluginVersion: pluginMeta.version,
        pluginMeta,
        dataDir: DATA_DIR,
        games: gamesSt,
        pipeline: getPipelineState(),
        plans: getPlansOverview(),
        report: getReportOverview(),
        calendar: listCalendarActivities({ includeEnded: false }),
        notify,
        runs: getRunsState(),
        runItems: listRunItems(),
        monitor: monitorManager.getSettings(),
        incidents: monitorManager.listIncidents({ status: "all", limit: 200 }),
        interventions: monitorManager.listInterventions({ limit: 100 }),
        agyConfig: getAgyConfigState(),
        agyProjects: listLocalAntigravityProjects(),
        agyModels,
        runner: questRunner.getSnapshot()
      });
    }

    // 首次使用交互式新手引导状态持久化（~/.gemini/sweetquest/onboarding.json）
    if (req.method === "GET" && pathname === "/api/onboarding") {
      const fp = path.join(DATA_DIR, "onboarding.json");
      let seenVersion = "";
      try {
        if (fs.existsSync(fp)) {
          const j = JSON.parse(fs.readFileSync(fp, "utf8"));
          seenVersion = String(j?.seenVersion || "");
        }
      } catch {}
      return sendJson(res, 200, { ok: true, seenVersion });
    }
    if (req.method === "POST" && pathname === "/api/onboarding") {
      const body = await readBody(req);
      const seenVersion = String(body.seenVersion || "1").trim();
      const fp = path.join(DATA_DIR, "onboarding.json");
      fs.writeFileSync(fp, JSON.stringify({ seenVersion, updatedAt: Date.now() }, null, 2), "utf8");
      return sendJson(res, 200, { ok: true, seenVersion });
    }

    // 插件版本信息与线上 Release 检查（支持内置安全一键更新）
    if (req.method === "GET" && pathname === "/api/plugin/check-update") {
      const meta = readPluginMeta();
      const repoMatch = meta.repository.match(/github\.com\/([^/\s]+\/[^/\s#?]+)/i);
      if (!repoMatch) {
        return sendJson(res, 200, {
          ok: true,
          currentVersion: meta.version,
          hasUpdate: false,
          canSelfUpdate: false,
          status: "local",
          message: `当前已是最新版本 v${meta.version}（尚未关联线上 GitHub Release 仓库）`
        });
      }
      const slug = repoMatch[1].replace(/\.git$/i, "");
      const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
      const force = url.searchParams.get("force") === "1";
      const info = await checkGithubUpdate({ pluginRoot, repo: slug, force, selfUpdateSupported: true });
      if (info.httpStatus === 404) {
        return sendJson(res, 200, {
          ...info, ok: true, checkOk: false, canSelfUpdate: false, status: "no-release",
          message: `当前版本 v${info.currentVersion}，尚未找到可用的 GitHub 正式发布版`
        });
      }
      const msg = info.ok
        ? (info.hasUpdate ? `发现新版本 v${info.latestVersion}（当前 v${info.currentVersion}）` : `当前已是最新版本 v${info.currentVersion}`)
        : `当前版本 v${info.currentVersion}（检查线上更新失败：${info.error || "网络超时"}）`;
      return sendJson(res, 200, {
        ...info,
        ok: true,
        checkOk: info.ok,
        status: info.ok ? (info.hasUpdate ? "update-available" : "latest") : "offline",
        message: msg
      });
    }

    if (req.method === "POST" && pathname === "/api/plugin/apply-update") {
      const body = await readBody(req).catch(() => ({}));
      const meta = readPluginMeta();
      const repoMatch = meta.repository.match(/github\.com\/([^/\s]+\/[^/\s#?]+)/i);
      if (!repoMatch) {
        return sendJson(res, 400, { ok: false, code: "NO_REPO", error: "尚未关联线上 GitHub Release 仓库" });
      }
      const slug = repoMatch[1].replace(/\.git$/i, "");
      const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
      const backupCandidates = [
        FILES.games, FILES.pipeline, FILES.plans, FILES.calendar,
        FILES.notify, FILES.monitor, FILES.agy, FILES.report
      ];
      const result = await applyPluginUpdate({
        pluginRoot,
        repo: slug,
        force: Boolean(body?.force),
        allowDirtyGit: false,
        backupFiles: backupCandidates,
        backupBaseDir: path.join(DATA_DIR, "backups"),
      });
      const conflict = ["DIRTY_WORKTREE", "UPDATE_IN_PROGRESS"].includes(result.code);
      return sendJson(res, result.ok ? 200 : conflict ? 409 : 500, result);
    }

    // 一键单向导入旧 .dsh/adg/data
    if (req.method === "POST" && pathname === "/api/import-legacy") {
      const body = await readBody(req);
      const report = importFromLegacyDsh({ overwrite: Boolean(body.overwrite) });
      return sendJson(res, 200, { ok: true, report, games: getGamesState(), pipeline: getPipelineState() });
    }

    // 本机系统剪贴板写入（原生 clip.exe + UTF-16LE BOM，零依赖、无 OLE 锁冲突、100% 穿透 MCP App iframe）
    if (req.method === "POST" && pathname === "/api/clipboard/copy") {
      const body = await readBody(req);
      const text = String(body.text ?? "");
      if (!text) return sendJson(res, 400, { ok: false, error: "剪贴板内容为空" });
      await new Promise((resolve, reject) => {
        const child = spawn("clip.exe", [], { windowsHide: true });
        let stderr = "";
        child.stderr.on("data", (d) => { stderr += d.toString(); });
        child.on("error", reject);
        child.on("exit", (code) => {
          if (code === 0) resolve();
          else reject(new Error(stderr.trim() || `clip exit ${code}`));
        });
        const bom = Buffer.from([0xFF, 0xFE]);
        child.stdin.end(Buffer.concat([bom, Buffer.from(text, "utf16le")]));
      });
      return sendJson(res, 200, { ok: true, length: text.length });
    }

    // 用本机默认浏览器打开外部 http(s) 链接（100% 穿透 MCP App iframe 沙箱，不经 shell 避免截断 & 参数）
    if (req.method === "POST" && pathname === "/api/open-url") {
      const body = await readBody(req);
      const rawUrl = String(body.url || "").trim();
      let parsed;
      try {
        parsed = new URL(rawUrl);
      } catch {
        return sendJson(res, 400, { ok: false, error: "链接格式不正确" });
      }
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return sendJson(res, 400, { ok: false, error: "仅允许打开 http/https 链接" });
      }
      try {
        const child = spawn("rundll32.exe", ["url.dll,FileProtocolHandler", parsed.href], {
          detached: true,
          stdio: "ignore",
          windowsHide: true
        });
        child.unref();
        return sendJson(res, 200, { ok: true, url: parsed.href });
      } catch (e) {
        return sendJson(res, 500, { ok: false, error: e?.message || String(e) });
      }
    }

    // 弹出 Windows 原生选择文件夹对话框（供极简「导入本地项目」使用）
    if (req.method === "POST" && pathname === "/api/fs/pick-folder") {
      const body = await readBody(req);
      const defDir = String(body.defaultPath || "").trim().replace(/'/g, "''");
      const ps = [
        "Add-Type -AssemblyName System.Windows.Forms;",
        "$f = New-Object System.Windows.Forms.Form; $f.TopMost = $true; $f.StartPosition = 'CenterScreen';",
        "$d = New-Object System.Windows.Forms.FolderBrowserDialog;",
        "$d.Description = '选择脚本所在的文件夹';",
        "$d.ShowNewFolderButton = $false;",
        defDir ? `if (Test-Path '${defDir}') { $d.SelectedPath = '${defDir}' };` : "",
        "$res = $d.ShowDialog($f); $f.Dispose();",
        "if ($res -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $d.SelectedPath }"
      ].filter(Boolean).join(" ");
      try {
        const { stdout } = await execFileAsync("powershell.exe", ["-NoProfile", "-STA", "-Command", ps], {
          timeout: 120000,
          windowsHide: true
        });
        const picked = String(stdout || "").trim().split(/\r?\n/).pop() || "";
        return sendJson(res, 200, { ok: true, path: picked });
      } catch (e) {
        return sendJson(res, 200, { ok: false, path: "", error: e?.message || String(e) });
      }
    }

    // 极简本地项目导入（1:1 对齐原版 ImportPanel：只填目录与可选名称，自动识别 exe/版本/仓库/输入模式）
    if (req.method === "POST" && pathname === "/api/games/import-local") {
      const body = await readBody(req);
      const rawDir = String(body.dir || body.path || "").trim().replace(/^["']|["']$/g, "");
      if (!rawDir) return sendJson(res, 400, { ok: false, error: "请先选择或填写脚本目录路径" });
      if (!fs.existsSync(rawDir) || !fs.statSync(rawDir).isDirectory()) {
        return sendJson(res, 400, { ok: false, error: `目录不存在：${rawDir}` });
      }
      const dirBase = path.basename(rawDir);
      const customName = String(body.name || "").trim();

      // 扫描目录顶层 .exe，优先匹配常见脚本主程序
      const exes = [];
      try {
        for (const e of fs.readdirSync(rawDir, { withFileTypes: true })) {
          if (e.isFile() && e.name.toLowerCase().endsWith(".exe")) exes.push(e.name);
        }
      } catch {}
      const preferredOrder = [
        /^maa\.exe$/i, /^mfaavalonia\.exe$/i, /^bettergi\.exe$/i, /^onedragon-launcher\.exe$/i,
        /^maanikke\.exe$/i, /^maanikki\.exe$/i, /^maabang\.exe$/i, /^maaend\.exe$/i,
        /^march7thassistant\.exe$/i, /^ok-[a-z0-9_-]+\.exe$/i
      ];
      let pickedExe = "";
      for (const rx of preferredOrder) {
        const hit = exes.find((x) => rx.test(x));
        if (hit) { pickedExe = hit; break; }
      }
      if (!pickedExe) {
        pickedExe = exes.find((x) => !/unins|update|crash|setup|install|helper|vcredist/i.test(x)) || exes[0] || "";
      }

      // 简单识别已知脚本元数据
      const sig = `${dirBase} ${pickedExe}`.toLowerCase();
      const autoMeta = { github: "", inputMode: "desktop", keepGameOpenAfterDone: false, runLast: false, preLaunchNote: "" };
      if (/bettergi|better-genshin/.test(sig)) {
        autoMeta.github = "babalae/better-genshin-impact";
        autoMeta.keepGameOpenAfterDone = true;
        autoMeta.runLast = true;
        autoMeta.preLaunchNote = "固定排在队尾，跑完后保留原神（YuanShen.exe）不关闭";
      } else if (/maanikke/.test(sig)) {
        autoMeta.github = "Shinarin/MaaNikke";
      } else if (/maanikki/.test(sig)) {
        autoMeta.github = "architect9331/MaaNikki";
        autoMeta.inputMode = "window";
      } else if (/maabangdream/.test(sig)) {
        autoMeta.github = "coatcn1/MaaBanGDream";
        autoMeta.inputMode = "adb";
      } else if (/maabang/.test(sig)) {
        autoMeta.github = "hiaatcnd/MaaBanG";
        autoMeta.inputMode = "adb";
      } else if (/maa-pcr|pcr/.test(sig)) {
        autoMeta.github = "shiwandehongbai/Maa-PCR";
        autoMeta.inputMode = "adb";
      } else if (/maa-hbr|hbr/.test(sig)) {
        autoMeta.github = "KarylDAZE/Maa-HBR";
        autoMeta.inputMode = "adb";
      } else if (/\bmaa\.exe\b|^maa$/i.test(dirBase) || /^maa\.exe$/i.test(pickedExe)) {
        autoMeta.github = "MaaAssistantArknights/MaaAssistantArknights";
        autoMeta.inputMode = "adb";
      } else if (/ok-ww|wuthering/.test(sig)) {
        autoMeta.github = "ok-oldking/ok-wuthering-waves";
      } else if (/ok-ef/.test(sig)) {
        autoMeta.github = "AliceJump/ok-end-field";
      } else if (/ok-gf2/.test(sig)) {
        autoMeta.github = "AliceJump/ok-gf2";
      } else if (/onedragon|zzz|zenless/.test(sig)) {
        autoMeta.github = "OneDragon-Anything/ZenlessZoneZero-OneDragon";
      } else if (/march7th/.test(sig)) {
        autoMeta.github = "moesnow/March7thAssistant";
      }

      // 通用 GitHub 仓库探测：依次检查 interface.json / package.json / README.md
      if (!autoMeta.github) {
        const parseRepo = (raw) => {
          const m = String(raw || "").match(/github\.com\/([a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+)/i);
          if (!m) return "";
          const slug = m[1].replace(/\.git$/i, "").replace(/\/+$/, "");
          if (/^(MaaXYZ\/MaaFramework|MistEO\/MXU|SweetSmellFox\/MFAAvalonia)$/i.test(slug)) return "";
          return slug;
        };
        for (const jf of ["interface.json", path.join("resource", "interface.json"), "package.json"]) {
          const jp = path.join(rawDir, jf);
          if (!fs.existsSync(jp)) continue;
          try {
            const j = JSON.parse(fs.readFileSync(jp, "utf8"));
            const cand = j.github || j.url || (typeof j.repository === "string" ? j.repository : j.repository?.url) || j.homepage || "";
            const repo = parseRepo(cand);
            if (repo) { autoMeta.github = repo; break; }
          } catch {}
        }
        if (!autoMeta.github) {
          for (const rf of ["README.md", "readme.md"]) {
            const rp = path.join(rawDir, rf);
            if (!fs.existsSync(rp)) continue;
            try {
              const txt = fs.readFileSync(rp, "utf8").slice(0, 12000);
              for (const m of txt.matchAll(/https?:\/\/github\.com\/([a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+)/gi)) {
                const repo = parseRepo(m[0]);
                if (repo) { autoMeta.github = repo; break; }
              }
              if (autoMeta.github) break;
            } catch {}
          }
        }
      }

      const st = getGamesState();
      const existingByDir = st.games.find((g) => String(g.dir || "").toLowerCase() === rawDir.toLowerCase());
      if (existingByDir) {
        return sendJson(res, 200, { ok: true, alreadyExists: true, game: existingByDir, games: st, pipeline: getPipelineState(), plans: getPlansOverview() });
      }

      const baseSlug = (customName || dirBase)
        .toLowerCase()
        .replace(/[^a-z0-9-_]+/g, "-")
        .replace(/^-+|-+$/g, "") || `script-${Date.now().toString(36)}`;
      let id = baseSlug;
      let seq = 2;
      while (st.games.some((g) => g.id === id)) {
        id = `${baseSlug}-${seq++}`;
      }

      // 尝试读取简单版本文件（含 PyAppify / ok-script 系列的 data/apps/*/app.json）
      let localVersion = "";
      for (const vf of ["package-manifest.json", "interface.json", path.join("resource", "interface.json"), "installed-manifest.json", "version", "version.txt"]) {
        const vp = path.join(rawDir, vf);
        if (!fs.existsSync(vp)) continue;
        try {
          const txt = fs.readFileSync(vp, "utf8").trim();
          if (vf.endsWith(".json")) {
            const j = JSON.parse(txt);
            localVersion = String(j?.update?.version || j.version || j.tag || "").trim();
          } else {
            localVersion = txt.split(/\r?\n/)[0].trim().slice(0, 32);
          }
          if (localVersion) break;
        } catch {}
      }
      if (!localVersion) {
        const appsRoot = path.join(rawDir, "data", "apps");
        if (fs.existsSync(appsRoot)) {
          try {
            for (const ent of fs.readdirSync(appsRoot, { withFileTypes: true })) {
              if (!ent.isDirectory()) continue;
              const ap = path.join(appsRoot, ent.name, "app.json");
              if (!fs.existsSync(ap)) continue;
              const j = JSON.parse(fs.readFileSync(ap, "utf8"));
              const v = String(j?.current_version || j?.app_starting_version || j?.version || "").trim();
              if (v) {
                localVersion = v;
                break;
              }
            }
          } catch {}
        }
      }

      const next = {
        id,
        name: customName || dirBase,
        gameName: customName || dirBase,
        dir: rawDir,
        exe: pickedExe,
        args: [],
        github: autoMeta.github,
        homepage: autoMeta.github ? `https://github.com/${autoMeta.github}` : "",
        requireAdmin: true,
        inputMode: autoMeta.inputMode,
        keepGameOpenAfterDone: autoMeta.keepGameOpenAfterDone,
        runLast: autoMeta.runLast,
        preLaunchNote: autoMeta.preLaunchNote,
        donePatterns: [],
        errorPatterns: [],
        stallMinutes: 15,
        localVersion,
        latestVersion: "",
        hasUpdate: false,
        lastCheckedAt: 0,
        lastRunAt: 0,
        lastRunStatus: "idle"
      };
      st.games.push(next);
      saveGamesState(st);

      const pipe = getPipelineState();
      if (!pipe.order.includes(id)) {
        pipe.order.push(id);
        savePipelineState(pipe);
      }
      const gamesOut = getGamesState();
      gamesOut.games = (gamesOut.games || []).map((g) => ({ ...g, inputMode: inferScriptInputMode(g) }));
      return sendJson(res, 200, { ok: true, game: next, games: gamesOut, pipeline: pipe, plans: getPlansOverview() });
    }

    // 新增 / 修改游戏配置
    if (req.method === "POST" && pathname === "/api/games/save") {
      const body = await readBody(req);
      const id = String(body.id || "").trim().toLowerCase().replace(/[^a-z0-9-_]/g, "");
      if (!id) return sendJson(res, 400, { ok: false, error: "游戏 ID 不能为空（字母/数字/短横线）" });
      const st = getGamesState();
      const idx = st.games.findIndex((g) => g.id === id);
      const base = idx >= 0 ? st.games[idx] : { id, lastRunStatus: "idle", donePatterns: [], errorPatterns: [] };
      const next = {
        ...base,
        id,
        name: String(body.name || base.name || id).trim(),
        gameName: String(body.gameName || body.name || base.gameName || id).trim(),
        dir: String(body.dir ?? base.dir ?? "").trim(),
        exe: String(body.exe ?? base.exe ?? "").trim(),
        args: Array.isArray(body.args) ? body.args : (typeof body.args === "string" ? body.args.split(/\s+/).filter(Boolean) : base.args || []),
        github: String(body.github ?? base.github ?? "").trim(),
        sraGameId: body.sraGameId !== undefined ? String(body.sraGameId || "").trim() : (base.sraGameId ?? ""),
        requireAdmin: body.requireAdmin !== undefined ? Boolean(body.requireAdmin) : true,
        keepGameOpenAfterDone: Boolean(body.keepGameOpenAfterDone),
        runLast: Boolean(body.runLast),
        inputMode: ["adb", "desktop", "window"].includes(body.inputMode) ? body.inputMode : inferScriptInputMode(base),
        preLaunchNote: String(body.preLaunchNote ?? base.preLaunchNote ?? "").trim(),
        stallMinutes: Math.max(2, Number(body.stallMinutes || base.stallMinutes || 5))
      };
      if (idx >= 0) st.games[idx] = next;
      else st.games.push(next);
      saveGamesState(st);

      const pipe = getPipelineState();
      if (!pipe.order.includes(id)) {
        pipe.order.push(id);
        savePipelineState(pipe);
      }
      const gamesOut = getGamesState();
      gamesOut.games = (gamesOut.games || []).map((g) => ({ ...g, inputMode: inferScriptInputMode(g) }));
      return sendJson(res, 200, { ok: true, game: next, games: gamesOut, pipeline: pipe });
    }

    if (req.method === "POST" && pathname === "/api/games/delete") {
      const body = await readBody(req);
      const id = String(body.id || "");
      const st = getGamesState();
      st.games = st.games.filter((g) => g.id !== id);
      saveGamesState(st);
      const pipe = getPipelineState();
      pipe.order = pipe.order.filter((x) => x !== id);
      pipe.disabled = pipe.disabled.filter((x) => x !== id);
      savePipelineState(pipe);
      return sendJson(res, 200, { ok: true, games: st, pipeline: pipe, plans: getPlansOverview() });
    }

    // 在资源管理器中打开脚本目录
    if (req.method === "POST" && pathname === "/api/games/open-dir") {
      const body = await readBody(req);
      const id = String(body.id || "");
      const g = (getGamesState().games || []).find((x) => x.id === id);
      const dirPath = String(g?.dir || body.dir || "").trim();
      if (!dirPath || !fs.existsSync(dirPath)) {
        return sendJson(res, 404, { ok: false, error: "目录不存在或未配置" });
      }
      try {
        const child = spawn("explorer.exe", [dirPath], { detached: true, stdio: "ignore" });
        child.unref();
        return sendJson(res, 200, { ok: true, dir: dirPath });
      } catch (e) {
        return sendJson(res, 500, { ok: false, error: e?.message || String(e) });
      }
    }

    // 探测脚本目录概况（可执行文件 + 常见配置文件清单）
    if (req.method === "GET" && pathname === "/api/games/inspect") {
      const id = url.searchParams.get("id") || "";
      const g = (getGamesState().games || []).find((x) => x.id === id);
      if (!g || !g.dir || !fs.existsSync(g.dir)) {
        return sendJson(res, 200, { ok: true, exists: false, executables: [], configFiles: [] });
      }
      const executables = [];
      const configFiles = [];
      try {
        for (const e of fs.readdirSync(g.dir, { withFileTypes: true })) {
          if (e.isFile() && e.name.toLowerCase().endsWith(".exe")) executables.push(e.name);
          if (e.isFile() && /\.(json|yaml|yml|ini|toml)$/i.test(e.name)) configFiles.push(e.name);
        }
        for (const sub of ["config", "configs", "User"]) {
          const subDir = path.join(g.dir, sub);
          if (!fs.existsSync(subDir)) continue;
          for (const e of fs.readdirSync(subDir, { withFileTypes: true })) {
            if (e.isFile() && /\.(json|yaml|yml|ini|toml)$/i.test(e.name)) {
              configFiles.push(`${sub}/${e.name}`);
            }
          }
        }
      } catch {}
      return sendJson(res, 200, {
        ok: true,
        exists: true,
        executables: executables.slice(0, 20),
        configFiles: configFiles.slice(0, 30)
      });
    }

    // 只读预览脚本目录下的配置文件（限制在脚本目录内，最多 16KB）
    if (req.method === "GET" && pathname === "/api/games/read-config") {
      const id = url.searchParams.get("id") || "";
      const rel = String(url.searchParams.get("file") || "").replace(/\\/g, "/").replace(/^\/+/, "");
      const g = (getGamesState().games || []).find((x) => x.id === id);
      if (!g || !g.dir || !rel || rel.includes("..")) {
        return sendJson(res, 400, { ok: false, error: "无效的文件路径" });
      }
      const rootDir = path.resolve(g.dir);
      const target = path.resolve(rootDir, rel);
      if (!target.startsWith(rootDir + path.sep) || !fs.existsSync(target)) {
        return sendJson(res, 404, { ok: false, error: "配置文件不存在" });
      }
      const stat = fs.statSync(target);
      const maxBytes = 16384;
      const fd = fs.openSync(target, "r");
      const len = Math.min(stat.size, maxBytes);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, 0);
      fs.closeSync(fd);
      return sendJson(res, 200, {
        ok: true,
        file: rel,
        content: buf.toString("utf8"),
        truncated: stat.size > maxBytes
      });
    }

    // 每日活动日报（1:1 还原 ReportPage + SnowLuma QQ 推送）
    if (req.method === "GET" && pathname === "/api/report") {
      return sendJson(res, 200, { ok: true, report: getReportOverview() });
    }
    if (req.method === "GET" && pathname === "/api/report/preview-image") {
      const target = url.searchParams.get("target") === "group" ? "group" : "personal";
      const groupId = String(url.searchParams.get("groupId") || "").trim();
      const rendered = await renderDailyReportImage({ target, groupId });
      if (!rendered.ok || !rendered.filePath || !fs.existsSync(rendered.filePath)) {
        return sendJson(res, 500, { ok: false, error: rendered.error || "生成日报图片失败" });
      }
      res.writeHead(200, {
        "Content-Type": "image/png",
        "Cache-Control": "no-store"
      });
      return res.end(fs.readFileSync(rendered.filePath));
    }
    if (req.method === "POST" && pathname === "/api/report/settings") {
      const body = await readBody(req);
      saveReportState(body);
      return sendJson(res, 200, { ok: true, report: getReportOverview(), notify: getNotifyState() });
    }
    if (req.method === "POST" && pathname === "/api/report/send") {
      const body = await readBody(req);
      const target = body.target === "group" ? "group" : "personal";
      const groupId = String(body.groupId || "").trim();
      const resSend = await sendDailyReportNow({
        refreshFirst: body.refreshFirst !== false,
        trigger: "manual",
        target,
        groupId,
        onlyEnabledGroups: Boolean(body.onlyEnabledGroups)
      });
      return sendJson(res, 200, { ...resSend, calendar: listCalendarActivities({ includeEnded: false }) });
    }

    // 多方案流水线 + 后台并行组 + 定时自动巡航
    if (req.method === "GET" && pathname === "/api/plans") {
      return sendJson(res, 200, { ok: true, plans: getPlansOverview() });
    }
    if (req.method === "POST" && pathname === "/api/plans/save") {
      const body = await readBody(req);
      const saved = savePlan(body);
      return sendJson(res, 200, { ok: true, plan: saved.plan, plans: getPlansOverview() });
    }
    if (req.method === "POST" && pathname === "/api/plans/delete") {
      const body = await readBody(req);
      deletePlan(String(body.id || ""));
      return sendJson(res, 200, { ok: true, plans: getPlansOverview() });
    }
    if (req.method === "POST" && pathname === "/api/plans/run") {
      const body = await readBody(req);
      const planId = String(body.id || "");
      const plan = (getPlansState().plans || []).find((p) => p.id === planId);
      if (!plan) return sendJson(res, 404, { ok: false, error: "未找到该流水线方案" });
      const startStageIndex = Math.max(0, Math.floor(Number(body.startStageIndex) || 0));
      const excludeIds = Array.isArray(body.excludeIds) ? body.excludeIds : [];
      const snap = await questRunner.startPlan(plan, { trigger: "manual", startStageIndex, excludeIds });
      return sendJson(res, 200, { ok: true, runner: snap, plans: getPlansOverview() });
    }

    // 流水线顺序与开关
    if (req.method === "POST" && pathname === "/api/pipeline/save") {
      const body = await readBody(req);
      const pipe = getPipelineState();
      if (Array.isArray(body.order)) pipe.order = body.order;
      if (Array.isArray(body.disabled)) pipe.disabled = body.disabled;
      if (typeof body.notifyOnComplete === "boolean") pipe.notifyOnComplete = body.notifyOnComplete;
      if (typeof body.notifyOnError === "boolean") pipe.notifyOnError = body.notifyOnError;
      if (typeof body.continueOnError === "boolean") pipe.continueOnError = body.continueOnError;
      savePipelineState(pipe);
      return sendJson(res, 200, { ok: true, pipeline: pipe });
    }

    // 运行控制
    if (req.method === "POST" && pathname === "/api/runner/start-all") {
      const body = await readBody(req).catch(() => ({}));
      const ids = Array.isArray(body?.ids) && body.ids.length ? body.ids.map(String) : null;
      const excludeIds = Array.isArray(body?.excludeIds) ? body.excludeIds : [];
      const snap = await questRunner.startPipeline(ids, { excludeIds });
      return sendJson(res, 200, { ok: true, runner: snap });
    }
    if (req.method === "POST" && pathname === "/api/runner/start-one") {
      const body = await readBody(req);
      const snap = await questRunner.startSingle(String(body.id || ""));
      return sendJson(res, 200, { ok: true, runner: snap });
    }
    if (req.method === "POST" && pathname === "/api/runner/stop") {
      const snap = await questRunner.stop();
      return sendJson(res, 200, { ok: true, runner: snap });
    }
    if (req.method === "POST" && pathname === "/api/runner/skip-wait") {
      const snap = questRunner.skipInterventionWait();
      return sendJson(res, 200, { ok: true, runner: snap });
    }

    // 运行监控与自动干预（对齐原版 RunsPage + Monitor + Intervene）
    if (req.method === "GET" && pathname === "/api/runs/list") {
      const scriptId = url.searchParams.get("scriptId") || "";
      return sendJson(res, 200, { ok: true, items: listRunItems(scriptId) });
    }
    if (req.method === "GET" && pathname === "/api/runs/logs") {
      const runId = url.searchParams.get("runId") || "";
      const limit = Number(url.searchParams.get("limit") || 500);
      return sendJson(res, 200, { ok: true, lines: questRunner.getLogsForRun(runId, limit) });
    }
    if (req.method === "POST" && pathname === "/api/runs/stop") {
      const body = await readBody(req);
      const snap = await questRunner.stopRun(String(body.runId || ""));
      return sendJson(res, 200, { ok: true, runner: snap });
    }
    if (req.method === "POST" && pathname === "/api/runs/retry") {
      const body = await readBody(req);
      const snap = await questRunner.retryRun(String(body.runId || ""), String(body.scriptId || ""));
      return sendJson(res, 200, { ok: true, runner: snap });
    }
    if (req.method === "POST" && pathname === "/api/runs/summarize") {
      const body = await readBody(req);
      const sumRes = await questRunner.summarizeRunById(String(body.runId || ""));
      return sendJson(res, 200, {
        ok: Boolean(sumRes.ok),
        ...sumRes,
        runItems: listRunItems().slice(0, 100),
        agyConfig: getAgyConfigState()
      });
    }
    if (req.method === "GET" && pathname === "/api/monitor/settings") {
      return sendJson(res, 200, { ok: true, settings: monitorManager.getSettings() });
    }
    if (req.method === "POST" && pathname === "/api/monitor/settings") {
      const body = await readBody(req);
      const settings = monitorManager.updateSettings(body);
      return sendJson(res, 200, { ok: true, settings });
    }
    if (req.method === "GET" && pathname === "/api/monitor/incidents") {
      const status = url.searchParams.get("status") || "all";
      const runId = url.searchParams.get("runId") || "";
      const limit = Number(url.searchParams.get("limit") || 200);
      return sendJson(res, 200, { ok: true, items: monitorManager.listIncidents({ status, runId, limit }) });
    }
    if (req.method === "POST" && pathname === "/api/monitor/act") {
      const body = await readBody(req);
      const result = await monitorManager.actOnIncident(String(body.incidentId || ""), String(body.action || ""), questRunner);
      return sendJson(res, 200, {
        ok: true,
        result,
        incidents: monitorManager.listIncidents({ status: "all", limit: 200 }),
        interventions: monitorManager.listInterventions({ limit: 100 }),
        runner: questRunner.getSnapshot()
      });
    }
    if (req.method === "POST" && pathname === "/api/monitor/resolve-all") {
      const body = await readBody(req);
      const action = body.action === "ignore" ? "ignore" : "solved";
      const result = monitorManager.resolveAllOpenIncidents(action);
      return sendJson(res, 200, {
        ok: true,
        ...result,
        incidents: monitorManager.listIncidents({ status: "all", limit: 200 }),
        interventions: monitorManager.listInterventions({ limit: 100 })
      });
    }
    if (req.method === "GET" && pathname === "/api/agy/conversation-preview") {
      const id = url.searchParams.get("id") || "";
      const limit = Number(url.searchParams.get("limit") || 14);
      const preview = await readConversationPreview(id, { maxMessages: limit });
      return sendJson(res, preview.ok ? 200 : 400, preview);
    }
    if (req.method === "GET" && pathname === "/api/monitor/screenshot") {
      const incidentId = url.searchParams.get("incidentId") || "";
      const fp = monitorManager.getScreenshotPath(incidentId);
      if (!fs.existsSync(fp)) {
        res.writeHead(404);
        return res.end("not found");
      }
      res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "no-store" });
      return fs.createReadStream(fp).pipe(res);
    }
    if (req.method === "GET" && pathname === "/api/intervene/list") {
      const limit = Number(url.searchParams.get("limit") || 100);
      return sendJson(res, 200, { ok: true, items: monitorManager.listInterventions({ limit }) });
    }
    if (req.method === "POST" && pathname === "/api/intervene/trigger") {
      const body = await readBody(req);
      const result = await monitorManager.triggerIntervention(String(body.incidentId || ""), {
        manual: true,
        modeOverride: String(body.mode || "")
      });
      return sendJson(res, 200, {
        ok: Boolean(result.ok),
        ...result,
        incidents: monitorManager.listIncidents({ status: "all", limit: 200 }),
        interventions: monitorManager.listInterventions({ limit: 100 }),
        agyConfig: getAgyConfigState()
      });
    }
    if (req.method === "POST" && pathname === "/api/intervene/takeover") {
      const body = await readBody(req);
      const iv = monitorManager.takeoverIntervention(String(body.id || ""));
      return sendJson(res, 200, {
        ok: true,
        intervention: iv,
        interventions: monitorManager.listInterventions({ limit: 100 })
      });
    }

    // GitHub 更新检测
    if (req.method === "POST" && pathname === "/api/updates/check-all") {
      const results = await checkAllGamesUpdates();
      return sendJson(res, 200, { ok: true, results, games: getGamesState() });
    }
    if (req.method === "POST" && pathname === "/api/updates/check-one") {
      const body = await readBody(req);
      const result = await checkGameUpdate(String(body.id || ""));
      return sendJson(res, 200, { ok: true, result, games: getGamesState() });
    }

    // 活动日历
    if (req.method === "POST" && pathname === "/api/calendar/refresh") {
      const body = await readBody(req);
      const report = await refreshCalendarFromSra({ gameId: String(body.gameId || "") });
      return sendJson(res, 200, { ok: true, report, calendar: listCalendarActivities({ includeEnded: false }) });
    }
    if (req.method === "POST" && pathname === "/api/calendar/toggle") {
      const body = await readBody(req);
      const resToggle = toggleActivityChecked(String(body.id || ""), Boolean(body.checked));
      return sendJson(res, 200, { ok: true, ...resToggle, calendar: listCalendarActivities({ includeEnded: false }) });
    }
    if (req.method === "POST" && pathname === "/api/calendar/progress") {
      const body = await readBody(req);
      const resProg = setActivityProgress(String(body.id || ""), String(body.progress || "none"));
      return sendJson(res, 200, { ok: true, ...resProg, calendar: listCalendarActivities({ includeEnded: false }) });
    }
    if (req.method === "POST" && pathname === "/api/calendar/hide-game") {
      const body = await readBody(req);
      const resHide = toggleGameHidden(String(body.gameId || ""), Boolean(body.hidden));
      return sendJson(res, 200, { ok: true, ...resHide, calendar: listCalendarActivities({ includeEnded: false }) });
    }
    if (req.method === "POST" && pathname === "/api/calendar/follow-sra") {
      const body = await readBody(req);
      const result = await toggleSraGameFollowed(String(body.id || ""), Boolean(body.followed));
      return sendJson(res, 200, { ok: true, ...result, calendar: listCalendarActivities({ includeEnded: false }) });
    }
    if (req.method === "POST" && pathname === "/api/calendar/add-game") {
      const body = await readBody(req);
      const game = addCalendarGame(body);
      if (game.isSra) {
        await refreshCalendarFromSra({ gameId: game.id });
      }
      return sendJson(res, 200, { ok: true, game, calendar: listCalendarActivities({ includeEnded: false }) });
    }
    if (req.method === "POST" && pathname === "/api/calendar/remove-game") {
      const body = await readBody(req);
      const result = removeCalendarGame(String(body.id || ""));
      return sendJson(res, 200, { ok: true, ...result, calendar: listCalendarActivities({ includeEnded: false }) });
    }
    if (req.method === "POST" && pathname === "/api/calendar/rename-game") {
      const body = await readBody(req);
      const result = renameCalendarGame(String(body.id || ""), {
        name: body.name,
        badge: body.badge,
        reset: Boolean(body.reset)
      });
      return sendJson(res, 200, { ok: true, ...result, calendar: listCalendarActivities({ includeEnded: false }) });
    }
    if (req.method === "POST" && pathname === "/api/calendar/banner") {
      const body = await readBody(req);
      const result = setGameBanner(String(body.gameId || ""), body.image || null);
      return sendJson(res, 200, { ok: true, ...result, calendar: listCalendarActivities({ includeEnded: false }) });
    }
    if (req.method === "POST" && pathname === "/api/calendar/source") {
      const body = await readBody(req);
      const op = String(body.op || "add");
      const result = op === "remove"
        ? removeGameSourceUrl(String(body.gameId || ""), String(body.sourceId || ""))
        : addGameSourceUrl(String(body.gameId || ""), String(body.url || ""));
      return sendJson(res, 200, { ok: true, ...result, calendar: listCalendarActivities({ includeEnded: false }) });
    }
    if (req.method === "POST" && pathname === "/api/calendar/upsert") {
      const body = await readBody(req);
      const item = upsertCalendarActivity(body);
      return sendJson(res, 200, { ok: true, item, calendar: listCalendarActivities({ includeEnded: false }) });
    }
    if (req.method === "POST" && pathname === "/api/calendar/todo") {
      const body = await readBody(req);
      const result = updateActivityTodo(String(body.id || ""), {
        op: String(body.op || "add"),
        text: String(body.text || ""),
        done: Boolean(body.done)
      });
      return sendJson(res, 200, { ok: true, ...result, calendar: listCalendarActivities({ includeEnded: false }) });
    }
    if (req.method === "POST" && pathname === "/api/calendar/delete") {
      const body = await readBody(req);
      const result = deleteCalendarActivity(String(body.id || ""));
      return sendJson(res, 200, { ok: true, ...result, calendar: listCalendarActivities({ includeEnded: false }) });
    }

    // SnowLuma QQ 直连通知
    if (req.method === "GET" && pathname === "/api/notify/probe") {
      const p = await probeSnowLuma();
      return sendJson(res, 200, {
        ok: true,
        probe: { online: p.online, url: p.url, loginUin: p.loginUin, nickname: p.nickname, ownerQQ: p.ownerQQ, error: p.error }
      });
    }
    if (req.method === "GET" && pathname === "/api/notify/groups") {
      const r = await listSnowLumaGroups();
      if (r.ok && Array.isArray(r.groups) && r.groups.length) {
        const nameMap = Object.fromEntries(r.groups.map((g) => [g.groupId, g.groupName]));
        backfillGroupNames(nameMap);
        return sendJson(res, 200, { ...r, report: getReportOverview() });
      }
      return sendJson(res, 200, r);
    }
    if (req.method === "POST" && pathname === "/api/notify/save") {
      const body = await readBody(req);
      const cfg = getNotifyState();
      if (typeof body.enabled === "boolean") cfg.enabled = body.enabled;
      if (typeof body.snowlumaHomeDir === "string") cfg.snowlumaHomeDir = body.snowlumaHomeDir.trim();
      if (typeof body.httpUrl === "string" && body.httpUrl.trim()) cfg.httpUrl = body.httpUrl.trim();
      if (typeof body.ownerQQ === "string") cfg.ownerQQ = body.ownerQQ.trim();
      if (typeof body.groupReportEnabled === "boolean") cfg.groupReportEnabled = body.groupReportEnabled;
      if (body.groupIds !== undefined) {
        cfg.groupIds = parseGroupIdsInput(body.groupIds);
      }
      if (body.hiddenSnowGroups !== undefined) {
        cfg.hiddenSnowGroups = parseGroupIdsInput(body.hiddenSnowGroups);
      }
      saveNotifyState(cfg);
      if (body.groupIds !== undefined) {
        syncGroupProfilesFromNotify(cfg.groupIds, body.groupNameMap || {});
      }
      return sendJson(res, 200, { ok: true, notify: cfg, report: getReportOverview() });
    }
    if (req.method === "POST" && pathname === "/api/notify/test") {
      const body = await readBody(req);
      const text = String(body.message || "【星辉委托板】测试连通成功~ 日常跑完后会在这里汇报进度✨");
      const sent = await sendQQNotify(text, { targetQQ: body.targetQQ || "" });
      return sendJson(res, 200, { ok: sent.ok, result: sent, notify: getNotifyState() });
    }
    if (req.method === "POST" && pathname === "/api/notify/test-group") {
      const body = await readBody(req);
      const text = String(body.message || "【星辉委托板】群日报通道测试成功~ 后续会按计划在这里播报二游活动日报✨");
      const sent = await sendQQGroupNotify(text, { groupIds: body.groupIds || null });
      return sendJson(res, 200, { ok: sent.ok, result: sent, notify: getNotifyState() });
    }

    // Agent 会话归属分组、称呼与模型设置
    if (req.method === "GET" && pathname === "/api/agy/config") {
      return sendJson(res, 200, {
        ok: true,
        agyConfig: getAgyConfigState(),
        agyProjects: listLocalAntigravityProjects(),
        agyModels: await listAntigravityModels({ force: true })
      });
    }
    if (req.method === "POST" && pathname === "/api/agy/config") {
      const body = await readBody(req);
      const saved = saveAgyConfigState(body);
      return sendJson(res, 200, {
        ok: true,
        agyConfig: saved,
        agyProjects: listLocalAntigravityProjects(),
        agyModels: await listAntigravityModels()
      });
    }

    // 一键交给 Antigravity Agent 更新脚本 / 查公告 / 排障（支持按游戏固定会话续聊 + 场景专属模型）
    if (req.method === "POST" && pathname === "/api/agy/dispatch") {
      const body = await readBody(req);
      const resDispatch = await dispatchToAntigravity({
        title: body.title || "星辉委托板协助任务",
        prompt: body.prompt || "",
        model: String(body.model || "").trim(),
        scene: String(body.scene || "").trim(),
        tags: Array.isArray(body.tags) && body.tags.length ? body.tags : ["星辉委托板"],
        sessionKey: String(body.sessionKey || ""),
        sessionScope: String(body.sessionScope || ""),
        sessionLabel: String(body.sessionLabel || ""),
        matchLabels: Array.isArray(body.matchLabels) ? body.matchLabels : [],
        forceNew: Boolean(body.forceNew)
      });
      return sendJson(res, 200, { ok: resDispatch.ok, ...resDispatch });
    }
    if (req.method === "POST" && pathname === "/api/agy/dispatch-batch") {
      const body = await readBody(req);
      const items = (Array.isArray(body.items) ? body.items : []).map((it) => ({
        ...it,
        scene: String(it?.scene || body.scene || "notice").trim(),
        model: String(it?.model || body.model || "").trim()
      }));
      const resBatch = await dispatchBatchToPinnedSessions(items);
      return sendJson(res, 200, { ok: Boolean(resBatch.ok), ...resBatch });
    }
    if (req.method === "GET" && pathname === "/api/agy/dispatch-batch/status") {
      return sendJson(res, 200, { ok: true, batchStatus: getBatchDispatchStatus() });
    }
    if (req.method === "POST" && pathname === "/api/agy/pinned/sync") {
      const body = await readBody(req);
      const games = getGamesState().games || [];
      const calGames = listCalendarActivities({ includeEnded: false }).games || [];
      const synced = await syncPinnedSessionsFromHistory({ games, calGames, reportGroups: getReportGroupsForSync(), overwrite: Boolean(body.overwrite) });
      return sendJson(res, 200, { ok: Boolean(synced.ok), ...synced });
    }
    if (req.method === "POST" && pathname === "/api/agy/pinned/clear") {
      const body = await readBody(req);
      const saved = removePinnedSession(String(body.sessionKey || ""));
      return sendJson(res, 200, { ok: true, agyConfig: saved });
    }

    // ==================== 5 大游戏脚本引擎配置可视化（读取 / 自动备份写回 / 一键还原） ====================
    if (req.method === "GET" && pathname === "/api/scripts/engine") {
      const id = String(url.searchParams.get("id") || "").trim();
      const game = (getGamesState().games || []).find((g) => g.id === id);
      if (!game) return sendJson(res, 404, { ok: false, error: `未找到脚本：${id}` });
      return sendJson(res, 200, inspectScriptEngine(game));
    }
    if (req.method === "POST" && pathname === "/api/scripts/engine/save") {
      const body = await readBody(req);
      const game = (getGamesState().games || []).find((g) => g.id === body.id);
      if (!game) return sendJson(res, 404, { ok: false, error: `未找到脚本：${body.id}` });
      const saved = saveScriptSection(game, body);
      return sendJson(res, 200, { ok: true, saved, engineState: inspectScriptEngine(game) });
    }
    if (req.method === "POST" && pathname === "/api/scripts/engine/restore") {
      const body = await readBody(req);
      const game = (getGamesState().games || []).find((g) => g.id === body.id);
      if (!game) return sendJson(res, 404, { ok: false, error: `未找到脚本：${body.id}` });
      const restored = restoreScriptBackup(game, body);
      return sendJson(res, 200, { ok: true, restored, engineState: inspectScriptEngine(game) });
    }

    // ==================== 星辉巡航脚本工坊（可视化自定义巡航流程 + 单步试跑 + 截图特征模板 + 全景总览） ====================
    if (req.method === "GET" && pathname === "/api/workflows/meta") {
      const games = getGamesState().games || [];
      return sendJson(res, 200, {
        ok: true,
        ...getWorkflowStudioMeta(),
        workflows: getWorkflowsState().byGame,
        effectiveByGame: buildAllEffectiveWorkflows(games, DEFAULT_PRELAUNCH_CLEANUP),
        templates: listTemplates()
      });
    }
    if (req.method === "GET" && pathname === "/api/workflows/get") {
      const gameId = String(url.searchParams.get("gameId") || "").trim();
      const game = (getGamesState().games || []).find((g) => g.id === gameId) || null;
      const wf = getGameWorkflow(gameId);
      const tplMap = new Map(listTemplates().map((t) => [t.id, t]));
      const stepsWithImpl = (wf.steps || []).map((s) => ({
        ...s,
        implText: describeStepImplementation(s, game, tplMap)
      }));
      return sendJson(res, 200, { ok: true, workflow: { ...wf, steps: stepsWithImpl } });
    }
    if (req.method === "POST" && pathname === "/api/workflows/save") {
      const body = await readBody(req);
      const gameId = String(body.gameId || "").trim();
      const games = getGamesState().games || [];
      const game = games.find((g) => g.id === gameId) || null;
      const saved = saveGameWorkflow(gameId, body);
      const tplMap = new Map(listTemplates().map((t) => [t.id, t]));
      const stepsWithImpl = (saved.steps || []).map((s) => ({
        ...s,
        implText: describeStepImplementation(s, game, tplMap)
      }));
      return sendJson(res, 200, {
        ok: true,
        workflow: { ...saved, steps: stepsWithImpl },
        workflows: getWorkflowsState().byGame,
        effectiveByGame: buildAllEffectiveWorkflows(games, DEFAULT_PRELAUNCH_CLEANUP)
      });
    }
    if (req.method === "POST" && pathname === "/api/workflows/test-step") {
      const body = await readBody(req);
      const game = (getGamesState().games || []).find((g) => g.id === body.gameId) || null;
      const logs = [];
      const resStep = await executeWorkflowStep(body.step, {
        game,
        log: (lv, msg) => logs.push({ level: lv, text: msg })
      });
      return sendJson(res, 200, { ok: true, result: resStep, logs });
    }

    if (req.method === "POST" && pathname === "/api/workflows/presets/save") {
      const body = await readBody(req);
      const r = saveWorkflowPreset(body);
      return sendJson(res, 200, { ok: true, ...r, ...getWorkflowStudioMeta() });
    }
    if (req.method === "POST" && pathname === "/api/workflows/presets/delete") {
      const body = await readBody(req);
      const r = deleteWorkflowPreset(String(body.id || ""));
      return sendJson(res, 200, { ok: true, ...r, ...getWorkflowStudioMeta() });
    }
    if (req.method === "POST" && pathname === "/api/workflows/presets/reset") {
      const body = await readBody(req);
      const r = resetBuiltinPresets(String(body.id || ""));
      return sendJson(res, 200, { ok: true, ...r, ...getWorkflowStudioMeta() });
    }

    // 截图特征模板管理（截全屏、裁剪保存、图片读取、实测找图、删除）
    if (req.method === "GET" && pathname === "/api/templates") {
      const gameId = String(url.searchParams.get("gameId") || "").trim();
      return sendJson(res, 200, { ok: true, templates: listTemplates(gameId) });
    }
    if (req.method === "GET" && pathname.startsWith("/api/templates/img/")) {
      const tplId = path.basename(pathname.slice("/api/templates/img/".length));
      const full = getTemplateImagePath(tplId);
      if (!full) { res.writeHead(404); return res.end("not found"); }
      res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "no-store" });
      return fs.createReadStream(full).pipe(res);
    }
    if (req.method === "POST" && pathname === "/api/templates/capture") {
      const cap = await captureScreenBase64();
      return sendJson(res, 200, cap);
    }
    if (req.method === "POST" && pathname === "/api/templates/save") {
      const body = await readBody(req);
      const item = saveTemplateFromDataUrl(body);
      return sendJson(res, 200, { ok: true, template: item, templates: listTemplates() });
    }
    if (req.method === "POST" && pathname === "/api/templates/delete") {
      const body = await readBody(req);
      deleteTemplate(String(body.id || ""));
      return sendJson(res, 200, { ok: true, templates: listTemplates() });
    }
    if (req.method === "POST" && pathname === "/api/templates/match") {
      const body = await readBody(req);
      const match = await matchTemplateOnScreen(String(body.id || ""), { threshold: Number(body.threshold ?? 0.85) });
      return sendJson(res, 200, match);
    }

    return sendJson(res, 404, { ok: false, error: "Not found" });
  } catch (err) {
    return sendJson(res, 500, { ok: false, error: err?.message || String(err) });
  }
});

server.listen(PORT, HOST, () => {
  const actualPort = server.address()?.port || PORT;
  const fullUrl = TOKEN
    ? `http://${HOST}:${actualPort}/?token=${encodeURIComponent(TOKEN)}`
    : `http://${HOST}:${actualPort}/`;
  writeRuntimeInfo({ port: actualPort, url: fullUrl, token: TOKEN });
  try {
    const recRes = questRunner.reconcileStaleRuns();
    if (recRes.cleanedRuns > 0 || recRes.cleanedGames > 0) {
      console.log(`[sweetquest] Reconciled stale runs on startup: runs=${recRes.cleanedRuns}, games=${recRes.cleanedGames}`);
    }
  } catch (err) {
    console.warn(`[sweetquest] Reconcile stale runs failed:`, err?.message || err);
  }
  startReportScheduler();
  startPipelineScheduler(questRunner);
  // 异步温和同步一次已有 Antigravity 公告/异常会话，不阻塞启动
  setTimeout(() => {
    try {
      const games = getGamesState().games || [];
      const calGames = listCalendarActivities({ includeEnded: false }).games || [];
      void syncPinnedSessionsFromHistory({ games, calGames, reportGroups: getReportGroupsForSync(), overwrite: false });
    } catch {}
  }, 1500);
  console.log(`[sweetquest] Board sidecar listening on http://${HOST}:${actualPort}/`);
});
