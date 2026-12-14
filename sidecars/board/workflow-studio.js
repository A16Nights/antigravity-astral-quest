// 星辉委托板 · 巡航工坊（AstralQuest Workflow Studio）
// 三视图模块化设计：✏️ 脚本步骤 | 🖼️ 特征模板（画布框选裁剪 + 实测找图） | 🧩 模板预设
(() => {
  const WF_UI = {
    loaded: false,
    loading: false,
    error: "",
    categories: [],
    catalog: [],
    presets: [],
    hasBuiltinPresetChanges: false,
    editingPreset: null,
    presetExpandedSteps: new Set(),
    workflows: {},
    effectiveByGame: {},
    templates: [],
    selectedGameId: "",
    overviewPlanId: "",
    subTab: "overview", // overview | steps | templates | presets
    searchPalette: "",
    collapsedCats: new Set(),
    draftByGame: new Map(),
    expandedSteps: new Set(),
    testByStep: new Map(),
    tplSearch: "",
    tplName: "",
    tplCategory: "通用",
    matchByTpl: new Map(),
    capture: { dataUrl: "", width: 0, height: 0, imgEl: null, rect: null }
  };

  const makeStepId = () => `st_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const catalogByType = (type) => WF_UI.catalog.find((c) => c.type === type) || null;

  async function ensureMetaLoaded(force = false) {
    if (!force && (WF_UI.loaded || WF_UI.loading)) return;
    WF_UI.loading = true;
    WF_UI.error = "";
    try {
      const r = await api("/api/workflows/meta");
      WF_UI.categories = Array.isArray(r.categories) ? r.categories : [];
      WF_UI.catalog = Array.isArray(r.catalog) ? r.catalog : [];
      WF_UI.presets = Array.isArray(r.presets) ? r.presets : [];
      WF_UI.hasBuiltinPresetChanges = Boolean(r.hasBuiltinPresetChanges);
      WF_UI.workflows = r.workflows && typeof r.workflows === "object" ? r.workflows : {};
      WF_UI.effectiveByGame = r.effectiveByGame && typeof r.effectiveByGame === "object" ? r.effectiveByGame : {};
      WF_UI.templates = Array.isArray(r.templates) ? r.templates : [];
      WF_UI.loaded = true;
    } catch (e) {
      WF_UI.error = e?.message || String(e);
    } finally {
      WF_UI.loading = false;
      if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();
    }
  }

  function getDraft(gameId) {
    if (!gameId) return { gameId: "", enabled: false, description: "", steps: [], dirty: false };
    let d = WF_UI.draftByGame.get(gameId);
    if (d) return d;
    const saved = WF_UI.workflows[gameId];
    d = {
      gameId,
      enabled: Boolean(saved?.enabled),
      description: String(saved?.description || ""),
      steps: Array.isArray(saved?.steps) ? JSON.parse(JSON.stringify(saved.steps)) : [],
      dirty: false
    };
    WF_UI.draftByGame.set(gameId, d);
    return d;
  }

  // 前端实时推算「底层如何实现」透明命令条，随参数修改即时更新
  function describeStepLocal(step, game) {
    const p = step?.params || {};
    const tplName = (id) => {
      const hit = WF_UI.templates.find((t) => t.id === id);
      return hit ? `「${hit.name}」(${hit.width}x${hit.height})` : (id || "未选模板");
    };
    switch (step?.type) {
      case "adb_launch_mumu":
        return `MuMuManager.exe api -v ${p.vmIndex ?? 1} launch_player → 等待 ${p.waitSeconds ?? 18}s`;
      case "adb_wait":
        return `adb connect ${p.addr || "127.0.0.1:16416"} && 轮询 get-state=device (超时 ${p.timeoutSec ?? 45}s)`;
      case "adb_stop_app":
        return `adb -s ${p.addr || "?"} shell am force-stop [${p.packages || "无"}]`;
      case "adb_start_app":
        return `adb -s ${p.addr || "?"} shell monkey -p ${p.pkg || "?"} -c LAUNCHER 1 → 等 ${p.waitSeconds ?? 18}s`;
      case "adb_tap_ratio":
        return `adb -s ${p.addr || "?"} wm size 换算 (${p.xRatio ?? 0.5}, ${p.yRatio ?? 0.5}) → input tap ×${p.repeat ?? 1} (每 ${p.intervalSec ?? 2.5}s)`;
      case "adb_keyevent":
        return `adb -s ${p.addr || "?"} shell input keyevent ${p.keycode || "4"}`;
      case "win_kill_process":
        return `Stop-Process -Name [${p.processNames || "无"}] -Force${p.ignoreMissing !== false ? " (无则忽略)" : ""}`;
      case "win_launch":
        return `Start-Process "${p.filePath || "(未填)"}" ${p.args || ""} (${p.waitForExit ? "同步等待结束" : `后台拉起等 ${p.waitAfterSec ?? 3}s`})`;
      case "win_focus":
        return `Win32 ShowWindow+SetForegroundWindow 匹配标题含「${p.titleKeyword || "?"}」(超时 ${p.waitTimeoutSec ?? 10}s)`;
      case "win_shell":
        return `powershell.exe -NoProfile → ${String(p.script || "").replace(/\s+/g, " ").slice(0, 72)}`;
      case "mouse_click_ratio":
        return `Win32 SetCursorPos+mouse_event(${p.button || "left"}) 相对${p.titleKeyword ? `窗口「${p.titleKeyword}」` : "主屏"} (${p.xRatio ?? 0.5}, ${p.yRatio ?? 0.5}) ×${p.repeat ?? 1}`;
      case "mouse_click_abs":
        return `Win32 SetCursorPos(${p.x ?? 0}, ${p.y ?? 0}) + mouse_event(${p.button || "left"})`;
      case "key_press":
        return `SendKeys.SendWait("${p.keys || "{ESC}"}") ×${p.repeat ?? 1} (间隔 ${p.intervalSec ?? 0.5}s)`;
      case "visual_find_click":
        return `.NET LockBits 找图 ${tplName(p.templateId)} ≥ ${Math.round((Number(p.threshold ?? 0.85)) * 100)}% → 点击中心(${p.offsetX || 0},${p.offsetY || 0}) [${p.optional !== false ? "未中跳过" : "必中"}]`;
      case "visual_wait_template":
        return `.NET LockBits 轮询等待 ${tplName(p.templateId)} ≥ ${Math.round((Number(p.threshold ?? 0.85)) * 100)}% (超时 ${p.timeoutSec ?? 30}s)`;
      case "ctrl_sleep":
        return `Sleep ${p.seconds ?? 5}s${p.reason ? `（${p.reason}）` : ""}`;
      case "run_core_script": {
        const exe = p.exeOverride || game?.exe || "默认主程序";
        const args = p.argsOverride || (Array.isArray(game?.args) ? game.args.join(" ") : "");
        return `核心运行器拉起 ${exe}${args ? " " + args : ""} + 日志/卡死监控 + 自动干预`;
      }
      case "notify_qq":
        return `SnowLuma QQ 播报：「${String(p.message || "").slice(0, 48)}」`;
      case "log_note":
        return `写入运行日志：[标记] ${String(p.text || "").slice(0, 60)}`;
      default:
        return `动作类型：${step?.type || "unknown"}`;
    }
  }

  // ==================== 交互事件 ====================
  window.openWorkflowStudioForGame = (gameId) => {
    if (gameId) WF_UI.selectedGameId = gameId;
    WF_UI.subTab = "steps";
    if (typeof window.setStudioSubView === "function") window.setStudioSubView("workflow");
  };

  window.wfSelectGame = (gameId) => {
    WF_UI.selectedGameId = gameId;
    if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();
  };

  window.wfSetSubTab = (tab) => {
    WF_UI.subTab = tab;
    if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();
  };

  window.wfToggleEnabled = (checked) => {
    const d = getDraft(WF_UI.selectedGameId);
    d.enabled = Boolean(checked);
    d.dirty = true;
    if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();
  };

  window.wfSearchPalette = (val) => {
    WF_UI.searchPalette = String(val || "");
    if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();
  };

  window.wfToggleCat = (catId) => {
    if (WF_UI.collapsedCats.has(catId)) WF_UI.collapsedCats.delete(catId);
    else WF_UI.collapsedCats.add(catId);
    if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();
  };

  window.wfAddStep = (type) => {
    const def = catalogByType(type);
    if (!def || !WF_UI.selectedGameId) return;
    const d = getDraft(WF_UI.selectedGameId);
    const step = {
      id: makeStepId(),
      type: def.type,
      title: def.name,
      enabled: true,
      params: JSON.parse(JSON.stringify(def.defaultParams || {}))
    };
    d.steps.push(step);
    d.dirty = true;
    WF_UI.expandedSteps.add(step.id);
    if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();
  };

  window.wfToggleStepExpand = (stepId) => {
    if (WF_UI.expandedSteps.has(stepId)) WF_UI.expandedSteps.delete(stepId);
    else WF_UI.expandedSteps.add(stepId);
    if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();
  };

  window.wfUpdateStepField = (stepId, field, val) => {
    const d = getDraft(WF_UI.selectedGameId);
    const st = d.steps.find((s) => s.id === stepId);
    if (!st) return;
    if (field === "title") st.title = String(val || "");
    else if (field === "enabled") st.enabled = Boolean(val);
    d.dirty = true;
    if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();
  };

  window.wfUpdateStepParam = (stepId, key, kind, rawVal) => {
    const d = getDraft(WF_UI.selectedGameId);
    const st = d.steps.find((s) => s.id === stepId);
    if (!st) return;
    st.params = st.params || {};
    let v = rawVal;
    if (kind === "boolean") v = Boolean(rawVal);
    else if (kind === "integer") v = parseInt(rawVal, 10) || 0;
    else if (kind === "number") v = Number(rawVal) || 0;
    else v = String(rawVal ?? "");
    st.params[key] = v;
    d.dirty = true;
    if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();
  };

  let _wfDrag = null;
  window.wfStepDragStart = (scope, idx, ev) => {
    _wfDrag = { scope, fromIdx: idx };
    const card = ev.currentTarget;
    if (card) card.style.opacity = "0.45";
    if (ev.dataTransfer) {
      ev.dataTransfer.effectAllowed = "move";
      ev.dataTransfer.setData("text/plain", String(idx));
    }
  };
  window.wfStepDragOver = (scope, idx, ev) => {
    if (!_wfDrag || _wfDrag.scope !== scope || _wfDrag.fromIdx === idx) return;
    ev.preventDefault();
    const card = ev.currentTarget;
    if (!card) return;
    const rect = card.getBoundingClientRect();
    const isTop = (ev.clientY - rect.top) < rect.height / 2;
    card.style.boxShadow = isTop ? "inset 0 2.5px 0 0 #38bdf8" : "inset 0 -2.5px 0 0 #38bdf8";
  };
  window.wfStepDragLeave = (ev) => {
    if (ev.currentTarget) ev.currentTarget.style.boxShadow = "";
  };
  window.wfStepDragEnd = (ev) => {
    if (ev.currentTarget) {
      ev.currentTarget.style.opacity = "";
      ev.currentTarget.style.boxShadow = "";
    }
    _wfDrag = null;
  };
  window.wfStepDrop = (scope, idx, ev) => {
    ev.preventDefault();
    const card = ev.currentTarget;
    if (card) card.style.boxShadow = "";
    if (!_wfDrag || _wfDrag.scope !== scope || _wfDrag.fromIdx === idx) return;
    const fromIdx = _wfDrag.fromIdx;
    const rect = card ? card.getBoundingClientRect() : { top: 0, height: 1 };
    const isTop = (ev.clientY - rect.top) < rect.height / 2;
    const list = scope === "preset" ? WF_UI.editingPreset?.steps : getDraft(WF_UI.selectedGameId)?.steps;
    if (!Array.isArray(list)) return;
    const [moved] = list.splice(fromIdx, 1);
    let insertAt = isTop ? idx : idx + 1;
    if (fromIdx < insertAt) insertAt -= 1;
    list.splice(insertAt, 0, moved);
    _wfDrag = null;
    if (scope === "draft") {
      const d = getDraft(WF_UI.selectedGameId);
      d.dirty = true;
      if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();
      if (typeof window.wfSaveWorkflow === "function") window.wfSaveWorkflow();
    } else {
      if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();
    }
  };

  window.wfMoveStep = (idx, delta) => {
    const d = getDraft(WF_UI.selectedGameId);
    const target = idx + delta;
    if (target < 0 || target >= d.steps.length) return;
    const [item] = d.steps.splice(idx, 1);
    d.steps.splice(target, 0, item);
    d.dirty = true;
    if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();
    if (typeof window.wfSaveWorkflow === "function") window.wfSaveWorkflow();
  };

  window.wfDupStep = (idx) => {
    const d = getDraft(WF_UI.selectedGameId);
    const src = d.steps[idx];
    if (!src) return;
    const copy = JSON.parse(JSON.stringify(src));
    copy.id = makeStepId();
    copy.title = `${copy.title || "步骤"} (副本)`;
    d.steps.splice(idx + 1, 0, copy);
    d.dirty = true;
    WF_UI.expandedSteps.add(copy.id);
    if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();
  };

  window.wfDeleteStep = (idx) => {
    const d = getDraft(WF_UI.selectedGameId);
    d.steps.splice(idx, 1);
    d.dirty = true;
    if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();
  };

  window.wfSaveWorkflow = async (btn = null) => {
    const gameId = WF_UI.selectedGameId;
    if (!gameId) return;
    const d = getDraft(gameId);
    await window.sqWithBtn(
      btn || `wf-save-${gameId}`,
      { fbKey: `wf-save-${gameId}`, busyLabel: "保存中...", okLabel: "✓ 已保存流程", okToast: "自定义巡航流程已保存！", errPrefix: "保存失败" },
      async () => {
        const r = await api("/api/workflows/save", {
          method: "POST",
          body: JSON.stringify({
            gameId,
            enabled: d.enabled,
            description: d.description,
            steps: d.steps
          })
        });
        WF_UI.workflows = r.workflows || WF_UI.workflows;
        if (r.effectiveByGame) WF_UI.effectiveByGame = r.effectiveByGame;
        d.dirty = false;
        if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();
      }
    );
  };

  window.wfReloadOverview = async (btn = null) => {
    await window.sqWithBtn(
      btn || "wf-reload-ov",
      { fbKey: "wf-reload-ov", busyLabel: "刷新中...", okLabel: "✓ 已刷新" },
      async () => { await ensureMetaLoaded(true); }
    );
  };

  window.wfSelectOverviewPlan = (planId) => {
    WF_UI.overviewPlanId = String(planId || "");
    if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();
  };

  window.wfAdoptBuiltinSteps = async (gameId = "") => {
    const gid = gameId || WF_UI.selectedGameId;
    if (!gid) return;
    const eff = WF_UI.effectiveByGame[gid];
    const srcSteps = eff?.builtinSteps || [];
    if (!srcSteps.length) {
      toast("该游戏没有可导入的内置步骤，可以直接从左侧添加积木~", "warn");
      return;
    }
    const d = getDraft(gid);
    if (d.steps.length > 0 && !await window.askPanel(`确定用当前真实在跑的 ${srcSteps.length} 个内置步骤替换当前草稿吗？`)) return;
    d.steps = srcSteps.map((s) => ({
      id: makeStepId(),
      type: s.type,
      title: s.title,
      enabled: true,
      params: JSON.parse(JSON.stringify(s.params || {}))
    }));
    d.enabled = true;
    d.dirty = true;
    WF_UI.selectedGameId = gid;
    WF_UI.subTab = "steps";
    toast(`已接管当前真实配置的 ${d.steps.length} 个步骤！按需微调后点「💾 保存流程」生效~`, "ok");
    if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();
  };

  window.wfOpenGameSteps = (gameId, autoAdopt = false) => {
    if (!gameId) return;
    WF_UI.selectedGameId = gameId;
    const d = getDraft(gameId);
    if (autoAdopt && d.steps.length === 0) {
      window.wfAdoptBuiltinSteps(gameId);
      return;
    }
    WF_UI.subTab = "steps";
    if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();
  };

  window.wfJumpToScriptConfig = (gameId) => {
    if (typeof window.selectStudioScript === "function") window.selectStudioScript(gameId);
    if (typeof window.setStudioSubView === "function") window.setStudioSubView("scripts");
  };

  window.wfTestStep = async (stepId, btn = null) => {
    const gameId = WF_UI.selectedGameId;
    const d = getDraft(gameId);
    const st = d.steps.find((s) => s.id === stepId);
    if (!st) return;
    WF_UI.testByStep.set(stepId, { running: true, ok: true, text: "正在试跑该步骤...", logs: [] });
    if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();
    await window.sqWithBtn(
      btn || `wf-test-${stepId}`,
      { fbKey: `wf-test-${stepId}`, busyLabel: "试跑中...", okLabel: "▶ 试跑" },
      async () => {
        try {
          const r = await api("/api/workflows/test-step", {
            method: "POST",
            body: JSON.stringify({ gameId, step: st })
          });
          const ok = Boolean(r?.result?.ok);
          const msg = r?.result?.summary || r?.result?.error || (ok ? "执行完成" : "执行失败");
          WF_UI.testByStep.set(stepId, { running: false, ok, text: msg, logs: r.logs || [] });
          toast(ok ? `试跑成功：${msg}` : `试跑失败：${msg}`, ok ? "ok" : "err");
        } catch (e) {
          WF_UI.testByStep.set(stepId, { running: false, ok: false, text: e?.message || String(e), logs: [] });
        }
        if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();
      }
    );
  };

  window.wfApplyPreset = async (presetId, mode = "replace") => {
    const preset = WF_UI.presets.find((p) => p.id === presetId);
    if (!preset || !WF_UI.selectedGameId) return;
    const d = getDraft(WF_UI.selectedGameId);
    if (mode === "replace" && d.steps.length > 0 && !await window.askPanel(`确定用预设「${preset.name}」替换当前游戏的 ${d.steps.length} 个步骤吗？（保存前不会覆盖原配置）`)) {
      return;
    }
    const clones = (preset.steps || []).map((s) => ({
      id: makeStepId(),
      type: s.type,
      title: s.title,
      enabled: s.enabled !== false,
      params: JSON.parse(JSON.stringify(s.params || {}))
    }));
    d.steps = mode === "append" ? d.steps.concat(clones) : clones;
    if (!d.description) d.description = preset.description || "";
    d.enabled = true;
    d.dirty = true;
    WF_UI.subTab = "steps";
    toast(`已载入预设「${preset.name}」，确认参数后点「💾 保存流程」生效~`, "ok");
    if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();
  };

  window.wfExportJson = () => {
    const gameId = WF_UI.selectedGameId;
    if (!gameId) return;
    const d = getDraft(gameId);
    const payload = { version: 1, gameId, enabled: d.enabled, description: d.description, steps: d.steps };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `astral-quest-workflow-${gameId}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  window.wfImportJsonFile = (inputEl) => {
    const file = inputEl?.files?.[0];
    if (!file || !WF_UI.selectedGameId) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const obj = JSON.parse(String(reader.result || "{}"));
        if (!Array.isArray(obj.steps)) throw new Error("JSON 中缺少 steps 数组");
        const d = getDraft(WF_UI.selectedGameId);
        d.steps = obj.steps.map((s) => ({
          id: makeStepId(),
          type: String(s.type || "log_note"),
          title: String(s.title || s.type || "未命名步骤"),
          enabled: s.enabled !== false,
          params: s.params && typeof s.params === "object" ? s.params : {}
        }));
        if (typeof obj.enabled === "boolean") d.enabled = obj.enabled;
        if (typeof obj.description === "string") d.description = obj.description;
        d.dirty = true;
        WF_UI.subTab = "steps";
        toast(`已导入 ${d.steps.length} 个步骤，记得点「💾 保存流程」~`, "ok");
        if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();
      } catch (e) {
        toast(`导入失败：${e?.message || e}`, "err");
      } finally {
        inputEl.value = "";
      }
    };
    reader.readAsText(file, "utf8");
  };

  // ==================== 截图特征模板与 Canvas 框选 ====================
  window.wfCaptureScreen = async (btn = null) => {
    await window.sqWithBtn(
      btn || "wf-cap-screen",
      { fbKey: "wf-cap-screen", busyLabel: "截屏中...", okLabel: "✓ 已截取屏幕", errPrefix: "截屏失败" },
      async () => {
        const r = await api("/api/templates/capture", { method: "POST", body: "{}" });
        if (!r?.dataUrl) throw new Error("未拿到屏幕截图数据");
        const img = new Image();
        await new Promise((resolve, reject) => {
          img.onload = resolve;
          img.onerror = () => reject(new Error("截图解码失败"));
          img.src = r.dataUrl;
        });
        WF_UI.capture = { dataUrl: r.dataUrl, width: r.width || img.naturalWidth, height: r.height || img.naturalHeight, imgEl: img, rect: null };
        if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();
      }
    );
  };

  window.wfUpdateTplMeta = (field, val) => {
    if (field === "name") WF_UI.tplName = String(val || "");
    else if (field === "category") WF_UI.tplCategory = String(val || "");
    else if (field === "search") {
      WF_UI.tplSearch = String(val || "");
      if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();
    }
  };

  window.wfSaveCroppedTemplate = async (btn = null) => {
    const cap = WF_UI.capture;
    if (!cap.imgEl || !cap.rect || cap.rect.w < 8 || cap.rect.h < 8) {
      toast("请先截屏并在画布上鼠标拖拽框选需要识别的区域（至少 8×8 像素）", "warn");
      return;
    }
    const { x, y, w, h } = cap.rect;
    const off = document.createElement("canvas");
    off.width = Math.round(w);
    off.height = Math.round(h);
    const ctx = off.getContext("2d");
    ctx.drawImage(cap.imgEl, Math.round(x), Math.round(y), Math.round(w), Math.round(h), 0, 0, off.width, off.height);
    const dataUrl = off.toDataURL("image/png");

    await window.sqWithBtn(
      btn || "wf-save-tpl",
      { fbKey: "wf-save-tpl", busyLabel: "保存模板...", okLabel: "✓ 已保存模板", okToast: "特征模板已裁剪保存！可在视觉积木中选用~", errPrefix: "保存模板失败" },
      async () => {
        const r = await api("/api/templates/save", {
          method: "POST",
          body: JSON.stringify({
            name: WF_UI.tplName.trim() || `按钮_${off.width}x${off.height}`,
            category: WF_UI.tplCategory.trim() || "通用",
            gameId: WF_UI.selectedGameId || "",
            dataUrl,
            width: off.width,
            height: off.height
          })
        });
        WF_UI.templates = Array.isArray(r.templates) ? r.templates : WF_UI.templates;
        WF_UI.tplName = "";
        if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();
      }
    );
  };

  window.wfMatchTemplate = async (tplId, btn = null) => {
    await window.sqWithBtn(
      btn || `wf-match-${tplId}`,
      { fbKey: `wf-match-${tplId}`, busyLabel: "匹配中...", okLabel: "🎯 实测找图", errPrefix: "找图失败" },
      async () => {
        const r = await api("/api/templates/match", {
          method: "POST",
          body: JSON.stringify({ id: tplId, threshold: 0.85 })
        });
        WF_UI.matchByTpl.set(tplId, r);
        const pct = Math.round((r.score || 0) * 1000) / 10;
        toast(
          r.found
            ? `命中目标！相似度 ${pct}% · 中心 (${r.centerX}, ${r.centerY}) · ${r.elapsedMs}ms`
            : `未命中（最高相似度 ${pct}% < 85%，耗时 ${r.elapsedMs}ms）`,
          r.found ? "ok" : "warn"
        );
        if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();
      }
    );
  };

  window.wfDeleteTemplate = async (tplId) => {
    if (!await window.askPanel("确定要删除这张特征模板图吗？")) return;
    try {
      const r = await api("/api/templates/delete", { method: "POST", body: JSON.stringify({ id: tplId }) });
      WF_UI.templates = Array.isArray(r.templates) ? r.templates : WF_UI.templates;
      WF_UI.matchByTpl.delete(tplId);
      toast("已删除特征模板", "ok");
      if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();
    } catch (e) {
      toast(`删除失败：${e?.message || e}`, "err");
    }
  };

  function bindCropCanvas() {
    const canvas = document.getElementById("wfCropCanvas");
    const cap = WF_UI.capture;
    if (!canvas || !cap.imgEl) return;
    canvas.width = cap.imgEl.naturalWidth;
    canvas.height = cap.imgEl.naturalHeight;
    const ctx = canvas.getContext("2d");

    const draw = () => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(cap.imgEl, 0, 0);
      if (cap.rect && cap.rect.w > 2 && cap.rect.h > 2) {
        const { x, y, w, h } = cap.rect;
        ctx.fillStyle = "rgba(76, 201, 240, 0.22)";
        ctx.fillRect(x, y, w, h);
        ctx.strokeStyle = "#4cc9f0";
        ctx.lineWidth = Math.max(2, Math.round(canvas.width / 700));
        ctx.strokeRect(x, y, w, h);
      }
    };
    draw();

    let dragging = false;
    let sx = 0, sy = 0;
    const toImgPt = (ev) => {
      const box = canvas.getBoundingClientRect();
      return {
        x: Math.max(0, Math.min(canvas.width, (ev.clientX - box.left) * (canvas.width / box.width))),
        y: Math.max(0, Math.min(canvas.height, (ev.clientY - box.top) * (canvas.height / box.height)))
      };
    };

    canvas.onmousedown = (ev) => {
      const pt = toImgPt(ev);
      dragging = true;
      sx = pt.x;
      sy = pt.y;
      cap.rect = { x: sx, y: sy, w: 0, h: 0 };
      draw();
    };
    canvas.onmousemove = (ev) => {
      if (!dragging) return;
      const pt = toImgPt(ev);
      cap.rect = { x: Math.min(sx, pt.x), y: Math.min(sy, pt.y), w: Math.abs(pt.x - sx), h: Math.abs(pt.y - sy) };
      draw();
      const info = document.getElementById("wfCropRectInfo");
      if (info) info.textContent = `选区：(${Math.round(cap.rect.x)}, ${Math.round(cap.rect.y)}) · ${Math.round(cap.rect.w)} × ${Math.round(cap.rect.h)} px`;
    };
    const finish = () => { dragging = false; };
    canvas.onmouseup = finish;
    canvas.onmouseleave = finish;
  }

  // ==================== 模板预设编辑 / 新建 / 复制 / 删除 / 恢复 ====================
  window.wfPickSelectParam = (selectId, val) => {
    // 格式: wfParam:<mode>:<stepId>:<key>
    const parts = String(selectId || "").split(":");
    const mode = parts[1];
    const stepId = parts[2];
    const key = parts.slice(3).join(":");
    if (!stepId || !key) return;
    if (mode === "preset") window.wfPresetUpdateStepParam(stepId, key, "text", val);
    else window.wfUpdateStepParam(stepId, key, "text", val);
  };

  window.wfStartEditPreset = (presetId) => {
    const src = WF_UI.presets.find((p) => p.id === presetId);
    if (!src) return;
    WF_UI.editingPreset = {
      id: src.id,
      name: src.name || "",
      badge: src.badge || "",
      tagsText: (src.tags || []).join(", "),
      description: src.description || "",
      isBuiltin: Boolean(src.isBuiltin),
      isNew: false,
      steps: (src.steps || []).map((s) => ({
        id: s.id || makeStepId(),
        type: s.type,
        title: s.title || "",
        enabled: s.enabled !== false,
        params: JSON.parse(JSON.stringify(s.params || {}))
      }))
    };
    WF_UI.presetExpandedSteps.clear();
    if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();
  };

  window.wfNewPreset = (fromCurrentGame = false) => {
    const curGame = (STATE?.games?.games || []).find((g) => g.id === WF_UI.selectedGameId);
    let steps = [];
    let name = "我的自定义预设";
    let desc = "";
    if (fromCurrentGame && WF_UI.selectedGameId) {
      const d = getDraft(WF_UI.selectedGameId);
      const eff = getEffectiveForGame(curGame);
      const srcSteps = d.steps.length ? d.steps : (eff?.builtinSteps || []);
      steps = srcSteps.map((s) => ({
        id: makeStepId(),
        type: s.type,
        title: s.title || "",
        enabled: s.enabled !== false,
        params: JSON.parse(JSON.stringify(s.params || {}))
      }));
      name = `${curGame?.name || WF_UI.selectedGameId} · 自定义预设`;
      desc = `从「${curGame?.name || WF_UI.selectedGameId}」当前流程提取的可复用模板`;
    }
    WF_UI.editingPreset = {
      id: "",
      name,
      badge: "自建预设",
      tagsText: fromCurrentGame ? "复用模板" : "自定义",
      description: desc,
      isBuiltin: false,
      isNew: true,
      steps
    };
    WF_UI.presetExpandedSteps.clear();
    if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();
  };

  window.wfDupPreset = (presetId) => {
    const src = WF_UI.presets.find((p) => p.id === presetId);
    if (!src) return;
    WF_UI.editingPreset = {
      id: "",
      name: `${src.name || "预设"} (副本)`,
      badge: "自建预设",
      tagsText: (src.tags || []).join(", "),
      description: src.description || "",
      isBuiltin: false,
      isNew: true,
      steps: (src.steps || []).map((s) => ({
        id: makeStepId(),
        type: s.type,
        title: s.title || "",
        enabled: s.enabled !== false,
        params: JSON.parse(JSON.stringify(s.params || {}))
      }))
    };
    WF_UI.presetExpandedSteps.clear();
    if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();
  };

  window.wfCancelEditPreset = () => {
    WF_UI.editingPreset = null;
    if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();
  };

  window.wfUpdatePresetMeta = (field, val) => {
    if (!WF_UI.editingPreset) return;
    WF_UI.editingPreset[field] = String(val ?? "");
  };

  window.wfPresetAddStep = (type) => {
    const ep = WF_UI.editingPreset;
    const def = catalogByType(type);
    if (!ep || !def) return;
    const st = {
      id: makeStepId(),
      type: def.type,
      title: def.name,
      enabled: true,
      params: JSON.parse(JSON.stringify(def.defaultParams || {}))
    };
    ep.steps.push(st);
    WF_UI.presetExpandedSteps.add(st.id);
    if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();
  };

  window.wfPresetToggleStepExpand = (stepId) => {
    if (WF_UI.presetExpandedSteps.has(stepId)) WF_UI.presetExpandedSteps.delete(stepId);
    else WF_UI.presetExpandedSteps.add(stepId);
    if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();
  };

  window.wfPresetUpdateStepField = (stepId, field, val) => {
    const st = WF_UI.editingPreset?.steps?.find((s) => s.id === stepId);
    if (!st) return;
    if (field === "title") st.title = String(val || "");
    else if (field === "enabled") st.enabled = Boolean(val);
    if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();
  };

  window.wfPresetUpdateStepParam = (stepId, key, kind, rawVal) => {
    const st = WF_UI.editingPreset?.steps?.find((s) => s.id === stepId);
    if (!st) return;
    st.params = st.params || {};
    let v = rawVal;
    if (kind === "boolean") v = Boolean(rawVal);
    else if (kind === "integer") v = parseInt(rawVal, 10) || 0;
    else if (kind === "number") v = Number(rawVal) || 0;
    else v = String(rawVal ?? "");
    st.params[key] = v;
    if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();
  };

  window.wfPresetMoveStep = (idx, delta) => {
    const arr = WF_UI.editingPreset?.steps;
    if (!arr) return;
    const target = idx + delta;
    if (target < 0 || target >= arr.length) return;
    const [it] = arr.splice(idx, 1);
    arr.splice(target, 0, it);
    if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();
  };

  window.wfPresetDeleteStep = (idx) => {
    const arr = WF_UI.editingPreset?.steps;
    if (!arr) return;
    arr.splice(idx, 1);
    if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();
  };

  window.wfSavePreset = async (btn = null) => {
    const ep = WF_UI.editingPreset;
    if (!ep) return;
    await window.sqWithBtn(
      btn || "wf-preset-save",
      { fbKey: "wf-preset-save", busyLabel: "保存预设...", okLabel: "✓ 已保存预设", okToast: `预设「${ep.name || "未命名预设"}」已保存！`, errPrefix: "保存预设失败" },
      async () => {
        const r = await api("/api/workflows/presets/save", {
          method: "POST",
          body: JSON.stringify({
            id: ep.id || "",
            name: ep.name,
            badge: ep.badge,
            tags: ep.tagsText,
            description: ep.description,
            steps: ep.steps
          })
        });
        WF_UI.presets = Array.isArray(r.presets) ? r.presets : WF_UI.presets;
        WF_UI.hasBuiltinPresetChanges = Boolean(r.hasBuiltinPresetChanges);
        WF_UI.editingPreset = null;
        if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();
      }
    );
  };

  window.wfDeletePreset = async (presetId) => {
    const p = WF_UI.presets.find((x) => x.id === presetId);
    if (!p) return;
    const msg = p.isBuiltin
      ? `确定要隐藏内置预设「${p.name}」吗？（之后随时可点「恢复内置预设」找回）`
      : `确定要删除自建预设「${p.name}」吗？`;
    if (!await window.askPanel(msg)) return;
    try {
      const r = await api("/api/workflows/presets/delete", { method: "POST", body: JSON.stringify({ id: presetId }) });
      WF_UI.presets = Array.isArray(r.presets) ? r.presets : WF_UI.presets;
      WF_UI.hasBuiltinPresetChanges = Boolean(r.hasBuiltinPresetChanges);
      if (WF_UI.editingPreset?.id === presetId) WF_UI.editingPreset = null;
      toast(p.isBuiltin ? "已隐藏该内置预设" : "已删除预设", "ok");
      if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();
    } catch (e) {
      toast(`操作失败：${e?.message || e}`, "err");
    }
  };

  window.wfResetBuiltinPresets = async (presetId = "") => {
    const msg = presetId ? "确定将该内置预设还原为默认内容吗？" : "确定恢复全部内置预设为默认内容吗？（不会影响你自建的预设）";
    if (!await window.askPanel(msg)) return;
    try {
      const r = await api("/api/workflows/presets/reset", { method: "POST", body: JSON.stringify({ id: presetId }) });
      WF_UI.presets = Array.isArray(r.presets) ? r.presets : WF_UI.presets;
      WF_UI.hasBuiltinPresetChanges = Boolean(r.hasBuiltinPresetChanges);
      if (presetId && WF_UI.editingPreset?.id === presetId) WF_UI.editingPreset = null;
      toast("已恢复内置预设默认值~", "ok");
      if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();
    } catch (e) {
      toast(`恢复失败：${e?.message || e}`, "err");
    }
  };

  // ==================== 视图渲染 ====================
  function renderStepField(step, f, { isPreset = false } = {}) {
    const val = step.params?.[f.key] !== undefined ? step.params[f.key] : "";
    const fnParam = isPreset ? "wfPresetUpdateStepParam" : "wfUpdateStepParam";
    const modeTag = isPreset ? "preset" : "game";
    if (f.kind === "boolean") {
      return `
        <label class="mon-check" style="padding:5px 8px;border-radius:7px;background:#0d1017;border:1px solid rgba(255,255,255,0.08);align-self:end;">
          <input type="checkbox" ${val ? "checked" : ""} onchange="${fnParam}('${esc(step.id)}','${esc(f.key)}','boolean',this.checked)" />
          <span>${esc(f.label)}</span>
        </label>
      `;
    }
    if (f.kind === "select") {
      const opts = (f.options || []).map((opt) => ({ value: String(opt), label: String(opt) }));
      return `
        <div class="wf-field">
          <span>${esc(f.label)}</span>
          ${typeof window.renderSqSelectHtml === "function"
            ? window.renderSqSelectHtml(`wfParam:${modeTag}:${step.id}:${f.key}`, { value: String(val), options: opts, searchable: false })
            : `<select onchange="${fnParam}('${esc(step.id)}','${esc(f.key)}','text',this.value)">${(f.options || []).map((opt) => `<option value="${esc(opt)}" ${String(val) === String(opt) ? "selected" : ""}>${esc(opt)}</option>`).join("")}</select>`}
        </div>
      `;
    }
    if (f.kind === "template") {
      const tplOpts = [
        { value: "", label: "请选择截图特征模板", hint: "可在「🖼️ 特征模板」页截屏框选" },
        ...WF_UI.templates.map((t) => ({ value: t.id, label: t.name, hint: `${t.width}×${t.height} px`, group: t.category || "通用" }))
      ];
      return `
        <div class="wf-field">
          <span>${esc(f.label)}</span>
          ${typeof window.renderSqSelectHtml === "function"
            ? window.renderSqSelectHtml(`wfParam:${modeTag}:${step.id}:${f.key}`, { value: String(val), options: tplOpts, searchable: true, searchPlaceholder: "搜索特征模板..." })
            : `<select onchange="${fnParam}('${esc(step.id)}','${esc(f.key)}','text',this.value)"><option value="">-- 请选择 --</option>${WF_UI.templates.map((t) => `<option value="${esc(t.id)}" ${String(val) === t.id ? "selected" : ""}>${esc(t.name)}</option>`).join("")}</select>`}
        </div>
      `;
    }
    if (f.kind === "multiline") {
      return `
        <label class="wf-field" style="grid-column:1 / -1;">
          <span>${esc(f.label)}</span>
          <textarea rows="3" placeholder="${esc(f.placeholder || "")}" onchange="${fnParam}('${esc(step.id)}','${esc(f.key)}','text',this.value)">${esc(val)}</textarea>
        </label>
      `;
    }
    if (f.kind === "integer" || f.kind === "number") {
      return `
        <label class="wf-field">
          <span>${esc(f.label)}</span>
          <input type="number" ${f.min !== undefined ? `min="${f.min}"` : ""} ${f.max !== undefined ? `max="${f.max}"` : ""} ${f.step !== undefined ? `step="${f.step}"` : ""} value="${esc(val)}" onchange="${fnParam}('${esc(step.id)}','${esc(f.key)}','${f.kind}',this.value)" />
        </label>
      `;
    }
    return `
      <label class="wf-field">
        <span>${esc(f.label)}</span>
        <input type="text" value="${esc(val)}" placeholder="${esc(f.placeholder || "")}" onchange="${fnParam}('${esc(step.id)}','${esc(f.key)}','text',this.value)" />
      </label>
    `;
  }

  function renderStepsView(game, draft) {
    const q = WF_UI.searchPalette.trim().toLowerCase();
    const paletteHtml = WF_UI.categories.map((cat) => {
      const items = WF_UI.catalog.filter((c) => {
        if (c.category !== cat.id) return false;
        if (!q) return true;
        return `${c.name} ${c.summary} ${c.type}`.toLowerCase().includes(q);
      });
      if (q && !items.length) return "";
      const collapsed = !q && WF_UI.collapsedCats.has(cat.id);
      return `
        <div class="wf-cat">
          <button type="button" class="wf-cat-head" onclick="wfToggleCat('${esc(cat.id)}')">
            <span>${collapsed ? "▸" : "▾"}</span>
            <span>${cat.icon} ${esc(cat.label)}</span>
            <span class="wf-cat-cnt">${items.length}</span>
          </button>
          ${collapsed ? "" : `
            <div class="wf-cat-list">
              ${items.map((it) => `
                <button type="button" class="wf-tpl-btn" onclick="wfAddStep('${esc(it.type)}')">
                  <span class="wf-tpl-name">${it.icon} ${esc(it.name)}</span>
                  <span class="wf-tpl-desc">${esc(it.summary)}</span>
                </button>
              `).join("")}
            </div>
          `}
        </div>
      `;
    }).join("");

    const eff = getEffectiveForGame(game);
    const builtinPreviewHtml = eff?.builtinSteps?.length
      ? `
        <div class="wf-builtin-banner">
          <div style="flex:1;min-width:220px;">
            <div style="font-size:13.5px;font-weight:700;color:#eef6ff;">${esc(eff.modeLabel || "当前沿用内置配置")}</div>
            <div class="mon-hint" style="margin-top:3px;">${esc(eff.wrapperSummary || "下方是该游戏此刻一键巡航实际在跑的真实步骤与清理守卫；点右侧按钮可一键接管为可编辑积木（随时可关回原配置）。")}</div>
          </div>
          <button type="button" class="runs-btn primary" onclick="wfAdoptBuiltinSteps('${esc(game?.id || "")}')">✨ 接管当前真实配置并自定义（${eff.builtinSteps.length} 步）</button>
          <button type="button" class="runs-btn" onclick="wfSetSubTab('presets')">🧩 套用其他预设</button>
        </div>
        ${eff.builtinSteps.map((st, idx) => {
          const def = catalogByType(st.type);
          return `
            ${idx > 0 ? `<div class="wf-step-connector">↓</div>` : ""}
            <article class="wf-step-card ${st.type === "run_core_script" ? "is-core" : ""}" style="opacity:0.92;">
              <div class="wf-step-head">
                <span class="wf-step-no">${idx + 1}</span>
                <span>${def?.icon || "🔹"}</span>
                <strong style="font-size:13px;flex:1;">${esc(st.title || def?.name || st.type)}</strong>
                ${st.originTag ? `<span class="meta-chip">${esc(st.originTag)}</span>` : ""}
                <span class="meta-chip">当前实际生效（只读预览）</span>
              </div>
              <div class="wf-impl-bar">
                <span class="wf-impl-tag">底层实现</span>
                <span>${esc(st.implText || describeStepLocal(st, game))}</span>
              </div>
            </article>
          `;
        }).join("")}
      `
      : `
        <div class="runs-card" style="text-align:center;padding:28px 18px;">
          <div style="font-size:28px;margin-bottom:8px;">🧩</div>
          <div style="font-size:14px;font-weight:700;margin-bottom:6px;">「${esc(game?.name || game?.id || "")}」还没有自定义巡航步骤</div>
          <p class="runs-card-sub" style="margin-bottom:14px;">你可以点击左侧任一积木从零拼装，或直接套用现成预设再微调。</p>
          <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;">
            <button type="button" class="runs-btn primary" onclick="wfSetSubTab('presets')">🧩 从预设模板一键载入</button>
            <button type="button" class="runs-btn" onclick="wfAddStep('run_core_script')">🚀 先添加「运行核心脚本」</button>
          </div>
        </div>
      `;

    const pauseHintHtml = draft.steps.length && !draft.enabled
      ? `<div class="wf-builtin-banner" style="padding:8px 12px;"><span class="mon-hint" style="color:#d6e9ff;">⏸ 当前未勾选顶部「启用自定义巡航流程」，实际巡航仍沿用原本内置/包装脚本；勾选后保存即切换为下方自定义步骤。</span></div>`
      : "";

    const stepsHtml = draft.steps.length
      ? pauseHintHtml + draft.steps.map((st, idx) => {
          const def = catalogByType(st.type);
          const expanded = WF_UI.expandedSteps.has(st.id);
          const testRes = WF_UI.testByStep.get(st.id);
          const implText = describeStepLocal(st, game);
          return `
            ${idx > 0 ? `<div class="wf-step-connector">↓</div>` : ""}
            <article class="wf-step-card ${st.type === "run_core_script" ? "is-core" : ""} ${st.enabled === false ? "is-disabled" : ""}" draggable="true" style="cursor:grab;" ondragstart="wfStepDragStart('draft',${idx},event)" ondragover="wfStepDragOver('draft',${idx},event)" ondragleave="wfStepDragLeave(event)" ondrop="wfStepDrop('draft',${idx},event)" ondragend="wfStepDragEnd(event)">
              <div class="wf-step-head">
                <span title="按住拖动调整步骤顺序" style="color:#94a3b8;cursor:grab;user-select:none;font-size:13px;">⠿</span>
                <span class="wf-step-no">${idx + 1}</span>
                <input type="checkbox" ${st.enabled !== false ? "checked" : ""} title="启用/暂停此步骤" onchange="wfUpdateStepField('${esc(st.id)}','enabled',this.checked)" />
                <span>${def?.icon || "🔹"}</span>
                <input class="wf-step-title-inp" value="${esc(st.title || def?.name || st.type)}" onchange="wfUpdateStepField('${esc(st.id)}','title',this.value)" />
                <button type="button" class="runs-btn" onclick="wfToggleStepExpand('${esc(st.id)}')">${expanded ? "收起参数" : "⚙ 参数"}</button>
                <button type="button" class="runs-btn" data-fb-key="wf-test-${esc(st.id)}" onclick="wfTestStep('${esc(st.id)}', this)">▶ 试跑</button>
                <button type="button" class="runs-btn" title="复制" onclick="wfDupStep(${idx})">⧉</button>
                <button type="button" class="runs-btn danger" title="删除" onclick="wfDeleteStep(${idx})">✕</button>
              </div>
              <div class="wf-impl-bar">
                <span class="wf-impl-tag">底层实现</span>
                <span>${esc(implText)}</span>
              </div>
              ${expanded && def?.fields?.length ? `
                <div class="wf-params-grid">
                  ${def.fields.map((f) => renderStepField(st, f)).join("")}
                </div>
              ` : ""}
              ${testRes ? `
                <div class="wf-test-out ${testRes.ok ? "" : "err"}">
                  <div><strong>${testRes.running ? "⏳ 试跑中" : testRes.ok ? "✅ 试跑通过" : "❌ 试跑失败"}：</strong>${esc(testRes.text)}</div>
                  ${testRes.logs?.length ? `<div style="margin-top:4px;opacity:0.85;white-space:pre-line;">${esc(testRes.logs.slice(-4).map((l) => l.text).join("\n"))}</div>` : ""}
                </div>
              ` : ""}
            </article>
          `;
        }).join("")
      : builtinPreviewHtml;

    return `
      <div class="wf-editor-grid">
        <aside class="wf-palette">
          <div class="wf-palette-title">动作积木库</div>
          <div class="wf-palette-sub">点击积木即可追加到当前游戏的巡航步骤流</div>
          <input class="wf-search" value="${esc(WF_UI.searchPalette)}" placeholder="搜索积木（如 MuMu / 点击 / 找图 / 进程）..." oninput="wfSearchPalette(this.value)" />
          ${paletteHtml}
        </aside>
        <section class="wf-flow-col">
          ${stepsHtml}
        </section>
      </div>
    `;
  }

  function renderTemplatesView() {
    const cap = WF_UI.capture;
    const q = WF_UI.tplSearch.trim().toLowerCase();
    const list = WF_UI.templates.filter((t) => !q || `${t.name} ${t.category} ${t.gameId}`.toLowerCase().includes(q));
    if (cap.imgEl) setTimeout(bindCropCanvas, 0);

    return `
      <section class="runs-card">
        <div class="runs-card-head">
          <div>
            <h3>🖼️ 屏幕截图与特征区域框选</h3>
            <p class="runs-card-sub">截取当前主屏后，在画布上用鼠标左键拖拽框选按钮/弹窗图标并保存，即可在「找图并点击」积木中零依赖实时识别。</p>
          </div>
          <div class="runs-key-actions">
            <button type="button" class="runs-btn primary" data-fb-key="wf-cap-screen" onclick="wfCaptureScreen(this)">📷 截取当前屏幕</button>
          </div>
        </div>

        ${cap.imgEl ? `
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span id="wfCropRectInfo" class="mon-hint">
              ${cap.rect && cap.rect.w > 2 ? `选区：(${Math.round(cap.rect.x)}, ${Math.round(cap.rect.y)}) · ${Math.round(cap.rect.w)} × ${Math.round(cap.rect.h)} px` : `屏幕 ${cap.width}×${cap.height} 已就绪，请在下方画布按住左键拖拽框选特征区域`}
            </span>
            <span class="runs-spacer"></span>
            <input class="wf-search" style="width:180px;" value="${esc(WF_UI.tplName)}" placeholder="模板名称（如 公告关闭X）" oninput="wfUpdateTplMeta('name', this.value)" />
            <input class="wf-search" style="width:110px;" value="${esc(WF_UI.tplCategory)}" placeholder="分类" oninput="wfUpdateTplMeta('category', this.value)" />
            <button type="button" class="runs-btn accent-sweet" data-fb-key="wf-save-tpl" onclick="wfSaveCroppedTemplate(this)">💾 裁剪并保存模板</button>
          </div>
          <div class="wf-crop-stage">
            <canvas id="wfCropCanvas" class="wf-crop-canvas"></canvas>
          </div>
        ` : `<div class="mon-hint">点击右上角「📷 截取当前屏幕」开始框选特征图（纯 Windows .NET 截屏，无需安装 Python/OpenCV）。</div>`}
      </section>

      <section class="runs-card">
        <div class="runs-card-head">
          <div>
            <h3>📚 已保存的特征模板库（${list.length}）</h3>
            <p class="runs-card-sub">保存在 <code>~/.gemini/sweetquest/templates/</code>，点击「🎯 实测找图」可立即测试当前屏幕能否命中。</p>
          </div>
          <input class="wf-search" style="width:220px;" value="${esc(WF_UI.tplSearch)}" placeholder="按名称或分类筛选..." oninput="wfUpdateTplMeta('search', this.value)" />
        </div>
        ${list.length ? `
          <div class="wf-tpl-grid">
            ${list.map((t) => {
              const mr = WF_UI.matchByTpl.get(t.id);
              return `
                <div class="wf-tpl-card">
                  <div class="wf-tpl-thumb"><img src="${esc(apiUrl(`/api/templates/img/${encodeURIComponent(t.id)}`))}" alt="${esc(t.name)}" /></div>
                  <div style="display:flex;align-items:center;gap:6px;">
                    <strong style="font-size:12.5px;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(t.name)}</strong>
                    <span class="meta-chip">${esc(t.category)}</span>
                  </div>
                  <div class="mon-hint">${t.width}×${t.height} px</div>
                  ${mr ? `<div class="wf-test-out ${mr.found ? "" : "err"}" style="padding:4px 7px;">${mr.found ? `命中 ${Math.round(mr.score * 1000) / 10}% (${mr.centerX},${mr.centerY})` : `未命中 ${Math.round(mr.score * 1000) / 10}%`} · ${mr.elapsedMs}ms</div>` : ""}
                  <div style="display:flex;gap:6px;">
                    <button type="button" class="runs-btn" style="flex:1;" data-fb-key="wf-match-${esc(t.id)}" onclick="wfMatchTemplate('${esc(t.id)}', this)">🎯 实测找图</button>
                    <button type="button" class="runs-btn danger" onclick="wfDeleteTemplate('${esc(t.id)}')">删除</button>
                  </div>
                </div>
              `;
            }).join("")}
          </div>
        ` : `<div class="mon-hint">暂无特征模板，先在上方截屏框选一张试试吧~</div>`}
      </section>
    `;
  }

  function renderPresetEditorCard(ep, game) {
    const catLabelMap = new Map(WF_UI.categories.map((c) => [c.id, `${c.icon} ${c.label}`]));
    const addStepOpts = [
      { value: "", label: "＋ 选择动作积木追加到本预设..." },
      ...WF_UI.catalog.map((c) => ({
        value: c.type,
        label: `${c.icon} ${c.name}`,
        hint: c.summary,
        group: catLabelMap.get(c.category) || c.category
      }))
    ];
    return `
      <section class="runs-card" style="border-color:rgba(76,201,240,0.42);">
        <div class="runs-card-head">
          <div>
            <h3>✎ ${ep.isNew ? "新建模板预设" : `编辑预设：${esc(ep.name || ep.id)}`}</h3>
            <p class="runs-card-sub">可自由修改预设名称、徽章、标签、说明以及每一步的顺序与详细参数，保存后立即可在所有游戏间复用。</p>
          </div>
          <div class="runs-key-actions">
            <button type="button" class="runs-btn" onclick="wfCancelEditPreset()">取消</button>
            <button type="button" class="runs-btn primary" data-fb-key="wf-preset-save" onclick="wfSavePreset(this)">💾 保存预设</button>
          </div>
        </div>

        <div class="wf-params-grid" style="border-top:0;padding-top:0;">
          <label class="wf-field">
            <span>预设名称</span>
            <input type="text" value="${esc(ep.name)}" placeholder="例如：MuMu 双游戏通用前置" oninput="wfUpdatePresetMeta('name', this.value)" />
          </label>
          <label class="wf-field">
            <span>角标徽章</span>
            <input type="text" value="${esc(ep.badge)}" placeholder="例如：自建预设 / ADB 通用" oninput="wfUpdatePresetMeta('badge', this.value)" />
          </label>
          <label class="wf-field">
            <span>标签（逗号分隔）</span>
            <input type="text" value="${esc(ep.tagsText)}" placeholder="如：MuMu, ADB, 过公告" oninput="wfUpdatePresetMeta('tagsText', this.value)" />
          </label>
          <label class="wf-field" style="grid-column:1 / -1;">
            <span>预设说明</span>
            <input type="text" value="${esc(ep.description)}" placeholder="简述这套预设适用场景与执行顺序" oninput="wfUpdatePresetMeta('description', this.value)" />
          </label>
        </div>

        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding-top:6px;border-top:1px dashed rgba(255,255,255,0.08);">
          <strong style="font-size:12.5px;">预设步骤（${ep.steps.length} 步）</strong>
          <div style="min-width:260px;flex:1;max-width:380px;">
            ${typeof window.renderSqSelectHtml === "function"
              ? window.renderSqSelectHtml("wfPresetAddType", { value: "", options: addStepOpts, searchable: true, searchPlaceholder: "搜索积木名称追加..." })
              : ""}
          </div>
        </div>

        <div class="wf-flow-col">
          ${ep.steps.length ? ep.steps.map((st, idx) => {
            const def = catalogByType(st.type);
            const expanded = WF_UI.presetExpandedSteps.has(st.id);
            const implText = describeStepLocal(st, game);
            return `
              <article class="wf-step-card ${st.type === "run_core_script" ? "is-core" : ""} ${st.enabled === false ? "is-disabled" : ""}" draggable="true" style="cursor:grab;" ondragstart="wfStepDragStart('preset',${idx},event)" ondragover="wfStepDragOver('preset',${idx},event)" ondragleave="wfStepDragLeave(event)" ondrop="wfStepDrop('preset',${idx},event)" ondragend="wfStepDragEnd(event)">
                <div class="wf-step-head">
                  <span title="按住拖动调整步骤顺序" style="color:#94a3b8;cursor:grab;user-select:none;font-size:13px;">⠿</span>
                  <span class="wf-step-no">${idx + 1}</span>
                  <input type="checkbox" ${st.enabled !== false ? "checked" : ""} title="启用/暂停此步骤" onchange="wfPresetUpdateStepField('${esc(st.id)}','enabled',this.checked)" />
                  <span>${def?.icon || "🔹"}</span>
                  <input class="wf-step-title-inp" value="${esc(st.title || def?.name || st.type)}" onchange="wfPresetUpdateStepField('${esc(st.id)}','title',this.value)" />
                  <button type="button" class="runs-btn" onclick="wfPresetToggleStepExpand('${esc(st.id)}')">${expanded ? "收起参数" : "⚙ 参数"}</button>
                  <button type="button" class="runs-btn danger" title="删除" onclick="wfPresetDeleteStep(${idx})">✕</button>
                </div>
                <div class="wf-impl-bar">
                  <span class="wf-impl-tag">底层实现</span>
                  <span>${esc(implText)}</span>
                </div>
                ${expanded && def?.fields?.length ? `
                  <div class="wf-params-grid">
                    ${def.fields.map((f) => renderStepField(st, f, { isPreset: true })).join("")}
                  </div>
                ` : ""}
              </article>
            `;
          }).join("") : `<div class="mon-hint">还没有步骤，在上方下拉框选一个动作积木加进来吧~</div>`}
        </div>
      </section>
    `;
  }

  function renderPresetsView(game) {
    return `
      <section class="runs-card" style="padding:10px 14px;">
        <div class="runs-card-head" style="margin:0;">
          <div>
            <h3>🧩 可复用模板预设库（${WF_UI.presets.length}）</h3>
            <p class="runs-card-sub">每套预设都可直接编辑调整步骤参数、复制改版，也可以把「${esc(game?.name || "当前游戏")}」的流程一键存为新预设复用。</p>
          </div>
          <div class="runs-key-actions" style="flex-wrap:wrap;">
            <button type="button" class="runs-btn primary" onclick="wfNewPreset(false)">＋ 新建空白预设</button>
            ${game ? `<button type="button" class="runs-btn accent-sweet" onclick="wfNewPreset(true)">💾 将「${esc(game.name || game.id)}」存为预设</button>` : ""}
            ${WF_UI.hasBuiltinPresetChanges ? `<button type="button" class="runs-btn" onclick="wfResetBuiltinPresets('')">↩ 恢复全部内置预设</button>` : ""}
          </div>
        </div>
      </section>

      ${WF_UI.editingPreset ? renderPresetEditorCard(WF_UI.editingPreset, game) : ""}

      <div class="wf-tpl-grid" style="grid-template-columns:repeat(auto-fill,minmax(340px,1fr));">
        ${WF_UI.presets.map((p) => `
          <article class="runs-card" style="justify-content:space-between;">
            <div style="display:flex;flex-direction:column;gap:8px;">
              <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:10px;">
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0;flex:1;">
                  <strong style="font-size:14px;line-height:1.35;">${esc(p.name)}</strong>
                  ${p.badge ? `<span class="r-badge ok">${esc(p.badge)}</span>` : ""}
                  ${p.isModified ? `<span class="meta-chip">已定制</span>` : ""}
                </div>
                <div style="display:inline-flex;align-items:center;gap:5px;flex-shrink:0;">
                  <button type="button" class="runs-btn" title="编辑此预设的步骤与参数" onclick="wfStartEditPreset('${esc(p.id)}')">✎ 编辑</button>
                  <button type="button" class="runs-btn" title="复制为新的自定义预设" onclick="wfDupPreset('${esc(p.id)}')">⧉</button>
                  ${p.isModified ? `<button type="button" class="runs-btn" title="还原此内置预设为默认" onclick="wfResetBuiltinPresets('${esc(p.id)}')">↩</button>` : ""}
                  <button type="button" class="runs-btn danger" title="${p.isBuiltin ? "隐藏此内置预设" : "删除此预设"}" onclick="wfDeletePreset('${esc(p.id)}')">✕</button>
                </div>
              </div>
              <p class="runs-card-sub">${esc(p.description || "")}</p>
              <div style="display:flex;gap:5px;flex-wrap:wrap;">
                ${(p.tags || []).map((tg) => `<span class="meta-chip">${esc(tg)}</span>`).join("")}
              </div>
              <ol style="margin:4px 0 0 18px;padding:0;font-size:12px;color:var(--muted);display:flex;flex-direction:column;gap:3px;">
                ${(p.steps || []).map((s) => `<li>${esc(s.title || s.type)}</li>`).join("")}
              </ol>
            </div>
            <div style="display:flex;gap:8px;margin-top:10px;">
              <button type="button" class="runs-btn primary" style="flex:1;" onclick="wfApplyPreset('${esc(p.id)}', 'replace')">载入到「${esc(game?.name || "当前游戏")}」</button>
              <button type="button" class="runs-btn" onclick="wfApplyPreset('${esc(p.id)}', 'append')">追加到末尾</button>
            </div>
          </article>
        `).join("")}
      </div>
    `;
  }

  function getEffectiveForGame(g) {
    if (!g) return null;
    const srv = WF_UI.effectiveByGame?.[g.id];
    if (srv) return srv;
    // 若 Sidecar 尚未重载旧 server.mjs，前端基于 STATE.games 自动构造实时兜底透视
    const args = Array.isArray(g.args) ? g.args : [];
    const cmdLine = [g.exe || "", ...args].filter(Boolean).join(" ");
    const psArg = args.find((a) => /\.ps1$/i.test(String(a || "")));
    const wrapperName = psArg ? String(psArg).split(/[\\/]/).pop() : "";
    const saved = WF_UI.workflows?.[g.id];
    const isCustom = Boolean(saved?.enabled && (saved.steps || []).some((s) => s.enabled !== false));
    const fallbackStep = {
      id: `fb_${g.id}`,
      type: "run_core_script",
      title: wrapperName ? `执行外置包装脚本：${wrapperName}` : `运行核心脚本：${g.exe || "默认主程序"}`,
      enabled: true,
      originTag: wrapperName || "脚本库配置",
      params: { exeOverride: "", argsOverride: "", note: g.preLaunchNote || "" },
      implText: `${cmdLine || "（默认启动）"}${g.workingDir ? `  [cwd: ${g.workingDir}]` : ""}`
    };
    const steps = isCustom
      ? (saved.steps || []).map((s) => ({ ...s, implText: describeStepLocal(s, g) }))
      : [fallbackStep];
    return {
      gameId: g.id,
      mode: isCustom ? "custom" : "builtin",
      modeLabel: isCustom ? "✨ 已启用自定义积木流程" : (wrapperName ? `⚙️ 当前运行：包装脚本 (${wrapperName})` : "⚙️ 当前运行：核心脚本"),
      wrapperName,
      wrapperSummary: wrapperName ? `当前正在执行 ${wrapperName}（重载插件或 Ctrl+R 后将自动拆解脚本内全部细粒度步骤）` : "",
      accounts: [],
      activeSteps: steps,
      builtinSteps: [fallbackStep],
      guards: {
        inputMode: g.inputMode || "desktop",
        requireAdmin: Boolean(g.requireAdmin),
        runLast: Boolean(g.runLast),
        keepGameOpenAfterDone: Boolean(g.keepGameOpenAfterDone),
        stallMinutes: Number(g.stallMinutes) || 15,
        donePatterns: Array.isArray(g.donePatterns) ? g.donePatterns : [],
        errorPatterns: Array.isArray(g.errorPatterns) ? g.errorPatterns : [],
        preLaunchNote: String(g.preLaunchNote || "")
      }
    };
  }

  function renderOverviewGameCard(g, activeIds) {
    const eff = getEffectiveForGame(g);
    const isCustom = eff?.mode === "custom";
    const isRunning = activeIds?.has(g.id);
    const steps = eff?.activeSteps || [];
    const gd = eff?.guards || {};
    const modeMap = { adb: "模拟器后台", window: "后台窗口", desktop: "前台键鼠" };

    return `
      <article class="wf-ov-game ${isCustom ? "is-custom" : ""}">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <strong style="font-size:14px;color:#f3f7fe;">${esc(g.name || g.id)}</strong>
          <span class="r-badge ${isCustom ? "ok" : ""}">${esc(eff?.modeLabel || "内置配置")}</span>
          ${isRunning ? `<span class="r-badge live">运行中</span>` : ""}
          <span class="runs-spacer"></span>
          <button type="button" class="runs-btn" onclick="wfJumpToScriptConfig('${esc(g.id)}')">⚙ 内部设置</button>
          <button type="button" class="runs-btn primary" onclick="wfOpenGameSteps('${esc(g.id)}', ${isCustom ? "false" : "true"})">✏️ ${isCustom ? "编辑流程" : "接管并自定义"}</button>
        </div>

        ${eff?.accounts?.length ? `
          <div class="wf-ov-meta-row">
            <span class="mon-hint">串联账号：</span>
            ${eff.accounts.map((a) => `<span class="meta-chip">${a.enabled ? "✓" : "⏸"} ${esc(a.label)}</span>`).join("")}
          </div>
        ` : ""}

        <div class="wf-ov-steps">
          ${steps.length ? steps.map((st, idx) => `
            <div class="wf-ov-step-row">
              <span class="wf-ov-step-idx">${idx + 1}</span>
              <div style="min-width:0;flex:1;">
                <div style="color:#e9f1fc;font-weight:600;">
                  ${esc(st.title || st.type)}
                  ${st.originTag ? `<span class="meta-chip" style="margin-left:4px;font-weight:400;">${esc(st.originTag)}</span>` : ""}
                </div>
                <div class="wf-ov-step-impl">${esc(st.implText || "")}</div>
              </div>
            </div>
          `).join("") : `<div class="mon-hint">未检测到步骤配置</div>`}
        </div>

        <div class="wf-ov-meta-row">
          <span class="meta-chip">模式：${esc(modeMap[gd.inputMode] || gd.inputMode || "前台")}</span>
          ${gd.requireAdmin ? `<span class="meta-chip">管理员权限</span>` : ""}
          <span class="meta-chip">卡死阈值：${gd.stallMinutes || 15} 分钟</span>
          ${gd.runLast ? `<span class="meta-chip">固定队尾</span>` : ""}
          ${gd.keepGameOpenAfterDone ? `<span class="meta-chip">跑完不关游戏</span>` : ""}
          ${gd.donePatterns?.length ? `<span class="meta-chip" title="${esc(gd.donePatterns.join(" | "))}">完成信号：${gd.donePatterns.length} 条</span>` : ""}
          ${gd.errorPatterns?.length ? `<span class="meta-chip" title="${esc(gd.errorPatterns.join(" | "))}">报错信号：${gd.errorPatterns.length} 条</span>` : ""}
        </div>
        ${gd.preLaunchNote ? `<div class="mon-hint">📌 ${esc(gd.preLaunchNote)}</div>` : ""}
      </article>
    `;
  }

  function renderOverviewView(games, runner, activeIds) {
    const plans = STATE?.plans?.plans || [];
    const activePlanId = WF_UI.overviewPlanId || STATE?.plans?.activePlanId || plans[0]?.id || "";
    const plan = plans.find((p) => p.id === activePlanId) || plans[0] || null;
    const byId = new Map(games.map((g) => [g.id, g]));
    const mon = STATE?.monitor || {};
    const notify = STATE?.notify || {};
    const customCnt = games.filter((g) => getEffectiveForGame(g)?.mode === "custom").length;
    const needReloadHint = Object.keys(WF_UI.effectiveByGame || {}).length === 0;
    const seenIds = new Set();

    const stagesHtml = (plan?.stages || []).map((st, sIdx) => {
      const stageGames = (st.gameIds || []).map((id) => byId.get(id)).filter(Boolean);
      stageGames.forEach((g) => seenIds.add(g.id));
      if (!stageGames.length) return "";
      const isParallel = stageGames.length > 1;
      return `
        <section class="wf-ov-stage">
          <div class="wf-ov-stage-head">
            <span class="wf-step-no">${sIdx + 1}</span>
            <strong style="font-size:13.5px;">${esc(st.name || `阶段 ${sIdx + 1}`)}</strong>
            <span class="r-badge ${isParallel ? "live" : ""}">${isParallel ? `并发并行（${stageGames.length} 款）` : "串行执行"}</span>
          </div>
          <div class="wf-ov-cards">
            ${stageGames.map((g) => renderOverviewGameCard(g, activeIds)).join("")}
          </div>
        </section>
      `;
    }).join("");

    const restGames = games.filter((g) => !seenIds.has(g.id));
    const sched = plan?.schedule || {};
    const agentLabel = typeof window.getAgentName === "function" ? window.getAgentName() : "Agent";

    return `
      <section class="runs-card">
        <div class="runs-card-head">
          <div>
            <h3>🗺️ 一键巡航全景配置总览</h3>
            <p class="runs-card-sub">完整展示当前一键巡航的全局规则、所有阶段顺序，以及每款游戏此刻实际执行的清理守卫、外置包装脚本/自定义步骤与完成判定。</p>
          </div>
          <div class="runs-key-actions" style="flex-wrap:wrap;">
            ${plans.length > 1 ? `
              <div style="min-width:220px;">
                ${typeof window.renderSqSelectHtml === "function"
                  ? window.renderSqSelectHtml("wfOverviewPlan", {
                      value: plan?.id || "",
                      searchable: plans.length > 6,
                      searchPlaceholder: "搜索巡航方案...",
                      options: plans.map((p) => ({
                        value: p.id,
                        label: `方案：${p.name}`,
                        hint: `${(p.stages || []).length} 个阶段`,
                        tag: p.id === STATE?.plans?.activePlanId ? "当前默认" : "",
                        tagKind: p.id === STATE?.plans?.activePlanId ? "is-def" : ""
                      }))
                    })
                  : ""}
              </div>
            ` : ""}
            <button type="button" class="runs-btn" onclick="setStudioSubView('plans')">🔀 修改编排与定时</button>
            <button type="button" class="runs-btn" data-fb-key="wf-reload-ov" onclick="wfReloadOverview(this)">↻ 刷新真实配置</button>
          </div>
        </div>
        <div class="wf-ov-meta-row" style="gap:7px;">
          <span class="meta-chip">当前方案：${esc(plan?.name || "默认顺序")}（${(plan?.stages || []).length} 阶段 · ${games.length} 款游戏）</span>
          <span class="meta-chip">自定义积木已接管：${customCnt}/${games.length} 款</span>
          <span class="meta-chip">定时巡航：${sched.enabled && sched.times?.length ? `已开启 (${sched.times.join(", ")})` : "未开启"}</span>
          <span class="meta-chip">单游戏出错继续：${plan?.continueOnError !== false ? "是" : "否"}</span>
          <span class="meta-chip">QQ 播报：${notify.enabled !== false ? "已启用" : "已关闭"}</span>
          <span class="meta-chip">异常干预：${mon.intervene === "off" ? "关闭" : `自动截屏 + 唤醒${esc(agentLabel)}`}</span>
          <span class="meta-chip">完工汇报：${mon.summarizeOnSuccess !== false ? `自动唤醒${esc(agentLabel)}总结` : "关闭"}</span>
        </div>
        ${needReloadHint ? `<div class="mon-hint" style="color:#ffd584;">💡 检测到后端 Sidecar 尚未重载新模块：当前展示为基础全景配置；按一次 <code>Ctrl+R</code> 或在插件管理中重载星辉委托板，即可自动拆解 PCR / MAA 双号 / MaaBanG 等 <code>.ps1</code> 包装脚本内的全部细粒度步骤与启动前清理守卫。</div>` : ""}
      </section>

      ${stagesHtml || `<section class="runs-card"><div class="mon-hint">当前方案暂无编排阶段，以下按全部游戏列出：</div></section>`}

      ${restGames.length ? `
        <section class="wf-ov-stage">
          <div class="wf-ov-stage-head">
            <strong style="font-size:13.5px;">📌 未编排进当前方案的其他脚本（${restGames.length} 款）</strong>
          </div>
          <div class="wf-ov-cards">
            ${restGames.map((g) => renderOverviewGameCard(g, activeIds)).join("")}
          </div>
        </section>
      ` : ""}
    `;
  }

  // ==================== 导出给 scripts-view.js 的主渲染入口 ====================
  window.renderWorkflowStudioHtml = function renderWorkflowStudioHtml(games, runner, activeIds) {
    ensureMetaLoaded(false);
    const list = Array.isArray(games) ? games : [];
    if (!WF_UI.selectedGameId || !list.some((g) => g.id === WF_UI.selectedGameId)) {
      WF_UI.selectedGameId = list.find((g) => g.id === "maa-pcr")?.id || list[0]?.id || "";
    }
    const curGame = list.find((g) => g.id === WF_UI.selectedGameId) || null;

    if (WF_UI.loading && !WF_UI.loaded) {
      return `<section class="runs-card"><div class="mon-hint">正在加载星辉巡航工坊与当前真实巡航配置...</div></section>`;
    }
    if (WF_UI.error) {
      return `<section class="runs-card"><div class="mon-hint" style="color:var(--danger);">加载巡航工坊失败：${esc(WF_UI.error)}</div></section>`;
    }

    const draft = getDraft(WF_UI.selectedGameId);
    const isRunning = curGame && activeIds?.has(curGame.id);
    const showSingleControls = WF_UI.subTab === "steps" || WF_UI.subTab === "presets";

    const bodyHtml = WF_UI.subTab === "overview"
      ? renderOverviewView(list, runner, activeIds)
      : WF_UI.subTab === "templates"
        ? renderTemplatesView()
        : WF_UI.subTab === "presets"
          ? renderPresetsView(curGame)
          : renderStepsView(curGame, draft);

    return `
      <div class="wf-studio">
        <div class="wf-topbar">
          <div class="wf-subtabs">
            <button type="button" class="wf-subtab ${WF_UI.subTab === "overview" ? "active" : ""}" onclick="wfSetSubTab('overview')">🗺️ 巡航总览（${list.length}）</button>
            <button type="button" class="wf-subtab ${WF_UI.subTab === "steps" ? "active" : ""}" onclick="wfSetSubTab('steps')">✏️ 单游戏流程${draft.steps.length ? `（${draft.steps.length}）` : ""}</button>
            <button type="button" class="wf-subtab ${WF_UI.subTab === "templates" ? "active" : ""}" onclick="wfSetSubTab('templates')">🖼️ 特征模板（${WF_UI.templates.length}）</button>
            <button type="button" class="wf-subtab ${WF_UI.subTab === "presets" ? "active" : ""}" onclick="wfSetSubTab('presets')">🧩 模板预设（${WF_UI.presets.length}）</button>
          </div>

          ${showSingleControls ? `
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <span style="font-size:12px;color:var(--muted);">目标游戏</span>
              <div style="min-width:210px;">
                ${typeof window.renderSqSelectHtml === "function"
                  ? window.renderSqSelectHtml("wfGame", {
                      value: WF_UI.selectedGameId,
                      searchable: true,
                      searchPlaceholder: "搜索游戏...",
                      options: list.map((g) => {
                        const hasCustom = Boolean(WF_UI.workflows[g.id]?.enabled && WF_UI.workflows[g.id]?.steps?.length);
                        return {
                          value: g.id,
                          label: g.name || g.id,
                          tag: hasCustom ? "自定义" : "",
                          tagKind: hasCustom ? "is-custom" : ""
                        };
                      })
                    })
                  : `<select class="wf-search" style="width:auto;min-width:170px;" onchange="wfSelectGame(this.value)">${list.map((g) => `<option value="${esc(g.id)}" ${g.id === WF_UI.selectedGameId ? "selected" : ""}>${esc(g.name || g.id)}</option>`).join("")}</select>`}
              </div>
              <label class="mon-check" style="font-size:12.5px;padding:4px 9px;border-radius:8px;background:rgba(76,201,240,0.08);border:1px solid rgba(76,201,240,0.22);" title="开启后，点击一键巡航或单跑该游戏时将按下方可视化步骤依次执行；关闭则 100% 沿用默认脚本运行">
                <input type="checkbox" ${draft.enabled ? "checked" : ""} onchange="wfToggleEnabled(this.checked)" />
                <span>启用自定义巡航流程</span>
              </label>
            </div>
          ` : ""}

          <span class="runs-spacer"></span>

          ${showSingleControls ? `
            <div class="runs-key-actions" style="flex-wrap:wrap;">
              <button type="button" class="runs-btn ${draft.dirty ? "primary" : ""}" data-fb-key="wf-save-${esc(WF_UI.selectedGameId)}" onclick="wfSaveWorkflow(this)">💾 ${draft.dirty ? "保存流程 *" : "保存流程"}</button>
              ${curGame ? (isRunning
                ? `<button type="button" class="runs-btn danger" onclick="stopAllRunner(this)">■ 停止</button>`
                : `<button type="button" class="runs-btn accent-sweet" onclick="runOne('${esc(curGame.id)}', this)">▶ 单跑本游戏</button>`
              ) : ""}
              <button type="button" class="runs-btn" onclick="wfExportJson()">📄 导出</button>
              <label class="runs-btn" style="cursor:pointer;">📥 导入<input type="file" accept=".json" style="display:none;" onchange="wfImportJsonFile(this)" /></label>
            </div>
          ` : ""}
        </div>
        ${bodyHtml}
      </div>
    `;
  };
})();
