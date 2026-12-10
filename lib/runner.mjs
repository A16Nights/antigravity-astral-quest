import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { EventEmitter } from "node:events";
import {
  RUN_LOGS_DIR,
  getGamesState,
  saveGamesState,
  getPipelineState,
  getNotifyState,
  appendRunHistory,
  upsertRunItem,
  saveRunLogLines,
  getRunLogLines,
  listRunItems,
  getAgentDisplayName
} from "./store.mjs";
import { sendQQNotify } from "./snowluma.mjs";
import { dispatchToAntigravity, waitConversationIdle } from "./agy-bridge.mjs";
import { captureAndRecognizeScreen } from "./screen-ocr.mjs";
import { monitorManager } from "./monitor.mjs";
import { savePlan } from "./pipelines.mjs";
import {
  getGameWorkflow,
  executeWorkflowStep,
  describeStepImplementation,
  listTemplates
} from "./workflow-engine.mjs";

const execFileAsync = promisify(execFile);

const GENERIC_PROCESS_BASES = new Set([
  "python",
  "pythonw",
  "powershell",
  "pwsh",
  "cmd",
  "node",
  "mfaavalonia",
  "wscript",
  "cscript",
  "conhost"
]);

function makeRunId() {
  return `run_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`;
}

function formatPsArgument(raw) {
  const s = String(raw);
  const needsQuote = /[\s"]/.test(s) && !(s.startsWith('"') && s.endsWith('"'));
  const quoted = needsQuote ? `"${s.replace(/"/g, '\\"')}"` : s;
  return `'${quoted.replace(/'/g, "''")}'`;
}

/**
 * 星辉委托板执行引擎：
 * - 支持单游戏启动/停止、顺序日常流水线巡航、多阶段并行方案（同阶段内脚本并发、阶段间串行）
 * - 通过 PowerShell Start-Process 脱离 Job Object 拉起脚本（支持管理员权限）
 * - 每个并发任务拥有独立的 RunInfo、PID、实时日志流与自动学习卡住阈值
 * - 异常/卡死联动 monitorManager 自动截屏 + 唤醒 Agent（Antigravity）干预 + SnowLuma QQ 通知
 * - 严格遵守 keepGameOpenAfterDone（如原神 BetterGI 跑完绝不关闭游戏）
 */
const DEFAULT_PARTIAL_PATTERNS = [
  /已失败的任务列表\s*\[[^\]]+\]/,
  /以下任务未完成或失败[:：]\s*\[[^\]]+\]/,
  /检查每日奖励结果[:：]\s*["“]?未领取/,
  /未匹配到任何战斗脚本/,
  /执行状态[:：]\s*部分失败/,
  /多账号任务全部结束.*(?:部分失败|切号失败|执行异常)/,
  /DailyRoutineTask:任务(?:运行)?失败[:：]/,
  /状态[:：]\s*⚠️\s*执行结束,\s*存在失败/,
  /未能打开\s*HOTTA\s*STUDIO\s*登录框/
];

const SPAM_PROGRESS_RE = /PostMessage\s+(?:failed|error)|无效的窗口句柄|返回状态\s*返回重试|wait_until\s+timeout|ocr\s+detected\s+but\s+no\s+match|wait\s+ocr\s+no\s+box|sleep_check\s+error/i;

export const DEFAULT_PRELAUNCH_CLEANUP = {
  maa: { names: ["MAA"] },
  "maa-pcr": { pathHints: ["Maa-PCR"] },
  maabang: { pathHints: ["MaaBanG"] },
  "ok-ww": { names: ["Client-Win64-Shipping", "Wuthering Waves"], pathHints: ["ok-ww"] },
  "ok-ef": { names: ["Endfield"], pathHints: ["ok-ef"] },
  "ok-nte": { names: ["NTEGame", "NTEBrowser", "NTEWebBooster", "HTGame"], pathHints: ["ok-nte"] },
  "ok-gf2": { names: ["GF2_Exilium"], pathHints: ["ok-gf2"] },
  "zenlesszonezero-onedragon": { names: ["OneDragon-Launcher", "ZenlessZoneZero"], pathHints: ["ZenlessZoneZero-OneDragon"] },
  maanikke: { names: ["MaaNikke", "nikke", "nikkeProc"], pathHints: ["MaaNikke"] },
  "maa-hbr": { names: ["HeavenBurnsRed"], pathHints: ["Maa-HBR"] },
  maanikki: { names: ["MaaNikki", "X6Game-Win64-Shipping"], pathHints: ["MaaNikki", "InfinityNikki"] },
  bettergi: { names: ["BetterGI", "YuanShen"], pathHints: ["BetterGI"] }
};

/**
 * 画面 OCR 正常跳过规则（例如鸣潮弹出账号封禁提示框时，直接关闭游戏与脚本并正常跳过，
 * 不计入异常、不唤醒 Agent 干预，仅在巡航完工总结中一并提及）。
 */
export const DEFAULT_SCREEN_SKIP_RULES = {
  "ok-ww": [
    {
      id: "ww-account-ban",
      label: "账号封禁提示",
      logTriggerRe: /等待登录|wait_login|点击连接|Click\s+to\s+Connect|switch_account/i,
      minLogHits: 2,
      minSilentSec: 20,
      checkIntervalSec: 20,
      windowTitleHint: "鸣潮",
      processNames: ["Client-Win64-Shipping", "Wuthering Waves"],
      matchRe: /(已经被封禁|账号.{0,12}封禁|使用第三方软件.{0,12}封禁|账号已封|限制登录|账号.{0,8}冻结)/i,
      extractRe: /(剩余时间[^\s，,。]{2,24})/
    }
  ]
};

export function matchScreenSkipRules(rules = [], compactText = "") {
  const clean = String(compactText || "").replace(/\s+/g, "");
  if (!clean) return null;
  for (const rule of rules) {
    if (!rule) continue;
    const rx = rule.matchRe instanceof RegExp
      ? rule.matchRe
      : (rule.matchPattern ? new RegExp(rule.matchPattern, "i") : null);
    if (!rx || !rx.test(clean)) continue;
    let extra = "";
    const ex = rule.extractRe instanceof RegExp
      ? rule.extractRe
      : (rule.extractPattern ? new RegExp(rule.extractPattern) : null);
    if (ex) {
      const m = clean.match(ex);
      if (m && m[1]) extra = m[1];
    }
    return {
      ruleId: rule.id || "screen-skip",
      label: rule.label || "正常跳过提示",
      extra,
      detail: `检测到${rule.label || "正常跳过提示"}${extra ? `（${extra}）` : ""}，已自动关闭游戏并正常跳过`
    };
  }
  return null;
}

function normalizeLogSignature(line) {
  return String(line || "")
    .replace(/\d{4}[-/]\d{2}[-/]\d{2}/g, "<D>")
    .replace(/\d{2}:\d{2}:\d{2}(?:[.,]\d+)?/g, "<T>")
    .replace(/0x[0-9a-f]+/gi, "<HEX>")
    .replace(/\b\d+(?:\.\d+)?\b/g, "<N>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}

/**
 * 纯函数评估器：判断进程退出或日志信号下的最终状态（便于单测与真实日志回放验证）
 */
export function evaluateRunOutcome({
  matchedDone = false,
  fatalError = "",
  partialIssues = [],
  hasDonePatterns = false,
  sawScriptLog = false,
  elapsedSec = 0
} = {}) {
  // 1. 致命报错永远优先于完成标志（避免 ok-ww 等报错后触发退出信号反被判成功）
  if (fatalError) {
    return {
      status: "failed",
      detail: `检测到致命报错：${String(fatalError).slice(0, 180)}`,
      shouldRaiseError: true
    };
  }
  // 2. 明确命中完成标志
  if (matchedDone) {
    if (partialIssues.length > 0) {
      const brief = partialIssues.slice(0, 2).join("；").slice(0, 180);
      return {
        status: "partial",
        detail: `部分完成（存在失败/未领取项）：${brief}`,
        shouldRaiseWarning: true
      };
    }
    return { status: "done", detail: "日志匹配完成信号" };
  }
  // 3. 进程已退出但未命中完成标志
  if (hasDonePatterns) {
    if (!sawScriptLog) {
      return {
        status: "failed",
        detail: `进程在 ${Math.max(0, Math.round(elapsedSec))} 秒后退出，未产生运行日志且未检测到完成标志`,
        shouldRaiseError: true
      };
    }
    return {
      status: "failed",
      detail: "进程已退出，但未检测到完成标志（疑似中途异常退出或未跑完日常）",
      shouldRaiseError: true
    };
  }
  // 4. 未配置 donePatterns 的脚本：短时间无日志秒退依然判失败
  if (!sawScriptLog && elapsedSec < 25) {
    return {
      status: "failed",
      detail: `脚本启动后 ${Math.max(0, Math.round(elapsedSec))} 秒即退出且无运行日志`,
      shouldRaiseError: true
    };
  }
  if (partialIssues.length > 0) {
    const brief = partialIssues.slice(0, 2).join("；").slice(0, 180);
    return {
      status: "partial",
      detail: `部分完成（存在失败/未领取项）：${brief}`,
      shouldRaiseWarning: true
    };
  }
  return { status: "done", detail: "进程已正常退出" };
}

export class QuestRunner extends EventEmitter {
  constructor() {
    super();
    this.state = {
      running: false,
      mode: "idle", // idle | single | pipeline | plan
      planId: null,
      planName: "",
      trigger: "manual",
      queue: [],
      currentIndex: -1,
      currentGameId: null,
      currentGameIds: [],
      currentRunId: null,
      currentPid: null,
      waitingIntervention: null,
      startedAt: 0,
      results: [],
      logs: []
    };
    this._stopRequested = false;
    this._skipWaitRequested = false;
    this._activeRuns = new Map(); // runId -> { run, lines, pid, gameId, stopRequested }
  }

  getSnapshot() {
    return {
      ...this.state,
      logs: this.state.logs.slice(-120)
    };
  }

  _log(level, msg, gameId = null) {
    const now = Date.now();
    const entry = {
      ts: now,
      time: new Date(now).toLocaleTimeString("zh-CN", { hour12: false }),
      level,
      gameId,
      msg: String(msg)
    };
    this.state.logs.push(entry);
    if (this.state.logs.length > 400) this.state.logs = this.state.logs.slice(-300);
    this.emit("log", entry);
    this.emit("state", this.getSnapshot());
  }

  _syncActiveIndicators() {
    const active = Array.from(this._activeRuns.values());
    this.state.currentGameIds = active.map((x) => x.gameId);
    this.state.currentGameId = active[0]?.gameId || null;
    this.state.currentRunId = active[0]?.run?.id || null;
    this.state.currentPid = active[0]?.pid || null;
    this.emit("state", this.getSnapshot());
  }

  _appendRunLines(ctx, newLines) {
    if (!ctx || !Array.isArray(newLines) || !newLines.length) return;
    ctx.lines.push(...newLines);
    if (ctx.lines.length > 2000) ctx.lines = ctx.lines.slice(-2000);
    this.emit("run-log", { runId: ctx.run.id, lines: newLines });
  }

  _logToRun(ctx, level, text, source = "adg") {
    const mapLevel = level === "ok" ? "done" : level === "warn" ? "warning" : level;
    const line = {
      at: Date.now(),
      source,
      text: String(text),
      level: ["info", "progress", "done", "warning", "error"].includes(mapLevel) ? mapLevel : "info"
    };
    this._appendRunLines(ctx, [line]);
  }

  _emitRunState(run) {
    upsertRunItem({ ...run });
    this.emit("run-state", { ...run });
  }

  _resolveExePath(game) {
    const rawExe = String(game?.exe || "").trim();
    if (!rawExe) {
      throw new Error("未配置脚本可执行文件");
    }

    if (path.isAbsolute(rawExe)) {
      if (fs.existsSync(rawExe)) return { filePath: rawExe, isSystemCmd: false };
      throw new Error(`找不到脚本可执行文件: ${rawExe}`);
    }

    const localPath = path.resolve(game.dir || "", rawExe);
    if (fs.existsSync(localPath)) {
      return { filePath: localPath, isSystemCmd: false };
    }

    // 支持系统命令（如 powershell.exe、pwsh.exe、cmd.exe 等）从 PATH 解析
    if (!/[\\/]/.test(rawExe)) {
      const pathDirs = String(process.env.PATH || process.env.Path || "")
        .split(path.delimiter)
        .map((d) => d.trim().replace(/^"|"$/g, ""))
        .filter(Boolean);
      const hasExt = Boolean(path.extname(rawExe));
      const exts = hasExt
        ? [""]
        : String(process.env.PATHEXT || ".EXE;.CMD;.BAT;.COM")
            .split(";")
            .map((e) => e.trim())
            .filter(Boolean);

      for (const dir of pathDirs) {
        for (const ext of exts) {
          const candidate = path.join(dir, `${rawExe}${ext}`);
          try {
            if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
              return { filePath: candidate, isSystemCmd: true };
            }
          } catch {}
        }
      }

      if (/^powershell(\.exe)?$/i.test(rawExe)) {
        const winPs = path.join(
          process.env.SystemRoot || "C:\\Windows",
          "System32",
          "WindowsPowerShell",
          "v1.0",
          "powershell.exe"
        );
        if (fs.existsSync(winPs)) {
          return { filePath: winPs, isSystemCmd: true };
        }
      }
    }

    throw new Error(`找不到脚本可执行文件: ${localPath}`);
  }

  _resolveWorkingDir(game) {
    const baseDir = String(game?.dir || "").trim();
    const rawWd = String(game?.workingDir || "").trim();
    if (rawWd) {
      const resolved = path.isAbsolute(rawWd) ? rawWd : path.resolve(baseDir, rawWd);
      if (fs.existsSync(resolved)) return resolved;
    }

    // 自动适配 ok-* 系列脚本的 data/apps/<app>/working 目录
    const args = Array.isArray(game?.args) ? game.args : [];
    const exeNorm = String(game?.exe || "").replace(/\\/g, "/");
    if (baseDir && (args.includes("main.py") || /data\/apps\/[^/]+\/python\//i.test(exeNorm))) {
      const m = exeNorm.match(/data\/apps\/([^/]+)\//i);
      const appName = m?.[1] || game?.id;
      if (appName) {
        const autoWd = path.join(baseDir, "data", "apps", appName, "working");
        if (fs.existsSync(autoWd)) return autoWd;
      }
    }

    return baseDir;
  }

  async _ensureCleanBeforeLaunch(game, ctx) {
    if (!game || game.skipPreCleanup) return;
    return this._cleanupGameProcesses(game, ctx, { phase: "pre" });
  }

  async _cleanupGameProcesses(game, ctx = null, { phase = "pre" } = {}) {
    if (!game) return { ok: true, killed: "" };
    if (phase === "post-fail" && game.keepGameOpenAfterDone) {
      return { ok: true, killed: "", skipped: true };
    }
    const preset = DEFAULT_PRELAUNCH_CLEANUP[String(game.id || "").toLowerCase()] || {};
    const names = Array.isArray(game.preKillProcesses) && game.preKillProcesses.length
      ? game.preKillProcesses
      : (preset.names || []);
    const pathHints = Array.isArray(game.preKillPathHints) && game.preKillPathHints.length
      ? game.preKillPathHints
      : (preset.pathHints || []);
    if (!names.length && !pathHints.length) return { ok: true, killed: "" };

    const namesArr = names.map((n) => `'${String(n).replace(/'/g, "''")}'`).join(",");
    const hintsArr = pathHints.map((h) => `'${String(h).replace(/'/g, "''")}'`).join(",");
    const sleepMs = phase === "post-fail" ? 2500 : phase === "post-skip" ? 2000 : 1500;
    const ps = `
$killed = @()
$names = @(${namesArr})
foreach ($n in $names) {
  if (-not $n) { continue }
  $procs = Get-Process -Name $n -ErrorAction SilentlyContinue
  foreach ($p in $procs) {
    try { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue; $killed += "$($p.ProcessName)#$($p.Id)" } catch {}
  }
}
$hints = @(${hintsArr})
if ($hints.Count -gt 0) {
  $wmi = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessId -ne $PID }
  foreach ($w in $wmi) {
    $hay = "$($w.ExecutablePath) $($w.CommandLine)"
    if ([string]::IsNullOrWhiteSpace($hay)) { continue }
    foreach ($h in $hints) {
      if ($hay -like "*$h*") {
        try { Stop-Process -Id $w.ProcessId -Force -ErrorAction SilentlyContinue; $killed += "$($w.Name)#$($w.ProcessId)" } catch {}
        break
      }
    }
  }
}
if ($killed.Count -gt 0) {
  Start-Sleep -Milliseconds ${sleepMs}
  Write-Output (($killed | Select-Object -Unique) -join ', ')
}
`.trim();

    try {
      const { stdout } = await execFileAsync(
        "powershell.exe",
        ["-NoProfile", "-Command", ps],
        { timeout: 18000, windowsHide: true }
      );
      const summary = String(stdout || "").trim();
      if (summary) {
        const msg = phase === "post-fail"
          ? `失败兜底清场：已关闭「${game.name}」残留进程（${summary}），释放显存与桌面焦点`
          : phase === "post-skip"
            ? `正常跳过清场：已关闭「${game.name}」进程（${summary}），准备进入下一项`
            : `启动前已自动清理旧进程：${summary}`;
        this._log(phase === "post-skip" ? "info" : "warn", msg, game.id);
        if (ctx) this._logToRun(ctx, phase === "post-skip" ? "info" : "warning", msg);
      }
      return { ok: true, killed: summary };
    } catch (err) {
      const prefix = phase === "post-fail" ? "失败兜底清场跳过" : phase === "post-skip" ? "跳过清场提示" : "启动前进程清理跳过";
      this._log("warn", `${prefix}：${err?.message || err}`, game.id);
      return { ok: false, killed: "", error: err?.message || String(err) };
    }
  }

  async _launchDetachedProcess(game) {
    const { filePath: exePath } = this._resolveExePath(game);
    const workingDir = this._resolveWorkingDir(game);
    const argsStr = Array.isArray(game.args) && game.args.length
      ? game.args.map((a) => formatPsArgument(a)).join(", ")
      : "";
    const verbPart = game.requireAdmin ? "-Verb RunAs" : "";
    const argPart = argsStr ? `-ArgumentList @(${argsStr})` : "";
    const wdPart = workingDir ? `-WorkingDirectory '${workingDir.replace(/'/g, "''")}'` : "";

    const ps = `$p = Start-Process -FilePath '${exePath.replace(/'/g, "''")}' ${wdPart} ${argPart} ${verbPart} -PassThru; Write-Output $p.Id`;
    const { stdout } = await execFileAsync(
      "powershell.exe",
      ["-NoProfile", "-Command", ps],
      { timeout: 15000, windowsHide: true }
    );
    const pid = parseInt(String(stdout || "").trim().split(/\r?\n/).pop() || "", 10);
    return Number.isFinite(pid) ? pid : null;
  }

  async _isProcessAlive(pid, exeName) {
    if (pid) {
      try {
        process.kill(pid, 0);
        return true;
      } catch (e) {
        if (e?.code === "EPERM") return true;
      }
    }
    if (!exeName) return false;
    const base = path.basename(exeName, path.extname(exeName));
    if (GENERIC_PROCESS_BASES.has(base.toLowerCase())) {
      // 通用解释器/多实例壳进程严格按启动 PID 判活，不按全机进程名兜底，避免误判存活死等超时
      return false;
    }
    try {
      const { stdout } = await execFileAsync(
        "powershell.exe",
        ["-NoProfile", "-Command", `(Get-Process -Name '${base.replace(/'/g, "''")}' -ErrorAction SilentlyContinue | Measure-Object).Count`],
        { timeout: 5000, windowsHide: true }
      );
      return parseInt(String(stdout || "0").trim(), 10) > 0;
    } catch {
      return false;
    }
  }

  _listCandidateLogFiles(gameOrDir, workingDir = "") {
    const isObj = gameOrDir && typeof gameOrDir === "object";
    const gameDir = isObj ? String(gameOrDir.dir || "").trim() : String(gameOrDir || "").trim();
    const explicitLogDirs = isObj && Array.isArray(gameOrDir.logDirs) && gameOrDir.logDirs.length
      ? gameOrDir.logDirs
      : null;
    if (!gameDir && !explicitLogDirs && !workingDir) return [];

    const searchDirs = [];
    const seenDirs = new Set();
    const addDir = (base, rel, labelPrefix = "") => {
      if (!rel) return;
      const fullDir = path.isAbsolute(rel) ? rel : (base ? path.resolve(base, rel) : "");
      if (!fullDir) return;
      const key = fullDir.toLowerCase();
      if (seenDirs.has(key)) return;
      seenDirs.add(key);
      const label = labelPrefix ? path.join(labelPrefix, rel) : rel;
      searchDirs.push({ dir: fullDir, label });
    };

    if (explicitLogDirs) {
      for (const rel of explicitLogDirs) addDir(gameDir, String(rel));
    } else {
      for (const sub of [".log", "log", "logs", "debug"]) {
        addDir(gameDir, sub);
      }
      if (workingDir && path.resolve(workingDir).toLowerCase() !== path.resolve(gameDir || ".").toLowerCase()) {
        const relPrefix = gameDir ? path.relative(gameDir, workingDir) : "";
        for (const sub of ["logs", "log", ".log", "debug"]) {
          addDir(workingDir, sub, relPrefix);
        }
      }
    }

    const files = [];
    for (const { dir, label } of searchDirs) {
      if (!fs.existsSync(dir)) continue;
      try {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
          if (!e.isFile()) continue;
          const lower = e.name.toLowerCase();
          if (!lower.endsWith(".log") && !lower.endsWith(".txt")) continue;
          const full = path.join(dir, e.name);
          const stat = fs.statSync(full);
          files.push({ full, name: path.join(label, e.name), mtimeMs: stat.mtimeMs, size: stat.size });
        }
      } catch {}
    }
    return files;
  }

  _snapshotLogOffsets(game, workingDir) {
    const map = new Map();
    for (const f of this._listCandidateLogFiles(game, workingDir)) {
      map.set(f.full.toLowerCase(), f.size);
    }
    return map;
  }

  _findLatestLogFile(gameOrDir, workingDir = "") {
    const files = this._listCandidateLogFiles(gameOrDir, workingDir);
    let best = null;
    for (const f of files) {
      if (!best || f.mtimeMs > best.mtimeMs) best = f;
    }
    return best;
  }

  _readFileSlice(filePath, offset, maxBytes = 16384) {
    try {
      const stat = fs.statSync(filePath);
      const safeOffset = offset >= 0 && offset <= stat.size ? offset : 0;
      const len = Math.min(maxBytes, Math.max(0, stat.size - safeOffset));
      if (len === 0) return { text: "", nextOffset: stat.size };
      const start = stat.size - len > safeOffset ? stat.size - len : safeOffset;
      const readLen = stat.size - start;
      const fd = fs.openSync(filePath, "r");
      const buf = Buffer.alloc(readLen);
      fs.readSync(fd, buf, 0, readLen, start);
      fs.closeSync(fd);
      return { text: buf.toString("utf8"), nextOffset: stat.size };
    } catch {
      return { text: "", nextOffset: offset };
    }
  }

  async _runGameWorkflow(game, wf, { mode = "single", taskTitle = "", retryOf = undefined } = {}) {
    const activeSteps = (wf.steps || []).filter((s) => s.enabled !== false);
    const startTs = Date.now();
    const runId = makeRunId();
    const run = {
      id: runId,
      scriptId: game.id,
      scriptName: game.name,
      taskId: mode === "pipeline" || mode === "plan" ? "workflow-pipeline" : "workflow-single",
      taskTitle: taskTitle || `自定义巡航流程（${activeSteps.length} 步）`,
      params: { workflowSteps: activeSteps.length },
      state: "running",
      outcome: undefined,
      startedAt: startTs,
      endedAt: undefined,
      command: [`[AstralQuest Workflow] ${activeSteps.length} steps`],
      resources: ["自定义巡航流程"],
      tags: ["workflow"],
      warnings: [],
      kind: "task",
      retryOf
    };

    const ctx = {
      run,
      lines: [],
      pid: null,
      child: null,
      gameId: game.id,
      stopRequested: false,
      abortController: new AbortController()
    };
    this._activeRuns.set(runId, ctx);
    this._syncActiveIndicators();
    this._emitRunState(run);

    const tplMap = new Map(listTemplates().map((t) => [t.id, t]));
    const logStep = (lv, msg) => {
      this._log(lv === "warning" ? "warn" : lv, msg, game.id);
      this._logToRun(ctx, lv, msg);
    };

    logStep("info", `启动「${game.name}」自定义巡航流程（共 ${activeSteps.length} 步）`);
    let finalStatus = "done";
    let finalDetail = `自定义巡航流程已完成（${activeSteps.length} 步）`;
    let coreResult = null;

    for (let i = 0; i < activeSteps.length; i++) {
      if (this._stopRequested || ctx.stopRequested) {
        finalStatus = "stopped";
        finalDetail = "用户手动停止";
        break;
      }
      const step = activeSteps[i];
      const impl = describeStepImplementation(step, game, tplMap);
      logStep("progress", `[步骤 ${i + 1}/${activeSteps.length}] ${step.title}`);
      logStep("info", `  ↳ 底层实现：${impl}`);

      try {
        const res = await executeWorkflowStep(step, {
          game,
          log: logStep,
          shouldStop: () => Boolean(this._stopRequested || ctx.stopRequested),
          runCoreScript: async (overrideGame) => {
            coreResult = await this._runSingleGame(overrideGame, {
              mode,
              taskTitle: step.title || taskTitle,
              retryOf,
              skipWorkflow: true
            });
            return {
              ok: coreResult.status === "done" || coreResult.status === "partial" || coreResult.status === "skipped",
              detail: coreResult.detail,
              status: coreResult.status
            };
          }
        });
        if (res?.detail) logStep("ok", `  ✓ 完成：${res.detail}`);
        if (coreResult && (coreResult.status === "failed" || coreResult.status === "timeout" || coreResult.status === "stopped" || coreResult.status === "skipped")) {
          finalStatus = coreResult.status;
          finalDetail = coreResult.detail || (coreResult.status === "skipped" ? "已正常跳过" : "核心脚本未成功结束");
          break;
        }
        if (coreResult && coreResult.status === "partial") {
          finalStatus = "partial";
          finalDetail = coreResult.detail || "核心脚本部分完成";
        }
      } catch (err) {
        const msg = err?.message || String(err);
        finalStatus = "failed";
        finalDetail = `步骤「${step.title}」执行失败：${msg}`;
        logStep("error", finalDetail);
        saveRunLogLines(run.id, ctx.lines);
        await monitorManager.raiseIncident({
          run,
          game,
          kind: "failed",
          severity: "error",
          detail: finalDetail,
          lines: ctx.lines.slice(-30).map((l) => `[${l.source}] ${l.text}`)
        });
        break;
      }
    }

    run.state = finalStatus === "done"
      ? "succeeded"
      : finalStatus === "partial"
        ? "partial"
        : finalStatus === "skipped"
          ? "skipped"
          : finalStatus === "stopped"
            ? "cancelled"
            : "failed";
    run.outcome = finalDetail;
    run.endedAt = Date.now();
    saveRunLogLines(run.id, ctx.lines);
    this._emitRunState(run);
    this._activeRuns.delete(runId);
    this._syncActiveIndicators();
    return this._finalizeGameResult(game, finalStatus, startTs, finalDetail, run.id);
  }

  async _runSingleGame(game, { mode = "single", taskTitle = "", retryOf = undefined, skipWorkflow = false } = {}) {
    if (!skipWorkflow) {
      const wf = getGameWorkflow(game.id);
      if (wf.enabled && (wf.steps || []).some((s) => s.enabled !== false)) {
        return this._runGameWorkflow(game, wf, { mode, taskTitle, retryOf });
      }
    }
    const startTs = Date.now();
    const runId = makeRunId();
    const resources = [];
    if (game.requireAdmin) resources.push("管理员");
    if (game.keepGameOpenAfterDone) resources.push(`保留 ${game.gameName || "游戏"} 开启`);

    const workingDir = this._resolveWorkingDir(game);
    let resolvedExeDisplay = path.join(game.dir || "", game.exe || "");
    try {
      resolvedExeDisplay = this._resolveExePath(game).filePath;
    } catch {}

    const run = {
      id: runId,
      scriptId: game.id,
      scriptName: game.name,
      taskId: mode === "pipeline" || mode === "plan" ? "daily-pipeline" : "daily-single",
      taskTitle: taskTitle || (mode === "pipeline" || mode === "plan" ? "日常巡航" : "单游戏委托"),
      params: {},
      state: "starting",
      outcome: undefined,
      startedAt: startTs,
      endedAt: undefined,
      command: [resolvedExeDisplay, ...(game.args || [])].filter(Boolean),
      resources,
      tags: [],
      warnings: game.preLaunchNote ? [game.preLaunchNote] : [],
      kind: "task",
      retryOf
    };

    const ctx = {
      run,
      lines: [],
      pid: null,
      child: null,
      gameId: game.id,
      stopRequested: false,
      abortController: new AbortController()
    };
    this._activeRuns.set(runId, ctx);
    this._syncActiveIndicators();
    this._emitRunState(run);

    this._log("info", `准备启动「${game.name}」(${game.exe})`, game.id);
    this._logToRun(ctx, "info", `准备启动「${game.name}」(${game.exe})`);
    if (game.preLaunchNote) {
      this._log("warn", `前置提醒：${game.preLaunchNote}`, game.id);
      this._logToRun(ctx, "warning", `前置提醒：${game.preLaunchNote}`);
    }

    const st = getGamesState();
    const gRef = st.games.find((g) => g.id === game.id);
    if (gRef) {
      gRef.lastRunStatus = "running";
      gRef.lastRunAt = startTs;
      saveGamesState(st);
    }

    // 启动前自检：无论目标游戏或脚本当前是否已开着/卡死，先干净清理旧实例再接管拉起
    await this._ensureCleanBeforeLaunch(game, ctx);

    // 启动前先快照全部已有候选日志文件的字节大小，确保只读本次启动后新写入的日志，绝不倒读历史旧日志
    const fileOffsets = this._snapshotLogOffsets(game, workingDir);

    let pid = null;
    try {
      pid = await this._launchDetachedProcess(game);
      ctx.pid = pid;
      run.state = "running";
      if (pid) run.resources = [...resources, `PID ${pid}`];
      this._syncActiveIndicators();
      this._emitRunState(run);
      this._log("info", `已拉起「${game.name}」进程 PID=${pid || "未知"}`, game.id);
      this._logToRun(ctx, "progress", `已拉起进程 PID=${pid || "未知"}，开始监控日志与进程状态`);
    } catch (err) {
      const msg = err?.message || String(err);
      this._log("error", `启动失败：${msg}`, game.id);
      this._logToRun(ctx, "error", `启动失败：${msg}`);
      run.state = "failed";
      run.outcome = msg;
      run.endedAt = Date.now();
      saveRunLogLines(run.id, ctx.lines);
      this._emitRunState(run);
      this._activeRuns.delete(runId);
      this._syncActiveIndicators();
      await monitorManager.raiseIncident({
        run,
        game,
        kind: "failed",
        severity: "error",
        detail: msg,
        lines: ctx.lines.map((l) => l.text)
      });
      return this._finalizeGameResult(game, "failed", startTs, msg, run.id);
    }

    const stallSec = monitorManager.getEffectiveStallSeconds(game);
    const maxWaitMs = stallSec > 0 ? stallSec * 1000 : 0;
    const doneRegexes = (game.donePatterns || []).map((p) => { try { return new RegExp(p); } catch { return null; } }).filter(Boolean);
    const errRegexes = (game.errorPatterns || []).map((p) => { try { return new RegExp(p); } catch { return null; } }).filter(Boolean);
    const skipRegexes = (game.skipPatterns || []).map((p) => { try { return new RegExp(p); } catch { return null; } }).filter(Boolean);
    const screenSkipRules = [
      ...(DEFAULT_SCREEN_SKIP_RULES[String(game.id || "").toLowerCase()] || []),
      ...(Array.isArray(game.screenSkipRules) ? game.screenSkipRules : [])
    ];
    const partialRegexes = [
      ...DEFAULT_PARTIAL_PATTERNS,
      ...(game.partialPatterns || []).map((p) => { try { return new RegExp(p); } catch { return null; } }).filter(Boolean)
    ];

    let lastActivityAt = Date.now();
    let maxQuietMs = 0;
    let sawScriptLog = false;
    let matchedDoneEver = false;
    let fatalErrorSnippet = "";
    let matchedSkipDetail = "";
    let raisedErrorIncident = false;
    let screenSkipLogHits = 0;
    let lastScreenSkipCheckAt = 0;
    const partialIssues = [];
    const seenPartialSet = new Set();
    const recentSigCounts = new Map();
    const recentSigRing = [];
    let status = "done";
    let detail = "进程已正常结束";
    let lastSaveAt = Date.now();

    const recordSigAndCheckSpam = (lineText) => {
      if (SPAM_PROGRESS_RE.test(lineText)) return true;
      const sig = normalizeLogSignature(lineText);
      if (!sig) return true;
      const cnt = (recentSigCounts.get(sig) || 0) + 1;
      recentSigCounts.set(sig, cnt);
      recentSigRing.push(sig);
      if (recentSigRing.length > 40) {
        const old = recentSigRing.shift();
        const prev = (recentSigCounts.get(old) || 1) - 1;
        if (prev <= 0) recentSigCounts.delete(old);
        else recentSigCounts.set(old, prev);
      }
      // 最近 40 行内同一模板重复出现超过 6 次视为原地打转/刷屏，不刷新有效进展计时
      return cnt > 6;
    };

    const pollNewLogs = async () => {
      const files = this._listCandidateLogFiles(game, workingDir);
      const now = Date.now();
      const batch = [];
      let batchMatchedDone = false;
      let batchMatchedErr = "";
      let batchHasMeaningfulProgress = false;

      for (const f of files) {
        const key = f.full.toLowerCase();
        const knownOffset = fileOffsets.has(key) ? fileOffsets.get(key) : null;
        // 未在启动快照里的新文件：只要 mtime 在本次启动之后，从 0 读起；已有文件仅在字节增长或轮转截断时读取
        let readFrom = 0;
        if (knownOffset === null) {
          if (f.mtimeMs < startTs - 1000) {
            fileOffsets.set(key, f.size);
            continue;
          }
          readFrom = 0;
        } else if (f.size < knownOffset) {
          // 文件被轮转清空重写
          readFrom = 0;
        } else if (f.size > knownOffset) {
          readFrom = knownOffset;
        } else {
          continue;
        }

        const { text, nextOffset } = this._readFileSlice(f.full, readFrom, 32768);
        fileOffsets.set(key, nextOffset);
        if (!text) continue;

        const rawLines = text
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean)
          .slice(-120);

        for (const lineText of rawLines) {
          sawScriptLog = true;
          const isSpam = recordSigAndCheckSpam(lineText);
          if (!isSpam) batchHasMeaningfulProgress = true;

          let lv = "info";
          if (skipRegexes.some((rx) => rx.test(lineText))) {
            lv = "info";
            if (!matchedSkipDetail) matchedSkipDetail = `日志命中正常跳过条件：${lineText.slice(0, 120)}`;
          } else if (errRegexes.some((rx) => rx.test(lineText))) {
            lv = "error";
            batchMatchedErr = lineText;
          } else {
            const isPartial = partialRegexes.some((rx) => rx.test(lineText));
            const isDone = doneRegexes.some((rx) => rx.test(lineText));
            if (isPartial) {
              lv = "warning";
              const cleanIssue = lineText.slice(0, 180);
              if (!seenPartialSet.has(cleanIssue)) {
                seenPartialSet.add(cleanIssue);
                partialIssues.push(cleanIssue);
              }
            }
            if (isDone) {
              if (!isPartial) lv = "done";
              batchMatchedDone = true;
            } else if (!isPartial && /warn|警告/i.test(lineText)) {
              lv = "warning";
            }
          }
          if (screenSkipRules.some((r) => r.logTriggerRe && r.logTriggerRe.test(lineText))) {
            screenSkipLogHits += 1;
          }
          batch.push({ at: now, source: f.name, text: lineText, level: lv });
        }
      }

      if (batch.length) {
        this._appendRunLines(ctx, batch);
        if (batchHasMeaningfulProgress) {
          if (sawScriptLog) maxQuietMs = Math.max(maxQuietMs, now - lastActivityAt);
          lastActivityAt = now;
        }
      }

      // 报错永远优先于完成信号：同一批同时出现错误与结束标志时，绝不判成功
      if (batchMatchedErr && batchMatchedErr !== fatalErrorSnippet) {
        fatalErrorSnippet = batchMatchedErr;
        raisedErrorIncident = true;
        this._log("warn", `「${game.name}」日志出现错误关键字：${batchMatchedErr.slice(0, 120)}`, game.id);
        saveRunLogLines(run.id, ctx.lines);
        await monitorManager.raiseIncident({
          run,
          game,
          kind: "error",
          severity: "error",
          detail: batchMatchedErr.slice(0, 260),
          lines: ctx.lines.slice(-30).map((l) => `[${l.source}] ${l.text}`)
        });
      }

      if (batchMatchedDone && !fatalErrorSnippet) {
        matchedDoneEver = true;
      }

      return { batchMatchedDone: batchMatchedDone && !fatalErrorSnippet, batchMatchedErr };
    };

    while (!this._stopRequested && !ctx.stopRequested) {
      const interrupted = await this._interruptibleSleep(4000, ctx);
      if (interrupted || this._stopRequested || ctx.stopRequested) {
        status = "stopped";
        detail = "用户手动停止";
        break;
      }

      const polled = await pollNewLogs();
      if (matchedSkipDetail) {
        status = "skipped";
        detail = matchedSkipDetail;
        this._log("info", `「${game.name}」${detail}（不计入异常，继续下一项）`, game.id);
        this._logToRun(ctx, "info", `${detail}（不计入异常）`);
        if (pid) { try { process.kill(pid); } catch {} }
        await this._cleanupGameProcesses(game, ctx, { phase: "post-skip" });
        break;
      }
      if (polled.batchMatchedDone) {
        const resEval = evaluateRunOutcome({
          matchedDone: true,
          fatalError: fatalErrorSnippet,
          partialIssues,
          hasDonePatterns: doneRegexes.length > 0,
          sawScriptLog,
          elapsedSec: (Date.now() - startTs) / 1000
        });
        status = resEval.status;
        detail = resEval.detail;
        if (status === "partial") {
          this._log("warn", `「${game.name}」${detail}`, game.id);
          this._logToRun(ctx, "warning", detail);
          saveRunLogLines(run.id, ctx.lines);
          await monitorManager.raiseIncident({
            run,
            game,
            kind: "warning",
            severity: "warning",
            detail,
            lines: ctx.lines.slice(-30).map((l) => `[${l.source}] ${l.text}`)
          });
        } else {
          this._log("ok", `「${game.name}」日志检测到完成标志，任务收尾成功`, game.id);
          this._logToRun(ctx, "ok", "日志检测到完成标志，任务收尾成功");
        }
        break;
      }

      if (Date.now() - lastSaveAt > 12000) {
        saveRunLogLines(run.id, ctx.lines);
        lastSaveAt = Date.now();
      }

      const alive = await this._isProcessAlive(pid, game.exe);
      if (!alive) {
        // 进程退出后再补扫最后一次增量日志，防止退出前最后半秒吐出的完成标志漏读
        await pollNewLogs();
        const elapsedSec = (Date.now() - startTs) / 1000;
        const resEval = evaluateRunOutcome({
          matchedDone: matchedDoneEver,
          fatalError: fatalErrorSnippet,
          partialIssues,
          hasDonePatterns: doneRegexes.length > 0,
          sawScriptLog,
          elapsedSec
        });
        status = resEval.status;
        detail = resEval.detail;

        if (status === "failed") {
          this._log("error", `「${game.name}」${detail}`, game.id);
          this._logToRun(ctx, "error", detail);
          saveRunLogLines(run.id, ctx.lines);
          if (!raisedErrorIncident) {
            await monitorManager.raiseIncident({
              run,
              game,
              kind: "failed",
              severity: "error",
              detail,
              lines: ctx.lines.slice(-30).map((l) => `[${l.source}] ${l.text}`)
            });
          }
        } else if (status === "partial") {
          this._log("warn", `「${game.name}」${detail}`, game.id);
          this._logToRun(ctx, "warning", detail);
          saveRunLogLines(run.id, ctx.lines);
          await monitorManager.raiseIncident({
            run,
            game,
            kind: "warning",
            severity: "warning",
            detail,
            lines: ctx.lines.slice(-30).map((l) => `[${l.source}] ${l.text}`)
          });
        } else {
          this._log("ok", `「${game.name}」${detail}`, game.id);
          this._logToRun(ctx, "ok", `「${game.name}」${detail}`);
        }
        break;
      }

      const runScreenSkipCheck = async (force = false) => {
        if (!screenSkipRules.length) return null;
        const nowCheck = Date.now();
        const silentSec = (nowCheck - lastActivityAt) / 1000;
        const elapsedSinceStart = (nowCheck - startTs) / 1000;
        const activeRules = screenSkipRules.filter((r) => {
          if (force) return true;
          const intervalMs = Math.max(10, Number(r.checkIntervalSec) || 20) * 1000;
          if (nowCheck - lastScreenSkipCheckAt < intervalMs) return false;
          const hitByLog = r.logTriggerRe && screenSkipLogHits >= (Number(r.minLogHits) || 2);
          const hitBySilent = silentSec >= (Number(r.minSilentSec) || 20) && elapsedSinceStart >= 15;
          return hitByLog || hitBySilent;
        });
        if (!activeRules.length) return null;
        lastScreenSkipCheckAt = nowCheck;
        const first = activeRules[0];
        const ocrRes = await captureAndRecognizeScreen({
          processNames: first.processNames || [],
          titleKeyword: first.windowTitleHint || "",
          timeoutMs: 10000
        });
        if (!ocrRes.ok || !ocrRes.compactText) return null;
        return matchScreenSkipRules(activeRules, ocrRes.compactText);
      };

      const skipHit = await runScreenSkipCheck(false);
      if (skipHit) {
        status = "skipped";
        detail = skipHit.detail;
        this._log("info", `「${game.name}」${detail}（非异常，直接继续下一项）`, game.id);
        this._logToRun(ctx, "info", `${detail}（正常跳过，不触发异常处理）`);
        if (pid) { try { process.kill(pid); } catch {} }
        await this._cleanupGameProcesses(game, ctx, { phase: "post-skip" });
        break;
      }

      if (maxWaitMs > 0 && Date.now() - lastActivityAt > maxWaitMs) {
        // 判定卡死前做最后一次画面正常跳过规则复查，防止封号弹窗刚弹出就被误报为卡住
        const finalSkipHit = await runScreenSkipCheck(true);
        if (finalSkipHit) {
          status = "skipped";
          detail = finalSkipHit.detail;
          this._log("info", `「${game.name}」${detail}（非异常，直接继续下一项）`, game.id);
          this._logToRun(ctx, "info", `${detail}（正常跳过，不触发异常处理）`);
          if (pid) { try { process.kill(pid); } catch {} }
          await this._cleanupGameProcesses(game, ctx, { phase: "post-skip" });
          break;
        }
        status = "timeout";
        detail = `超过 ${Math.round(maxWaitMs / 60000)} 分钟（${stallSec} 秒）无有效进展，疑似卡住`;
        this._log("error", `「${game.name}」${detail}`, game.id);
        this._logToRun(ctx, "error", detail);
        saveRunLogLines(run.id, ctx.lines);
        await monitorManager.raiseIncident({
          run,
          game,
          kind: "stalled",
          severity: "error",
          detail,
          lines: ctx.lines.slice(-30).map((l) => `[${l.source}] ${l.text}`)
        });
        break;
      }
    }

    if (game.keepGameOpenAfterDone && status !== "skipped") {
      this._log("info", `按规则保留「${game.gameName}」游戏主进程开启，不自动关闭`, game.id);
      this._logToRun(ctx, "info", `按规则保留「${game.gameName}」游戏主进程开启，不自动关闭`);
    }

    if (status === "done" && sawScriptLog && maxQuietMs >= 5000) {
      monitorManager.recordLearnedStall(game.id, maxQuietMs / 1000);
    }

    run.state = status === "done"
      ? "succeeded"
      : status === "partial"
        ? "partial"
        : status === "skipped"
          ? "skipped"
          : status === "stopped"
            ? "cancelled"
            : "failed";
    run.outcome = detail;
    run.endedAt = Date.now();
    if (status === "stopped") {
      run.halted = true;
      monitorManager.closeIncidentsForRun(run.id, "任务已手动停止");
    }
    saveRunLogLines(run.id, ctx.lines);
    this._emitRunState(run);
    this._activeRuns.delete(runId);
    this._syncActiveIndicators();

    return this._finalizeGameResult(game, status, startTs, detail, run.id);
  }

  _finalizeGameResult(game, status, startTs, detail, runId = null) {
    const durationSec = Math.round((Date.now() - startTs) / 1000);
    const st = getGamesState();
    const gRef = st.games.find((g) => g.id === game.id);
    if (gRef) {
      gRef.lastRunStatus = status;
      gRef.lastRunDetail = detail;
      gRef.lastRunDurationSec = durationSec;
      saveGamesState(st);
    }
    const res = {
      id: game.id,
      runId,
      name: game.name,
      status,
      durationSec,
      detail,
      finishedAt: Date.now()
    };
    this.state.results.push(res);
    this.emit("state", this.getSnapshot());
    return res;
  }

  async startSingle(gameId, { retryOf = undefined } = {}) {
    if (this.state.running) throw new Error("已有委托任务正在运行中");
    const st = getGamesState();
    const game = st.games.find((g) => g.id === gameId);
    if (!game) throw new Error(`未找到游戏: ${gameId}`);
    this._startStages([{ name: "单游戏委托", games: [game] }], { mode: "single", retryOf });
    return this.getSnapshot();
  }

  async retryRun(runId, fallbackScriptId = "") {
    const oldRun = listRunItems().find((r) => r.id === runId);
    const targetId = oldRun?.scriptId || fallbackScriptId;
    if (!targetId) throw new Error("未找到要重试的脚本");
    return this.startSingle(targetId, { retryOf: runId });
  }

  async startPipeline(customIds = null, opts = {}) {
    if (this.state.running) throw new Error("已有委托任务正在运行中");
    const st = getGamesState();
    const pipe = getPipelineState();
    const byId = new Map(st.games.map((g) => [g.id, g]));
    const disabled = new Set(pipe.disabled || []);
    const order = pipe.order || [];
    let ids = Array.isArray(customIds) && customIds.length
      ? customIds
      : [...order, ...st.games.map((g) => g.id).filter((id) => !order.includes(id))].filter((id) => !disabled.has(id));
    const excludeSet = new Set(Array.isArray(opts?.excludeIds) ? opts.excludeIds : []);
    if (excludeSet.size) ids = ids.filter((id) => !excludeSet.has(id));
    const games = ids.map((id) => byId.get(id)).filter(Boolean);
    if (!games.length) throw new Error("当前队列中没有已启用的游戏（请取消部分跳过勾选后再试）");
    const stages = games.map((g, idx) => ({ name: `阶段 ${idx + 1}`, games: [g] }));
    this._startStages(stages, {
      mode: "pipeline",
      planName: "全队列日常巡航",
      continueOnError: pipe.continueOnError !== false,
      notifyOnComplete: Boolean(pipe.notifyOnComplete),
      notifyOnError: Boolean(pipe.notifyOnError)
    });
    return this.getSnapshot();
  }

  async startPlan(plan, { trigger = "manual", startStageIndex = 0, excludeIds = [] } = {}) {
    if (this.state.running) throw new Error("已有委托任务正在运行中");
    const st = getGamesState();
    const byId = new Map(st.games.map((g) => [g.id, g]));
    const skipSet = new Set([
      ...(Array.isArray(plan?.disabledGameIds) ? plan.disabledGameIds : []),
      ...(Array.isArray(excludeIds) ? excludeIds : [])
    ]);
    const rawStages = (plan.stages || []).map((s, idx) => ({
      origIdx: idx,
      name: s.name || `阶段 ${idx + 1}`,
      games: (s.gameIds || []).filter((id) => !skipSet.has(id)).map((id) => byId.get(id)).filter(Boolean)
    }));
    const reqIdx = Math.max(0, Math.floor(Number(startStageIndex) || 0));
    if (reqIdx >= rawStages.length) {
      throw new Error(`起始阶段序号超出范围（共 ${rawStages.length} 个阶段）`);
    }
    const stages = rawStages.slice(reqIdx).filter((s) => s.games.length > 0);
    if (!stages.length) throw new Error(`方案「${plan.name}」从阶段 ${reqIdx + 1} 起没有已启用的脚本步骤（所选脚本均已被跳过）`);
    this._startStages(stages, {
      mode: "plan",
      planId: plan.id,
      planName: reqIdx > 0 ? `${plan.name}（从阶段 ${reqIdx + 1} 起）` : plan.name,
      trigger,
      continueOnError: plan.continueOnError !== false,
      notifyOnComplete: Boolean(plan.notifyOnComplete),
      notifyOnError: Boolean(plan.notifyOnError)
    });
    return this.getSnapshot();
  }

  _startStages(stages, opts = {}) {
    const {
      mode = "pipeline",
      planId = null,
      planName = "",
      trigger = "manual",
      retryOf = undefined,
      continueOnError = true,
      notifyOnComplete = true,
      notifyOnError = true
    } = opts;
    const flatGames = stages.flatMap((s) => s.games);
    this._stopRequested = false;
    this._skipWaitRequested = false;
    this.state = {
      running: true,
      mode,
      planId,
      planName,
      trigger,
      queue: flatGames.map((g) => ({ id: g.id, name: g.name })),
      currentIndex: 0,
      currentGameId: flatGames[0]?.id || null,
      currentGameIds: [],
      currentRunId: null,
      currentPid: null,
      waitingIntervention: null,
      startedAt: Date.now(),
      results: [],
      logs: []
    };
    const label = planName ? `方案「${planName}」` : (mode === "single" ? "单游戏委托" : "全队列巡航");
    this._log("info", `星辉委托板启动${trigger === "schedule" ? "（定时）" : ""} ${label}，共 ${stages.length} 个阶段 / ${flatGames.length} 项脚本`);

    (async () => {
      const initMonCfg = monitorManager.getSettings();
      monitorManager.setPipelineContext({
        active: stages.length > 1,
        maxWaitSec: initMonCfg.interventionWaitMaxSeconds || 300,
        cleanupOnFailure: initMonCfg.cleanupOnFailure !== false
      });
      try {
        for (let sIdx = 0; sIdx < stages.length; sIdx++) {
          if (this._stopRequested) break;
          const stage = stages[sIdx];
          this.state.currentIndex = sIdx;
          if (stage.games.length > 1) {
            this._log("info", `开始执行 ${stage.name}（并行 ${stage.games.length} 项：${stage.games.map((g) => g.name).join(" + ")}）`);
          }
          const results = await Promise.all(
            stage.games.map((g, gIdx) =>
              this._runSingleGame(g, {
                mode,
                taskTitle: planName ? `${planName} · ${stage.name}` : "",
                retryOf: sIdx === 0 && gIdx === 0 ? retryOf : undefined
              })
            )
          );
          const failedResults = results.filter((r) => r.status === "failed" || r.status === "timeout");
          const hasErr = failedResults.length > 0;
          const hasNextStage = sIdx < stages.length - 1;
          const monCfg = monitorManager.getSettings();

          // 防线 1：多阶段巡航中若已唤醒 Agent（act 模式），先暂停推进等其处理完，避免与下一游戏抢显卡/桌面焦点
          if (
            hasErr &&
            hasNextStage &&
            continueOnError &&
            !this._stopRequested &&
            monCfg.waitInterventionInPipeline !== false
          ) {
            const maxWaitSec = Math.max(60, Math.min(3600, Number(monCfg.interventionWaitMaxSeconds) || 900));
            const aName = getAgentDisplayName();
            for (const fr of failedResults) {
              if (this._stopRequested) break;
              const iv = monitorManager.getLatestInterventionForRun(fr.runId);
              if (!iv || iv.mode !== "act" || !iv.sessionId) continue;

              this._skipWaitRequested = false;
              this.state.waitingIntervention = {
                scriptId: fr.id,
                scriptName: fr.name,
                runId: fr.runId,
                incidentId: iv.incidentId,
                interventionId: iv.id,
                sessionId: iv.sessionId,
                startedAt: Date.now(),
                maxWaitSec
              };
              this._log(
                "warn",
                `巡航已暂停推进：正在等待 ${aName} 处理「${fr.name}」（上限 ${Math.max(1, Math.round(maxWaitSec / 60))} 分钟，可随时点「跳过等待」）`,
                fr.id
              );

              const waitRes = await waitConversationIdle(iv.sessionId, maxWaitSec * 1000, {
                shouldAbort: () => this._stopRequested || this._skipWaitRequested
              });
              this.state.waitingIntervention = null;

              if (this._stopRequested) {
                this._log("warn", "巡航已停止，结束异常干预等待", fr.id);
                break;
              }
              if (waitRes.reason === "aborted") {
                this._log("info", `已手动跳过「${fr.name}」的干预等待，准备清理并继续下一项`, fr.id);
                monitorManager.markInterventionSettled(iv.id, {
                  state: "taken-over",
                  summary: "用户已手动跳过等待并放行后续巡航"
                });
              } else if (waitRes.reason === "timeout") {
                this._log("warn", `等待 ${aName} 处理「${fr.name}」超过 ${Math.round(maxWaitSec / 60)} 分钟，自动放行后续巡航`, fr.id);
                monitorManager.markInterventionSettled(iv.id, {
                  state: "timeout",
                  summary: `超过 ${Math.round(maxWaitSec / 60)} 分钟等待上限，巡航已自动放行`
                });
              } else {
                this._log("ok", `${aName} 已结束「${fr.name}」异常处理（耗时 ${waitRes.elapsedSec}s），准备继续巡航`, fr.id);
                monitorManager.markInterventionSettled(iv.id, {
                  state: "resolved",
                  summary: `${aName} 已结束本次异常处理（耗时 ${waitRes.elapsedSec}s）`
                });
              }
              this.emit("state", this.getSnapshot());
            }
          }

          // 防线 2：出错/卡死后自动兜底清理本游戏残留客户端与脚本进程，防止大型游戏双开爆显存
          if (hasErr && !this._stopRequested && monCfg.cleanupOnFailure !== false) {
            const gameById = new Map(stage.games.map((g) => [g.id, g]));
            for (const fr of failedResults) {
              const gObj = gameById.get(fr.id);
              if (gObj) {
                await this._cleanupGameProcesses(gObj, null, { phase: "post-fail" });
              }
            }
          }

          if (hasErr && !continueOnError) {
            this._log("warn", "已设置遇错停止，中止后续阶段");
            break;
          }
        }
      } finally {
        monitorManager.setPipelineContext(null);
        this.state.waitingIntervention = null;
        this._skipWaitRequested = false;
      }

      const totalSec = Math.round((Date.now() - this.state.startedAt) / 1000);
      const summary = {
        mode,
        planId,
        planName,
        trigger,
        startedAt: this.state.startedAt,
        finishedAt: Date.now(),
        totalSec,
        results: [...this.state.results]
      };
      appendRunHistory(summary);

      const okCount = summary.results.filter((r) => r.status === "done").length;
      const partialCount = summary.results.filter((r) => r.status === "partial").length;
      const skippedCount = summary.results.filter((r) => r.status === "skipped").length;
      const badList = summary.results.filter((r) => r.status !== "done" && r.status !== "partial" && r.status !== "skipped");
      this._log(
        badList.length === 0 && partialCount === 0 ? "ok" : "warn",
        `${label}结束：完整完成 ${okCount}/${summary.results.length}${partialCount ? `，部分完成 ${partialCount}` : ""}${skippedCount ? `，正常跳过 ${skippedCount}` : ""}${badList.length ? `，失败/未完成 ${badList.length}` : ""}，耗时 ${totalSec}s`
      );

      if (planId) {
        try {
          savePlan({ id: planId, lastRunAt: Date.now(), lastRunStatus: badList.length === 0 && partialCount === 0 ? "done" : "failed" });
        } catch {}
      }

      this.state.running = false;
      this.state.currentGameId = null;
      this.state.currentGameIds = [];
      this.state.currentRunId = null;
      this.state.currentPid = null;
      this.emit("state", this.getSnapshot());

      const notify = getNotifyState();
      if (notify.enabled && ((badList.length === 0 && notifyOnComplete) || ((badList.length > 0 || partialCount > 0) && notifyOnError))) {
        const lines = [
          `【星辉委托板】${label}${trigger === "schedule" ? "（定时）" : ""}结束（耗时 ${Math.max(1, Math.round(totalSec / 60))} 分钟）`,
          `完整成功：${okCount}/${summary.results.length}${partialCount ? ` · 部分完成：${partialCount}` : ""}${skippedCount ? ` · 正常跳过：${skippedCount}` : ""}${badList.length ? ` · 失败：${badList.length}` : ""}`,
          ...summary.results.map((r) => `• ${r.name}: ${r.status === "done" ? "✅" : r.status === "partial" ? "⚠️ " + r.detail : r.status === "skipped" ? "⏭️ " + r.detail : "❌ " + r.detail}`)
        ];
        const sent = await sendQQNotify(lines.join("\n"));
        this._log(sent.ok ? "ok" : "warn", sent.ok ? "已通过 SnowLuma 推送完工播报至 QQ" : `QQ 播报未送达：${sent.error}`);
      }

      // 只要有完整完成、部分完成或正常跳过的任务，由 Agent 在固定总结会话中汇报明细与跳过原因
      const monSettings = monitorManager.getSettings();
      if (okCount + partialCount + skippedCount > 0 && monSettings.summarizeOnSuccess !== false) {
        try {
          const sumRes = await this._dispatchCompletionSummary({
            label,
            mode,
            trigger,
            totalSec,
            results: summary.results
          });
          if (sumRes.ok) {
            this._log(
              "ok",
              `已唤醒 ${getAgentDisplayName()} 在固定总结会话 #${String(sumRes.conversationId || "").slice(0, 8)} 中汇报本次完成明细${sumRes.reused ? "（续聊）" : "（新建）"}`
            );
          } else {
            this._log("warn", `任务总结会话未唤醒：${sumRes.error || "未知原因"}`);
          }
        } catch (err) {
          this._log("warn", `任务总结派发异常：${err?.message || err}`);
        }
      }
    })();
  }

  _extractKeyLogSnippet(runId, maxLines = 36) {
    const all = this.getLogsForRun(runId, 2000);
    if (!all.length) return [];
    const pickedIdx = new Set();
    const keyRe = /完成|成功|领取|收获|结束|finished|succeeded|done|已领取|理智|体力|信用|公招|基建|剿灭|日常|委派|邮件|签到|活跃|卡池|单抽|任务|账号|切换|阶段|summary/i;
    for (let i = 0; i < all.length; i++) {
      const l = all[i];
      if (!l || !l.text) continue;
      if (l.level === "done" || l.level === "progress" || l.level === "warning" || l.level === "error" || keyRe.test(l.text)) {
        pickedIdx.add(i);
      }
    }
    for (let i = Math.max(0, all.length - 18); i < all.length; i++) {
      pickedIdx.add(i);
    }
    const ordered = Array.from(pickedIdx).sort((a, b) => a - b);
    const trimmed = ordered.length > maxLines
      ? [...ordered.slice(0, 10), ...ordered.slice(-(maxLines - 10))]
      : ordered;
    return trimmed.map((idx) => {
      const l = all[idx];
      const t = l.at ? new Date(l.at).toLocaleTimeString("zh-CN", { hour12: false }) : "";
      const txt = String(l.text || "").replace(/\s+/g, " ").slice(0, 220);
      return `${t} [${l.source === "adg" ? "星辉委托板" : l.source}] ${txt}`;
    });
  }

  async _dispatchCompletionSummary({ label, mode = "single", trigger = "manual", totalSec = 0, results = [] }) {
    const gamesById = new Map((getGamesState().games || []).map((g) => [g.id, g]));
    const okItems = results.filter((r) => r.status === "done");
    const partialItems = results.filter((r) => r.status === "partial");
    const skippedItems = results.filter((r) => r.status === "skipped");
    const badItems = results.filter((r) => r.status !== "done" && r.status !== "partial" && r.status !== "skipped");
    const nowStr = new Date().toLocaleString("zh-CN", { hour12: false });

    const sections = results.map((r, idx) => {
      const g = gamesById.get(r.id);
      const snippet = r.runId ? this._extractKeyLogSnippet(r.runId, results.length > 3 ? 20 : 36) : [];
      const safeRunId = String(r.runId || "").replace(/[^a-zA-Z0-9._-]/g, "_");
      const logFile = safeRunId ? path.join(RUN_LOGS_DIR, `${safeRunId}.json`) : "";
      const durText = r.durationSec >= 60
        ? `${Math.floor(r.durationSec / 60)}分${r.durationSec % 60}秒`
        : `${r.durationSec || 0}秒`;
      const tag = r.status === "done"
        ? "✅ 完整成功"
        : r.status === "partial"
          ? "⚠️ 部分完成"
          : r.status === "skipped"
            ? "⏭️ 正常跳过（非异常）"
            : "❌ " + r.status;
      return [
        `### ${idx + 1}. ${r.name}（${tag} · 耗时 ${durText}）`,
        `- 结果说明：${r.detail || "已完成"}`,
        g?.dir ? `- 脚本目录：${g.dir}` : "",
        logFile && fs.existsSync(logFile) ? `- 运行日志快照：${logFile}` : "",
        snippet.length
          ? `- 关键日志摘录：\n\`\`\`\n${snippet.join("\n")}\n\`\`\``
          : `- 关键日志摘录：（本次未采集到脚本正文日志，如脚本有本地 logs/log 目录请速查今天最新日志确认明细）`
      ].filter(Boolean).join("\n");
    }).join("\n\n");

    const prompt = [
      `【星辉委托板 · 任务完成总结汇报】`,
      `- 完工时间：${nowStr}`,
      `- 委托类型：${label}${trigger === "schedule" ? "（定时触发）" : ""}`,
      `- 总体结果：完整成功 ${okItems.length}/${results.length} 项${partialItems.length ? `，部分完成 ${partialItems.length} 项` : ""}${skippedItems.length ? `，正常跳过 ${skippedItems.length} 项` : ""}${badItems.length ? `，失败/未完成 ${badItems.length} 项` : ""}，总耗时 ${totalSec >= 60 ? `${Math.floor(totalSec / 60)}分${totalSec % 60}秒` : `${totalSec}秒`}`,
      ``,
      `请根据下方运行记录和日志摘录，写一份清晰简洁的完工总结汇报：`,
      `1. 逐款列出**具体完成了哪些任务/领了什么奖励/跑了哪个账号**（以日志里真实记录的内容为准，不编造未出现的内容）；`,
      `2. 如果某款游戏运行日志摘录太少（例如只有启动/退出行），请顺手读取该脚本目录下今天最新的日志文件核对具体做了什么；如果确实没查到明细，如实说明；`,
      `3. 如有需要留意的小异常、跳过项或后续提醒，在末尾顺带提一句即可，整体简洁易读。`,
      ``,
      sections
    ].join("\n");

    const dispatched = await dispatchToAntigravity({
      title: "[星辉委托板] 日常任务完成总结汇报",
      prompt,
      scene: "summary",
      tags: ["星辉委托板", "任务总结"],
      sessionKey: "summary:daily",
      sessionScope: "summary",
      sessionLabel: "日常任务完成总结汇报",
      matchLabels: ["日常任务完成总结汇报", "任务完成总结", "任务总结汇报"]
    });

    if (dispatched.ok && dispatched.conversationId) {
      // 把总结会话 ID 回填到本次涉及的每条运行记录，便于在监控页一键跳转
      const allRuns = listRunItems();
      for (const r of results) {
        if (!r.runId) continue;
        const rec = allRuns.find((x) => x.id === r.runId);
        if (rec) {
          rec.summarySessionId = dispatched.conversationId;
          rec.summaryAt = Date.now();
          upsertRunItem(rec);
          this.emit("run", rec);
        }
      }
    }
    return dispatched;
  }

  async summarizeRunById(runId) {
    const rec = listRunItems().find((r) => r.id === runId);
    if (!rec) throw new Error("未找到该运行记录");
    const durationSec = rec.endedAt && rec.startedAt
      ? Math.max(0, Math.round((rec.endedAt - rec.startedAt) / 1000))
      : 0;
    const status = rec.state === "succeeded"
      ? "done"
      : rec.state === "partial"
        ? "partial"
        : rec.state === "skipped"
          ? "skipped"
          : rec.state === "cancelled"
            ? "stopped"
            : "failed";
    return this._dispatchCompletionSummary({
      label: `${rec.scriptName} · ${rec.taskTitle || "单游戏委托"}`,
      mode: "single",
      trigger: "manual",
      totalSec: durationSec,
      results: [{
        id: rec.scriptId,
        runId: rec.id,
        name: rec.scriptName,
        status,
        durationSec,
        detail: rec.outcome || (status === "done" ? "任务已完成" : "已结束")
      }]
    });
  }

  getLogsForRun(runId, limit = 500) {
    const active = this._activeRuns.get(runId);
    if (active) {
      const n = Math.max(1, Math.min(2000, Number(limit) || 500));
      return active.lines.slice(-n);
    }
    return getRunLogLines(runId, limit);
  }

  _extractRunPid(run) {
    const resources = Array.isArray(run?.resources) ? run.resources : [];
    for (const item of resources) {
      const m = /^PID\s+(\d+)$/i.exec(String(item || "").trim());
      if (m) {
        const pid = Number(m[1]);
        if (Number.isInteger(pid) && pid > 0) return pid;
      }
    }
    return null;
  }

  _isPidAlive(pid) {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    try {
      process.kill(pid, 0);
      return true;
    } catch (err) {
      return err?.code === "EPERM";
    }
  }

  /**
   * 整棵进程树强杀：Windows 下 taskkill /T /F 把 PowerShell/cmd 启动器及其所有子进程一并杀干净，
   * 失败再兜底 process.kill；非 Windows 直接 SIGKILL。pid 无效时静默返回。
   * 该方法挂在实例上，方便单测 stub，绝不在测试里真的执行 taskkill。
   */
  async _killProcessTree(pid) {
    if (!Number.isInteger(pid) || pid <= 0) return { ok: false, pid: null };
    if (process.platform === "win32") {
      try {
        await execFileAsync("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, timeout: 4000 });
        return { ok: true, pid };
      } catch {
        try {
          process.kill(pid);
          return { ok: true, pid };
        } catch {
          return { ok: false, pid };
        }
      }
    }
    try {
      process.kill(pid, "SIGKILL");
      return { ok: true, pid };
    } catch {
      return { ok: false, pid };
    }
  }

  /**
   * 脱离父子树的脚本进程兜底清理（如 MAA 的 RunMultiAccountMAA.ps1 用 Start-Process 拉起 MAA.exe）。
   * 仅针对脚本自身可执行文件（game.exe 的 basename 或 workingDir 下的脚本 exe），
   * 绝不误杀游戏本体，避免破坏 keepGameOpenAfterDone。
   */
  async _killDetachedScriptProcess(game) {
    if (!game || process.platform !== "win32") return { ok: false, killed: "" };
    const rawExe = String(game.exe || "").trim();
    if (!rawExe) return { ok: false, killed: "" };
    const base = path.basename(rawExe).replace(/'/g, "''");
    // 通用解释器/壳进程不按名字兜底，避免误杀
    if (GENERIC_PROCESS_BASES.has(path.basename(base, path.extname(base)).toLowerCase())) {
      return { ok: false, killed: "" };
    }
    let exePath = null;
    try {
      exePath = this._resolveExePath(game).filePath;
    } catch {}

    const wd = this._resolveWorkingDir(game);
    const ps = `
$killed = @()
$target = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
  $_.ProcessId -ne $PID -and $_.Name -ieq '${base}' -and (
    ([string]::IsNullOrWhiteSpace($_.ExecutablePath) -eq $false -and $_.ExecutablePath -ieq '${String(exePath || "").replace(/'/g, "''")}') -or
    ([string]::IsNullOrWhiteSpace($_.ExecutablePath) -eq $false -and $_.ExecutablePath -like '${String(wd).replace(/'/g, "''")}\\*')
  )
}
foreach ($p in $target) {
  try { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue; $killed += "$($p.Name)#$($p.ProcessId)" } catch {}
}
if ($killed.Count -gt 0) { Write-Output (($killed | Select-Object -Unique) -join ', ') }
`.trim();
    try {
      const { stdout } = await execFileAsync("powershell.exe", ["-NoProfile", "-Command", ps], { timeout: 6000, windowsHide: true });
      const killed = String(stdout || "").trim();
      return { ok: true, killed };
    } catch {
      return { ok: false, killed: "" };
    }
  }

  /** 可中断 sleep：ctx 被标记停止时立即返回 true，不再干等整个轮询周期 */
  _interruptibleSleep(ms, ctx = null) {
    return new Promise((resolve) => {
      if (ctx?.stopRequested || this._stopRequested) {
        resolve(true);
        return;
      }
      const onAbort = () => {
        cleanup();
        resolve(true);
      };
      const timer = setTimeout(() => {
        cleanup();
        resolve(false);
      }, Math.max(0, ms));
      const cleanup = () => {
        clearTimeout(timer);
        ctx?.abortController?.signal?.removeEventListener?.("abort", onAbort);
      };
      ctx?.abortController?.signal?.addEventListener?.("abort", onAbort, { once: true });
    });
  }

  /**
   * 对单个 run 的整棵进程树强杀 + 脱离树脚本兜底，并行执行并保证 1~2 秒内必定返回（绝不卡死接口）。
   */
  async _forceKillRunProcess(ctx) {
    if (!ctx) return;
    const game = (getGamesState().games || []).find((g) => g.id === ctx.gameId) || null;
    const pids = new Set();
    if (Number.isInteger(ctx.pid) && ctx.pid > 0) pids.add(ctx.pid);
    const childPid = ctx.child?.pid;
    if (Number.isInteger(childPid) && childPid > 0) pids.add(childPid);
    const tasks = [];
    for (const pid of pids) tasks.push(() => this._killProcessTree(pid));
    if (game) tasks.push(() => this._killDetachedScriptProcess(game));
    try {
      ctx.child?.kill("SIGKILL");
    } catch {}
    if (!tasks.length) return;
    await Promise.race([
      Promise.allSettled(tasks.map((fn) => Promise.resolve().then(fn).catch(() => null))),
      new Promise((r) => setTimeout(r, 2000))
    ]);
  }

  _guessRunEndedAt(run) {
    const fallback = Date.now();
    try {
      const safe = String(run?.id || "").replace(/[^a-zA-Z0-9._-]/g, "_");
      if (!safe) return fallback;
      const fp = path.join(RUN_LOGS_DIR, `${safe}.json`);
      if (fs.existsSync(fp)) {
        const mtime = Math.round(fs.statSync(fp).mtimeMs);
        if (mtime && (!run.startedAt || mtime >= run.startedAt)) return mtime;
      }
    } catch {}
    return fallback;
  }

  reconcileStaleRuns({ forceDeadOnly = true } = {}) {
    const items = listRunItems();
    const stillAliveScripts = new Set();
    let cleanedRuns = 0;

    for (const rec of items) {
      if (!rec) continue;
      const nonTerminal = !rec.endedAt || ["starting", "running", "stopping"].includes(rec.state);
      if (!nonTerminal) continue;
      if (this._activeRuns.has(rec.id)) {
        if (rec.scriptId) stillAliveScripts.add(rec.scriptId);
        continue;
      }
      const pid = this._extractRunPid(rec);
      if (forceDeadOnly && pid && this._isPidAlive(pid)) {
        if (rec.scriptId) stillAliveScripts.add(rec.scriptId);
        continue;
      }
      const updated = {
        ...rec,
        state: "cancelled",
        halted: true,
        endedAt: rec.endedAt || this._guessRunEndedAt(rec),
        outcome: rec.outcome || "进程已退出或面板已重载，已自动收口残留运行状态"
      };
      upsertRunItem(updated);
      try {
        monitorManager.closeIncidentsForRun(updated.id, "进程已退出，已自动收口");
      } catch {}
      this.emit("run-state", { ...updated });
      cleanedRuns += 1;
    }

    let cleanedGames = 0;
    const gState = getGamesState();
    let gamesDirty = false;
    for (const g of gState.games || []) {
      if (g.lastRunStatus !== "running") continue;
      const inMemory = Array.from(this._activeRuns.values()).some((x) => x.gameId === g.id);
      if (inMemory || stillAliveScripts.has(g.id)) continue;
      g.lastRunStatus = "stopped";
      if (!g.lastRunDetail || g.lastRunDetail === "运行中") {
        g.lastRunDetail = "进程已退出或面板已重载，已自动收口";
      }
      gamesDirty = true;
      cleanedGames += 1;
    }
    if (gamesDirty) saveGamesState(gState);
    return { cleanedRuns, cleanedGames };
  }

  async stopRun(runId) {
    const ctx = this._activeRuns.get(runId);
    if (ctx) {
      ctx.stopRequested = true;
      ctx.run.state = "stopping";
      this._logToRun(ctx, "warning", "已收到停止指令，正在收尾当前脚本...");
      this._emitRunState(ctx.run);
      // 立刻唤醒正在 _interruptibleSleep 中等待的轮询，并行强杀整棵进程树，1~2 秒内必定返回
      try { ctx.abortController?.abort(); } catch {}
      await this._forceKillRunProcess(ctx);
      return this.getSnapshot();
    }
    const orphan = listRunItems().find(
      (r) => r.id === runId && (!r.endedAt || ["starting", "running", "stopping"].includes(r.state))
    );
    if (orphan) {
      const pid = this._extractRunPid(orphan);
      if (pid && this._isPidAlive(pid)) {
        await this._killProcessTree(pid);
      }
      const updated = {
        ...orphan,
        state: "cancelled",
        halted: true,
        endedAt: Date.now(),
        outcome: "已手动停止（清理残留运行状态）"
      };
      upsertRunItem(updated);
      try {
        monitorManager.closeIncidentsForRun(updated.id, "任务已手动停止");
      } catch {}
      const gState = getGamesState();
      const gRef = (gState.games || []).find((g) => g.id === orphan.scriptId);
      if (gRef && gRef.lastRunStatus === "running") {
        gRef.lastRunStatus = "stopped";
        gRef.lastRunDetail = "已手动停止（清理残留运行状态）";
        saveGamesState(gState);
      }
      this.emit("run-state", { ...updated });
      return this.getSnapshot();
    }
    return this.stop();
  }

  skipInterventionWait() {
    if (!this.state.waitingIntervention) return this.getSnapshot();
    this._skipWaitRequested = true;
    this._log("info", `收到跳过等待指令，即将放行后续巡航`, this.state.waitingIntervention.scriptId);
    return this.getSnapshot();
  }

  async stop() {
    this._stopRequested = true;
    this._skipWaitRequested = true;
    this.state.waitingIntervention = null;
    this._log("warn", "已收到停止指令，正在收尾全部运行中的任务...");
    const ctxList = Array.from(this._activeRuns.values());
    for (const ctx of ctxList) {
      ctx.stopRequested = true;
      ctx.run.state = "stopping";
      this._logToRun(ctx, "warning", "已收到停止指令，正在收尾当前任务...");
      this._emitRunState(ctx.run);
      try { ctx.abortController?.abort(); } catch {}
    }
    // 并行强杀全部运行中任务的进程树，整体 1~2 秒内必定返回
    await Promise.allSettled(ctxList.map((ctx) => this._forceKillRunProcess(ctx)));
    return this.getSnapshot();
  }
}

export const questRunner = new QuestRunner();
