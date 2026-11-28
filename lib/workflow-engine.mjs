import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { DATA_DIR, readJson, writeJsonAtomic, ensureDataDir } from "./store.mjs";
import { sendQQNotify } from "./snowluma.mjs";
import { ACTION_CATEGORIES, ACTION_CATALOG, WORKFLOW_PRESETS } from "./workflow-templates.mjs";

const execFileAsync = promisify(execFile);

export const WORKFLOWS_FILE = path.join(DATA_DIR, "workflows.json");
export const TEMPLATES_DIR = path.join(DATA_DIR, "templates");
export const TEMPLATES_INDEX = path.join(TEMPLATES_DIR, "index.json");

function makeId(prefix = "st") {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function psQuote(s) {
  return `'${String(s ?? "").replace(/'/g, "''")}'`;
}

// ==================== 1. 流程与预设持久化 ====================
export function getWorkflowsState() {
  const st = readJson(WORKFLOWS_FILE, () => ({ version: 1, byGame: {}, customPresets: [], presetOverrides: {}, hiddenPresetIds: [] }));
  if (!st.byGame || typeof st.byGame !== "object") st.byGame = {};
  if (!Array.isArray(st.customPresets)) st.customPresets = [];
  if (!st.presetOverrides || typeof st.presetOverrides !== "object") st.presetOverrides = {};
  if (!Array.isArray(st.hiddenPresetIds)) st.hiddenPresetIds = [];
  return st;
}

function normalizeStepsList(rawSteps = []) {
  return (Array.isArray(rawSteps) ? rawSteps : []).map((s) => ({
    id: String(s.id || makeId("st")),
    type: String(s.type || "ctrl_sleep"),
    title: String(s.title || "").trim() || (ACTION_CATALOG.find((c) => c.type === s.type)?.name || s.type),
    enabled: s.enabled !== false,
    params: s.params && typeof s.params === "object" ? s.params : {}
  }));
}

export function listAllPresets() {
  const st = getWorkflowsState();
  const hidden = new Set(st.hiddenPresetIds || []);
  const out = [];
  for (const bp of WORKFLOW_PRESETS) {
    if (hidden.has(bp.id)) continue;
    const ov = st.presetOverrides?.[bp.id];
    if (ov && typeof ov === "object") {
      out.push({
        ...bp,
        ...ov,
        id: bp.id,
        isBuiltin: true,
        isModified: true,
        steps: normalizeStepsList(ov.steps || bp.steps)
      });
    } else {
      out.push({
        ...bp,
        isBuiltin: true,
        isModified: false,
        steps: normalizeStepsList(bp.steps)
      });
    }
  }
  for (const cp of st.customPresets || []) {
    if (!cp || !cp.id) continue;
    out.push({
      ...cp,
      isBuiltin: false,
      isModified: false,
      steps: normalizeStepsList(cp.steps)
    });
  }
  return out;
}

export function saveWorkflowPreset(payload = {}) {
  const st = getWorkflowsState();
  const rawId = String(payload.id || "").trim();
  const isBuiltin = Boolean(rawId && WORKFLOW_PRESETS.some((p) => p.id === rawId));
  const id = rawId || makeId("preset");
  const tags = Array.isArray(payload.tags)
    ? payload.tags.map((t) => String(t || "").trim()).filter(Boolean)
    : String(payload.tags || "").split(/[,，、\s]+/).map((t) => t.trim()).filter(Boolean);
  const clean = {
    id,
    name: String(payload.name || "").trim() || "未命名预设",
    badge: String(payload.badge || "").trim() || (isBuiltin ? "自定义修改" : "自建预设"),
    tags,
    description: String(payload.description || "").trim(),
    steps: normalizeStepsList(payload.steps),
    updatedAt: Date.now()
  };

  if (isBuiltin) {
    st.presetOverrides[id] = clean;
    st.hiddenPresetIds = (st.hiddenPresetIds || []).filter((x) => x !== id);
  } else {
    const idx = st.customPresets.findIndex((p) => p.id === id);
    if (idx >= 0) st.customPresets[idx] = clean;
    else st.customPresets.unshift(clean);
  }
  st.version = 1;
  writeJsonAtomic(WORKFLOWS_FILE, st);
  return { preset: clean, presets: listAllPresets() };
}

export function deleteWorkflowPreset(id) {
  const cleanId = String(id || "").trim();
  if (!cleanId) throw new Error("缺少预设 ID");
  const st = getWorkflowsState();
  const isBuiltin = WORKFLOW_PRESETS.some((p) => p.id === cleanId);
  if (isBuiltin) {
    delete st.presetOverrides[cleanId];
    if (!st.hiddenPresetIds.includes(cleanId)) st.hiddenPresetIds.push(cleanId);
  } else {
    st.customPresets = (st.customPresets || []).filter((p) => p.id !== cleanId);
  }
  writeJsonAtomic(WORKFLOWS_FILE, st);
  return { deleted: cleanId, presets: listAllPresets() };
}

export function resetBuiltinPresets(id = "") {
  const st = getWorkflowsState();
  const cleanId = String(id || "").trim();
  if (cleanId) {
    delete st.presetOverrides[cleanId];
    st.hiddenPresetIds = (st.hiddenPresetIds || []).filter((x) => x !== cleanId);
  } else {
    st.presetOverrides = {};
    st.hiddenPresetIds = [];
  }
  writeJsonAtomic(WORKFLOWS_FILE, st);
  return { presets: listAllPresets() };
}

export function getGameWorkflow(gameId) {
  const st = getWorkflowsState();
  const wf = st.byGame[gameId];
  if (wf && typeof wf === "object") {
    return {
      gameId,
      enabled: Boolean(wf.enabled),
      description: String(wf.description || ""),
      updatedAt: Number(wf.updatedAt) || 0,
      steps: Array.isArray(wf.steps) ? wf.steps : []
    };
  }
  return {
    gameId,
    enabled: false,
    description: "",
    updatedAt: 0,
    steps: []
  };
}

export function saveGameWorkflow(gameId, payload = {}) {
  if (!gameId) throw new Error("缺少游戏 ID");
  const st = getWorkflowsState();
  const prev = getGameWorkflow(gameId);
  const rawSteps = Array.isArray(payload.steps) ? payload.steps : prev.steps;
  const cleanSteps = rawSteps.map((s) => ({
    id: String(s.id || makeId("st")),
    type: String(s.type || "ctrl_sleep"),
    title: String(s.title || "").trim() || (ACTION_CATALOG.find((c) => c.type === s.type)?.name || s.type),
    enabled: s.enabled !== false,
    params: s.params && typeof s.params === "object" ? s.params : {}
  }));
  const next = {
    gameId,
    enabled: payload.enabled !== undefined ? Boolean(payload.enabled) : prev.enabled,
    description: payload.description !== undefined ? String(payload.description || "").trim() : prev.description,
    updatedAt: Date.now(),
    steps: cleanSteps
  };
  st.version = 1;
  st.byGame[gameId] = next;
  writeJsonAtomic(WORKFLOWS_FILE, st);
  return next;
}

export function getWorkflowStudioMeta() {
  const st = getWorkflowsState();
  const hasBuiltinChanges = Object.keys(st.presetOverrides || {}).length > 0 || (st.hiddenPresetIds || []).length > 0;
  return {
    categories: ACTION_CATEGORIES,
    catalog: ACTION_CATALOG,
    presets: listAllPresets(),
    hasBuiltinPresetChanges: hasBuiltinChanges
  };
}

// ==================== 2. 透明展示「底层如何实现」 ====================
export function describeStepImplementation(step, game = null, templatesMap = new Map()) {
  const p = step?.params || {};
  switch (step?.type) {
    case "adb_launch_mumu":
      return `${p.mumuManager || "MuMuManager.exe"} control -v ${p.vmIndex ?? 1} launch（等待 ${p.waitSeconds ?? 12}s）`;
    case "adb_wait":
      return `${p.adbExe || "adb"} connect ${p.addr || "127.0.0.1:16384"} && 轮询 get-state == device（超时 ${p.timeoutSec ?? 45}s）`;
    case "adb_stop_app":
      return `adb -s ${p.addr || ""} shell am force-stop [${p.packages || ""}]`;
    case "adb_start_app":
      return `adb -s ${p.addr || ""} shell monkey -p ${p.pkg || ""} -c android.intent.category.LAUNCHER 1（等待 ${p.waitSeconds ?? 18}s）`;
    case "adb_tap_ratio":
      return `读取 wm size 乘以 (${p.xRatio ?? 0.5}, ${p.yRatio ?? 0.5}) -> adb input tap × ${p.repeat ?? 1} 轮（间隔 ${p.intervalSec ?? 2.5}s）`;
    case "adb_keyevent":
      return `adb -s ${p.addr || ""} shell input keyevent ${p.keycode || "4"}`;
    case "win_kill_process":
      return `Stop-Process -Name [${p.processNames || ""}] -Force`;
    case "win_launch":
      return `Start-Process "${p.filePath || ""}" ${p.args ? `参数: ${p.args}` : ""}（${p.waitForExit ? "阻塞等待退出" : `后台拉起后等 ${p.waitAfterSec ?? 3}s`}）`;
    case "win_focus":
      return `Win32 FindWindow / ShowWindow + SetForegroundWindow 匹配标题「${p.titleKeyword || ""}」`;
    case "win_shell":
      return `powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "${String(p.script || "").replace(/\s+/g, " ").slice(0, 90)}"`;
    case "mouse_click_ratio":
      return `Win32 SetCursorPos + mouse_event (${p.button || "left"}) 于 ${p.titleKeyword ? `窗口「${p.titleKeyword}」` : "主屏幕"} (${p.xRatio ?? 0.5}, ${p.yRatio ?? 0.5}) × ${p.repeat ?? 1}`;
    case "mouse_click_abs":
      return `Win32 SetCursorPos(${p.x ?? 0}, ${p.y ?? 0}) + mouse_event (${p.button || "left"})`;
    case "key_press":
      return `System.Windows.Forms.SendKeys::SendWait("${p.keys || ""}") × ${p.repeat ?? 1}`;
    case "visual_find_click": {
      const tpl = templatesMap.get(p.templateId);
      return `截屏模板匹配「${tpl?.name || p.templateId || "未选模板"}」(阈值 >= ${p.threshold ?? 0.85}, 超时 ${p.timeoutSec ?? 12}s) -> Win32 点击中心 (${p.offsetX || 0}, ${p.offsetY || 0})`;
    }
    case "visual_wait_template": {
      const tpl = templatesMap.get(p.templateId);
      return `每 0.8s 截屏匹配「${tpl?.name || p.templateId || "未选模板"}」(阈值 >= ${p.threshold ?? 0.85}, 超时 ${p.timeoutSec ?? 30}s)`;
    }
    case "ctrl_sleep":
      return `await sleep(${Number(p.seconds) || 1}s)${p.reason ? ` — ${p.reason}` : ""}`;
    case "run_core_script": {
      const exe = p.exeOverride || game?.exe || "(默认 exe)";
      const args = p.argsOverride || (Array.isArray(game?.args) ? game.args.join(" ") : "");
      return `星辉原生运行器启动: ${exe}${args ? " " + args : ""} + 实时日志监控/异常干预`;
    }
    case "notify_qq":
      return `SnowLuma OneBot HTTP -> sendQQNotify("${String(p.message || "").slice(0, 50)}")`;
    case "log_note":
      return `写入运行监控日志：${String(p.text || "").slice(0, 60)}`;
    default:
      return JSON.stringify(p);
  }
}

// ==================== 3. 截图特征模板管理（零依赖 Windows .NET 截屏 + 模板匹配） ====================
function readTemplatesIndex() {
  ensureDataDir();
  fs.mkdirSync(TEMPLATES_DIR, { recursive: true });
  const data = readJson(TEMPLATES_INDEX, () => ({ version: 1, items: [] }));
  if (!Array.isArray(data.items)) data.items = [];
  return data;
}

export function listTemplates(gameId = "") {
  const idx = readTemplatesIndex();
  const valid = idx.items.filter((it) => fs.existsSync(path.join(TEMPLATES_DIR, it.fileName || "")));
  return gameId ? valid.filter((it) => !it.gameId || it.gameId === gameId) : valid;
}

export function getTemplateImagePath(id) {
  const idx = readTemplatesIndex();
  const hit = idx.items.find((x) => x.id === id);
  if (!hit) return null;
  const full = path.join(TEMPLATES_DIR, hit.fileName);
  return fs.existsSync(full) ? full : null;
}

export function saveTemplateFromDataUrl({ name = "", category = "通用", gameId = "", dataUrl = "", width = 0, height = 0 } = {}) {
  const cleanName = String(name || "").trim() || `模板_${new Date().toLocaleTimeString("zh-CN", { hour12: false }).replace(/:/g, "")}`;
  const raw = String(dataUrl || "");
  const m = raw.match(/^data:image\/png;base64,(.+)$/i);
  if (!m) throw new Error("模板图片必须为 PNG Base64 数据");

  const idx = readTemplatesIndex();
  const id = makeId("tpl");
  const fileName = `${id}.png`;
  fs.writeFileSync(path.join(TEMPLATES_DIR, fileName), Buffer.from(m[1], "base64"));

  const item = {
    id,
    name: cleanName,
    category: String(category || "通用").trim() || "通用",
    gameId: String(gameId || "").trim(),
    fileName,
    width: Number(width) || 0,
    height: Number(height) || 0,
    createdAt: Date.now()
  };
  idx.items.unshift(item);
  writeJsonAtomic(TEMPLATES_INDEX, idx);
  return item;
}

export function deleteTemplate(id) {
  const idx = readTemplatesIndex();
  const hit = idx.items.find((x) => x.id === id);
  if (hit) {
    try { fs.unlinkSync(path.join(TEMPLATES_DIR, hit.fileName)); } catch {}
  }
  idx.items = idx.items.filter((x) => x.id !== id);
  writeJsonAtomic(TEMPLATES_INDEX, idx);
  return { ok: true, id };
}

export async function captureScreenBase64() {
  ensureDataDir();
  const tmpPng = path.join(DATA_DIR, `_cap_${process.pid}_${Date.now()}.png`);
  const ps = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$bmp = New-Object System.Drawing.Bitmap($bounds.Width, $bounds.Height)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
$bmp.Save(${psQuote(tmpPng)}, [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()
Write-Output "$($bounds.Width)x$($bounds.Height)"
`;
  try {
    const { stdout } = await execFileAsync("powershell.exe", ["-NoProfile", "-Command", ps], { timeout: 15000, windowsHide: true });
    const [w, h] = String(stdout || "").trim().split("x").map(Number);
    const buf = fs.readFileSync(tmpPng);
    return {
      ok: true,
      width: w || 1920,
      height: h || 1080,
      dataUrl: `data:image/png;base64,${buf.toString("base64")}`
    };
  } finally {
    try { fs.unlinkSync(tmpPng); } catch {}
  }
}

// 纯 Windows .NET LockBits 零依赖高速模板匹配（粗搜 stride=4 + 局部精确精搜）
export async function matchTemplateOnScreen(templateId, { threshold = 0.85 } = {}) {
  const tplPath = getTemplateImagePath(templateId);
  if (!tplPath) throw new Error(`未找到模板文件：${templateId}`);
  const t0 = Date.now();
  const ps = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$code = @"
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

public static class SqTemplateMatcher {
  public static string Find(string tplPath, double threshold) {
    var bounds = System.Windows.Forms.Screen.PrimaryScreen.Bounds;
    using (var screen = new Bitmap(bounds.Width, bounds.Height, PixelFormat.Format24bppRgb))
    using (var g = Graphics.FromImage(screen))
    using (var rawTpl = new Bitmap(tplPath))
    using (var tpl = rawTpl.Clone(new Rectangle(0, 0, rawTpl.Width, rawTpl.Height), PixelFormat.Format24bppRgb)) {
      g.CopyFromScreen(bounds.Location, Point.Empty, bounds.Size);
      int sw = screen.Width, sh = screen.Height;
      int tw = tpl.Width, th = tpl.Height;
      if (tw < 4 || th < 4 || tw > sw || th > sh) return "0|0|0|0|0|0";

      var sData = screen.LockBits(new Rectangle(0, 0, sw, sh), ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
      var tData = tpl.LockBits(new Rectangle(0, 0, tw, th), ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
      try {
        int sStride = sData.Stride, tStride = tData.Stride;
        byte[] sBuf = new byte[Math.Abs(sStride) * sh];
        byte[] tBuf = new byte[Math.Abs(tStride) * th];
        Marshal.Copy(sData.Scan0, sBuf, 0, sBuf.Length);
        Marshal.Copy(tData.Scan0, tBuf, 0, tBuf.Length);

        int stepT = Math.Max(2, Math.Min(tw, th) / 14);
        int coarse = 4;
        double bestScore = -1.0;
        int bestX = 0, bestY = 0;

        for (int y = 0; y <= sh - th; y += coarse) {
          for (int x = 0; x <= sw - tw; x += coarse) {
            long diff = 0;
            int cnt = 0;
            for (int ty = 0; ty < th; ty += stepT) {
              int sRow = (y + ty) * sStride;
              int tRow = ty * tStride;
              for (int tx = 0; tx < tw; tx += stepT) {
                int si = sRow + (x + tx) * 3;
                int ti = tRow + tx * 3;
                diff += Math.Abs(sBuf[si] - tBuf[ti]) + Math.Abs(sBuf[si + 1] - tBuf[ti + 1]) + Math.Abs(sBuf[si + 2] - tBuf[ti + 2]);
                cnt++;
              }
            }
            double sc = 1.0 - (diff / (cnt * 765.0));
            if (sc > bestScore) { bestScore = sc; bestX = x; bestY = y; }
          }
        }

        // 在最佳候选附近做像素级精细搜索
        int rx0 = Math.Max(0, bestX - 6), rx1 = Math.Min(sw - tw, bestX + 6);
        int ry0 = Math.Max(0, bestY - 6), ry1 = Math.Min(sh - th, bestY + 6);
        int fineStep = Math.Max(1, Math.Min(tw, th) / 28);
        double fineBest = -1.0;
        int fx = bestX, fy = bestY;
        for (int y = ry0; y <= ry1; y++) {
          for (int x = rx0; x <= rx1; x++) {
            long diff = 0;
            int cnt = 0;
            for (int ty = 0; ty < th; ty += fineStep) {
              int sRow = (y + ty) * sStride;
              int tRow = ty * tStride;
              for (int tx = 0; tx < tw; tx += fineStep) {
                int si = sRow + (x + tx) * 3;
                int ti = tRow + tx * 3;
                diff += Math.Abs(sBuf[si] - tBuf[ti]) + Math.Abs(sBuf[si + 1] - tBuf[ti + 1]) + Math.Abs(sBuf[si + 2] - tBuf[ti + 2]);
                cnt++;
              }
            }
            double sc = 1.0 - (diff / (cnt * 765.0));
            if (sc > fineBest) { fineBest = sc; fx = x; fy = y; }
          }
        }
        int found = fineBest >= threshold ? 1 : 0;
        return string.Format("{0}|{1:F4}|{2}|{3}|{4}|{5}", found, fineBest, fx, fy, tw, th);
      } finally {
        screen.UnlockBits(sData);
        tpl.UnlockBits(tData);
      }
    }
  }
}
"@
Add-Type -TypeDefinition $code -ReferencedAssemblies System.Windows.Forms,System.Drawing
[SqTemplateMatcher]::Find(${psQuote(tplPath)}, ${Number(threshold) || 0.85})
`;
  const { stdout } = await execFileAsync("powershell.exe", ["-NoProfile", "-Command", ps], { timeout: 20000, windowsHide: true });
  const parts = String(stdout || "").trim().split(/\r?\n/).pop().split("|");
  const found = parts[0] === "1";
  const score = Number(parts[1]) || 0;
  const x = Number(parts[2]) || 0;
  const y = Number(parts[3]) || 0;
  const width = Number(parts[4]) || 0;
  const height = Number(parts[5]) || 0;
  return {
    ok: true,
    found,
    score: Number(score.toFixed(4)),
    x,
    y,
    width,
    height,
    centerX: Math.round(x + width / 2),
    centerY: Math.round(y + height / 2),
    elapsedMs: Date.now() - t0
  };
}

// ==================== 4. 动作步骤真实执行器（单步试跑 + 巡航流程共用） ====================
async function runWinClick(x, y, button = "left") {
  const ps = `
$sig = '[DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y); [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint cButtons, UIntPtr dwExtraInfo);'
$u = Add-Type -MemberDefinition $sig -Name 'SqWinClick' -Namespace 'Sq' -PassThru
$u::SetCursorPos(${Math.round(x)}, ${Math.round(y)}) | Out-Null
Start-Sleep -Milliseconds 60
if (${psQuote(button)} -eq 'right') {
  $u::mouse_event(0x0008, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 40; $u::mouse_event(0x0010, 0, 0, 0, [UIntPtr]::Zero)
} elseif (${psQuote(button)} -eq 'double') {
  $u::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero); $u::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 70
  $u::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero); $u::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
} else {
  $u::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 40; $u::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
}
`;
  await execFileAsync("powershell.exe", ["-NoProfile", "-Command", ps], { timeout: 10000, windowsHide: true });
}

async function execAdb(adbExe, addr, args, timeoutMs = 15000) {
  const bin = String(adbExe || "adb").trim() || "adb";
  const fullArgs = addr ? ["-s", String(addr).trim(), ...args] : args;
  const { stdout, stderr } = await execFileAsync(bin, fullArgs, { timeout: timeoutMs, windowsHide: true });
  return `${stdout || ""}${stderr ? "\n" + stderr : ""}`.trim();
}

export async function executeWorkflowStep(step, { game = null, log = () => {}, shouldStop = () => false, runCoreScript = null } = {}) {
  const p = step?.params || {};
  const t = step?.type;

  if (t === "ctrl_sleep") {
    const sec = Math.max(0.1, Math.min(600, Number(p.seconds) || 1));
    log("info", `等待 ${sec} 秒${p.reason ? `（${p.reason}）` : ""}`);
    const end = Date.now() + sec * 1000;
    while (Date.now() < end && !shouldStop()) {
      await sleep(Math.min(500, end - Date.now()));
    }
    return { ok: true, detail: `已等待 ${sec}s` };
  }

  if (t === "log_note") {
    log("info", String(p.text || "流程节点"));
    return { ok: true, detail: String(p.text || "") };
  }

  if (t === "notify_qq") {
    const sent = await sendQQNotify(String(p.message || "【星辉委托板】自定义步骤播报"));
    log(sent.ok ? "ok" : "warning", sent.ok ? "已发送 QQ 播报" : `QQ 播报未送达：${sent.error}`);
    return { ok: true, detail: sent.ok ? "QQ 已发送" : `未送达: ${sent.error}` };
  }

  if (t === "adb_launch_mumu") {
    const mgr = String(p.mumuManager || "").trim();
    const vm = Number(p.vmIndex ?? 1);
    if (!mgr || !fs.existsSync(mgr)) throw new Error(`未找到 MuMuManager.exe：${mgr || "(空)"}`);
    const infoOut = await execFileAsync(mgr, ["info", "-v", String(vm)], { timeout: 15000, windowsHide: true }).then((r) => r.stdout || "").catch(() => "");
    if (!/"is_android_started"\s*:\s*true/i.test(infoOut)) {
      log("info", `正在拉起 MuMu 实例 ${vm}...`);
      await execFileAsync(mgr, ["control", "-v", String(vm), "launch"], { timeout: 20000, windowsHide: true });
      const waitSec = Math.max(0, Number(p.waitSeconds ?? 12));
      for (let i = 0; i < waitSec && !shouldStop(); i++) await sleep(1000);
    } else {
      log("info", `MuMu 实例 ${vm} 已处于运行状态`);
    }
    return { ok: true, detail: `MuMu 实例 ${vm} 已就绪` };
  }

  if (t === "adb_wait") {
    const bin = String(p.adbExe || "adb").trim();
    const addr = String(p.addr || "127.0.0.1:16384").trim();
    const deadline = Date.now() + Math.max(5, Number(p.timeoutSec || 45)) * 1000;
    while (Date.now() < deadline && !shouldStop()) {
      await execFileAsync(bin, ["connect", addr], { timeout: 8000, windowsHide: true }).catch(() => {});
      const st = await execAdb(bin, addr, ["get-state"], 6000).catch(() => "");
      if (/^device\b/m.test(st)) {
        log("info", `ADB 设备 ${addr} 已连接就绪`);
        return { ok: true, detail: `${addr} 已就绪` };
      }
      await sleep(2000);
    }
    throw new Error(`等待 ADB ${addr} 就绪超时`);
  }

  if (t === "adb_stop_app") {
    const pkgs = String(p.packages || "").split(/[,;\s]+/).map((s) => s.trim()).filter(Boolean);
    for (const pkg of pkgs) {
      await execAdb(p.adbExe, p.addr, ["shell", "am", "force-stop", pkg], 10000).catch(() => {});
      log("info", `已停止模拟器应用：${pkg}`);
    }
    return { ok: true, detail: `已停止 ${pkgs.length} 个应用` };
  }

  if (t === "adb_start_app") {
    const pkg = String(p.pkg || "").trim();
    if (!pkg) throw new Error("请填写要启动的应用包名");
    await execAdb(p.adbExe, p.addr, ["shell", "monkey", "-p", pkg, "-c", "android.intent.category.LAUNCHER", "1"], 15000);
    const waitSec = Math.max(0, Number(p.waitSeconds ?? 15));
    log("info", `已启动应用 ${pkg}，等待加载 ${waitSec}s...`);
    for (let i = 0; i < waitSec && !shouldStop(); i++) await sleep(1000);
    return { ok: true, detail: `已启动 ${pkg}` };
  }

  if (t === "adb_tap_ratio") {
    const wmOut = await execAdb(p.adbExe, p.addr, ["shell", "wm", "size"], 10000).catch(() => "");
    const m = wmOut.match(/(\d+)\s*x\s*(\d+)/i);
    let w = m ? Number(m[1]) : 1920;
    let h = m ? Number(m[2]) : 1080;
    // MuMu 横屏下 wm size 可能返回 1080x1920，按最大边为横屏宽兜底
    if (h > w) { const tmp = w; w = h; h = tmp; }
    const tx = Math.round(w * Math.max(0, Math.min(1, Number(p.xRatio ?? 0.5))));
    const ty = Math.round(h * Math.max(0, Math.min(1, Number(p.yRatio ?? 0.5))));
    const repeat = Math.max(1, Math.min(30, Number(p.repeat) || 1));
    const intervalMs = Math.max(200, Math.round((Number(p.intervalSec) || 2) * 1000));
    const disp = String(p.displayId || "").trim();

    for (let i = 0; i < repeat && !shouldStop(); i++) {
      const cmd = disp
        ? ["shell", "input", "-d", disp, "tap", String(tx), String(ty)]
        : ["shell", "input", "tap", String(tx), String(ty)];
      await execAdb(p.adbExe, p.addr, cmd, 10000);
      log("info", `ADB 点击 (${tx}, ${ty}) [${i + 1}/${repeat}]`);
      if (i + 1 < repeat) await sleep(intervalMs);
    }
    return { ok: true, detail: `ADB 点击 (${tx}, ${ty}) × ${repeat}` };
  }

  if (t === "adb_keyevent") {
    const code = String(p.keycode || "4").trim();
    await execAdb(p.adbExe, p.addr, ["shell", "input", "keyevent", code], 10000);
    return { ok: true, detail: `已发送 keyevent ${code}` };
  }

  if (t === "win_kill_process") {
    const names = String(p.processNames || "").split(/[,;\s]+/).map((s) => s.trim().replace(/\.exe$/i, "")).filter(Boolean);
    for (const n of names) {
      await execFileAsync("powershell.exe", ["-NoProfile", "-Command", `Get-Process -Name ${psQuote(n)} -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue`], { timeout: 10000, windowsHide: true }).catch(() => {});
      log("info", `已尝试关闭进程：${n}`);
    }
    return { ok: true, detail: `已清理进程：${names.join(", ")}` };
  }

  if (t === "win_launch") {
    const rawPath = String(p.filePath || "").trim();
    if (!rawPath) throw new Error("请填写要启动的程序路径");
    const resolved = path.isAbsolute(rawPath) ? rawPath : path.join(String(game?.dir || ""), rawPath);
    const wd = String(p.workingDir || "").trim() || path.dirname(resolved);
    const waitFlag = p.waitForExit ? "-Wait" : "";
    const argsExpr = String(p.args || "").trim() ? `-ArgumentList ${psQuote(String(p.args).trim())}` : "";
    const ps = `Start-Process -FilePath ${psQuote(resolved)} ${argsExpr} -WorkingDirectory ${psQuote(wd)} ${waitFlag}`;
    await execFileAsync("powershell.exe", ["-NoProfile", "-Command", ps], { timeout: p.waitForExit ? 600000 : 20000, windowsHide: true });
    if (!p.waitForExit && Number(p.waitAfterSec) > 0) {
      await sleep(Number(p.waitAfterSec) * 1000);
    }
    return { ok: true, detail: `已启动 ${path.basename(resolved)}` };
  }

  if (t === "win_focus") {
    const kw = String(p.titleKeyword || "").trim();
    if (!kw) throw new Error("请填写窗口标题关键字");
    const ps = `
$sig = '[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd); [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);'
$u = Add-Type -MemberDefinition $sig -Name 'SqFocus' -Namespace 'Sq' -PassThru
$p = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -like ('*' + ${psQuote(kw)} + '*') } | Select-Object -First 1
if (-not $p) { throw "未找到包含关键字的窗口" }
$u::ShowWindow($p.MainWindowHandle, 9) | Out-Null
$u::SetForegroundWindow($p.MainWindowHandle) | Out-Null
Write-Output $p.MainWindowTitle
`;
    const { stdout } = await execFileAsync("powershell.exe", ["-NoProfile", "-Command", ps], { timeout: 12000, windowsHide: true });
    return { ok: true, detail: `已置顶窗口：${String(stdout || "").trim()}` };
  }

  if (t === "win_shell") {
    const script = String(p.script || "").trim();
    if (!script) return { ok: true, detail: "空脚本跳过" };
    const { stdout } = await execFileAsync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script], {
      cwd: game?.dir && fs.existsSync(game.dir) ? game.dir : undefined,
      timeout: Math.max(5, Number(p.timeoutSec || 60)) * 1000,
      windowsHide: true
    });
    const outLine = String(stdout || "").trim().slice(0, 200);
    if (outLine) log("info", `PS 输出：${outLine}`);
    return { ok: true, detail: outLine || "PowerShell 执行完成" };
  }

  if (t === "mouse_click_abs") {
    await runWinClick(Number(p.x) || 0, Number(p.y) || 0, p.button || "left");
    return { ok: true, detail: `已点击 (${p.x}, ${p.y})` };
  }

  if (t === "mouse_click_ratio") {
    const kw = String(p.titleKeyword || "").trim();
    const ps = `
Add-Type -AssemblyName System.Windows.Forms
$kw = ${psQuote(kw)}
if ($kw) {
  $sig = '[DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect); public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }'
  $u = Add-Type -MemberDefinition $sig -Name 'SqRect' -Namespace 'Sq' -PassThru
  $proc = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -like ('*' + $kw + '*') } | Select-Object -First 1
  if ($proc) {
    $r = New-Object Sq.SqRect+RECT
    $u::GetWindowRect($proc.MainWindowHandle, [ref]$r) | Out-Null
    Write-Output "$($r.Left)|$($r.Top)|$($r.Right - $r.Left)|$($r.Bottom - $r.Top)"
    exit 0
  }
}
$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
Write-Output "$($b.X)|$($b.Y)|$($b.Width)|$($b.Height)"
`;
    const { stdout } = await execFileAsync("powershell.exe", ["-NoProfile", "-Command", ps], { timeout: 10000, windowsHide: true });
    const [rx, ry, rw, rh] = String(stdout || "").trim().split("|").map(Number);
    const cx = Math.round((rx || 0) + (rw || 1920) * Math.max(0, Math.min(1, Number(p.xRatio ?? 0.5))));
    const cy = Math.round((ry || 0) + (rh || 1080) * Math.max(0, Math.min(1, Number(p.yRatio ?? 0.5))));
    const repeat = Math.max(1, Math.min(20, Number(p.repeat) || 1));
    const intMs = Math.max(100, Math.round((Number(p.intervalSec) || 1) * 1000));
    for (let i = 0; i < repeat && !shouldStop(); i++) {
      await runWinClick(cx, cy, p.button || "left");
      if (i + 1 < repeat) await sleep(intMs);
    }
    return { ok: true, detail: `相对点击 (${cx}, ${cy}) × ${repeat}` };
  }

  if (t === "key_press") {
    const keys = String(p.keys || "").trim();
    if (!keys) return { ok: true, detail: "空按键跳过" };
    const repeat = Math.max(1, Math.min(20, Number(p.repeat) || 1));
    const intMs = Math.max(100, Math.round((Number(p.intervalSec) || 0.5) * 1000));
    const ps = `Add-Type -AssemblyName System.Windows.Forms; for($i=0;$i -lt ${repeat};$i++){ [System.Windows.Forms.SendKeys]::SendWait(${psQuote(keys)}); Start-Sleep -Milliseconds ${intMs} }`;
    await execFileAsync("powershell.exe", ["-NoProfile", "-Command", ps], { timeout: 20000, windowsHide: true });
    return { ok: true, detail: `已发送按键 ${keys} × ${repeat}` };
  }

  if (t === "visual_find_click" || t === "visual_wait_template") {
    const tplId = String(p.templateId || "").trim();
    if (!tplId) throw new Error("请先在步骤里选择一个截图特征模板");
    const threshold = Number(p.threshold ?? 0.85);
    const deadline = Date.now() + Math.max(1, Number(p.timeoutSec || 12)) * 1000;
    let lastMatch = null;
    while (Date.now() < deadline && !shouldStop()) {
      lastMatch = await matchTemplateOnScreen(tplId, { threshold });
      if (lastMatch.found) {
        if (t === "visual_find_click") {
          const cx = lastMatch.centerX + (Number(p.offsetX) || 0);
          const cy = lastMatch.centerY + (Number(p.offsetY) || 0);
          await runWinClick(cx, cy, "left");
          log("info", `特征匹配命中（相似度 ${(lastMatch.score * 100).toFixed(1)}%），已点击 (${cx}, ${cy})`);
          return { ok: true, detail: `命中 ${(lastMatch.score * 100).toFixed(1)}%，已点击 (${cx}, ${cy})` };
        }
        log("info", `目标特征已出现（相似度 ${(lastMatch.score * 100).toFixed(1)}%）`);
        return { ok: true, detail: `已出现 (${(lastMatch.score * 100).toFixed(1)}%)` };
      }
      await sleep(800);
    }
    const bestPct = lastMatch ? `${(lastMatch.score * 100).toFixed(1)}%` : "0%";
    if (p.optional) {
      log("info", `未检测到目标特征（最高相似度 ${bestPct}），已按设置静默跳过`);
      return { ok: true, skipped: true, detail: `未出现（最高 ${bestPct}），已跳过` };
    }
    throw new Error(`等待截图特征超时（最高相似度 ${bestPct} < 阈值 ${(threshold * 100).toFixed(0)}%）`);
  }

  if (t === "run_core_script") {
    if (typeof runCoreScript !== "function") {
      return { ok: true, detail: "单步试跑模式：将调用星辉核心运行器执行本游戏主脚本（请点「立即单跑」执行完整运行）" };
    }
    const overrideGame = {
      ...game,
      ...(p.exeOverride ? { exe: String(p.exeOverride).trim() } : {}),
      ...(p.argsOverride ? { args: String(p.argsOverride).trim().split(/\s+/).filter(Boolean) } : {})
    };
    const coreRes = await runCoreScript(overrideGame);
    return coreRes;
  }

  throw new Error(`未知步骤类型：${t}`);
}
