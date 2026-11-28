import fs from "node:fs";
import path from "node:path";

// ZZZ OneDragon 常见 app_id 中文名映射（未知项自动回退原 ID）
const ZZZ_APP_LABELS = {
  graphics_low: "降低画质（省性能）",
  graphics_restore: "恢复画质",
  scratch_card: "刮刮卡 / 嗷呜报刊亭",
  mys_checkin: "米游社签到",
  daily_signin: "每日签到",
  coffee: "喝咖啡（补电量）",
  random_play: "录像店经营",
  charge_plan: "体力清理计划",
  engagement_reward: "活跃度奖励领取",
  city_fund: "丽都城募领取",
  email: "邮件领取",
  hou_hou_bakery: "吼吼面包店",
  ridu_weekly: "丽都周常",
  shiyu_defense: "式舆防卫战",
  hollow_eval_speed: "零号空洞速刷",
  lost_void: "迷失之地",
  drive_disc_dismantle: "驱动盘自动拆解",
  withered_domain: "枯萎之都",
  intel_board: "情报板",
  trigrams_collection: "占卜/集卡",
  life_on_line: "一线生机",
  suibian_temple: "随便观经营"
};

const BGI_FIELD_LABELS = {
  DomainName: "秘境名称",
  CraftingBenchCountry: "合成台所在国",
  AdventurersGuildCountry: "冒险家协会所在国",
  PartyName: "默认配队名",
  DailyRewardPartyName: "领每日奖励配队",
  WeeklyDomainEnabled: "周本开关",
  AutoBossName: "自动首领目标",
  AutoBossStrategyName: "首领策略",
  AutoBossRunCount: "首领讨伐次数",
  MinResinToKeep: "最低保留树脂",
  LeyLineOneDragonMode: "地脉花一条龙模式",
  SereniteaPotTpType: "尘歌壶传送方式"
};

function readJsonSafe(fp, fallback = null) {
  try {
    if (!fs.existsSync(fp)) return fallback;
    const raw = fs.readFileSync(fp, "utf8").replace(/^\uFEFF/, "");
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function getBackupPath(filePath) {
  return `${filePath}.sweetquest.bak`;
}

function getBackupMeta(filePath) {
  const bp = getBackupPath(filePath);
  if (!fs.existsSync(bp)) return { hasBackup: false, backupAt: 0 };
  try {
    return { hasBackup: true, backupAt: Math.round(fs.statSync(bp).mtimeMs) };
  } catch {
    return { hasBackup: true, backupAt: 0 };
  }
}

function assertInsideGameDir(gameDir, targetPath) {
  const root = path.resolve(String(gameDir || ""));
  const resolved = path.resolve(String(targetPath || ""));
  if (!root || !resolved) throw new Error("路径无效");
  const rel = path.relative(root, resolved);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error("安全拦截：禁止读写脚本目录之外的文件");
  }
  return resolved;
}

function backupAndWriteAtomic(filePath, content) {
  if (fs.existsSync(filePath)) {
    fs.copyFileSync(filePath, getBackupPath(filePath));
  }
  const tmp = `${filePath}.sq.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, content, "utf8");
  fs.renameSync(tmp, filePath);
}

function resolveWorkingDir(game) {
  const base = String(game?.dir || "").trim();
  if (!base) return "";
  const wd = String(game?.workingDir || "").trim();
  if (!wd) return base;
  return path.isAbsolute(wd) ? wd : path.join(base, wd);
}

function extractWrapperSummary(game) {
  const args = Array.isArray(game?.args) ? game.args : [];
  const psArg = args.find((a) => /\.(ps1|bat|cmd|py)$/i.test(String(a || "")));
  if (!psArg) return null;
  const full = path.isAbsolute(psArg)
    ? psArg
    : path.join(resolveWorkingDir(game) || String(game?.dir || ""), psArg);
  if (!fs.existsSync(full)) return null;
  try {
    const raw = fs.readFileSync(full, "utf8").slice(0, 3500);
    const synM = raw.match(/\.SYNOPSIS\s*\r?\n([\s\S]*?)(?=\r?\n\s*\.[A-Z]+|\r?\n\s*#>)/i);
    const descM = raw.match(/\.DESCRIPTION\s*\r?\n([\s\S]*?)(?=\r?\n\s*\.[A-Z]+|\r?\n\s*#>)/i);
    const lines = [];
    if (synM) lines.push(synM[1].trim());
    if (descM) {
      descM[1].split(/\r?\n/).map((s) => s.trim()).filter(Boolean).forEach((s) => lines.push(s));
    }
    return {
      file: path.basename(full),
      fullPath: full,
      summaryLines: lines.slice(0, 8)
    };
  } catch {
    return null;
  }
}

function buildHowItWorks(game) {
  const wd = resolveWorkingDir(game);
  const exe = String(game?.exe || "").trim();
  const args = Array.isArray(game?.args) ? game.args : [];
  const cmdLine = [exe, ...args.map((a) => (/\s/.test(String(a)) ? `"${a}"` : String(a)))].filter(Boolean).join(" ");
  const wrapper = extractWrapperSummary(game);
  return {
    command: cmdLine || "（未配置启动命令）",
    workingDir: wd || String(game?.dir || ""),
    inputMode: game?.inputMode || "desktop",
    requireAdmin: Boolean(game?.requireAdmin),
    keepGameOpenAfterDone: Boolean(game?.keepGameOpenAfterDone),
    stallMinutes: Number(game?.stallMinutes) || 15,
    donePatterns: Array.isArray(game?.donePatterns) ? game.donePatterns : [],
    errorPatterns: Array.isArray(game?.errorPatterns) ? game.errorPatterns : [],
    wrapper
  };
}

function inferFieldKind(value) {
  if (typeof value === "boolean") return "boolean";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  if (Array.isArray(value)) return "list";
  if (value && typeof value === "object") return "json";
  if (typeof value === "string" && value.length > 48) return "multiline";
  return "text";
}

function objToKvFields(obj, labelMap = {}) {
  const fields = [];
  for (const [key, value] of Object.entries(obj || {})) {
    if (String(key).startsWith("_") || String(key).startsWith("$")) continue;
    const kind = inferFieldKind(value);
    if (kind === "json") continue; // 复杂深层对象保持原样不破坏
    fields.push({
      key,
      label: labelMap[key] || key,
      kind,
      value
    });
  }
  return fields;
}

// ==================== 1. ok-script 适配器（ok-ww / ok-ef / ok-nte / ok-gf2） ====================
function detectOkScript(game) {
  const wd = resolveWorkingDir(game);
  const cfgDir = path.join(wd, "configs");
  const okPkg = path.join(wd, "ok");
  const mainPy = path.join(wd, "main.py");
  if (!fs.existsSync(cfgDir)) return null;
  if (!fs.existsSync(okPkg) && !fs.existsSync(mainPy)) return null;

  const args = Array.isArray(game?.args) ? game.args : [];
  const tIdx = args.indexOf("-t");
  const activeTaskArg = tIdx >= 0 && args[tIdx + 1] ? String(args[tIdx + 1]) : "";

  const files = fs.readdirSync(cfgDir)
    .filter((f) => f.endsWith(".json") && !f.includes(".bak") && !f.startsWith("tasks_page_") && !["devices.json", "main_window.json", "log_window.json", "child_session.json"].includes(f))
    .sort((a, b) => {
      const score = (fn) => {
        const base = fn.replace(/\.json$/i, "");
        if (activeTaskArg && base.toLowerCase() === activeTaskArg.toLowerCase()) return 0;
        if (/^MultiAccountDailyTask/i.test(base)) return 1;
        if (/^DailyTask$/i.test(base)) return 2;
        if (/^DailyRoutine/i.test(base)) return 3;
        if (/^AutoLogin/i.test(base)) return 4;
        if (/^Basic Options/i.test(base)) return 5;
        return 10;
      };
      return score(a) - score(b) || a.localeCompare(b);
    });

  const sections = [];
  for (const f of files.slice(0, 18)) {
    const fp = path.join(cfgDir, f);
    const data = readJsonSafe(fp, null);
    if (!data || typeof data !== "object" || Array.isArray(data)) continue;
    const fields = objToKvFields(data);
    if (!fields.length) continue;
    const taskName = f.replace(/\.json$/i, "");
    const isActiveTask = Boolean(activeTaskArg && taskName.toLowerCase() === activeTaskArg.toLowerCase());
    sections.push({
      id: `ok-cfg:${taskName}`,
      adapter: "ok-script",
      kind: "kv_form",
      title: taskName,
      subtitle: isActiveTask ? "当前一键巡航启动参数 (-t) 正在执行的任务配置" : "ok-script 任务配置文件",
      badge: isActiveTask ? "当前巡航任务" : "",
      filePath: fp,
      relPath: path.relative(String(game.dir), fp),
      editable: true,
      ...getBackupMeta(fp),
      fields
    });
  }

  // 读取已安装的 ok_import 插件、ok_tasks 自定义脚本、ok_templates 截图模板
  const plugins = [];
  const importDir = path.join(wd, "ok_import");
  if (fs.existsSync(importDir)) {
    for (const ent of fs.readdirSync(importDir, { withFileTypes: true })) {
      if (!ent.isDirectory() || ent.name === "__pycache__") continue;
      const mf = readJsonSafe(path.join(importDir, ent.name, "manifest.json"), null);
      plugins.push({
        id: ent.name,
        name: mf?.name || ent.name,
        version: mf?.version || "",
        description: mf?.description || mf?.author || "ok_import 本地插件模块",
        dir: path.join(importDir, ent.name)
      });
    }
  }
  const customTasksDir = path.join(wd, "ok_tasks");
  const customTasks = fs.existsSync(customTasksDir)
    ? fs.readdirSync(customTasksDir).filter((f) => f.endsWith(".py"))
    : [];
  const templatesDir = path.join(wd, "ok_templates");
  const templatesCount = fs.existsSync(templatesDir)
    ? fs.readdirSync(templatesDir).filter((f) => /\.(png|jpg|jpeg|json)$/i.test(f)).length
    : 0;

  return {
    engine: {
      id: "ok-script",
      label: "ok-script 引擎",
      badge: "ok-script",
      description: `检测到 ok-script 框架（${sections.length} 个任务配置 · ${plugins.length} 个扩展插件 · ${customTasks.length} 个自定义脚本 · ${templatesCount} 项特征模板）`
    },
    meta: {
      activeTaskArg,
      plugins,
      customTasks,
      templatesCount
    },
    sections
  };
}

// ==================== 2. MFAAvalonia / MaaFramework 适配器（MaaNikke / Maa-HBR / Maa-PCR / MaaBanG） ====================
function findMfaInstanceFiles(root) {
  const dirs = [
    path.join(root, "config", "instances"),
    path.join(root, "app", "config", "instances")
  ];
  try {
    for (const ent of fs.readdirSync(root, { withFileTypes: true })) {
      if (!ent.isDirectory() || ent.name.startsWith(".") || /^(logs|debug|cache|docs|vendor|third_party|resource|assets)$/i.test(ent.name)) continue;
      const subInst = path.join(root, ent.name, "config", "instances");
      if (fs.existsSync(subInst)) dirs.push(subInst);
    }
  } catch {}
  const found = [];
  for (const d of dirs) {
    if (!fs.existsSync(d)) continue;
    try {
      for (const f of fs.readdirSync(d).sort()) {
        if (!f.endsWith(".json") || f.endsWith(".sweetquest.bak")) continue;
        const fp = path.join(d, f);
        const data = readJsonSafe(fp, null);
        if (data && Array.isArray(data.TaskItems) && data.TaskItems.length) {
          found.push({ fp, data, name: f.replace(/\.json$/i, "") });
        }
      }
    } catch {}
  }
  return found;
}

function detectMfa(game) {
  const root = String(game?.dir || "");
  const instFiles = findMfaInstanceFiles(root);
  if (instFiles.length) {
    const sections = instFiles.map(({ fp, data, name }, sIdx) => {
      const tasks = data.TaskItems.map((t, idx) => {
        const enabled = t.check !== undefined ? Boolean(t.check) : Boolean(t.default_check);
        const optSummary = Array.isArray(t.option) && t.option.length
          ? t.option.map((o) => {
              if (typeof o === "string") return o;
              const sel = Array.isArray(o.selected_cases) && o.selected_cases.length ? `: ${o.selected_cases.join(",")}` : "";
              return `${o.name}${sel || (o.index !== undefined ? ` (#${o.index})` : "")}`;
            }).slice(0, 3).join(" · ")
          : "";
        return {
          index: idx,
          id: `${t.entry || t.name || idx}`,
          name: String(t.label || t.name || t.entry || `任务 ${idx + 1}`),
          entry: String(t.entry || ""),
          enabled,
          description: String(t.description || ""),
          optionSummary: optSummary
        };
      });
      const enabledCount = tasks.filter((t) => t.enabled).length;
      return {
        id: `mfa:inst:${sIdx}:${name}`,
        adapter: "mfa",
        kind: "task_list",
        title: instFiles.length > 1 ? `实例：${name}` : "日常任务模块清单（TaskItems）",
        subtitle: `控制器：${data.CurrentControllerName || "默认"} · 资源：${data.Resource || "默认"}（保存前自动留存 .sweetquest.bak 备份）`,
        badge: `${enabledCount}/${tasks.length} 已启用`,
        filePath: fp,
        relPath: path.relative(root, fp),
        editable: true,
        ...getBackupMeta(fp),
        tasks
      };
    });
    const totalTasks = sections.reduce((acc, s) => acc + s.tasks.length, 0);
    return {
      engine: {
        id: "mfa",
        label: "MaaFramework / MFAAvalonia",
        badge: "MaaFramework",
        description: `已识别 ${sections.length} 个实例配置 · 共 ${totalTasks} 项任务模块`
      },
      meta: { instanceCount: sections.length },
      sections
    };
  }

  // 兜底：若尚未生成 instances/*.json，只读透视标准 MaaFramework interface.json 的任务清单
  const ifaceCandidates = [path.join(root, "interface.json"), path.join(root, "app", "interface.json")];
  const ifp = ifaceCandidates.find((p) => fs.existsSync(p));
  if (!ifp) return null;
  const idata = readJsonSafe(ifp, null);
  if (!idata || !Array.isArray(idata.task) || !idata.task.length) return null;
  const tasks = idata.task.map((t, idx) => ({
    index: idx,
    id: `${t.entry || t.name || idx}`,
    name: String(t.name || t.entry || `任务 ${idx + 1}`),
    entry: String(t.entry || ""),
    enabled: Boolean(t.default_check),
    description: String(t.description || "").split(/\r?\n/)[0].slice(0, 120),
    optionSummary: Array.isArray(t.option) && t.option.length ? `可调选项：${t.option.slice(0, 3).join("、")}` : ""
  }));
  return {
    engine: {
      id: "mfa",
      label: "MaaFramework（interface.json）",
      badge: "MaaFramework",
      description: `已读取 ${idata.name || "MaaFramework"} 任务定义清单（${tasks.length} 项模块，当前尚未生成用户实例覆盖文件，呈只读透视）`
    },
    meta: { version: idata.version || "" },
    sections: [
      {
        id: "mfa:interface",
        adapter: "mfa",
        kind: "task_list",
        title: "内置任务清单（interface.json 只读）",
        subtitle: "在原脚本里运行/保存一次生成 config/instances/*.json 后，此处将自动支持直接勾选写回",
        badge: `${tasks.length} 项模块`,
        filePath: ifp,
        relPath: path.relative(root, ifp),
        editable: false,
        hasBackup: false,
        tasks
      }
    ]
  };
}

// ==================== 3. MXU / MaaFramework 新架构（MaaNikki） ====================
function detectMxu(game) {
  const root = String(game?.dir || "");
  const cfgDir = path.join(root, "config");
  if (!fs.existsSync(cfgDir)) return null;
  const mxuFile = fs.readdirSync(cfgDir).find((f) => /^mxu-.*\.json$/i.test(f));
  if (!mxuFile) return null;
  const fp = path.join(cfgDir, mxuFile);
  const data = readJsonSafe(fp, null);
  if (!data || !Array.isArray(data.instances) || !data.instances.length) return null;

  const sections = data.instances.map((inst, instIdx) => {
    const tasks = (inst.tasks || []).map((t, idx) => {
      const optKeys = t.optionValues && typeof t.optionValues === "object" ? Object.keys(t.optionValues) : [];
      return {
        index: idx,
        id: String(t.id || t.taskName || idx),
        name: String(t.taskName || t.id || `任务 ${idx + 1}`).replace(/^__MXU_PRETASK__/, "前置："),
        entry: String(t.taskName || ""),
        enabled: Boolean(t.enabled),
        description: "",
        optionSummary: optKeys.length ? `参数：${optKeys.slice(0, 3).join("、")}` : ""
      };
    });
    const enabledCount = tasks.filter((t) => t.enabled).length;
    return {
      id: `mxu:inst:${instIdx}`,
      adapter: "mxu",
      instanceIndex: instIdx,
      kind: "task_list",
      title: `实例：${inst.name || inst.id || "默认"}`,
      subtitle: `控制器：${inst.controllerName || "默认"} · 资源：${inst.resourceName || "默认"}`,
      badge: `${enabledCount}/${tasks.length} 已启用`,
      filePath: fp,
      relPath: path.relative(root, fp),
      editable: true,
      ...getBackupMeta(fp),
      tasks
    };
  });

  return {
    engine: {
      id: "mxu",
      label: "MaaFramework (MXU)",
      badge: "MXU",
      description: `已识别 ${data.instances.length} 个配置实例，支持直接勾选启用/禁用各任务模块`
    },
    meta: {},
    sections
  };
}

// ==================== 4. BetterGI（原神）适配器 ====================
function detectBetterGi(game) {
  const root = String(game?.dir || "");
  const odDir = path.join(root, "User", "OneDragon");
  if (!fs.existsSync(odDir)) return null;
  const jsonFile = fs.readdirSync(odDir).find((f) => f.endsWith(".json") && !f.includes(".bak"));
  if (!jsonFile) return null;
  const fp = path.join(odDir, jsonFile);
  const data = readJsonSafe(fp, null);
  if (!data || !data.TaskEnabledList || !data.TaskDefinitions) return null;

  const order = Array.isArray(data.TaskOrder) && data.TaskOrder.length
    ? data.TaskOrder
    : Object.keys(data.TaskDefinitions);
  const tasks = order.map((tid, idx) => ({
    index: idx,
    id: String(tid),
    name: String(data.TaskDefinitions[tid] || tid),
    entry: String(tid),
    enabled: Boolean(data.TaskEnabledList[tid]),
    description: "",
    optionSummary: ""
  }));
  const enabledCount = tasks.filter((t) => t.enabled).length;

  const keyParams = {};
  for (const k of Object.keys(BGI_FIELD_LABELS)) {
    if (data[k] !== undefined) keyParams[k] = data[k];
  }
  const paramFields = objToKvFields(keyParams, BGI_FIELD_LABELS);

  const sections = [
    {
      id: "bgi:tasks",
      adapter: "bettergi",
      kind: "task_list",
      title: `一条龙任务清单（${data.Name || jsonFile.replace(/\.json$/i, "")}）`,
      subtitle: "按 TaskOrder 顺序执行，勾选状态将直接同步回 BetterGI 一条龙配置",
      badge: `${enabledCount}/${tasks.length} 已启用`,
      filePath: fp,
      relPath: path.relative(root, fp),
      editable: true,
      ...getBackupMeta(fp),
      tasks
    }
  ];
  if (paramFields.length) {
    sections.push({
      id: "bgi:params",
      adapter: "bettergi-params",
      kind: "kv_form",
      title: "一条龙核心参数",
      subtitle: "秘境、合成台、首领讨伐与树脂保留设置",
      badge: `${paramFields.length} 项`,
      filePath: fp,
      relPath: path.relative(root, fp),
      editable: true,
      ...getBackupMeta(fp),
      fields: paramFields
    });
  }

  return {
    engine: {
      id: "bettergi",
      label: "BetterGI 一条龙",
      badge: "BetterGI",
      description: `已识别 BetterGI 一条龙配置「${data.Name || "默认"}」（${enabledCount}/${tasks.length} 项任务已启用）`
    },
    meta: {},
    sections
  };
}

// ==================== 5. OneDragon（绝区零）适配器 ====================
function parseSimpleYamlList(text, keyField, boolField) {
  const items = [];
  const lines = String(text || "").split(/\r?\n/);
  let cur = null;
  for (const line of lines) {
    const startM = line.match(/^\s*-\s+([a-zA-Z0-9_]+):\s*(.*)$/);
    if (startM) {
      if (cur) items.push(cur);
      cur = { [startM[1]]: startM[2].trim().replace(/^['"]|['"]$/g, "") };
      continue;
    }
    const kvM = line.match(/^\s+([a-zA-Z0-9_]+):\s*(.*)$/);
    if (kvM && cur) {
      const val = kvM[2].trim().replace(/^['"]|['"]$/g, "");
      cur[kvM[1]] = val === "true" ? true : val === "false" ? false : val;
    }
  }
  if (cur) items.push(cur);
  return items.filter((it) => it[keyField] !== undefined);
}

function updateYamlListBool(rawText, idKey, targetId, boolKey, nextVal) {
  const lines = String(rawText || "").split(/\r?\n/);
  let inTarget = false;
  let updated = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const startM = line.match(/^(\s*-\s+)([a-zA-Z0-9_]+):\s*(.*)$/);
    if (startM) {
      const val = startM[3].trim().replace(/^['"]|['"]$/g, "");
      inTarget = startM[2] === idKey && val === String(targetId);
      continue;
    }
    if (inTarget) {
      const kvM = line.match(/^(\s+)([a-zA-Z0-9_]+):\s*(true|false)\s*$/i);
      if (kvM && kvM[2] === boolKey) {
        lines[i] = `${kvM[1]}${boolKey}: ${nextVal ? "true" : "false"}`;
        updated = true;
        inTarget = false;
      }
    }
  }
  return { text: lines.join("\n"), updated };
}

function detectOneDragon(game) {
  const root = String(game?.dir || "");
  const odYml = path.join(root, "config", "one_dragon.yml");
  if (!fs.existsSync(odYml)) return null;

  const sections = [];
  const odRaw = fs.readFileSync(odYml, "utf8");
  const instances = parseSimpleYamlList(odRaw, "idx", "active_in_od");
  if (instances.length) {
    const instTasks = instances.map((it, idx) => ({
      index: idx,
      id: String(it.idx),
      name: `实例 ${it.idx}：${it.name || "未命名账号"}`,
      entry: String(it.idx),
      enabled: Boolean(it.active_in_od),
      description: it.force_login_before_run ? "运行前强制切号登录" : "",
      optionSummary: it.active ? "当前选中实例" : ""
    }));
    const onCnt = instTasks.filter((t) => t.enabled).length;
    sections.push({
      id: "od:instances",
      adapter: "onedragon-instances",
      kind: "task_list",
      title: "多账号一条龙实例开关（one_dragon.yml）",
      subtitle: "勾选后该账号会参与 OneDragon 一条龙轮巡",
      badge: `${onCnt}/${instTasks.length} 参与一条龙`,
      filePath: odYml,
      relPath: path.relative(root, odYml),
      editable: true,
      ...getBackupMeta(odYml),
      tasks: instTasks
    });
  }

  // 找到第一个启用或 01 实例的 _group.yml
  const activeInst = instances.find((x) => x.active_in_od) || instances[0];
  const instFolder = String(activeInst?.idx || 1).padStart(2, "0");
  const grpYml = path.join(root, "config", instFolder, "one_dragon", "_group.yml");
  if (fs.existsSync(grpYml)) {
    const grpRaw = fs.readFileSync(grpYml, "utf8");
    const apps = parseSimpleYamlList(grpRaw, "app_id", "enabled");
    if (apps.length) {
      const appTasks = apps.map((a, idx) => ({
        index: idx,
        id: String(a.app_id),
        name: ZZZ_APP_LABELS[a.app_id] || String(a.app_id),
        entry: String(a.app_id),
        enabled: Boolean(a.enabled),
        description: `模块 ID：${a.app_id}`,
        optionSummary: ""
      }));
      const onCnt = appTasks.filter((t) => t.enabled).length;
      sections.push({
        id: `od:apps:${instFolder}`,
        adapter: "onedragon-apps",
        kind: "task_list",
        title: `实例 ${instFolder} 一条龙功能模块（_group.yml）`,
        subtitle: "无损行级写回 YAML，绝不破坏其他配置与注释",
        badge: `${onCnt}/${appTasks.length} 已启用`,
        filePath: grpYml,
        relPath: path.relative(root, grpYml),
        editable: true,
        ...getBackupMeta(grpYml),
        tasks: appTasks
      });
    }
  }

  return {
    engine: {
      id: "onedragon",
      label: "OneDragon 一条龙",
      badge: "OneDragon",
      description: `已识别 ${instances.length} 个多账号实例与一条龙任务清单`
    },
    meta: { instanceCount: instances.length },
    sections
  };
}

// ==================== 6. MAA 原版（明日方舟）适配器 ====================
function detectMaaClassic(game) {
  const root = String(game?.dir || "");
  const candidates = [
    path.join(root, "config", "gui.new.json"),
    path.join(root, "config", "gui.json")
  ];
  const fp = candidates.find((p) => fs.existsSync(p));
  if (!fp) return null;
  const data = readJsonSafe(fp, null);
  const queue = data?.Configurations?.Default?.TaskQueue;
  if (!Array.isArray(queue) || !queue.length) return null;

  const tasks = queue.map((t, idx) => ({
    index: idx,
    id: String(t.TaskType || t.Name || idx),
    name: String(t.Name || t.TaskType || `任务 ${idx + 1}`),
    entry: String(t.TaskType || ""),
    enabled: Boolean(t.IsEnable),
    description: t.AccountName ? `账号：${t.AccountName}` : "",
    optionSummary: t.Stage ? `关卡：${t.Stage}` : ""
  }));
  const enabledCount = tasks.filter((t) => t.enabled).length;

  return {
    engine: {
      id: "maa",
      label: "MAA 原版配置",
      badge: "MAA",
      description: `已识别 Default 任务队列共 ${tasks.length} 项（当前启用 ${enabledCount} 项）`
    },
    meta: {},
    sections: [
      {
        id: "maa:queue",
        adapter: "maa",
        kind: "task_list",
        title: "MAA 日常任务队列（TaskQueue）",
        subtitle: "勾选状态同步写回 MAA 配置（每次修改自动保留 .sweetquest.bak）",
        badge: `${enabledCount}/${tasks.length} 已启用`,
        filePath: fp,
        relPath: path.relative(root, fp),
        editable: true,
        ...getBackupMeta(fp),
        tasks
      }
    ]
  };
}

// ==================== 统一入口：识别 / 保存 / 还原 ====================
export function inspectScriptEngine(game) {
  if (!game || !game.dir || !fs.existsSync(game.dir)) {
    return {
      ok: true,
      exists: false,
      engine: { id: "generic", label: "未定位目录", badge: "未配置", description: "脚本目录不存在或尚未配置" },
      howItWorks: buildHowItWorks(game),
      meta: {},
      sections: []
    };
  }

  const detected =
    detectOkScript(game) ||
    detectMfa(game) ||
    detectMxu(game) ||
    detectBetterGi(game) ||
    detectOneDragon(game) ||
    detectMaaClassic(game) || {
      engine: {
        id: "generic",
        label: "通用本地脚本 / 包装器",
        badge: "通用脚本",
        description: "未检测到内置 5 大标准配置格式，已展示底层启动命令、包装脚本原理与日志判定规则"
      },
      meta: {},
      sections: []
    };

  return {
    ok: true,
    exists: true,
    ...detected,
    howItWorks: buildHowItWorks(game)
  };
}

export function saveScriptSection(game, { adapter = "", filePath = "", instanceIndex = 0, updates = {} } = {}) {
  const fp = assertInsideGameDir(game?.dir, filePath);
  if (!fs.existsSync(fp)) throw new Error(`配置文件不存在：${fp}`);

  if (adapter === "ok-script") {
    const data = readJsonSafe(fp, null);
    if (!data || typeof data !== "object") throw new Error("无法解析 ok-script JSON 配置文件");
    for (const [k, v] of Object.entries(updates || {})) {
      if (Object.prototype.hasOwnProperty.call(data, k)) {
        data[k] = v;
      }
    }
    backupAndWriteAtomic(fp, JSON.stringify(data, null, 4) + "\n");
    return { ok: true, filePath: fp, backupPath: getBackupPath(fp) };
  }

  if (adapter === "mfa") {
    const data = readJsonSafe(fp, null);
    if (!data || !Array.isArray(data.TaskItems)) throw new Error("无法解析 MFAAvalonia 配置文件");
    const enabledMap = updates?.enabledByIndex || {};
    data.TaskItems.forEach((t, idx) => {
      if (Object.prototype.hasOwnProperty.call(enabledMap, String(idx))) {
        const flag = Boolean(enabledMap[String(idx)]);
        t.check = flag;
        if (t.default_check !== undefined) t.default_check = flag;
      }
    });
    backupAndWriteAtomic(fp, JSON.stringify(data, null, 2) + "\n");
    return { ok: true, filePath: fp, backupPath: getBackupPath(fp) };
  }

  if (adapter === "mxu") {
    const data = readJsonSafe(fp, null);
    const inst = data?.instances?.[Number(instanceIndex) || 0];
    if (!inst || !Array.isArray(inst.tasks)) throw new Error("无法解析 MXU 实例配置");
    const enabledMap = updates?.enabledByIndex || {};
    inst.tasks.forEach((t, idx) => {
      if (Object.prototype.hasOwnProperty.call(enabledMap, String(idx))) {
        t.enabled = Boolean(enabledMap[String(idx)]);
      }
    });
    backupAndWriteAtomic(fp, JSON.stringify(data, null, 2) + "\n");
    return { ok: true, filePath: fp, backupPath: getBackupPath(fp) };
  }

  if (adapter === "bettergi") {
    const data = readJsonSafe(fp, null);
    if (!data || !data.TaskEnabledList) throw new Error("无法解析 BetterGI 一条龙配置");
    const enabledById = updates?.enabledById || {};
    for (const [tid, flag] of Object.entries(enabledById)) {
      if (Object.prototype.hasOwnProperty.call(data.TaskEnabledList, tid)) {
        data.TaskEnabledList[tid] = Boolean(flag);
      }
    }
    backupAndWriteAtomic(fp, JSON.stringify(data, null, 2) + "\n");
    return { ok: true, filePath: fp, backupPath: getBackupPath(fp) };
  }

  if (adapter === "bettergi-params") {
    const data = readJsonSafe(fp, null);
    if (!data || typeof data !== "object") throw new Error("无法解析 BetterGI 参数配置");
    for (const [k, v] of Object.entries(updates || {})) {
      if (Object.prototype.hasOwnProperty.call(data, k)) {
        data[k] = v;
      }
    }
    backupAndWriteAtomic(fp, JSON.stringify(data, null, 2) + "\n");
    return { ok: true, filePath: fp, backupPath: getBackupPath(fp) };
  }

  if (adapter === "onedragon-instances" || adapter === "onedragon-apps") {
    let raw = fs.readFileSync(fp, "utf8");
    const idKey = adapter === "onedragon-instances" ? "idx" : "app_id";
    const boolKey = adapter === "onedragon-instances" ? "active_in_od" : "enabled";
    const enabledById = updates?.enabledById || {};
    for (const [id, flag] of Object.entries(enabledById)) {
      const r = updateYamlListBool(raw, idKey, id, boolKey, Boolean(flag));
      raw = r.text;
    }
    backupAndWriteAtomic(fp, raw);
    return { ok: true, filePath: fp, backupPath: getBackupPath(fp) };
  }

  if (adapter === "maa") {
    const data = readJsonSafe(fp, null);
    const queue = data?.Configurations?.Default?.TaskQueue;
    if (!Array.isArray(queue)) throw new Error("无法解析 MAA TaskQueue 配置");
    const enabledMap = updates?.enabledByIndex || {};
    queue.forEach((t, idx) => {
      if (Object.prototype.hasOwnProperty.call(enabledMap, String(idx))) {
        t.IsEnable = Boolean(enabledMap[String(idx)]);
      }
    });
    backupAndWriteAtomic(fp, JSON.stringify(data, null, 4) + "\n");
    return { ok: true, filePath: fp, backupPath: getBackupPath(fp) };
  }

  throw new Error(`暂不支持的引擎适配器：${adapter}`);
}

export function restoreScriptBackup(game, { filePath = "" } = {}) {
  const fp = assertInsideGameDir(game?.dir, filePath);
  const bp = getBackupPath(fp);
  if (!fs.existsSync(bp)) throw new Error("未找到可还原的备份文件（.sweetquest.bak）");
  const content = fs.readFileSync(bp);
  const tmp = `${fp}.sq-restore.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, content);
  fs.renameSync(tmp, fp);
  return { ok: true, filePath: fp };
}
