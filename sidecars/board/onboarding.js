// 星辉委托板 · 首次使用交互式新手引导（? 指南 + 自动切页真实控件脉冲高亮 + 本机持久化不复弹）
(() => {
  const GUIDE_VERSION = "1";
  const LS_KEY = "aq_onboarding_seen_v1";

  const GUIDE_STEPS = [
    {
      icon: "📅",
      navTitle: "活动日历",
      title: "一屏掌控多款二游版本横幅与活动倒计时",
      desc: "顶部横幅展示各游戏当前版本与剩余天数，下方甘特时间轴清晰列出限时活动、商店延后截止与行内待办清单。",
      spotlight: {
        tab: "calendar",
        selector: "#btnCalPendingFirst",
        buttonText: "🎯 定位「未完成优先」开关",
        hint: "开启「未完成优先」会把还没做完的活动置顶，不影响右侧「按时间 / 按游戏」排序；左侧「＋ 更多游戏」可随时添加游戏。"
      },
      items: [
        {
          icon: "🔄",
          title: "多源自动同步 + 自定义网页源",
          text: "支持自动刷新公开活动与卡池数据，也可为任意游戏手动保存官方/Wiki 网页来源，一键交给 Agent 批量更新。"
        },
        {
          icon: "✅",
          title: "独立「未完成优先」排序开关",
          text: "点开每条活动可勾选自定义待办清单，开启「未完成优先」后未完结项目自动排在最上方。"
        }
      ],
      tip: "点击左侧「＋ 更多游戏」即可自由勾选内置游戏或按名称新建空白游戏页。"
    },
    {
      icon: "📦",
      navTitle: "脚本库与引擎",
      title: "导入本地游戏脚本，直观查看并备份编辑内部配置",
      desc: "点击「＋ 导入本地项目」接入你电脑里已有的第三方脚本目录，自动识别可执行程序、版本与 GitHub 更新。",
      spotlight: {
        tab: "board",
        subView: "scripts",
        selector: ".studio-subtabs",
        buttonText: "🎯 前往「脚本库」",
        hint: "在脚本详情页可直接查看/修改 5 大主流引擎任务清单（写回前自动留存 .sweetquest.bak 备份，随时一键还原）。"
      },
      items: [
        {
          icon: "⚙️",
          title: "5 大脚本引擎配置透视",
          text: "自动解析 ok-script、MaaFramework / MFAAvalonia、MXU、BetterGI、OneDragon 与经典 MAA 的任务开关与核心参数。"
        },
        {
          icon: "🛡️",
          title: "自动备份 + 一键还原",
          text: "所有写回原脚本配置的操作均限制在脚本目录内，保存前自动留存 .sweetquest.bak，改乱也能一键还原。"
        }
      ],
      tip: "测试版提醒：不同游戏与脚本框架（窗口/后台/ADB/日志格式）差异极大，导入后请结合本机实际环境自行核对启动参数与判定规则。"
    },
    {
      icon: "🧩",
      navTitle: "巡航工坊",
      title: "用 19 种积木定制专属一键巡航流程与找图模板",
      desc: "巡航工坊提供「巡航总览 / 单游戏流程 / 特征模板 / 模板预设」四视图，零 Python 依赖即可编排前置准备与收尾动作。",
      spotlight: {
        tab: "board",
        subView: "workflow",
        selector: ".wf-subtabs",
        buttonText: "🎯 前往「巡航工坊」",
        hint: "先在「巡航总览」纵览全部阶段与当前配置；切到「单游戏流程」可拼接积木并原地单步试跑，在「特征模板」可截屏框选找图。"
      },
      items: [
        {
          icon: "🔍",
          title: "底层实现实时透视 + 单步试跑",
          text: "每张步骤卡片底部实时展示底层执行的真实命令，支持原地「▶ 试跑」验证，并支持自由编辑与保存模板预设。"
        },
        {
          icon: "🖼️",
          title: "纯 .NET 零依赖截屏框选找图",
          text: "在「特征模板」页一键截全屏并鼠标拖拽框选弹窗/关闭按钮，保存后即可在视觉积木里毫秒级实测匹配。"
        }
      ],
      tip: "不同电脑分辨率、模拟器路径与端口各不相同，通用积木与模板预设通常需要按本机实际情况微调后再开启「启用自定义巡航流程」。"
    },
    {
      icon: "📡",
      navTitle: "监控与模型",
      title: "实时运行监控、每日日报与分场景独立模型开关",
      desc: "脚本出错或卡住时可自动截屏并唤起 Agent 排查；全站所有「让 Agent 做什么」的按钮都配了独立模型选择器。",
      spotlight: {
        tab: "notify",
        selector: "#agySceneModelsWrap",
        buttonText: "🎯 定位「分场景模型开关」",
        hint: "在「QQ 与设置」页可自定义按钮上的 Agent 称呼（默认显示 Agent），并统一查看或调整各场景专用模型。"
      },
      items: [
        {
          icon: "🎛️",
          title: "6 大场景各自独立选模型",
          text: "日报总结、查活动公告、脚本更新、脚本排障、异常干预、完工总结均可单独指定官方原生模型，或通过苍蓝星轨（Azure Orbit）及其他方式挂载的外部自定义模型。"
        },
        {
          icon: "🔔",
          title: "版本检查与可选 QQ 播报",
          text: "点击顶栏{{VERSION_BADGE}}可随时查看版本与检查更新；若本机运行着 SnowLuma，也可开启个人与 QQ 群独立每日日报及巡航完工提醒。"
        }
      ],
      tip: "随时可点击顶栏「? 指南」重看本教程；支持键盘 ← / → 翻页与 Esc 关闭。"
    }
  ];

  const UI = {
    open: false,
    stepIdx: 0,
    spotEl: null,
    spotBar: null
  };

  function clearSpotlight() {
    if (UI.spotEl) {
      UI.spotEl.classList.remove("aq-spot-pulse");
      UI.spotEl = null;
    }
    if (UI.spotBar) {
      UI.spotBar.remove();
      UI.spotBar = null;
    }
  }

  function markGuideSeenLocal() {
    try { localStorage.setItem(LS_KEY, GUIDE_VERSION); } catch {}
  }

  async function markGuideSeenPersist() {
    markGuideSeenLocal();
    try {
      await api("/api/onboarding", {
        method: "POST",
        body: JSON.stringify({ seenVersion: GUIDE_VERSION })
      });
    } catch {}
  }

  function closeGuide(markSeen = true) {
    UI.open = false;
    clearSpotlight();
    const root = document.getElementById("aqGuideBackdrop");
    if (root) root.remove();
    if (markSeen) void markGuideSeenPersist();
  }

  function runSpotlight(spot) {
    if (!spot) return;
    clearSpotlight();
    const backdrop = document.getElementById("aqGuideBackdrop");
    if (backdrop) backdrop.style.display = "none";

    if (spot.tab && typeof window.switchTab === "function") {
      window.switchTab(spot.tab);
    }
    if (spot.subView && typeof window.setStudioSubView === "function") {
      window.setStudioSubView(spot.subView);
    }

    setTimeout(() => {
      const target = spot.selector ? document.querySelector(spot.selector) : null;
      if (target) {
        target.scrollIntoView({ behavior: "smooth", block: "center", inline: "nearest" });
        target.classList.add("aq-spot-pulse");
        UI.spotEl = target;
      }
      const bar = document.createElement("div");
      bar.className = "aq-spot-bar";
      bar.innerHTML = `
        <span>🎯 ${esc(spot.hint || "已定位到对应控件")}</span>
        <button type="button" class="runs-btn primary" id="aqSpotBackBtn">↩ 返回引导</button>
        <button type="button" class="runs-btn" id="aqSpotDoneBtn">完成</button>
      `;
      document.body.appendChild(bar);
      UI.spotBar = bar;
      bar.querySelector("#aqSpotBackBtn").onclick = () => {
        clearSpotlight();
        const bd = document.getElementById("aqGuideBackdrop");
        if (bd) bd.style.display = "flex";
        else renderGuideModal();
      };
      bar.querySelector("#aqSpotDoneBtn").onclick = () => closeGuide(true);
    }, 120);
  }

  function renderGuideModal() {
    clearSpotlight();
    let root = document.getElementById("aqGuideBackdrop");
    if (!root) {
      root = document.createElement("div");
      root.id = "aqGuideBackdrop";
      root.className = "aq-guide-backdrop";
      root.onclick = (ev) => {
        if (ev.target === root) closeGuide(true);
      };
      document.body.appendChild(root);
    }
    root.style.display = "flex";

    const resolveGuideText = (text) => {
      const verLabel = (document.getElementById("btnPluginVersion")?.textContent || "").trim();
      const badge = /^v\d/i.test(verLabel) ? `版本号按钮（${verLabel}）` : "版本号按钮";
      return String(text || "").replaceAll("{{VERSION_BADGE}}", badge);
    };

    const st = GUIDE_STEPS[UI.stepIdx] || GUIDE_STEPS[0];
    const isFirst = UI.stepIdx === 0;
    const isLast = UI.stepIdx === GUIDE_STEPS.length - 1;

    root.innerHTML = `
      <div class="aq-guide-card" role="dialog" aria-modal="true" aria-label="星辉委托板新手引导">
        <div class="aq-guide-head">
          <div class="aq-guide-title-wrap">
            <div class="aq-guide-emblem">★</div>
            <div>
              <h3 class="aq-guide-title">欢迎使用星辉委托板 · AstralQuest（Beta）</h3>
              <div class="aq-guide-sub">1 分钟快速了解核心功能与避坑提示（随时可点顶栏「? 指南」重看）</div>
            </div>
          </div>
          <button type="button" class="mg-close-btn" id="aqGuideCloseBtn" title="关闭引导">✕</button>
        </div>

        <div class="aq-guide-steps-nav">
          ${GUIDE_STEPS.map((s, idx) => `
            <button type="button" class="aq-guide-nav-btn ${idx === UI.stepIdx ? "active" : ""}" data-step="${idx}">
              <span>${s.icon}</span>
              <span>${idx + 1}. ${esc(s.navTitle)}</span>
            </button>
          `).join("")}
        </div>

        <div class="aq-guide-body">
          <h4 class="aq-guide-step-title">${st.icon} ${esc(st.title)}</h4>
          <p class="aq-guide-step-desc">${esc(st.desc)}</p>

          ${st.spotlight ? `
            <div class="aq-guide-spot-row">
              <span style="font-size:12px;color:#c9efff;">✨ 想直接看这个功能在界面哪里？点右侧按钮实景高亮定位</span>
              <button type="button" class="runs-btn primary" id="aqGuideSpotBtn">${esc(st.spotlight.buttonText)}</button>
            </div>
          ` : ""}

          <div class="aq-guide-items">
            ${(st.items || []).map((it) => `
              <div class="aq-guide-item">
                <div class="aq-guide-item-head">${it.icon} ${esc(it.title)}</div>
                <div class="aq-guide-item-text">${esc(resolveGuideText(it.text))}</div>
              </div>
            `).join("")}
          </div>

          ${st.tip ? `<div class="aq-guide-tip">💡 ${esc(st.tip)}</div>` : ""}
        </div>

        <div class="aq-guide-foot">
          <button type="button" class="runs-btn" id="aqGuideSkipBtn">跳过并不再提示</button>
          <div style="display:flex;align-items:center;gap:8px;">
            <span class="mon-hint">${UI.stepIdx + 1} / ${GUIDE_STEPS.length}</span>
            <button type="button" class="runs-btn" id="aqGuidePrevBtn" ${isFirst ? "disabled" : ""}>← 上一步</button>
            ${isLast
              ? `<button type="button" class="btn-primary btn-sm" id="aqGuideFinishBtn">✨ 开始使用</button>`
              : `<button type="button" class="btn-primary btn-sm" id="aqGuideNextBtn">下一步 →</button>`}
          </div>
        </div>
      </div>
    `;

    root.querySelector("#aqGuideCloseBtn").onclick = () => closeGuide(true);
    root.querySelector("#aqGuideSkipBtn").onclick = () => closeGuide(true);
    const spotBtn = root.querySelector("#aqGuideSpotBtn");
    if (spotBtn) spotBtn.onclick = () => runSpotlight(st.spotlight);
    root.querySelector("#aqGuidePrevBtn").onclick = () => {
      if (UI.stepIdx > 0) { UI.stepIdx--; renderGuideModal(); }
    };
    const nextBtn = root.querySelector("#aqGuideNextBtn");
    if (nextBtn) nextBtn.onclick = () => { UI.stepIdx++; renderGuideModal(); };
    const finBtn = root.querySelector("#aqGuideFinishBtn");
    if (finBtn) finBtn.onclick = () => closeGuide(true);
    root.querySelectorAll(".aq-guide-nav-btn").forEach((b) => {
      b.onclick = () => {
        UI.stepIdx = Number(b.dataset.step) || 0;
        renderGuideModal();
      };
    });
  }

  window.openAstralOnboarding = function openAstralOnboarding(startIdx = 0) {
    UI.open = true;
    UI.stepIdx = Math.max(0, Math.min(GUIDE_STEPS.length - 1, Number(startIdx) || 0));
    renderGuideModal();
  };

  document.addEventListener("keydown", (ev) => {
    if (!UI.open) return;
    if (ev.key === "Escape") closeGuide(true);
    else if (ev.key === "ArrowRight" && UI.stepIdx < GUIDE_STEPS.length - 1) {
      UI.stepIdx++;
      renderGuideModal();
    } else if (ev.key === "ArrowLeft" && UI.stepIdx > 0) {
      UI.stepIdx--;
      renderGuideModal();
    }
  });

  // 绑定顶栏「? 指南」按钮 + 首次访问自动弹出检测（后端持久化 + localStorage 双保险）
  function initOnboarding() {
    const btn = document.getElementById("btnOpenGuide");
    if (btn) btn.onclick = () => window.openAstralOnboarding(0);

    let localSeen = "";
    try { localSeen = localStorage.getItem(LS_KEY) || ""; } catch {}
    if (localSeen === GUIDE_VERSION) return;

    fetch(apiUrl("/api/onboarding"), {
      headers: URL_TOKEN ? { "x-sidecar-token": URL_TOKEN } : {}
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data && data.seenVersion === GUIDE_VERSION) {
          markGuideSeenLocal();
          return;
        }
        setTimeout(() => {
          if (!UI.open) window.openAstralOnboarding(0);
        }, 420);
      })
      .catch(() => {
        setTimeout(() => {
          if (!UI.open) window.openAstralOnboarding(0);
        }, 420);
      });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initOnboarding);
  } else {
    initOnboarding();
  }
})();
