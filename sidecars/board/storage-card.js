(function () {
  if (window.__AZURE_STORAGE_CARD_MOUNTED__) return;
  window.__AZURE_STORAGE_CARD_MOUNTED__ = true;

  function getToken() {
    try {
      const q = new URLSearchParams(window.location.search).get("token");
      if (q) return q;
      if (typeof window.TOKEN === "string" && window.TOKEN) return window.TOKEN;
    } catch {}
    return "";
  }

  function formatBytes(b) {
    const n = Number(b) || 0;
    if (n < 1024) return n + " B";
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
    if (n < 1024 * 1024 * 1024) return (n / (1024 * 1024)).toFixed(2) + " MB";
    return (n / (1024 * 1024 * 1024)).toFixed(2) + " GB";
  }

  function esc(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  async function reqJson(url, opts = {}) {
    const headers = { "X-Requested-With": "XMLHttpRequest", ...(opts.headers || {}) };
    if (opts.body && !headers["Content-Type"]) headers["Content-Type"] = "application/json";
    const tok = getToken();
    if (tok) headers["X-Codeium-Sidecar-Token"] = tok;
    const r = await fetch(url, { ...opts, headers });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || ("HTTP " + r.status));
    return data;
  }

  function injectStyles() {
    if (document.getElementById("az-storage-card-css")) return;
    const st = document.createElement("style");
    st.id = "az-storage-card-css";
    st.textContent = `
      .az-st-card {
        border: 1px solid rgba(56, 189, 248, 0.24);
        border-radius: 12px;
        padding: 14px 16px;
        background: rgba(15, 23, 42, 0.42);
        transition: transform 0.18s ease, border-color 0.18s ease, box-shadow 0.18s ease;
        margin-top: 12px;
      }
      .az-st-card:hover {
        border-color: rgba(56, 189, 248, 0.5);
        box-shadow: 0 6px 22px rgba(14, 165, 233, 0.12);
      }
      .az-st-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        flex-wrap: wrap;
        margin-bottom: 10px;
      }
      .az-st-title {
        font-weight: 600;
        font-size: 13.5px;
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .az-st-badge {
        font-size: 11px;
        padding: 2px 8px;
        border-radius: 999px;
        border: 1px solid rgba(56, 189, 248, 0.35);
        background: rgba(56, 189, 248, 0.12);
        color: #7dd3fc;
      }
      .az-st-badge.is-default {
        border-color: rgba(148, 163, 184, 0.35);
        background: rgba(148, 163, 184, 0.12);
        color: #cbd5e1;
      }
      .az-st-path-box {
        font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
        font-size: 12px;
        padding: 8px 10px;
        border-radius: 8px;
        background: rgba(2, 6, 23, 0.45);
        border: 1px solid rgba(148, 163, 184, 0.2);
        word-break: break-all;
        margin-bottom: 10px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
      }
      .az-st-row {
        display: flex;
        gap: 8px;
        align-items: center;
        flex-wrap: wrap;
      }
      .az-st-input {
        flex: 1;
        min-width: 220px;
        padding: 7px 10px;
        border-radius: 8px;
        border: 1px solid rgba(148, 163, 184, 0.28);
        background: rgba(2, 6, 23, 0.45);
        color: inherit;
        font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
        font-size: 12px;
        outline: none;
        transition: border-color 0.16s ease, box-shadow 0.16s ease;
      }
      .az-st-input:focus {
        border-color: rgba(56, 189, 248, 0.75);
        box-shadow: 0 0 0 2px rgba(56, 189, 248, 0.18);
      }
      .az-st-btn {
        padding: 6px 12px;
        border-radius: 8px;
        border: 1px solid rgba(148, 163, 184, 0.3);
        background: rgba(30, 41, 59, 0.65);
        color: inherit;
        font-size: 12px;
        cursor: pointer;
        transition: transform 0.15s ease, border-color 0.15s ease, background 0.15s ease, box-shadow 0.15s ease;
      }
      .az-st-btn:hover:not(:disabled) {
        transform: translateY(-1px);
        border-color: rgba(56, 189, 248, 0.6);
        background: rgba(14, 165, 233, 0.18);
        box-shadow: 0 4px 12px rgba(14, 165, 233, 0.18);
      }
      .az-st-btn:active:not(:disabled) { transform: translateY(0); }
      .az-st-btn:disabled { opacity: 0.55; cursor: not-allowed; }
      .az-st-btn.primary {
        border-color: rgba(56, 189, 248, 0.65);
        background: linear-gradient(135deg, rgba(14, 165, 233, 0.85), rgba(59, 130, 246, 0.85));
        color: #fff;
        font-weight: 600;
      }
      .az-st-meta {
        font-size: 11.5px;
        opacity: 0.8;
        margin-top: 8px;
        line-height: 1.5;
      }
      .az-st-msg {
        margin-top: 8px;
        font-size: 12px;
        padding: 7px 10px;
        border-radius: 8px;
        display: none;
      }
      .az-st-msg.ok {
        display: block;
        background: rgba(16, 185, 129, 0.14);
        border: 1px solid rgba(16, 185, 129, 0.4);
        color: #6ee7b7;
      }
      .az-st-msg.err {
        display: block;
        background: rgba(239, 68, 68, 0.14);
        border: 1px solid rgba(239, 68, 68, 0.4);
        color: #fca5a5;
      }
      html[data-theme="light"] .az-st-card,
      body.light .az-st-card {
        background: rgba(255, 255, 255, 0.78);
        border-color: rgba(14, 165, 233, 0.28);
      }
      html[data-theme="light"] .az-st-path-box,
      html[data-theme="light"] .az-st-input,
      body.light .az-st-path-box,
      body.light .az-st-input {
        background: rgba(241, 245, 249, 0.9);
        color: #0f172a;
      }
      html[data-theme="light"] .az-st-btn,
      body.light .az-st-btn {
        background: rgba(241, 245, 249, 0.95);
        color: #0f172a;
      }
      html[data-theme="light"] .az-st-badge,
      body.light .az-st-badge {
        color: #0369a1;
      }
    `;
    document.head.appendChild(st);
  }

  function mountHost(host) {
    injectStyles();
    const title = host.dataset.title || "数据存储路径";
    const suggest = host.dataset.suggest || "";
    const onChangedName = host.dataset.onChanged || "";

    host.innerHTML = `
      <div class="az-st-card">
        <div class="az-st-head">
          <div class="az-st-title">
            <span>📦 ${esc(title)}</span>
            <span class="az-st-badge is-default" data-el="badge">读取中...</span>
          </div>
          <div class="az-st-row">
            <span class="az-st-meta" style="margin:0;" data-el="stats"></span>
            <button type="button" class="az-st-btn" data-el="open">📂 打开目录</button>
          </div>
        </div>
        <div class="az-st-path-box">
          <span data-el="current">加载中...</span>
        </div>
        <div class="az-st-row">
          <input type="text" class="az-st-input" data-el="input" placeholder="输入新的绝对路径，例如 ${esc(suggest || "D:\\AntigravityData\\...")}" />
          ${suggest ? `<button type="button" class="az-st-btn" data-el="fill">填入推荐路径</button>` : ""}
          <button type="button" class="az-st-btn primary" data-el="migrate">迁移并切换</button>
          <button type="button" class="az-st-btn" data-el="reset">恢复默认</button>
        </div>
        <div class="az-st-row" style="margin-top:8px;">
          <label style="display:inline-flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;">
            <input type="checkbox" data-el="copyCheck" checked />
            <span>自动迁移现有数据到新目录（先校验拷贝，旧目录改名留备份绝不丢数据）</span>
          </label>
        </div>
        <div class="az-st-meta" data-el="hint"></div>
        <div class="az-st-msg" data-el="msg"></div>
      </div>
    `;

    const q = (k) => host.querySelector(`[data-el="${k}"]`);
    let latestInfo = null;

    function showMsg(text, isErr) {
      const el = q("msg");
      el.textContent = text;
      el.className = "az-st-msg " + (isErr ? "err" : "ok");
    }

    async function refresh() {
      try {
        const info = await reqJson("/api/storage");
        latestInfo = info;
        q("current").textContent = info.currentDir || "";
        const badge = q("badge");
        if (info.overriddenByEnv) {
          badge.textContent = "环境变量覆盖 (" + info.envVarName + ")";
          badge.className = "az-st-badge";
        } else if (info.isCustom) {
          badge.textContent = "自定义路径";
          badge.className = "az-st-badge";
        } else {
          badge.textContent = "默认路径";
          badge.className = "az-st-badge is-default";
        }
        const st = info.stats || {};
        q("stats").textContent = st.exists
          ? `${st.files || 0} 个文件 · ${formatBytes(st.bytes || 0)}`
          : "目录尚未创建";
        q("hint").textContent = `共享路径注册表：${info.registryPath || "~/.gemini/azure-storage.json"}（修改后立即写入并跨进程同步）`;
        q("reset").disabled = !info.isCustom;
      } catch (e) {
        showMsg("读取存储路径失败：" + e.message, true);
      }
    }

    const fillBtn = q("fill");
    if (fillBtn) {
      fillBtn.addEventListener("click", () => {
        q("input").value = suggest;
        q("input").focus();
      });
    }

    q("open").addEventListener("click", async () => {
      try {
        await reqJson("/api/storage/open", { method: "POST", body: "{}" });
      } catch (e) {
        showMsg("打开目录失败：" + e.message, true);
      }
    });

    q("migrate").addEventListener("click", async () => {
      const targetDir = (q("input").value || "").trim();
      if (!targetDir) {
        showMsg("请先输入新的绝对路径", true);
        return;
      }
      const migrate = Boolean(q("copyCheck").checked);
      const btn = q("migrate");
      btn.disabled = true;
      btn.textContent = "迁移中...";
      showMsg("正在安全校验并切换路径，请稍候...", false);
      try {
        const res = await reqJson("/api/storage/migrate", {
          method: "POST",
          body: JSON.stringify({ targetDir, migrate })
        });
        let text = `已切换到 ${res.currentDir}`;
        if (res.migrated) {
          text += `（已复制 ${res.copiedFiles} 个文件 / ${formatBytes(res.copiedBytes)}）`;
        }
        if (res.backupDir) {
          text += `；旧目录已改名留备份：${res.backupDir}`;
        } else if (res.backupNote) {
          text += `；${res.backupNote}`;
        }
        showMsg(text, false);
        q("input").value = "";
        await refresh();
        if (onChangedName && typeof window[onChangedName] === "function") {
          try { await window[onChangedName](res); } catch {}
        }
      } catch (e) {
        showMsg("切换失败：" + e.message, true);
      } finally {
        btn.disabled = false;
        btn.textContent = "迁移并切换";
      }
    });

    q("reset").addEventListener("click", async () => {
      if (!latestInfo || !latestInfo.isCustom) return;
      const migrate = Boolean(q("copyCheck").checked);
      const btn = q("reset");
      btn.disabled = true;
      btn.textContent = "恢复中...";
      try {
        const res = await reqJson("/api/storage/reset", {
          method: "POST",
          body: JSON.stringify({ migrate })
        });
        showMsg(`已恢复默认路径：${res.currentDir}`, false);
        await refresh();
        if (onChangedName && typeof window[onChangedName] === "function") {
          try { await window[onChangedName](res); } catch {}
        }
      } catch (e) {
        showMsg("恢复默认失败：" + e.message, true);
      } finally {
        btn.disabled = false;
        btn.textContent = "恢复默认";
      }
    });

    refresh();
  }

  function init() {
    const hosts = document.querySelectorAll("#azure-storage-card, [data-azure-storage-card]");
    hosts.forEach(mountHost);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
