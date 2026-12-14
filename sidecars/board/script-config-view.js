// 5 大游戏脚本引擎配置可视化查看/编辑（含自动 .sweetquest.bak 备份与一键还原 + 底层实现透视）
(() => {
  const ENG_UI = {
    byScript: new Map(),     // scriptId -> { loading, data, error }
    activeSecByScript: new Map(), // scriptId -> sectionId
    draftByKey: new Map(),   // `${scriptId}::${sectionId}` -> draft values
    showHowByScript: new Map()
  };

  async function ensureEngineLoaded(scriptId, force = false) {
    if (!scriptId) return;
    const cur = ENG_UI.byScript.get(scriptId);
    if (!force && cur && (cur.loading || cur.data)) return;
    ENG_UI.byScript.set(scriptId, { loading: true, data: cur?.data || null, error: "" });
    try {
      const data = await api(`/api/scripts/engine?id=${encodeURIComponent(scriptId)}`);
      ENG_UI.byScript.set(scriptId, { loading: false, data, error: "" });
      const firstSec = data?.sections?.[0]?.id || "";
      if (firstSec && !ENG_UI.activeSecByScript.has(scriptId)) {
        ENG_UI.activeSecByScript.set(scriptId, firstSec);
      }
    } catch (e) {
      ENG_UI.byScript.set(scriptId, { loading: false, data: null, error: e?.message || String(e) });
    }
    if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();
  }

  function getOrInitDraft(scriptId, sec) {
    const k = `${scriptId}::${sec.id}`;
    let d = ENG_UI.draftByKey.get(k);
    if (d) return d;
    if (sec.kind === "task_list") {
      d = { dirty: false, enabledByIndex: {}, enabledById: {} };
      (sec.tasks || []).forEach((t) => {
        d.enabledByIndex[String(t.index)] = Boolean(t.enabled);
        d.enabledById[String(t.id)] = Boolean(t.enabled);
      });
    } else {
      d = { dirty: false, values: {} };
      (sec.fields || []).forEach((f) => {
        d.values[f.key] = f.value;
      });
    }
    ENG_UI.draftByKey.set(k, d);
    return d;
  }

  window.sqSelectEngineSection = (scriptId, secId) => {
    ENG_UI.activeSecByScript.set(scriptId, secId);
    if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();
  };

  window.sqToggleEngineHow = (scriptId) => {
    ENG_UI.showHowByScript.set(scriptId, !ENG_UI.showHowByScript.get(scriptId));
    if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();
  };

  window.sqReloadEngineConfig = async (scriptId, btn = null) => {
    // 清掉该脚本的草稿重新加载
    for (const k of Array.from(ENG_UI.draftByKey.keys())) {
      if (k.startsWith(`${scriptId}::`)) ENG_UI.draftByKey.delete(k);
    }
    await window.sqWithBtn(
      btn || `eng-reload-${scriptId}`,
      { fbKey: `eng-reload-${scriptId}`, busyLabel: "读取中...", okLabel: "✓ 已刷新" },
      async () => { await ensureEngineLoaded(scriptId, true); }
    );
  };

  window.sqUpdateEngineTaskCheck = (scriptId, secId, idx, taskId, checked) => {
    const entry = ENG_UI.byScript.get(scriptId)?.data;
    const sec = (entry?.sections || []).find((s) => s.id === secId);
    if (!sec) return;
    const d = getOrInitDraft(scriptId, sec);
    d.enabledByIndex[String(idx)] = Boolean(checked);
    d.enabledById[String(taskId)] = Boolean(checked);
    d.dirty = true;
    if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();
  };

  window.sqUpdateEngineField = (scriptId, secId, key, kind, rawVal) => {
    const entry = ENG_UI.byScript.get(scriptId)?.data;
    const sec = (entry?.sections || []).find((s) => s.id === secId);
    if (!sec) return;
    const d = getOrInitDraft(scriptId, sec);
    let val = rawVal;
    if (kind === "boolean") val = Boolean(rawVal);
    else if (kind === "integer") val = parseInt(rawVal, 10) || 0;
    else if (kind === "number") val = Number(rawVal) || 0;
    else if (kind === "list") val = String(rawVal || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    d.values[key] = val;
    d.dirty = true;
    if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();
  };

  window.sqSaveEngineSection = async (scriptId, secId, btn = null) => {
    const entry = ENG_UI.byScript.get(scriptId)?.data;
    const sec = (entry?.sections || []).find((s) => s.id === secId);
    if (!sec) return;
    const d = getOrInitDraft(scriptId, sec);
    const updates = sec.kind === "task_list"
      ? { enabledByIndex: d.enabledByIndex, enabledById: d.enabledById }
      : d.values;

    await window.sqWithBtn(
      btn || `eng-save-${scriptId}`,
      { fbKey: `eng-save-${scriptId}`, busyLabel: "备份并保存...", okLabel: "✓ 已写回原配置", okToast: "已自动留存 .sweetquest.bak 备份并写入脚本配置！", errPrefix: "保存失败" },
      async () => {
        const r = await api("/api/scripts/engine/save", {
          method: "POST",
          body: JSON.stringify({
            id: scriptId,
            adapter: sec.adapter,
            filePath: sec.filePath,
            instanceIndex: sec.instanceIndex || 0,
            updates
          })
        });
        ENG_UI.draftByKey.delete(`${scriptId}::${secId}`);
        ENG_UI.byScript.set(scriptId, { loading: false, data: r.engineState, error: "" });
        if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();
      }
    );
  };

  window.sqRestoreEngineBackup = async (scriptId, filePath, btn = null) => {
    if (!await window.askPanel("确定要从 .sweetquest.bak 一键还原该配置文件到上次修改前的状态吗？")) return;
    await window.sqWithBtn(
      btn || `eng-restore-${scriptId}`,
      { fbKey: `eng-restore-${scriptId}`, busyLabel: "还原中...", okLabel: "✓ 已还原备份", okToast: "已从备份一键还原配置文件！", errPrefix: "还原失败" },
      async () => {
        const r = await api("/api/scripts/engine/restore", {
          method: "POST",
          body: JSON.stringify({ id: scriptId, filePath })
        });
        for (const k of Array.from(ENG_UI.draftByKey.keys())) {
          if (k.startsWith(`${scriptId}::`)) ENG_UI.draftByKey.delete(k);
        }
        ENG_UI.byScript.set(scriptId, { loading: false, data: r.engineState, error: "" });
        if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();
      }
    );
  };

  window.renderScriptEngineCardHtml = function renderScriptEngineCardHtml(sel) {
    if (!sel || !sel.id) return "";
    ensureEngineLoaded(sel.id, false);
    const st = ENG_UI.byScript.get(sel.id) || { loading: true, data: null, error: "" };
    const data = st.data;
    const showHow = Boolean(ENG_UI.showHowByScript.get(sel.id));

    if (st.loading && !data) {
      return `
        <section class="runs-card">
          <div class="runs-card-head">
            <div><h3>⚙ 脚本内部任务设置与底层透视</h3><p class="runs-card-sub">正在解析本地脚本引擎与任务配置...</p></div>
          </div>
        </section>
      `;
    }

    if (st.error) {
      return `
        <section class="runs-card">
          <div class="runs-card-head">
            <div><h3>⚙ 脚本内部任务设置与底层透视</h3><p class="runs-card-sub" style="color:var(--danger);">${esc(st.error)}</p></div>
            <button class="runs-btn" onclick="sqReloadEngineConfig('${esc(sel.id)}', this)">↻ 重试</button>
          </div>
        </section>
      `;
    }

    const eng = data?.engine || { badge: "通用", description: "" };
    const how = data?.howItWorks || {};
    const sections = Array.isArray(data?.sections) ? data.sections : [];
    const activeSecId = ENG_UI.activeSecByScript.get(sel.id) || sections[0]?.id || "";
    const curSec = sections.find((s) => s.id === activeSecId) || sections[0] || null;
    const plugins = Array.isArray(data?.meta?.plugins) ? data.meta.plugins : [];

    let secBodyHtml = `<div class="mon-hint">该脚本未检测到内置 5 大标准任务配置文件，可点击右上角「🧩 定制巡航流程」为其可视化编排前置/后置步骤。</div>`;
    if (curSec) {
      const draft = getOrInitDraft(sel.id, curSec);
      const isReadonly = curSec.editable === false;
      const inner = curSec.kind === "task_list"
        ? `
          <div class="eng-task-list">
            ${(curSec.tasks || []).map((t) => {
              const checked = draft.enabledByIndex[String(t.index)] !== undefined
                ? draft.enabledByIndex[String(t.index)]
                : Boolean(t.enabled);
              return `
                <label class="eng-task-item ${checked ? "is-on" : ""}">
                  <input type="checkbox" ${checked ? "checked" : ""} ${isReadonly ? "disabled" : ""} onchange="sqUpdateEngineTaskCheck('${esc(sel.id)}', '${esc(curSec.id)}', ${t.index}, '${esc(t.id)}', this.checked)" />
                  <span class="eng-task-meta">
                    <span class="eng-task-name">${esc(t.name)}</span>
                    ${t.description || t.optionSummary ? `<span class="eng-task-desc">${esc(t.description || t.optionSummary)}</span>` : ""}
                  </span>
                </label>
              `;
            }).join("")}
          </div>
        `
        : `
          <div class="wf-params-grid">
            ${(curSec.fields || []).map((f) => {
              const val = draft.values[f.key] !== undefined ? draft.values[f.key] : f.value;
              if (f.kind === "boolean") {
                return `
                  <label class="mon-check" style="padding:6px 8px;border-radius:8px;background:rgba(13,16,23,0.55);border:1px solid rgba(255,255,255,0.06);">
                    <input type="checkbox" ${val ? "checked" : ""} onchange="sqUpdateEngineField('${esc(sel.id)}','${esc(curSec.id)}','${esc(f.key)}','boolean',this.checked)" />
                    <span>${esc(f.label)}</span>
                  </label>
                `;
              }
              if (f.kind === "integer" || f.kind === "number") {
                return `
                  <label class="wf-field">
                    <span>${esc(f.label)}</span>
                    <input type="number" value="${esc(val)}" onchange="sqUpdateEngineField('${esc(sel.id)}','${esc(curSec.id)}','${esc(f.key)}','${f.kind}',this.value)" />
                  </label>
                `;
              }
              if (f.kind === "list") {
                const txt = Array.isArray(val) ? val.join("\n") : String(val || "");
                return `
                  <label class="wf-field">
                    <span>${esc(f.label)}（每行一项）</span>
                    <textarea rows="2" onchange="sqUpdateEngineField('${esc(sel.id)}','${esc(curSec.id)}','${esc(f.key)}','list',this.value)">${esc(txt)}</textarea>
                  </label>
                `;
              }
              return `
                <label class="wf-field">
                  <span>${esc(f.label)}</span>
                  <input type="text" value="${esc(val ?? "")}" onchange="sqUpdateEngineField('${esc(sel.id)}','${esc(curSec.id)}','${esc(f.key)}','text',this.value)" />
                </label>
              `;
            }).join("")}
          </div>
        `;

      secBodyHtml = `
        <div class="runs-key-actions" style="flex-wrap:wrap;gap:6px;">
          <span class="mon-hint">📄 <code>${esc(curSec.relPath || curSec.filePath)}</code>${curSec.subtitle ? " · " + esc(curSec.subtitle) : ""}</span>
          <span class="runs-spacer"></span>
          ${isReadonly ? `<span class="meta-chip">只读透视</span>` : `
            ${curSec.hasBackup ? `<button class="runs-btn" data-fb-key="eng-restore-${esc(sel.id)}" onclick="sqRestoreEngineBackup('${esc(sel.id)}', ${esc(JSON.stringify(curSec.filePath))}, this)">↩ 一键还原备份</button>` : ""}
            <button class="runs-btn ${draft.dirty ? "primary" : ""}" data-fb-key="eng-save-${esc(sel.id)}" ${draft.dirty ? "" : "disabled"} onclick="sqSaveEngineSection('${esc(sel.id)}', '${esc(curSec.id)}', this)">💾 保存修改（自动备份）</button>
          `}
        </div>
        ${inner}
      `;
    }

    return `
      <section class="runs-card">
        <div class="runs-card-head">
          <div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <h3 style="margin:0;">⚙ 脚本内部任务设置与底层透视</h3>
              <span class="r-badge ok">${esc(eng.badge || "已解析")}</span>
            </div>
            <p class="runs-card-sub">${esc(eng.description || "")}</p>
          </div>
          <div class="runs-key-actions">
            <button class="runs-btn" onclick="sqToggleEngineHow('${esc(sel.id)}')">${showHow ? "收起底层原理" : "🔍 查看如何实现"}</button>
            <button class="runs-btn accent-sweet" onclick="openWorkflowStudioForGame('${esc(sel.id)}')">🧩 定制巡航流程</button>
            <button class="runs-btn" data-fb-key="eng-reload-${esc(sel.id)}" onclick="sqReloadEngineConfig('${esc(sel.id)}', this)">↻ 刷新</button>
          </div>
        </div>

        ${showHow ? `
          <div class="eng-how-box">
            <div><strong>启动命令：</strong><span class="eng-how-cmd">${esc(how.command || "")}</span></div>
            <div><strong>工作目录：</strong><span class="eng-how-cmd">${esc(how.workingDir || "")}</span></div>
            ${how.donePatterns?.length ? `<div><strong>完成日志判定：</strong>${how.donePatterns.map((p) => `<span class="meta-chip">${esc(p)}</span>`).join(" ")}</div>` : ""}
            ${how.errorPatterns?.length ? `<div><strong>异常日志判定：</strong>${how.errorPatterns.map((p) => `<span class="meta-chip">${esc(p)}</span>`).join(" ")}</div>` : ""}
            ${how.wrapper?.summaryLines?.length ? `
              <div><strong>包装脚本（${esc(how.wrapper.file)}）实现说明：</strong>
                <div class="mon-hint" style="margin-top:4px;white-space:pre-line;">${esc(how.wrapper.summaryLines.join("\n"))}</div>
              </div>
            ` : ""}
          </div>
        ` : ""}

        ${sections.length > 1 ? `
          <div class="eng-sec-tabs">
            ${sections.map((s) => `
              <button type="button" class="chip-btn ${s.id === curSec?.id ? "active" : ""}" onclick="sqSelectEngineSection('${esc(sel.id)}', '${esc(s.id)}')">
                ${esc(s.title)}${s.badge ? ` (${esc(s.badge)})` : ""}
              </button>
            `).join("")}
          </div>
        ` : ""}

        ${secBodyHtml}

        ${plugins.length ? `
          <div style="padding-top:8px;border-top:1px solid var(--border);display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            <span class="mon-hint">🔌 已安装 ok_import 插件：</span>
            ${plugins.map((pl) => `<span class="meta-chip" title="${esc(pl.description)}">${esc(pl.name)}${pl.version ? " v" + esc(pl.version) : ""}</span>`).join("")}
          </div>
        ` : ""}
      </section>
    `;
  };
})();
