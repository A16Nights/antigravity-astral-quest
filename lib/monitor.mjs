import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { EventEmitter } from "node:events";
import {
  SCREENSHOTS_DIR,
  getGamesState,
  getNotifyState,
  getPipelineState,
  getMonitorSettingsState,
  saveMonitorSettingsState,
  getIncidentsState,
  saveIncidentsState,
  getInterventionsState,
  saveInterventionsState,
  getAgentDisplayName
} from "./store.mjs";
import { dispatchToAntigravity } from "./agy-bridge.mjs";
import { sendQQNotify } from "./snowluma.mjs";

const execFileAsync = promisify(execFile);

const KIND_LABELS = {
  error: "出错",
  warning: "警告",
  failed: "失败",
  stalled: "卡住",
  overtime: "超时"
};

function todayKey() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function makeId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`;
}

export class MonitorManager extends EventEmitter {
  constructor() {
    super();
    this._cooldown = new Map(); // key -> timestamp
    this._pipelineCtx = null;
  }

  setPipelineContext(ctx) {
    this._pipelineCtx = ctx && ctx.active ? { ...ctx } : null;
  }

  getLatestInterventionForRun(runId) {
    if (!runId) return null;
    const items = getInterventionsState().items || [];
    return items.find((x) => x.runId === runId && x.state === "running" && x.sessionId) || null;
  }

  markInterventionSettled(id, { state = "resolved", summary = "" } = {}) {
    if (!id) return null;
    const st = getInterventionsState();
    const iv = st.items.find((x) => x.id === id);
    if (!iv || iv.state !== "running") return iv || null;
    iv.state = state;
    iv.endedAt = Date.now();
    if (summary) iv.summary = summary;
    saveInterventionsState(st);
    this.emit("intervention", iv);
    return iv;
  }

  getSettings() {
    return getMonitorSettingsState();
  }

  updateSettings(patch = {}) {
    const cur = getMonitorSettingsState();
    if (patch.defaultStallSeconds !== undefined) {
      cur.defaultStallSeconds = Math.max(0, Math.min(86400, Math.round(Number(patch.defaultStallSeconds) || 0)));
    }
    if (patch.notifyWarnings !== undefined) cur.notifyWarnings = Boolean(patch.notifyWarnings);
    if (patch.screenshot !== undefined) cur.screenshot = Boolean(patch.screenshot);
    if (patch.summarizeOnSuccess !== undefined) cur.summarizeOnSuccess = Boolean(patch.summarizeOnSuccess);
    if (["off", "diagnose", "act"].includes(patch.intervene)) cur.intervene = patch.intervene;
    if (patch.interventionsPerDay !== undefined) {
      cur.interventionsPerDay = Math.max(0, Math.min(200, Math.round(Number(patch.interventionsPerDay) || 0)));
    }
    if (patch.waitInterventionInPipeline !== undefined) {
      cur.waitInterventionInPipeline = Boolean(patch.waitInterventionInPipeline);
    }
    if (patch.interventionWaitMaxSeconds !== undefined) {
      cur.interventionWaitMaxSeconds = Math.max(60, Math.min(1800, Math.round(Number(patch.interventionWaitMaxSeconds) || 300)));
    }
    if (patch.cleanupOnFailure !== undefined) {
      cur.cleanupOnFailure = Boolean(patch.cleanupOnFailure);
    }
    if (patch.scriptStall && typeof patch.scriptStall === "object") {
      cur.scriptStall = patch.scriptStall;
    }
    saveMonitorSettingsState(cur);
    return cur;
  }

  /**
   * 每次脚本成功完成时学习其最长安静间隔：
   * 卡住阈值 = max(min(defaultStallSeconds, 180), 2.5 * 最近样本最长安静秒数)，不覆盖用户/Agent 手动设定。
   */
  recordLearnedStall(scriptId, maxQuietSec) {
    if (!scriptId || !Number.isFinite(maxQuietSec) || maxQuietSec < 5) return;
    const settings = getMonitorSettingsState();
    const existing = settings.scriptStall[scriptId];
    if (existing && (existing.by === "user" || existing.by === "agent")) return;
    const samples = [...(existing?.samples || []), Math.round(maxQuietSec)].slice(-10);
    const maxSample = Math.max(...samples);
    const baseFloor = settings.defaultStallSeconds > 0 ? Math.min(settings.defaultStallSeconds, 180) : 180;
    const learnedSec = Math.max(baseFloor, Math.round(maxSample * 2.5), 120);
    settings.scriptStall[scriptId] = {
      seconds: Math.min(86400, learnedSec),
      by: "learned",
      samples,
      at: Date.now()
    };
    saveMonitorSettingsState(settings);
  }

  getEffectiveStallSeconds(game) {
    const settings = getMonitorSettingsState();
    const own = settings.scriptStall?.[game.id];
    if (own && Number(own.seconds) > 0) return Number(own.seconds);
    if (Number(game.stallMinutes) > 0) return Math.round(Number(game.stallMinutes) * 60);
    return Number(settings.defaultStallSeconds) || 0;
  }

  listIncidents({ status = "all", runId = "", limit = 200 } = {}) {
    const st = getIncidentsState();
    let items = st.items || [];
    if (status === "open") items = items.filter((i) => i.status === "open");
    if (runId) items = items.filter((i) => i.runId === runId);
    const n = Math.max(1, Math.min(500, Number(limit) || 200));
    return items.slice(0, n);
  }

  getIncident(id) {
    return (getIncidentsState().items || []).find((i) => i.id === id) || null;
  }

  _saveIncident(incident) {
    const st = getIncidentsState();
    incident.updatedAt = Date.now();
    const idx = st.items.findIndex((x) => x.id === incident.id);
    if (idx >= 0) st.items[idx] = incident;
    else st.items.unshift(incident);
    st.items.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    saveIncidentsState(st);
    this.emit("incident", incident);
    return incident;
  }

  listInterventions({ limit = 100 } = {}) {
    const st = getInterventionsState();
    const n = Math.max(1, Math.min(200, Number(limit) || 100));
    return (st.items || []).slice(0, n);
  }

  _saveIntervention(iv) {
    const st = getInterventionsState();
    const idx = st.items.findIndex((x) => x.id === iv.id);
    if (idx >= 0) st.items[idx] = iv;
    else st.items.unshift(iv);
    st.items.sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0));
    saveInterventionsState(st);
    this.emit("intervention", iv);
    return iv;
  }

  getScreenshotPath(incidentId) {
    const safe = String(incidentId || "").replace(/[^a-zA-Z0-9._-]/g, "_");
    return path.join(SCREENSHOTS_DIR, `${safe}.png`);
  }

  async captureDesktopScreenshot(incidentId) {
    fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });
    const outPath = this.getScreenshotPath(incidentId);
    const escaped = outPath.replace(/'/g, "''");
    const ps = [
      "Add-Type -AssemblyName System.Windows.Forms;",
      "Add-Type -AssemblyName System.Drawing;",
      "$b = [System.Windows.Forms.SystemInformation]::VirtualScreen;",
      "$bmp = New-Object System.Drawing.Bitmap($b.Width, $b.Height);",
      "$g = [System.Drawing.Graphics]::FromImage($bmp);",
      "$g.CopyFromScreen($b.Left, $b.Top, 0, 0, $bmp.Size);",
      `$bmp.Save('${escaped}', [System.Drawing.Imaging.ImageFormat]::Png);`,
      "$g.Dispose(); $bmp.Dispose();"
    ].join(" ");
    try {
      await execFileAsync("powershell.exe", ["-NoProfile", "-Command", ps], {
        timeout: 6000,
        windowsHide: true
      });
      return fs.existsSync(outPath) && fs.statSync(outPath).size > 200 ? outPath : null;
    } catch {
      return null;
    }
  }

  /**
   * 产生一条异常事件，并按监控设置执行：截屏 -> 自动唤醒 Agent 干预 -> 必要时推送 QQ
   */
  async raiseIncident({
    run,
    game,
    kind = "error",
    severity = "error",
    tag = "",
    detail = "",
    lines = []
  }) {
    const settings = getMonitorSettingsState();
    const now = Date.now();
    const incidentId = makeId("inc");
    const kindText = KIND_LABELS[kind] || kind;
    const title = `${run.scriptName} · ${run.taskTitle}：${kindText}${detail ? `（${String(detail).slice(0, 60)}）` : ""}`;

    const incident = {
      id: incidentId,
      runId: run.id,
      scriptId: run.scriptId,
      scriptName: run.scriptName,
      taskId: run.taskId,
      taskTitle: run.taskTitle,
      kind,
      severity,
      tag: tag || kind,
      title,
      detail: String(detail || kindText),
      lines: Array.isArray(lines) ? lines.slice(-30) : [],
      status: "open",
      resolution: undefined,
      createdAt: now,
      updatedAt: now,
      steps: [],
      screenshot: false
    };

    // 1. 截屏（仅错误级别或开启设置时）
    let shotPath = null;
    if (settings.screenshot && severity === "error") {
      shotPath = await this.captureDesktopScreenshot(incidentId);
      if (shotPath) {
        incident.screenshot = true;
        incident.steps.push({
          at: Date.now(),
          action: "screenshot",
          by: "rule",
          ok: true,
          detail: "已截取异常发生时的桌面画面"
        });
      }
    }
    this._saveIncident(incident);

    // 2. 自动唤醒 Agent 干预
    const shouldAutoIntervene =
      severity === "error" &&
      settings.intervene !== "off" &&
      (kind === "error" || kind === "failed" || kind === "stalled" || kind === "overtime");

    let intervened = false;
    if (shouldAutoIntervene) {
      const ivRes = await this.triggerIntervention(incident.id, {
        manual: false,
        game,
        shotPath
      });
      intervened = Boolean(ivRes?.ok);
    }

    // 3. 若未启用自动干预或唤醒失败（或开启了警告通知），推送 SnowLuma QQ 通知
    const notifyCfg = getNotifyState();
    const pipeCfg = getPipelineState();
    const shouldNotify =
      notifyCfg.enabled &&
      pipeCfg.notifyOnError &&
      (severity === "error" || settings.notifyWarnings) &&
      (!intervened || settings.intervene === "diagnose");

    if (shouldNotify) {
      const aName = getAgentDisplayName();
      const qqLines = [
        `【星辉委托板 · 运行异常】${run.scriptName}（${kindText}）`,
        `详情：${incident.detail}`,
        intervened ? `状态：已自动唤醒 ${aName} 协助分析` : "状态：等待查看运行监控处理"
      ];
      const sent = await sendQQNotify(qqLines.join("\n"));
      incident.steps.push({
        at: Date.now(),
        action: "notify",
        by: "rule",
        ok: Boolean(sent.ok),
        detail: sent.ok ? "已通过 SnowLuma 发送 QQ 异常提醒" : `QQ 提醒未送达：${sent.error}`
      });
      this._saveIncident(incident);
    }

    return incident;
  }

  /**
   * 唤醒 Agent（通过 Antigravity 原生 ConversationService 拉起排障/干预会话）
   */
  async triggerIntervention(incidentId, { manual = false, modeOverride = "", game = null, shotPath = null } = {}) {
    const incident = this.getIncident(incidentId);
    if (!incident) return { ok: false, error: "未找到该异常记录" };
    const aName = getAgentDisplayName();

    const settings = getMonitorSettingsState();
    const mode = ["act", "diagnose"].includes(modeOverride)
      ? modeOverride
      : settings.intervene === "diagnose"
        ? "diagnose"
        : "act";

    // 自动触发时的冷却与每日上限保护
    if (!manual) {
      const cdKey = `${incident.runId}:${incident.kind}`;
      const lastCd = this._cooldown.get(cdKey) || 0;
      if (Date.now() - lastCd < 3 * 60 * 1000) {
        return { ok: false, skipped: true, error: `同运行同类异常 3 分钟内已唤醒过 ${aName}` };
      }
      const today = todayKey();
      const curCount = settings.dailyStats?.date === today ? Number(settings.dailyStats.count || 0) : 0;
      if (settings.interventionsPerDay <= 0 || curCount >= settings.interventionsPerDay) {
        incident.steps.push({
          at: Date.now(),
          action: "intervene",
          by: "rule",
          ok: false,
          detail: `今日自动唤醒次数已达上限（${settings.interventionsPerDay} 次），未再自动触发`
        });
        this._saveIncident(incident);
        return { ok: false, error: "今日自动干预次数已达上限" };
      }
      this._cooldown.set(cdKey, Date.now());
      settings.dailyStats = { date: today, count: curCount + 1 };
      saveMonitorSettingsState(settings);
    }

    const gObj = game || (getGamesState().games || []).find((g) => g.id === incident.scriptId);
    const resolvedShot = shotPath || (incident.screenshot ? this.getScreenshotPath(incident.id) : null);
    const recentLogText = (incident.lines || []).slice(-25).join("\n");

    const safetyHint = gObj?.keepGameOpenAfterDone
      ? "\n- 特别注意：该游戏已配置「跑完保留游戏开启」（如原神 YuanShen.exe），排查时严禁关闭游戏主进程。"
      : "";
    const pipelineWaitHint =
      !manual && mode === "act" && this._pipelineCtx?.active && settings.waitInterventionInPipeline !== false
        ? `\n- 巡航协同说明：当前多游戏巡航已暂停推进后续阶段，正在等待你处理完毕（上限 ${Math.max(1, Math.round((settings.interventionWaitMaxSeconds || 300) / 60))} 分钟）；处理结束后${settings.cleanupOnFailure !== false ? "委托板会自动清理未关闭的残留游戏进程，" : ""}再继续下一款游戏，避免大型游戏双开或抢焦点。`
        : "";
    const modeHint =
      mode === "diagnose"
        ? "当前为【只诊断】模式：请先阅读下方日志与截图，给出根因分析与建议，不要擅自点击或重启脚本，等待用户指示。"
        : "当前为【诊断并处理】模式：请阅读下方日志与截图，如需查看或操作桌面窗口可使用苍蓝魔杖（azure-wand）低打扰排查并协助恢复；如涉及高危/不可逆操作前先提醒用户。";

    const prompt = [
      `【星辉委托板 · ${manual ? "手动" : "自动"}异常干预（新一轮异常）】`,
      `- 触发时间：${new Date().toLocaleString("zh-CN", { hour12: false })}`,
      `- 异常 ID：${incident.id}`,
      `- 游戏脚本：${incident.scriptName}（ID: ${incident.scriptId}）`,
      `- 脚本目录：${gObj?.dir || "未配置"}`,
      `- 异常类型：${KIND_LABELS[incident.kind] || incident.kind}`,
      `- 异常摘要：${incident.detail}`,
      `- 运行 ID：${incident.runId}`,
      resolvedShot && fs.existsSync(resolvedShot) ? `- 异常时桌面截图：${resolvedShot}` : "",
      `- 处理模式：${modeHint}${safetyHint}${pipelineWaitHint}`,
      recentLogText ? `\n最近日志摘录：\n\`\`\`\n${recentLogText}\n\`\`\`` : ""
    ]
      .filter(Boolean)
      .join("\n");

    const iv = {
      id: makeId("iv"),
      incidentId: incident.id,
      scriptId: incident.scriptId,
      runId: incident.runId,
      title: incident.title,
      mode,
      state: "running",
      sessionId: undefined,
      reusedSession: false,
      paused: false,
      summary: `正在唤起 ${aName} 会话处理...`,
      startedAt: Date.now(),
      endedAt: undefined
    };
    this._saveIntervention(iv);

    const dispatched = await dispatchToAntigravity({
      title: `[异常排查] ${incident.scriptName}`,
      prompt,
      scene: "intervene",
      tags: ["星辉委托板", "异常干预"],
      sessionKey: `incident:${incident.scriptId}`,
      sessionScope: "incident",
      sessionLabel: incident.scriptName,
      matchLabels: [incident.scriptName, gObj?.name, gObj?.gameName, incident.scriptId].filter(Boolean)
    });

    if (dispatched.ok) {
      iv.sessionId = dispatched.conversationId || undefined;
      iv.reusedSession = Boolean(dispatched.reused);
      const reuseText = dispatched.reused ? "已在固定排障会话中继续处理" : "已新建本游戏固定排障会话";
      iv.summary = mode === "diagnose"
        ? `${reuseText}（只诊断），请前往 Antigravity 会话查看分析`
        : `${reuseText}，请前往 Antigravity 会话查看进展`;
      this._saveIntervention(iv);
      incident.steps.push({
        at: Date.now(),
        action: "intervene",
        by: "agent",
        ok: true,
        detail: `${manual ? "手动" : "自动"}唤醒 ${aName}（${mode === "diagnose" ? "只诊断" : "诊断并处理"}）${dispatched.reused ? "· 续接固定会话" : "· 新建固定会话"}${iv.sessionId ? ` ${iv.sessionId.slice(0, 8)}` : ""}`
      });
      this._saveIncident(incident);
      return { ok: true, intervention: iv, reused: Boolean(dispatched.reused), prompt };
    }

    iv.state = "failed";
    iv.endedAt = Date.now();
    iv.summary = dispatched.error || "未能连接 Antigravity 本地会话服务";
    this._saveIntervention(iv);
    incident.steps.push({
      at: Date.now(),
      action: "intervene",
      by: "agent",
      ok: false,
      detail: `唤醒 ${aName} 失败：${iv.summary}`
    });
    this._saveIncident(incident);
    return { ok: false, error: iv.summary, intervention: iv, prompt };
  }

  takeoverIntervention(id) {
    const st = getInterventionsState();
    const iv = st.items.find((x) => x.id === id);
    if (!iv) throw new Error("未找到该干预记录");
    iv.state = "taken-over";
    iv.paused = false;
    iv.endedAt = Date.now();
    iv.summary = "已由用户手动接管";
    this._saveIntervention(iv);
    return iv;
  }

  _finishRunningInterventions(incidentId, { state = "resolved", summary = "异常已标记为已解决" } = {}) {
    const st = getInterventionsState();
    let changed = false;
    for (const iv of st.items) {
      if (iv.incidentId === incidentId && iv.state === "running") {
        iv.state = state;
        iv.paused = false;
        iv.endedAt = Date.now();
        iv.summary = summary;
        changed = true;
        this.emit("intervention", iv);
      }
    }
    if (changed) saveInterventionsState(st);
  }

  async actOnIncident(incidentId, action, runner) {
    const incident = this.getIncident(incidentId);
    if (!incident) throw new Error("未找到该异常记录");

    if (action === "solved" || action === "resolve") {
      incident.status = "resolved";
      incident.resolution = "已解决";
      incident.steps.push({
        at: Date.now(),
        action: "solved",
        by: "user",
        ok: true,
        detail: "已标记为已解决"
      });
      this._saveIncident(incident);
      this._finishRunningInterventions(incidentId, { state: "resolved", summary: "异常已标记为已解决" });
      return incident;
    }

    if (action === "ignore") {
      incident.status = "resolved";
      incident.resolution = "已手动忽略";
      incident.steps.push({
        at: Date.now(),
        action: "ignore",
        by: "user",
        ok: true,
        detail: "已手动忽略该异常"
      });
      this._saveIncident(incident);
      this._finishRunningInterventions(incidentId, { state: "taken-over", summary: "异常已手动忽略" });
      return incident;
    }

    if (action === "reopen") {
      incident.status = "open";
      incident.resolution = undefined;
      incident.steps.push({
        at: Date.now(),
        action: "reopen",
        by: "user",
        ok: true,
        detail: "已从留档恢复为待处理"
      });
      this._saveIncident(incident);
      return incident;
    }

    if (action === "stop") {
      if (runner) await runner.stopRun(incident.runId);
      incident.status = "resolved";
      incident.resolution = "已停止运行";
      incident.steps.push({
        at: Date.now(),
        action: "stop",
        by: "user",
        ok: true,
        detail: "手动停止了当前任务"
      });
      this._saveIncident(incident);
      return incident;
    }

    if (action === "retry") {
      if (!runner) throw new Error("执行器不可用");
      const snap = await runner.retryRun(incident.runId, incident.scriptId);
      incident.status = "resolved";
      incident.resolution = "已重新运行";
      incident.steps.push({
        at: Date.now(),
        action: "restart",
        by: "user",
        ok: true,
        detail: "手动触发了重新运行"
      });
      this._saveIncident(incident);
      return { incident, runner: snap };
    }

    if (action === "resume") {
      incident.status = "resolved";
      incident.resolution = "已继续执行";
      incident.steps.push({
        at: Date.now(),
        action: "resolve",
        by: "user",
        ok: true,
        detail: "手动恢复继续"
      });
      this._saveIncident(incident);
      return incident;
    }

    throw new Error(`不支持的操作: ${action}`);
  }

  resolveAllOpenIncidents(action = "solved") {
    const st = getIncidentsState();
    const isIgnore = action === "ignore";
    const now = Date.now();
    let count = 0;
    const touchedIds = [];
    for (const inc of st.items) {
      if (inc.status !== "open") continue;
      inc.status = "resolved";
      inc.resolution = isIgnore ? "已手动忽略" : "已解决";
      inc.updatedAt = now;
      if (!Array.isArray(inc.steps)) inc.steps = [];
      inc.steps.push({
        at: now,
        action: isIgnore ? "ignore" : "solved",
        by: "user",
        ok: true,
        detail: isIgnore ? "已批量忽略该异常" : "已批量标记为已解决"
      });
      touchedIds.push(inc.id);
      count += 1;
    }
    if (count > 0) {
      saveIncidentsState(st);
      for (const id of touchedIds) {
        this._finishRunningInterventions(id, {
          state: isIgnore ? "taken-over" : "resolved",
          summary: isIgnore ? "异常已批量忽略" : "异常已批量标记为已解决"
        });
      }
    }
    return { count };
  }

  closeIncidentsForRun(runId, resolution = "运行已手动停止") {
    const st = getIncidentsState();
    let changed = false;
    for (const inc of st.items) {
      if (inc.runId === runId && inc.status === "open") {
        inc.status = "resolved";
        inc.resolution = resolution;
        inc.updatedAt = Date.now();
        changed = true;
        this.emit("incident", inc);
      }
    }
    if (changed) saveIncidentsState(st);
  }
}

export const monitorManager = new MonitorManager();
