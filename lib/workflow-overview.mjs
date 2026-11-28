// 星辉委托板 · 一键巡航全景透视与当前配置反推引擎
// 将用户当前实际运行着的全部配置（启动前进程清理守卫 + 外置 .ps1/.bat 包装脚本摘要 + 核心启动命令与判定规则）
// 映射为透明可视化步骤，并支持一键「接管转自定义」直接编辑。
import fs from "node:fs";
import path from "node:path";
import { getGameWorkflow, describeStepImplementation, listTemplates } from "./workflow-engine.mjs";

function readTextSafe(fp, maxBytes = 8000) {
  try {
    if (!fp || !fs.existsSync(fp)) return "";
    return fs.readFileSync(fp, "utf8").slice(0, maxBytes);
  } catch {
    return "";
  }
}

function findWrapperScript(game) {
  const args = Array.isArray(game?.args) ? game.args : [];
  const hit = args.find((a) => /\.(ps1|bat|cmd|py)$/i.test(String(a || "")));
  if (!hit) return "";
  if (path.isAbsolute(hit)) return fs.existsSync(hit) ? hit : "";
  const base = game?.workingDir
    ? (path.isAbsolute(game.workingDir) ? game.workingDir : path.join(game.dir || "", game.workingDir))
    : (game?.dir || "");
  const full = path.join(base, hit);
  return fs.existsSync(full) ? full : "";
}

function extractWrapperMeta(scriptPath) {
  if (!scriptPath) return null;
  const name = path.basename(scriptPath);
  const src = readTextSafe(scriptPath);
  const synM = src.match(/\.SYNOPSIS\s*\r?\n([\s\S]*?)(?=\r?\n\s*\.[A-Z]+|\r?\n\s*#>)/i);
  const descM = src.match(/\.DESCRIPTION\s*\r?\n([\s\S]*?)(?=\r?\n\s*\.[A-Z]+|\r?\n\s*#>)/i);
  const parts = [];
  if (synM) parts.push(synM[1].trim());
  if (descM) parts.push(descM[1].replace(/\s+/g, " ").trim().slice(0, 180));
  return {
    wrapperName: name,
    wrapperSummary: parts.length ? `外置脚本 ${name}：${parts.join(" — ")}` : `外置包装脚本：${name}`
  };
}

function makeBuiltinStep(idx, type, title, params, extra = {}) {
  return {
    id: `builtin_${idx}_${type}`,
    type,
    title,
    enabled: true,
    params,
    ...extra
  };
}

export function buildEffectiveWorkflowForGame(game, cleanupRule = null, tplMap = null) {
  if (!game) return null;
  const templatesMap = tplMap || new Map(listTemplates().map((t) => [t.id, t]));
  const custom = getGameWorkflow(game.id);
  const cleanupDesc = cleanupRule
    ? [
        ...(cleanupRule.names || []).map((n) => `进程 ${n}`),
        ...(cleanupRule.pathHints || []).map((p) => `路径含「${p}」的残留实例`)
      ].join(" / ")
    : "";

  const builtinSteps = [];
  if (cleanupRule && ((cleanupRule.names || []).length || (cleanupRule.pathHints || []).length)) {
    const procList = (cleanupRule.names || []).map((n) => (n.endsWith(".exe") ? n : `${n}.exe`)).join(", ");
    builtinSteps.push(
      makeBuiltinStep(0, "win_kill_process", `启动前残留清理守卫（${cleanupDesc}）`, {
        processNames: procList || (cleanupRule.pathHints || []).join(", "),
        ignoreMissing: true
      }, { originTag: "runner 内置守卫" })
    );
  }

  const wrapperPath = findWrapperScript(game);
  const wrapperInfo = extractWrapperMeta(wrapperPath);

  builtinSteps.push(
    makeBuiltinStep(
      1,
      "run_core_script",
      wrapperInfo ? `运行包装脚本：${wrapperInfo.wrapperName}` : `启动核心脚本：${game.exe || "默认主程序"}`,
      {
        exeOverride: "",
        argsOverride: "",
        note: game.preLaunchNote || "按脚本库配置拉起主脚本并监控实时日志"
      },
      { originTag: wrapperInfo ? wrapperInfo.wrapperName : "脚本库默认配置" }
    )
  );

  const builtinWithImpl = builtinSteps.map((s) => ({
    ...s,
    implText: describeStepImplementation(s, game, templatesMap)
  }));

  const isCustomActive = Boolean(custom.enabled && (custom.steps || []).some((s) => s.enabled !== false));
  const customWithImpl = (custom.steps || []).map((s) => ({
    ...s,
    implText: describeStepImplementation(s, game, templatesMap)
  }));

  const activeSteps = isCustomActive ? customWithImpl : builtinWithImpl;

  return {
    gameId: game.id,
    mode: isCustomActive ? "custom" : "builtin",
    modeLabel: isCustomActive
      ? "✨ 已启用自定义积木流程"
      : wrapperInfo
        ? `⚙️ 当前运行：包装脚本 (${wrapperInfo.wrapperName})`
        : "⚙️ 当前运行：内置清理 + 核心脚本",
    cleanupRule: cleanupRule || null,
    cleanupDesc,
    wrapperName: wrapperInfo?.wrapperName || "",
    wrapperSummary: wrapperInfo?.wrapperSummary || "",
    accounts: [],
    activeSteps,
    builtinSteps: builtinWithImpl,
    customEnabled: Boolean(custom.enabled),
    customStepCount: customWithImpl.length,
    guards: {
      inputMode: game.inputMode || "desktop",
      requireAdmin: Boolean(game.requireAdmin),
      runLast: Boolean(game.runLast),
      keepGameOpenAfterDone: Boolean(game.keepGameOpenAfterDone),
      stallMinutes: Number(game.stallMinutes) || 15,
      donePatterns: Array.isArray(game.donePatterns) ? game.donePatterns : [],
      errorPatterns: Array.isArray(game.errorPatterns) ? game.errorPatterns : [],
      preLaunchNote: String(game.preLaunchNote || "")
    }
  };
}

export function buildAllEffectiveWorkflows(games = [], cleanupMap = {}) {
  const tplMap = new Map(listTemplates().map((t) => [t.id, t]));
  const byGame = {};
  for (const g of games) {
    byGame[g.id] = buildEffectiveWorkflowForGame(g, cleanupMap[g.id] || null, tplMap);
  }
  return byGame;
}
