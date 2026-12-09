import crypto from "node:crypto";
import { FILES, readJson, writeJsonAtomic, getGamesState, getPipelineState } from "./store.mjs";

// 默认识别不占鼠标键盘的模拟器/ADB 后台脚本
const DEFAULT_ADB_SCRIPTS = new Set(["maa", "maa-pcr", "maa-hbr", "maabang"]);

export function inferScriptInputMode(game) {
  if (game?.inputMode === "adb" || game?.inputMode === "desktop" || game?.inputMode === "window") {
    return game.inputMode;
  }
  const id = String(game?.id || "").toLowerCase();
  if (DEFAULT_ADB_SCRIPTS.has(id)) return "adb";
  return "desktop";
}

function makePlanId() {
  return `plan_${Date.now().toString(36)}_${crypto.randomBytes(2).toString("hex")}`;
}

function normalizeSchedule(raw = {}) {
  const times = Array.isArray(raw.times)
    ? Array.from(new Set(raw.times.map((t) => String(t).trim()).filter((t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t)))).sort()
    : [];
  const days = Array.isArray(raw.days)
    ? Array.from(new Set(raw.days.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))).sort()
    : [];
  return {
    enabled: Boolean(raw.enabled),
    times,
    days,
    catchUpMinutes: Math.max(0, Math.min(720, Math.round(Number(raw.catchUpMinutes ?? 15))))
  };
}

function normalizeDisabledGameIds(raw) {
  return Array.from(new Set((Array.isArray(raw) ? raw : []).map((v) => String(v ?? "").trim()).filter(Boolean)));
}

function buildDefaultPlansFromLegacy() {
  const games = getGamesState().games || [];
  const legacy = getPipelineState();
  const disabled = new Set(legacy.disabled || []);
  const byId = new Map(games.map((g) => [g.id, g]));
  const ordered = [
    ...(legacy.order || []).filter((id) => byId.has(id)),
    ...games.map((g) => g.id).filter((id) => !(legacy.order || []).includes(id))
  ].filter((id) => !disabled.has(id));

  const mainStages = ordered.map((id, idx) => ({
    id: `st_${idx + 1}`,
    name: `阶段 ${idx + 1}`,
    gameIds: [id]
  }));

  const plans = [
    {
      id: "plan-daily-all",
      name: "全量日常巡航",
      description: "按预设顺序依次执行全部日常委托（BetterGI 固定在队尾并保留原神）",
      stages: mainStages,
      continueOnError: legacy.continueOnError !== false,
      notifyOnComplete: legacy.notifyOnComplete !== false,
      notifyOnError: legacy.notifyOnError !== false,
      schedule: { enabled: false, times: ["09:00"], days: [], catchUpMinutes: 15 },
      lastRunAt: 0,
      lastRunStatus: "",
      lastTriggerKey: "",
      updatedAt: Date.now()
    }
  ];

  // 顺手生成一个「模拟器后台组」快捷方案（若存在对应脚本）
  const adbIds = games.filter((g) => inferScriptInputMode(g) === "adb").map((g) => g.id);
  if (adbIds.length >= 2) {
    plans.push({
      id: "plan-adb-bg",
      name: "模拟器后台组（不占鼠标）",
      description: "仅运行模拟器/ADB 后台脚本，方便边用电脑边清日常",
      stages: adbIds.map((id, idx) => ({ id: `adb_${idx + 1}`, name: `阶段 ${idx + 1}`, gameIds: [id] })),
      continueOnError: true,
      notifyOnComplete: true,
      notifyOnError: true,
      schedule: { enabled: false, times: [], days: [], catchUpMinutes: 15 },
      lastRunAt: 0,
      lastRunStatus: "",
      lastTriggerKey: "",
      updatedAt: Date.now()
    });
  }

  return plans;
}

export function getPlansState() {
  const st = readJson(FILES.plans, null);
  if (st && Array.isArray(st.plans) && st.plans.length > 0) {
    return {
      version: 1,
      activePlanId: String(st.activePlanId || st.plans[0].id),
      plans: st.plans.map((p) => ({
        ...p,
        stages: Array.isArray(p.stages) ? p.stages : [],
        disabledGameIds: normalizeDisabledGameIds(p.disabledGameIds),
        schedule: normalizeSchedule(p.schedule)
      }))
    };
  }
  const plans = buildDefaultPlansFromLegacy();
  const init = { version: 1, activePlanId: plans[0].id, plans };
  writeJsonAtomic(FILES.plans, init);
  return init;
}

export function savePlan(planInput) {
  const st = getPlansState();
  const id = String(planInput?.id || "").trim() || makePlanId();
  const existing = st.plans.find((p) => p.id === id);

  const stages = (Array.isArray(planInput?.stages) ? planInput.stages : existing?.stages || [])
    .map((s, idx) => ({
      id: String(s?.id || `st_${idx + 1}`),
      name: String(s?.name || `阶段 ${idx + 1}`).trim() || `阶段 ${idx + 1}`,
      gameIds: Array.from(new Set((Array.isArray(s?.gameIds) ? s.gameIds : []).map(String).filter(Boolean)))
    }))
    .filter((s) => s.gameIds.length > 0);

  const next = {
    id,
    name: String(planInput?.name || existing?.name || "新流水线方案").trim().slice(0, 60) || "新流水线方案",
    description: String(planInput?.description ?? existing?.description ?? "").trim().slice(0, 200),
    stages,
    continueOnError: planInput?.continueOnError !== undefined ? Boolean(planInput.continueOnError) : (existing ? existing.continueOnError !== false : true),
    notifyOnComplete: planInput?.notifyOnComplete !== undefined ? Boolean(planInput.notifyOnComplete) : (existing ? Boolean(existing.notifyOnComplete) : true),
    notifyOnError: planInput?.notifyOnError !== undefined ? Boolean(planInput.notifyOnError) : (existing ? Boolean(existing.notifyOnError) : true),
    disabledGameIds: Array.isArray(planInput?.disabledGameIds)
      ? normalizeDisabledGameIds(planInput.disabledGameIds)
      : normalizeDisabledGameIds(existing?.disabledGameIds || []),
    schedule: normalizeSchedule(planInput?.schedule ?? existing?.schedule),
    lastRunAt: Number(planInput?.lastRunAt ?? existing?.lastRunAt ?? 0),
    lastRunStatus: String(planInput?.lastRunStatus ?? existing?.lastRunStatus ?? ""),
    lastTriggerKey: String(planInput?.lastTriggerKey ?? existing?.lastTriggerKey ?? ""),
    updatedAt: Date.now()
  };

  const idx = st.plans.findIndex((p) => p.id === id);
  if (idx >= 0) st.plans[idx] = next;
  else st.plans.push(next);
  st.activePlanId = id;
  writeJsonAtomic(FILES.plans, st);
  return { plan: next, state: st };
}

export function deletePlan(planId) {
  const st = getPlansState();
  if (st.plans.length <= 1) {
    throw new Error("至少保留一条流水线方案");
  }
  st.plans = st.plans.filter((p) => p.id !== planId);
  if (st.activePlanId === planId) st.activePlanId = st.plans[0]?.id || "";
  writeJsonAtomic(FILES.plans, st);
  return st;
}

export function checkPlanConflicts(plan, gamesList = getGamesState().games || []) {
  const byId = new Map(gamesList.map((g) => [g.id, g]));
  const disabledSet = new Set(plan?.disabledGameIds || []);
  const issues = [];
  for (let i = 0; i < (plan.stages || []).length; i++) {
    const st = plan.stages[i];
    const desktopGames = [];
    for (const gid of st.gameIds || []) {
      if (disabledSet.has(gid)) continue;
      const g = byId.get(gid);
      if (!g) {
        issues.push({ level: "error", stageIndex: i, message: `阶段 ${i + 1} 包含不存在的脚本 ID：${gid}` });
        continue;
      }
      if (inferScriptInputMode(g) === "desktop") desktopGames.push(g.name);
    }
    if (desktopGames.length > 1) {
      issues.push({
        level: "warning",
        stageIndex: i,
        message: `阶段 ${i + 1} 并行了多个占用鼠标键盘的前台脚本（${desktopGames.join("、")}），建议拆为串行，仅与模拟器后台脚本并行`
      });
    }
  }
  const allSteps = (plan.stages || []).flatMap((s) => s.gameIds || []);
  const hasSteps = allSteps.some((gid) => !disabledSet.has(gid));
  if (!hasSteps) {
    issues.push({
      level: "error",
      stageIndex: -1,
      message: allSteps.length > 0
        ? "方案里的脚本已全部设为跳过，请至少保留 1 项启用"
        : "方案里还没有任何脚本步骤"
    });
  }
  return {
    ok: !issues.some((x) => x.level === "error"),
    issues
  };
}

export function computeNextPlanMs(plan, now = Date.now()) {
  const s = normalizeSchedule(plan?.schedule);
  if (!s.enabled || !s.times.length) return 0;
  const base = new Date(now);
  let best = 0;
  for (let offset = 0; offset <= 7; offset++) {
    const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + offset, 0, 0, 0, 0);
    if (s.days.length > 0 && !s.days.includes(d.getDay())) continue;
    for (const t of s.times) {
      const [hh, mm] = t.split(":").map(Number);
      const ts = new Date(d.getFullYear(), d.getMonth(), d.getDate(), hh, mm, 0, 0).getTime();
      if (ts > now && (!best || ts < best)) best = ts;
    }
    if (best) break;
  }
  return best;
}

export function getPlansOverview() {
  const st = getPlansState();
  const games = getGamesState().games || [];
  return {
    activePlanId: st.activePlanId,
    plans: st.plans.map((p) => ({
      ...p,
      nextRunAt: computeNextPlanMs(p),
      check: checkPlanConflicts(p, games)
    }))
  };
}

let _planTimer = null;

export function startPipelineScheduler(runner) {
  if (_planTimer) return;
  _planTimer = setInterval(async () => {
    try {
      if (!runner || runner.state?.running) return;
      const st = getPlansState();
      const now = new Date();
      const dayOfWeek = now.getDay();
      const dateStr = now.toISOString().slice(0, 10);

      for (const plan of st.plans) {
        const s = normalizeSchedule(plan.schedule);
        if (!s.enabled || !s.times.length) continue;
        if (s.days.length > 0 && !s.days.includes(dayOfWeek)) continue;
        const planDisabled = new Set(Array.isArray(plan.disabledGameIds) ? plan.disabledGameIds : []);
        if (!(plan.stages || []).some((x) => (x.gameIds || []).some((gid) => !planDisabled.has(gid)))) continue;

        for (const t of s.times) {
          const [hh, mm] = t.split(":").map(Number);
          const scheduledMs = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hh, mm, 0, 0).getTime();
          const diffMs = now.getTime() - scheduledMs;
          const windowMs = Math.max(1, s.catchUpMinutes) * 60 * 1000;
          const triggerKey = `${dateStr} ${t}`;
          if (diffMs >= 0 && diffMs <= windowMs && plan.lastTriggerKey !== triggerKey) {
            savePlan({ ...plan, lastTriggerKey: triggerKey, lastRunAt: Date.now(), lastRunStatus: "running" });
            await runner.startPlan(plan, { trigger: "schedule" });
            return;
          }
        }
      }
    } catch {}
  }, 30000);
}
