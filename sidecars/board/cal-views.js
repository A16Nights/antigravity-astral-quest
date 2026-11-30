// 单游戏详情页（GameView）、双栏活动弹窗（ActivityDialog）、活动编辑器（ActivityEditor）与公告弹窗（NoticeDialog）
(function () {
  const DAY = 86400000;
  const HOUR = 3600000;
  const MINUTE = 60000;

  let SHOW_FINISHED_IN_GAME = false;
  let SHOW_ALL_NOTICES = false;
  let ADD_SOURCE_OPEN = false;
  let GV_BIND_PICK = "";
  let EDITOR_DRAFT_IMAGE = null; // { mediaType, data, previewUrl } | null
  let EDITOR_DROP_COVER = false;
  let EDITOR_CONTEXT = null;     // { gameId, activityId, fromDialog }

  function mediaUrl(raw) {
    const s = String(raw || "").trim();
    if (!s) return "";
    if (s.startsWith("local:")) {
      return apiUrl("/api/media/" + encodeURIComponent(s.slice(6)));
    }
    if (s.startsWith("data:")) return s;
    return imgProxyUrl(s);
  }
  window.mediaUrl = mediaUrl;

  function fmtCountdown(end, now) {
    const ms = end - now;
    if (ms <= 0) return "已结束";
    if (ms >= DAY) return `${Math.floor(ms / DAY)} 天 ${Math.floor((ms % DAY) / HOUR)} 时`;
    return `${Math.floor(ms / HOUR)} 时 ${Math.floor((ms % HOUR) / MINUTE)} 分`;
  }

  function splitCountdown(ms) {
    if (ms <= 0) return { value: "0", unit: "时", rest: "" };
    if (ms >= DAY) return { value: String(Math.floor(ms / DAY)), unit: "天", rest: `${Math.floor((ms % DAY) / HOUR)} 时` };
    if (ms >= HOUR) return { value: String(Math.floor(ms / HOUR)), unit: "时", rest: `${Math.floor((ms % HOUR) / MINUTE)} 分` };
    return { value: String(Math.max(1, Math.floor(ms / MINUTE))), unit: "分", rest: "" };
  }

  function fmtSlashStamp(ms) {
    if (!ms) return "时间未知";
    const d = new Date(ms);
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function fmtMonthDay(ms) {
    if (!ms) return "";
    const d = new Date(ms);
    return `${d.getMonth() + 1}/${d.getDate()}`;
  }

  function toDatetimeLocal(ms) {
    if (!ms) return "";
    const d = new Date(ms);
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  }

  function renderProgressPill(a) {
    const todo = Array.isArray(a.todo) ? a.todo : [];
    const done = Array.isArray(a.done) ? a.done : [];
    const total = todo.length;
    if (a.progress === "done") {
      return `<span class="prog-btn done" style="pointer-events:none;">✓ 做完了</span>`;
    }
    if (a.progress === "partial") {
      const pct = total > 0 ? Math.round((done.length / total) * 100) : 50;
      const label = total > 0 ? `${done.length}/${total}` : "做了一部分";
      return `<span class="prog-btn partial" style="pointer-events:none; gap:5px;"><span class="prog-ring" style="--pct:${pct}%"></span>${esc(label)}</span>`;
    }
    return `<span class="prog-btn" style="pointer-events:none;">未记录</span>`;
  }
  window.renderProgressPill = renderProgressPill;

  function renderActivityMediaHtml(a, now, soonDays) {
    const started = (a.startsAt || 0) <= now;
    const shopOnly = Boolean(a.shopOnly);
    const end = shopOnly ? a.shopEndsAt : a.endsAt;
    const target = !started ? a.startsAt : end;
    const soon = Boolean(started && target && (target - now) < soonDays * DAY && a.progress !== "done");
    const span = a.startsAt && end ? (end - a.startsAt) : 0;
    const elapsed = span > 0 && started ? clamp((now - a.startsAt) / span, 0, 1) : null;
    const tag = a.progress === "done"
      ? ["done", "已做完"]
      : !started
        ? ["upcoming", "即将开始"]
        : shopOnly
          ? ["shop", "商店开放"]
          : ["live", "进行中"];
    const big = target ? splitCountdown(target - now) : null;
    const art = mediaUrl(a.cover);
    return `
      <span class="sched-media ${soon ? "soon" : ""}">
        ${art ? `<img class="sched-art" src="${esc(art)}" alt="" loading="lazy" onerror="this.style.display='none'" />` : ""}
        <span class="sched-shade"></span>
        <span class="sched-tag ${tag[0]}">${tag[1]}</span>
        <span class="sched-count">
          ${big ? `<b>${big.value}</b><small>${big.unit}</small>${big.rest ? `<em>${big.rest}</em>` : ""}` : "<b>?</b>"}
          <i>${!started ? "后开始" : shopOnly ? "商店" : "剩余"}</i>
        </span>
        ${elapsed !== null ? `<span class="sched-elapsed" style="width:${(elapsed * 100).toFixed(1)}%"></span>` : ""}
      </span>
    `;
  }

  function findMatchedScripts(gameObj) {
    const scripts = STATE?.games?.games || [];
    const gid = String(gameObj.id || "").toLowerCase();
    return scripts.filter((s) => {
      const bound = String(s.sraGameId || "").trim().toLowerCase();
      if (bound === "__none__") return false;
      if (bound) return bound === gid;
      const sid = String(s.id || "").toLowerCase();
      if (gid === "ak" && sid === "maa") return true;
      if (gid === "pcr" && sid === "maa-pcr") return true;
      if (gid === "ww" && sid === "ok-ww") return true;
      if (gid === "end" && sid === "ok-ef") return true;
      if (gid === "nte" && sid === "ok-nte") return true;
      if (gid === "gf2" && sid === "ok-gf2") return true;
      if (gid === "zzz" && sid.includes("zzz")) return true;
      if (gid === "nikke" && sid.includes("nikke")) return true;
      if (gid === "infinitynikki" && sid.includes("nikki")) return true;
      if (gid === "hbr" && sid === "maa-hbr") return true;
      if (gid === "ys" && sid === "bettergi") return true;
      return false;
    });
  }
  window.setGvBindScriptPick = (val) => {
    GV_BIND_PICK = val || "";
    renderCalendar();
  };

  window.renderSingleGameView = function (container, gameObj, allItems) {
    const now = Date.now();
    const soonDays = STATE?.calendar?.soonDays || 3;
    const v = gameObj.version;
    const heroArt = mediaUrl(gameObj.banner || v?.cover || gameObj.fallbackCover || "");
    const span = v?.startsAt && v?.endsAt ? v.endsAt - v.startsAt : 0;
    const through = span > 0 ? clamp((now - v.startsAt) / span, 0, 1) : null;
    const auto = (gameObj.sources || []).some((s) => s.auto);

    const live = allItems.filter((a) => a.game === gameObj.id && !a.ended);
    const byEnd = (a, b) => (a.effectiveEnd || Number.MAX_SAFE_INTEGER) - (b.effectiveEnd || Number.MAX_SAFE_INTEGER);
    const running = live.filter((a) => !a.upcoming).sort(byEnd);
    const upcoming = live.filter((a) => a.upcoming).sort((a, b) => (a.startsAt || 0) - (b.startsAt || 0));
    const soon = running.filter((a) => a.progress !== "done" && a.remainMs !== null && a.remainMs < soonDays * DAY);
    const rank = { partial: 0, none: 1, done: 2 };
    const ongoing = running
      .filter((a) => !soon.includes(a) && a.progress !== "done")
      .sort((a, b) => (rank[a.progress] ?? 1) - (rank[b.progress] ?? 1) || byEnd(a, b));
    const finishedOnes = running.filter((a) => a.progress === "done");

    const finishedCnt = finishedOnes.length;
    const partialCnt = running.filter((a) => a.progress === "partial").length;
    const unknownCnt = running.filter((a) => a.progress === "none").length;

    const groups = [
      { key: "soon", title: "需要关注", hint: `${soonDays} 天内结束，还没做完`, rows: soon, tone: "warn" },
      { key: "ongoing", title: "进行中", hint: "做了一部分的在前", rows: ongoing, tone: "" },
      { key: "upcoming", title: "即将开始", hint: "按开始时间", rows: upcoming, tone: "" }
    ];

    const renderCard = (a) => {
      const todo = Array.isArray(a.todo) ? a.todo : [];
      const doneSet = new Set(Array.isArray(a.done) ? a.done : []);
      const undone = todo.filter((t) => !doneSet.has(t));
      const whenTxt = a.upcoming && a.startsAt
        ? `${fmtSlashStamp(a.startsAt)} 开始 · UTC+8`
        : a.shopOnly && a.shopEndsAt
          ? `${fmtSlashStamp(a.shopEndsAt)} 商店关闭 · UTC+8`
          : a.endsAt
            ? `${fmtSlashStamp(a.endsAt)} 结束 · UTC+8`
            : "结束时间未知";
      return `
        <button class="sched-card ${a.urgent && a.progress !== "done" ? "soon" : ""}" onclick="openActivityDialog('${esc(a.id)}')">
          ${renderActivityMediaHtml(a, now, soonDays)}
          <span class="sched-body">
            <span class="sched-name" title="${esc(a.name)}">${esc(a.name)}</span>
            <span class="sched-when">${esc(whenTxt)}</span>
            ${undone.length && a.progress !== "done" ? `<span class="sched-todo-hint" title="${esc(undone.join("、"))}">还没做：${esc(undone.slice(0, 3).join("、"))}</span>` : ""}
            <span class="sched-foot">
              <span class="sched-kinds">
                ${a.kind ? `<span class="sched-kind">${esc(a.kind)}</span>` : ""}
                ${a.own ? `<span class="sched-kind">${a.source === "我添加的" ? "我添加的" : "我改过"}</span>` : ""}
              </span>
              ${renderProgressPill(a)}
            </span>
          </span>
        </button>
      `;
    };

    const pools = gameObj.pools || [];
    const notices = gameObj.notices || [];
    const shownNotices = SHOW_ALL_NOTICES ? notices : notices.slice(0, 5);
    const matchedScripts = findMatchedScripts(gameObj);
    const runner = STATE?.runner || { running: false };

    container.innerHTML = `
      <div class="gv-root" style="--game:${esc(gameObj.color)}">
        <!-- 顶部大版本横幅 VersionHero -->
        <section class="gv-hero" style="background: radial-gradient(460px 180px at 88% 20%, ${hexToRgba(gameObj.color, 0.28)}, #161a22 72%);">
          ${heroArt ? `<img class="gv-hero-bg" src="${esc(heroArt)}" alt="" onerror="this.style.display='none'" />` : ""}
          <div class="gv-hero-shade"></div>
          <div class="gv-hero-tools">
            <button class="gv-hero-tool" onclick="openRenameCalGameModal('${esc(gameObj.id)}')">✎ 改名</button>
            ${gameObj.banner ? `<button class="gv-hero-tool" onclick="resetGameBanner('${esc(gameObj.id)}')">恢复默认背景</button>` : ""}
            <button class="gv-hero-tool" onclick="pickGameBanner('${esc(gameObj.id)}')">🖼 换背景</button>
            <input type="file" id="gvBannerInput" accept="image/png,image/jpeg,image/gif,image/webp,image/avif" hidden onchange="onBannerFilePicked('${esc(gameObj.id)}', this)" />
          </div>
          <div class="gv-hero-caption">
            <div class="gv-hero-kicker">${esc(gameObj.name)}${v ? ` · <b>${esc(v.name)}</b> 版本` : ""}</div>
            <h2 class="gv-hero-title">${esc(v?.title || gameObj.name)}</h2>
          </div>
          <div class="gv-version-strip">
            ${
              v && through !== null
                ? `
                  <span class="gv-ver-end">${fmtMonthDay(v.startsAt)}</span>
                  <div class="gv-ver-track">
                    <span class="gv-ver-fill" style="width:${(through * 100).toFixed(1)}%"></span>
                    <span class="gv-ver-now" style="left:${(through * 100).toFixed(1)}%"></span>
                  </div>
                  <span class="gv-ver-end">${fmtMonthDay(v.endsAt)}</span>
                  <span class="gv-ver-remain">${v.endsAt > now ? `还剩 <strong>${fmtCountdown(v.endsAt, now)}</strong>` : "本版本已结束"}</span>
                `
                : `<span class="muted-sm">${
                    (gameObj.sources || []).length === 0
                      ? "还没有数据来源"
                      : auto
                        ? "还没有版本信息：点「活动日程」右上角刷新"
                        : "这个游戏的数据站暂不提供版本横幅信息，可点右上角「换背景」选一张喜欢的图~"
                  }</span>`
            }
          </div>
        </section>

        <!-- 双栏主体 -->
        <div class="gv-columns">
          <div class="gv-main">
            ${
              (gameObj.sources || []).length === 0
                ? `<section class="gv-section gv-unknown">
                    <div>
                      <h3>还不知道去哪里看「${esc(gameObj.name)}」的活动</h3>
                      <p>让${esc(window.getAgentName())}去找它的 Wiki、官网公告等来源；也可以在右侧「数据来源」里自己添加网址，或点「活动日程」右上角的「＋」自己记。</p>
                    </div>
                    <div class="btn-row" style="gap:8px;flex-wrap:wrap;">
                      ${typeof window.renderSceneModelSelectHtml === "function" ? window.renderSceneModelSelectHtml("notice", { compact: true, idSuffix: `empty_${gameObj.id}` }) : ""}
                      <button class="btn-primary btn-sm" onclick="askAgyReadNotices('${esc(gameObj.id)}')">🔍 让${esc(window.getAgentName())}去找</button>
                    </div>
                  </section>`
                : ""
            }

            ${
              pools.length > 0
                ? `<section class="gv-section">
                    <div class="gv-sec-head"><h3>卡池</h3><span class="gv-cnt">${pools.length}</span></div>
                    <div class="gv-pool-list">
                      ${pools.map((p) => {
                        const pArt = mediaUrl(p.cover);
                        const pStarted = (p.startsAt || 0) <= now;
                        const target = pStarted ? p.endsAt : p.startsAt;
                        return `
                          <article class="gv-pool-card">
                            <div class="gv-pool-art">${pArt ? `<img src="${esc(pArt)}" alt="" onerror="this.parentElement.textContent='✦'" />` : "✦"}</div>
                            <div class="gv-pool-info">
                              ${p.type ? `<span class="muted-sm">${esc(p.type)}</span>` : ""}
                              <strong>${esc(p.name)}</strong>
                              ${p.upCharacters?.length ? `<span style="font-size:11.5px; color:#d7deeb;">UP：${esc(p.upCharacters.join("、"))}</span>` : ""}
                              ${target ? `<span style="font-size:11.5px; color:#c8d1e0;">${pStarted ? "剩余" : "距开始"} <strong class="gv-pool-left">${fmtCountdown(target, now)}</strong></span>` : ""}
                              ${p.endsAt ? `<span class="muted-sm">${fmtSlashStamp(p.endsAt)} 结束 (UTC+8)</span>` : ""}
                            </div>
                          </article>
                        `;
                      }).join("")}
                    </div>
                  </section>`
                : ""
            }

            <!-- 活动日程（图文卡片网格） -->
            <section class="gv-section">
              <div class="gv-sec-head">
                <h3>活动日程</h3>
                <span class="gv-cnt">${live.length}</span>
                <span class="gv-spacer"></span>
                <span class="muted-sm">${esc((gameObj.sources || []).find((s) => s.auto)?.name || "数据站")}</span>
                <button class="gv-icon-btn" title="自己添加一个活动" onclick="openActivityEditorModal('${esc(gameObj.id)}', null)">＋</button>
                <button class="gv-icon-btn" data-fb-key="cal-refresh-${esc(gameObj.id)}" title="${auto ? "刷新数据站（不用模型）" : "这个游戏没有能自动读的数据站"}" ${auto ? "" : "disabled"} onclick="refreshCal('${esc(gameObj.id)}', this)">↻</button>
              </div>
              ${
                live.length === 0
                  ? `<div class="muted-sm" style="padding:10px 0;">${auto ? "还没有活动。点右上角刷新，或点「＋」自己添加。" : `这个游戏没有能自动读的数据站：点右侧让${esc(window.getAgentName())}上网查活动，或点「＋」自己添加。`}</div>`
                  : ""
              }
              ${groups.filter((g) => g.rows.length > 0).map((g) => `
                <div class="sched-group ${g.tone}">
                  <div class="sched-group-head">
                    <span>${g.title}</span>
                    <span class="gv-cnt">${g.rows.length}</span>
                    <span class="muted-sm" style="font-weight:400;">${g.hint}</span>
                  </div>
                  <div class="sched-grid">${g.rows.map(renderCard).join("")}</div>
                </div>
              `).join("")}
              ${
                finishedOnes.length > 0
                  ? `<div class="sched-group">
                      <button class="sched-group-head sched-group-toggle" onclick="toggleShowFinishedInGame()">
                        <span>已做完</span>
                        <span class="gv-cnt">${finishedOnes.length}</span>
                        <span class="muted-sm" style="font-weight:400;">${SHOW_FINISHED_IN_GAME ? "收起 ▴" : "展开 ▾"}</span>
                      </button>
                      ${SHOW_FINISHED_IN_GAME ? `<div class="sched-grid">${finishedOnes.map(renderCard).join("")}</div>` : ""}
                    </div>`
                  : ""
              }
            </section>

            <!-- 公告区（如有） -->
            ${
              notices.length > 0
                ? `<section class="gv-section">
                    <div class="gv-sec-head">
                      <h3>公告</h3>
                      <span class="gv-cnt">${notices.length}</span>
                      <span class="gv-spacer"></span>
                      <button class="gv-icon-btn" title="让${esc(window.getAgentName())}上网查最新公告" onclick="askAgyReadNotices('${esc(gameObj.id)}')">🔍</button>
                    </div>
                    <ul class="gv-notice-list">
                      ${shownNotices.map((n) => {
                        const nArt = mediaUrl(n.cover);
                        const kindLabel = n.kind === "update" ? "版本更新" : n.kind === "news" ? "资讯" : "公告";
                        return `
                          <li>
                            <button class="gv-notice-row" onclick="openNoticeDialog('${esc(gameObj.id)}', '${esc(n.id)}')">
                              ${nArt ? `<img class="gv-notice-art" src="${esc(nArt)}" alt="" loading="lazy" onerror="this.style.display='none'" />` : ""}
                              <span class="gv-notice-body">
                                <span class="gv-notice-meta">
                                  <span class="pill pill-sky">${kindLabel}</span>
                                  ${n.lasting ? `<span class="pill">长期</span>` : ""}
                                  <span class="gv-spacer"></span>
                                  ${n.publishedAt ? `<span>${new Date(n.publishedAt).toLocaleDateString("zh-CN")}</span>` : ""}
                                </span>
                                <span class="gv-notice-title">${esc(n.title)}</span>
                                ${n.summary ? `<span class="gv-notice-sum">${esc(n.summary)}</span>` : ""}
                                <span class="muted-sm">${esc(n.sourceName)}</span>
                              </span>
                            </button>
                          </li>
                        `;
                      }).join("")}
                    </ul>
                    ${
                      notices.length > 5
                        ? `<button class="tl-link-btn" onclick="toggleShowAllNotices()">${SHOW_ALL_NOTICES ? "收起" : `展开全部 ${notices.length} 条`}</button>`
                        : ""
                    }
                  </section>`
                : ""
            }
          </div>

          <!-- 右侧三联状态栏 -->
          <aside class="gv-side">
            <!-- 1. 我的状态 -->
            <section class="gv-side-card">
              <h3>我的状态</h3>
              <div class="gv-status-figs">
                <div class="gv-status-fig"><strong>${running.length}</strong><span>进行中</span></div>
                <div class="gv-status-fig ${soon.length > 0 ? "warn" : ""}"><strong>${soon.length}</strong><span>快结束未做完</span></div>
              </div>
              ${
                running.length > 0
                  ? `<div class="gv-status-bar">
                      ${finishedCnt > 0 ? `<span class="done" style="flex-grow:${finishedCnt}"></span>` : ""}
                      ${partialCnt > 0 ? `<span class="partial" style="flex-grow:${partialCnt}"></span>` : ""}
                      ${unknownCnt > 0 ? `<span class="unknown" style="flex-grow:${unknownCnt}"></span>` : ""}
                    </div>`
                  : ""
              }
              <ul class="gv-status-legend">
                <li><i class="done"></i>已做完<b>${finishedCnt}</b></li>
                <li><i class="partial"></i>做了一部分<b>${partialCnt}</b></li>
                <li><i class="unknown"></i>没记录<b>${unknownCnt}</b></li>
              </ul>
              <div class="muted-sm">进度来自你在活动卡片里勾的待办与完工记录。</div>
              <div class="gv-actions-col">
                ${(() => {
                  const webCnt = typeof window.getManualWebSources === "function" ? window.getManualWebSources(gameObj).length : 0;
                  const pinned = STATE?.agyConfig?.pinnedSessions?.[`notice:${gameObj.id}`];
                  const reuseOn = STATE?.agyConfig?.reusePinnedSessions !== false;
                  const lbl = webCnt > 0 ? `✨ 按已有网页更新活动（${webCnt}个源）` : `🔍 让${esc(window.getAgentName())}去找活动来源`;
                  const tip = pinned && reuseOn
                    ? `将在已绑定的固定公告会话 #${String(pinned.conversationId).slice(0, 8)} 中继续更新，不新建会话`
                    : (webCnt > 0 ? "直接按下方已保存的灰点网址更新活动，不会重新全网找来源" : `让${window.getAgentName()}上网寻找官网/Wiki来源并记录活动`);
                  return `
                    <button class="btn-sm btn-sky" data-fb-key="agy-notice-${esc(gameObj.id)}" title="${esc(tip)}" onclick="askAgyReadNotices('${esc(gameObj.id)}', '', this)">${lbl}</button>
                    ${typeof window.renderSceneModelSelectHtml === "function" ? `
                      <div class="report-sub-box" style="margin:2px 0;">
                        ${window.renderSceneModelSelectHtml("notice", { idSuffix: `gv_${gameObj.id}`, title: `${window.getAgentName()}查活动/读公告专用模型` })}
                      </div>
                    ` : ""}
                    ${pinned && reuseOn ? `
                      <div class="muted-sm" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:11.5px;">
                        <span>📌 固定公告会话</span>
                        <button class="runs-link-btn" style="font-size:11.5px;" data-fb-key="copy-cal-pin-${esc(gameObj.id)}" onclick="sqCopyText('${esc(pinned.conversationId)}', this, { fbKey: 'copy-cal-pin-${esc(gameObj.id)}', okLabel: '✓ 已复制', okToast: '已复制公告会话 ID' })">#${esc(String(pinned.conversationId).slice(0, 8))}</button>
                        <button class="runs-btn primary" style="padding:1px 7px;font-size:11px;" data-fb-key="jump-cal-pin-${esc(gameObj.id)}" title="直接跳转到该游戏的固定公告会话" onclick="sqJumpConversation('${esc(pinned.conversationId)}', this, 'jump-cal-pin-${esc(gameObj.id)}')">↗ 跳转</button>
                        <button class="runs-link-btn" style="font-size:11.5px;color:var(--muted);margin-left:auto;" data-fb-key="clear-cal-pin-${esc(gameObj.id)}" onclick="clearPinnedSession('notice:${esc(gameObj.id)}', '${esc(gameObj.name)}', this)">重置</button>
                      </div>
                    ` : ""}
                  `;
                })()}
                <button class="btn-sm" onclick="removeCustomGamePage('${esc(gameObj.id)}', '${esc(gameObj.name)}')">${gameObj.isCustom ? "删除这个游戏" : "不再显示"}</button>
              </div>
            </section>

            <!-- 2. 自动日程（联动星辉委托板脚本，支持原地关联/解绑） -->
            <section class="gv-side-card">
              <div class="row-between">
                <h3>自动日程</h3>
                <button class="runs-link-btn" onclick="switchTab('board')">前往脚本库 →</button>
              </div>
              ${
                matchedScripts.length === 0
                  ? `<div class="muted-sm">还没有关联这款游戏的自动化脚本，可在下方直接选择脚本库里的已有脚本进行关联。</div>`
                  : matchedScripts.map((s) => `
                      <div class="gv-status-fig" style="gap:6px; padding:9px 11px;">
                        <div class="row-between">
                          <strong style="font-size:12.5px; color:#f1f5fb;">${esc(s.name)}</strong>
                          <span class="pill ${s.hasUpdate ? "pill-pink" : "pill-mint"}">${s.hasUpdate ? ("新版本 " + esc(s.latestVersion)) : esc(String(s.localVersion || "已就绪").replace(/\+[0-9a-f]{7,40}$/i, ""))}</span>
                        </div>
                        <div class="muted-sm">上次状态：${esc(s.lastRunStatus || "待命")}</div>
                        <div class="btn-row">
                          <button class="btn-sm btn-primary" data-fb-key="run-one-${esc(s.id)}" ${runner.running ? "disabled" : ""} onclick="runOne('${esc(s.id)}', this)">▶ 单跑脚本</button>
                          <button class="btn-sm" onclick="openScriptInStudio('${esc(s.id)}')">脚本详情</button>
                          <button class="runs-link-btn" style="margin-left:auto;color:var(--muted);font-size:11.5px;" data-fb-key="unbind-${esc(s.id)}" onclick="unbindScriptFromCalGame('${esc(s.id)}', '${esc(gameObj.name)}', this)">解除关联</button>
                        </div>
                      </div>
                    `).join("")
              }
              ${(() => {
                const matchedSet = new Set(matchedScripts.map((x) => x.id));
                const candidates = (STATE?.games?.games || []).filter((x) => !matchedSet.has(x.id));
                if (!candidates.length) return "";
                const curPick = candidates.some((c) => c.id === GV_BIND_PICK) ? GV_BIND_PICK : candidates[0].id;
                GV_BIND_PICK = curPick;
                const calGames = STATE?.calendar?.games || [];
                const opts = candidates.map((c) => {
                  const prevCal = calGames.find((cg) => cg.id === c.sraGameId)?.name;
                  return {
                    value: c.id,
                    label: c.name,
                    hint: prevCal ? `当前关联：${prevCal}` : (c.dir || "未关联日历游戏"),
                    tag: prevCal ? "改绑" : "未关联",
                    tagKind: prevCal ? "" : "is-def"
                  };
                });
                return `
                  <div style="display:flex;flex-direction:column;gap:7px;padding-top:6px;border-top:1px solid var(--border);">
                    <span class="muted-sm">${matchedScripts.length ? "关联更多已有脚本" : "选择要关联的脚本"}</span>
                    ${typeof window.renderSqSelectHtml === "function"
                      ? window.renderSqSelectHtml("gvBindScript", {
                          value: curPick,
                          options: opts,
                          searchable: opts.length > 6,
                          searchPlaceholder: "搜索脚本名称..."
                        })
                      : ""}
                    <button class="btn-sm btn-sky" data-fb-key="bind-script-${esc(gameObj.id)}" onclick="bindScriptToCalGame('${esc(gameObj.id)}', '${esc(gameObj.name)}', this)">🔗 关联到「${esc(gameObj.name)}」</button>
                  </div>
                `;
              })()}
            </section>

            <!-- 3. 数据来源 -->
            <section class="gv-side-card">
              <h3>数据来源</h3>
              <div class="gv-sources-wrap">
                ${(gameObj.sources || []).map((s) => `
                  <span class="gv-source-chip">
                    ${
                      s.auto
                        ? `<span class="gv-source-name" title="每天自动读取（不用模型）"><span class="gv-src-dot auto"></span>${esc(s.name)}</span>`
                        : `<button class="gv-source-name" title="让${esc(window.getAgentName())}读取这个来源" onclick="askAgyReadNotices('${esc(gameObj.id)}', '${esc(s.homepage || s.name)}')"><span class="gv-src-dot"></span>${esc(s.name)} <span class="gv-src-act">${esc(window.getAgentName())}读</span></button>`
                    }
                    ${s.homepage ? `<a class="gv-src-open" href="${esc(s.homepage)}" target="_blank" rel="noopener" title="在浏览器打开">↗</a>` : ""}
                    ${s.added ? `<button class="gv-src-open" title="删除此网址" onclick="removeGameSource('${esc(gameObj.id)}', '${esc(s.id)}')">✕</button>` : ""}
                  </span>
                `).join("")}
                ${
                  !ADD_SOURCE_OPEN
                    ? `<button class="btn-sm" onclick="toggleAddSourceForm(true)">＋ 添加网址</button>`
                    : `<div class="gv-add-url-form">
                        <input type="text" id="gvNewSourceUrl" placeholder="https://… 官网公告、Wiki 页面、帖子" onkeydown="if(event.key==='Enter'){event.preventDefault(); submitNewSourceUrl('${esc(gameObj.id)}');}" />
                        <div class="btn-row">
                          <button class="btn-sm btn-primary" onclick="submitNewSourceUrl('${esc(gameObj.id)}')">添加</button>
                          <button class="btn-sm" onclick="toggleAddSourceForm(false)">取消</button>
                        </div>
                      </div>`
                }
              </div>
              ${gameObj.refreshedAt ? `<div class="muted-sm">${fmtRelativeAgo(gameObj.refreshedAt)}刷新</div>` : ""}
            </section>
          </aside>
        </div>
      </div>
    `;
  };

  // ==================== 单游戏页交互 ====================
  window.toggleShowFinishedInGame = () => { SHOW_FINISHED_IN_GAME = !SHOW_FINISHED_IN_GAME; renderCalendar(); };
  window.toggleShowAllNotices = () => { SHOW_ALL_NOTICES = !SHOW_ALL_NOTICES; renderCalendar(); };
  window.toggleAddSourceForm = (open) => { ADD_SOURCE_OPEN = open; renderCalendar(); };

  window.openRenameCalGameModal = (gameId) => {
    const g = (STATE?.calendar?.games || []).find((x) => x.id === gameId);
    if (!g) return;
    document.getElementById("actDetailBody").innerHTML = `
      <div class="ae-wrap" style="max-width:480px;margin:0 auto;">
        <div class="row-between">
          <div>
            <h3 style="margin:0; font-size:15.5px; color:#fff;">修改游戏显示名称</h3>
            <div class="muted-sm" style="margin-top:3px;">改名仅影响显示，已关联的脚本、活动、待办与背景图都会完整保留~</div>
          </div>
          <button class="mg-close-btn" onclick="document.getElementById('actDetailModal').close()">✕</button>
        </div>
        <label class="field">显示名称
          <input type="text" id="rnCalGameName" value="${esc(g.name)}" placeholder="输入新的游戏名称"
                 onkeydown="if(event.key==='Enter'){event.preventDefault(); submitRenameCalGame('${esc(g.id)}');}" />
        </label>
        <label class="field">左侧圆形徽章文字（可选，1~2 字，留空自动取名称首字）
          <input type="text" id="rnCalGameBadge" maxlength="2" value="${esc(g.badge || "")}" placeholder="例如：邦 / 暖 / 妮"
                 onkeydown="if(event.key==='Enter'){event.preventDefault(); submitRenameCalGame('${esc(g.id)}');}" />
        </label>
        <div class="dlg-footer" style="margin-top:6px;">
          ${g.renamed && g.defaultName ? `<button type="button" class="btn-sm" style="margin-right:auto;" onclick="submitRenameCalGame('${esc(g.id)}', this, true)">恢复默认名（${esc(g.defaultName)}）</button>` : ""}
          <button type="button" onclick="document.getElementById('actDetailModal').close()">取消</button>
          <button type="button" class="btn-primary" onclick="submitRenameCalGame('${esc(g.id)}', this, false)">💾 保存名称</button>
        </div>
      </div>
    `;
    const dlg = document.getElementById("actDetailModal");
    if (!dlg.open) dlg.showModal();
    setTimeout(() => {
      const inp = document.getElementById("rnCalGameName");
      if (inp) { inp.focus(); inp.select(); }
    }, 20);
  };

  window.submitRenameCalGame = async (gameId, btn = null, reset = false) => {
    const nameInp = document.getElementById("rnCalGameName");
    const badgeInp = document.getElementById("rnCalGameBadge");
    const name = nameInp ? nameInp.value.trim() : "";
    const badge = badgeInp ? badgeInp.value.trim() : "";
    if (!reset && !name) {
      toast("游戏名称不能为空哦~", "warn");
      if (nameInp) nameInp.focus();
      return;
    }
    await window.sqWithBtn(
      btn,
      { busyLabel: "保存中...", okLabel: "✓ 已保存", errPrefix: "改名失败" },
      async () => {
        const r = await api("/api/calendar/rename-game", {
          method: "POST",
          body: JSON.stringify({ id: gameId, name, badge, reset })
        });
        STATE.calendar = r.calendar;
        document.getElementById("actDetailModal").close();
        renderAll();
        return { __okToast: reset ? "已恢复默认游戏名~" : `已改名为「${name}」~` };
      }
    );
  };

  window.openScriptInStudio = (scriptId) => {
    if (typeof STUDIO_UI !== "undefined") {
      STUDIO_UI.subView = "scripts";
      STUDIO_UI.showImportPanel = false;
      STUDIO_UI.selectedScriptId = scriptId;
    }
    switchTab("board");
    if (typeof window.renderBoardStudio === "function") window.renderBoardStudio();
  };

  window.bindScriptToCalGame = async (gameId, gameName, btn = null) => {
    const scriptId = GV_BIND_PICK;
    const s = (STATE?.games?.games || []).find((x) => x.id === scriptId);
    if (!s) { toast("请先选择要关联的脚本~", "warn"); return; }
    await window.sqWithBtn(
      btn || `bind-script-${gameId}`,
      { fbKey: `bind-script-${gameId}`, busyLabel: "关联中...", okLabel: "✓ 已关联", errPrefix: "关联失败" },
      async () => {
        const r = await api("/api/games/save", { method: "POST", body: JSON.stringify({ ...s, sraGameId: gameId }) });
        STATE.games = r.games;
        STATE.pipeline = r.pipeline;
        GV_BIND_PICK = "";
        renderAll();
        return { __okToast: `已将「${s.name}」关联到「${gameName}」~` };
      }
    );
  };

  window.unbindScriptFromCalGame = async (scriptId, gameName, btn = null) => {
    const s = (STATE?.games?.games || []).find((x) => x.id === scriptId);
    if (!s) return;
    await window.sqWithBtn(
      btn || `unbind-${scriptId}`,
      { fbKey: `unbind-${scriptId}`, busyLabel: "解绑中...", okLabel: "✓ 已解绑", errPrefix: "解绑失败" },
      async () => {
        const r = await api("/api/games/save", { method: "POST", body: JSON.stringify({ ...s, sraGameId: "__none__" }) });
        STATE.games = r.games;
        STATE.pipeline = r.pipeline;
        renderAll();
        return { __okToast: `已解除「${s.name}」与「${gameName}」的关联` };
      }
    );
  };

  window.submitNewSourceUrl = async (gameId, btn = null) => {
    const inp = document.getElementById("gvNewSourceUrl");
    const url = inp ? inp.value.trim() : "";
    if (!url) { toast("请先输入来源网址（https://...）~", "warn"); if (inp) inp.focus(); return; }
    await window.sqWithBtn(
      btn,
      { busyLabel: "添加中...", okLabel: "✓ 已添加", okToast: "已添加数据来源网址" },
      async () => {
        const r = await api("/api/calendar/source", { method: "POST", body: JSON.stringify({ op: "add", gameId, url }) });
        STATE.calendar = r.calendar;
        ADD_SOURCE_OPEN = false;
        renderAll();
      }
    );
  };

  window.removeGameSource = async (gameId, sourceId) => {
    try {
      const r = await api("/api/calendar/source", { method: "POST", body: JSON.stringify({ op: "remove", gameId, sourceId }) });
      STATE.calendar = r.calendar;
      renderAll();
      toast("已移除该来源网址");
    } catch (e) { toast(e.message); }
  };

  function readFileAsImage(file) {
    return new Promise((resolve, reject) => {
      if (!file || !file.type.startsWith("image/")) return reject(new Error("请选择图片文件（png/jpg/webp/gif/avif）"));
      if (file.size > 8 * 1024 * 1024) return reject(new Error("图片太大（最多 8 MB）"));
      const fr = new FileReader();
      fr.onload = () => {
        const src = String(fr.result || "");
        resolve({ mediaType: file.type, data: src.slice(src.indexOf(",") + 1), previewUrl: src });
      };
      fr.onerror = () => reject(new Error("读取图片失败"));
      fr.readAsDataURL(file);
    });
  }

  window.pickGameBanner = () => {
    const inp = document.getElementById("gvBannerInput");
    if (inp) inp.click();
  };

  window.onBannerFilePicked = async (gameId, input) => {
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    try {
      const img = await readFileAsImage(file);
      const r = await api("/api/calendar/banner", { method: "POST", body: JSON.stringify({ gameId, image: { mediaType: img.mediaType, data: img.data } }) });
      STATE.calendar = r.calendar;
      renderAll();
      toast("已更换游戏横幅背景~");
    } catch (e) { toast(e.message); }
  };

  window.resetGameBanner = async (gameId) => {
    try {
      const r = await api("/api/calendar/banner", { method: "POST", body: JSON.stringify({ gameId, image: null }) });
      STATE.calendar = r.calendar;
      renderAll();
      toast("已恢复版本默认横幅");
    } catch (e) { toast(e.message); }
  };

  // ==================== 双栏活动详情弹窗 ActivityDialog ====================
  window.openActivityDialog = (id) => {
    const a = (STATE?.calendar?.items || []).find((x) => x.id === id);
    if (!a) return;
    const now = Date.now();
    const soonDays = STATE?.calendar?.soonDays || 3;
    const todo = Array.isArray(a.todo) ? a.todo : [];
    const doneSet = new Set(Array.isArray(a.done) ? a.done : []);

    document.getElementById("actDetailBody").innerHTML = `
      <header class="ad-head" style="--game:${esc(a.gameColor)}">
        <div class="ad-head-title">
          <h3 title="${esc(a.name)}">${esc(a.name)}</h3>
          <div class="ad-head-meta">
            <span><span class="g-dot-sm" style="display:inline-block; background:${esc(a.gameColor)}; margin-right:5px;"></span>${esc(a.gameLabel)}</span>
            ${a.kind ? `<span class="sched-kind">${esc(a.kind)}</span>` : ""}
          </div>
        </div>
        ${renderProgressPill(a)}
        <button class="mg-close-btn" onclick="document.getElementById('actDetailModal').close()">✕</button>
      </header>

      <div class="ad-cols" style="--game:${esc(a.gameColor)}">
        <div class="ad-col-side">
          <div style="border-radius:10px; overflow:hidden; border:1px solid rgba(255,255,255,0.08);">
            ${renderActivityMediaHtml(a, now, soonDays)}
          </div>
          <dl class="ad-dates-grid">
            <div><dt>开始</dt><dd>${a.startsAt ? fmtShortMDHM(a.startsAt) : "未知"}</dd></div>
            <div><dt>结束</dt><dd>${a.endsAt ? fmtShortMDHM(a.endsAt) : "未知"}</dd></div>
            ${a.shopEndsAt && a.shopEndsAt > a.endsAt ? `<div class="wide"><dt>商店开到</dt><dd style="color:#f5b95b;">${fmtShortMDHM(a.shopEndsAt)}</dd></div>` : ""}
          </dl>
          <span class="muted-sm">UTC+8，游戏服务器时间</span>
          ${a.description ? `<div class="tl-exp-desc" style="max-height:190px; overflow-y:auto;">${esc(a.description)}</div>` : ""}
        </div>

        <div class="ad-col-main">
          <div>
            <div class="gv-sec-head" style="margin-bottom:8px;">
              <h3>要做的事</h3>
              ${todo.length ? `<span class="gv-cnt">${doneSet.size}/${todo.length}</span>` : ""}
            </div>
            ${
              todo.length
                ? `<div class="tl-todo-list">
                    ${todo.map((t) => {
                      const checked = doneSet.has(t);
                      return `
                        <div class="tl-todo-item ${checked ? "is-done" : ""}">
                          <label>
                            <input type="checkbox" ${checked ? "checked" : ""} onchange="dialogToggleTodo('${esc(a.id)}', ${esc(JSON.stringify(t))}, this.checked)" />
                            <span class="tl-todo-txt">${esc(t)}</span>
                          </label>
                          <button class="tl-todo-del" onclick="dialogRemoveTodo('${esc(a.id)}', ${esc(JSON.stringify(t))})">✕</button>
                        </div>
                      `;
                    }).join("")}
                  </div>`
                : `<div class="tl-todo-empty">还没有要做的事。自己加几项（例如「活动商店换完」「剧情通关」）。</div>`
            }
            <div class="tl-todo-input-row" style="margin-top:10px;">
              <input type="text" class="tl-todo-input" id="dlg-todo-input" placeholder="加一项，回车添加"
                     onkeydown="if(event.key==='Enter'){event.preventDefault(); dialogAddTodo('${esc(a.id)}');}" />
              <button class="tl-todo-add-btn" onclick="dialogAddTodo('${esc(a.id)}')">＋ 添加</button>
            </div>
          </div>

          <div class="tl-exp-source-row">
            <span>信息来源</span>
            ${a.url
              ? `<a class="tl-source-pill" href="${esc(a.url)}" target="_blank" rel="noopener">${esc(a.source || "本地")}${a.sourceAt ? `<span class="src-meta"> · ${fmtRelativeAgo(a.sourceAt)}</span>` : ""} ↗</a>`
              : `<span class="tl-source-pill">${esc(a.source || "本地")}${a.sourceAt ? `<span class="src-meta"> · ${fmtRelativeAgo(a.sourceAt)}</span>` : ""}</span>`
            }
          </div>

          <div class="tl-exp-links" style="margin-top:auto;">
            ${a.url ? `<a class="tl-link-btn" href="${esc(a.url)}" target="_blank" rel="noopener">活动页面 ↗</a>` : ""}
            <span class="gv-spacer"></span>
            <button class="tl-link-btn muted" onclick="dialogDeleteAct('${esc(a.id)}')">从日历去掉</button>
          </div>
        </div>
      </div>

      <footer class="ad-foot">
        <label class="tl-done-check">
          <input type="checkbox" ${a.progress === "done" ? "checked" : ""} onchange="dialogToggleDone('${esc(a.id)}', this.checked)" />
          <span>这个活动我做完了</span>
        </label>
        <button class="btn-sm" onclick="openActivityEditorModal('${esc(a.game)}', '${esc(a.id)}')">✎ 编辑</button>
      </footer>
    `;
    const dlg = document.getElementById("actDetailModal");
    if (!dlg.open) dlg.showModal();
  };

  window.dialogAddTodo = async (id) => {
    const inp = document.getElementById("dlg-todo-input");
    const text = inp ? inp.value.trim() : "";
    if (!text) { toast("请先输入要做的事情内容~", "warn"); if (inp) inp.focus(); return; }
    try {
      const r = await api("/api/calendar/todo", { method: "POST", body: JSON.stringify({ id, op: "add", text }) });
      STATE.calendar = r.calendar;
      renderAll();
      openActivityDialog(id);
      toast("已添加待办事项", "ok");
      const next = document.getElementById("dlg-todo-input");
      if (next) next.focus();
    } catch (e) { toast(e.message, "err"); }
  };
  window.dialogToggleTodo = async (id, text, done) => {
    try {
      const r = await api("/api/calendar/todo", { method: "POST", body: JSON.stringify({ id, op: "toggle", text, done }) });
      STATE.calendar = r.calendar;
      renderAll();
      openActivityDialog(id);
      toast(done ? "已勾选完成" : "已取消勾选", "ok");
    } catch (e) { toast(e.message, "err"); }
  };
  window.dialogRemoveTodo = async (id, text) => {
    try {
      const r = await api("/api/calendar/todo", { method: "POST", body: JSON.stringify({ id, op: "remove", text }) });
      STATE.calendar = r.calendar;
      renderAll();
      openActivityDialog(id);
      toast("已删除待办项", "ok");
    } catch (e) { toast(e.message, "err"); }
  };
  window.dialogToggleDone = async (id, checked) => {
    try {
      const r = await api("/api/calendar/progress", { method: "POST", body: JSON.stringify({ id, progress: checked ? "done" : "none" }) });
      STATE.calendar = r.calendar;
      renderAll();
      openActivityDialog(id);
      toast(checked ? "已标记该活动做完~" : "已恢复为未记录", "ok");
    } catch (e) { toast(e.message, "err"); }
  };
  window.dialogDeleteAct = async (id) => {
    try {
      const r = await api("/api/calendar/delete", { method: "POST", body: JSON.stringify({ id }) });
      STATE.calendar = r.calendar;
      document.getElementById("actDetailModal").close();
      renderAll();
      toast("已从日历去掉", "ok");
    } catch (e) { toast(e.message, "err"); }
  };

  // ==================== 活动编辑器弹窗 ActivityEditor（支持粘贴/上传封面图） ====================
  window.openActivityEditorModal = (gameId, activityId) => {
    const games = STATE?.calendar?.games || [];
    const existing = activityId ? (STATE?.calendar?.items || []).find((x) => x.id === activityId) : null;
    const gId = existing?.game || gameId || (CAL_UI.selectedGame !== "all" ? CAL_UI.selectedGame : (games[0]?.id || ""));
    const gObj = games.find((g) => g.id === gId);
    EDITOR_DRAFT_IMAGE = null;
    EDITOR_DROP_COVER = false;
    EDITOR_CONTEXT = { gameId: gId, activityId: existing?.id || null };

    const preview = mediaUrl(existing?.cover || "");
    const now = Date.now();
    document.getElementById("actDetailBody").innerHTML = `
      <div class="ae-wrap" onpaste="onEditorPaste(event)">
        <div class="row-between">
          <div>
            <h3 style="margin:0; font-size:15.5px; color:#fff;">${existing ? "编辑活动" : `添加「${esc(gObj?.name || gId)}」的活动`}</h3>
            <div class="muted-sm" style="margin-top:3px;">${existing ? "你改的内容比数据站优先，刷新不会改掉。" : "填写名称与起止时间，可直接 Ctrl+V 粘贴活动截图或封面。"}</div>
          </div>
          <button class="mg-close-btn" onclick="document.getElementById('actDetailModal').close()">✕</button>
        </div>

        <div class="ae-grid">
          <div style="display:flex; flex-direction:column; gap:6px;">
            <button type="button" class="ae-img-pick" id="aeImgPickBtn" onclick="document.getElementById('aeImgFile').click()">
              ${preview ? `<img src="${esc(preview)}" alt="" />` : `<span>🖼 选图片</span><small class="muted-sm">或直接 Ctrl+V 粘贴</small>`}
            </button>
            <input type="file" id="aeImgFile" accept="image/png,image/jpeg,image/gif,image/webp,image/avif" hidden onchange="onEditorFilePicked(this)" />
            <div class="row-between">
              <span class="muted-sm" style="font-size:11px;">点图换一张或粘贴</span>
              ${preview ? `<button type="button" class="tl-link-btn muted" style="font-size:11px;" onclick="onEditorDropCover()">去掉图片</button>` : ""}
            </div>
          </div>

          <div style="display:flex; flex-direction:column; gap:10px;">
            <div class="form-grid">
              <label class="field">所属游戏
                <select id="aeEdGame" ${existing ? "disabled" : ""}>
                  ${games.map((g) => `<option value="${esc(g.id)}" ${g.id === gId ? "selected" : ""}>${esc(g.name)}</option>`).join("")}
                </select>
              </label>
              <label class="field">类型<input type="text" id="aeEdKind" value="${esc(existing?.kind || "限时活动")}" placeholder="签到、SideStory…" /></label>
            </div>
            <label class="field">活动名<input type="text" id="aeEdName" value="${esc(existing?.name || "")}" placeholder="例如：周年庆签到" /></label>
            <div class="form-grid">
              <label class="field">开始时间<input type="datetime-local" id="aeEdStart" value="${toDatetimeLocal(existing?.startsAt || now)}" /></label>
              <label class="field">结束时间<input type="datetime-local" id="aeEdEnd" value="${toDatetimeLocal(existing?.endsAt || (existing ? 0 : now + 7 * DAY))}" /></label>
              <label class="field">商店截止（可选）<input type="datetime-local" id="aeEdShopEnd" value="${toDatetimeLocal(existing?.shopEndsAt || 0)}" /></label>
              <label class="field">活动页面（可选）<input type="text" id="aeEdUrl" value="${esc(existing?.url || "")}" placeholder="https://…" /></label>
            </div>
            <label class="field">说明（可选）<textarea id="aeEdDesc" rows="3" placeholder="要做什么、奖励是什么">${esc(existing?.description || "")}</textarea></label>
          </div>
        </div>

        <div class="dlg-footer" style="margin-top:4px;">
          <button onclick="document.getElementById('actDetailModal').close()">取消</button>
          <button class="btn-primary" onclick="submitActivityEditor()">${existing ? "保存修改" : "添加到日历"}</button>
        </div>
      </div>
    `;
    const dlg = document.getElementById("actDetailModal");
    if (!dlg.open) dlg.showModal();
  };

  window.onEditorFilePicked = async (input) => {
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    try {
      EDITOR_DRAFT_IMAGE = await readFileAsImage(file);
      EDITOR_DROP_COVER = false;
      const btn = document.getElementById("aeImgPickBtn");
      if (btn) btn.innerHTML = `<img src="${EDITOR_DRAFT_IMAGE.previewUrl}" alt="" />`;
    } catch (e) { toast(e.message); }
  };

  window.onEditorPaste = async (ev) => {
    const file = [...(ev.clipboardData?.files || [])].find((f) => f.type.startsWith("image/"));
    if (!file) return;
    ev.preventDefault();
    try {
      EDITOR_DRAFT_IMAGE = await readFileAsImage(file);
      EDITOR_DROP_COVER = false;
      const btn = document.getElementById("aeImgPickBtn");
      if (btn) btn.innerHTML = `<img src="${EDITOR_DRAFT_IMAGE.previewUrl}" alt="" />`;
      toast("已粘贴图片作为活动封面~");
    } catch (e) { toast(e.message); }
  };

  window.onEditorDropCover = () => {
    EDITOR_DRAFT_IMAGE = null;
    EDITOR_DROP_COVER = true;
    const btn = document.getElementById("aeImgPickBtn");
    if (btn) btn.innerHTML = `<span>🖼 选图片</span><small class="muted-sm">或直接 Ctrl+V 粘贴</small>`;
  };

  window.submitActivityEditor = async () => {
    const payload = {
      id: EDITOR_CONTEXT?.activityId || undefined,
      game: document.getElementById("aeEdGame").value,
      name: document.getElementById("aeEdName").value.trim(),
      kind: document.getElementById("aeEdKind").value.trim(),
      startsAt: document.getElementById("aeEdStart").value,
      endsAt: document.getElementById("aeEdEnd").value,
      shopEndsAt: document.getElementById("aeEdShopEnd").value,
      url: document.getElementById("aeEdUrl").value.trim(),
      description: document.getElementById("aeEdDesc").value.trim(),
      dropCover: EDITOR_DROP_COVER,
      image: EDITOR_DRAFT_IMAGE ? { mediaType: EDITOR_DRAFT_IMAGE.mediaType, data: EDITOR_DRAFT_IMAGE.data } : undefined
    };
    if (!payload.name) { toast("活动要有名字哦~"); return; }
    try {
      const r = await api("/api/calendar/upsert", { method: "POST", body: JSON.stringify(payload) });
      STATE.calendar = r.calendar;
      document.getElementById("actDetailModal").close();
      renderAll();
      toast(EDITOR_CONTEXT?.activityId ? "活动已保存" : "活动已添加到日历");
    } catch (e) { toast(e.message); }
  };

  // ==================== 公告详情弹窗 NoticeDialog ====================
  window.openNoticeDialog = (gameId, noticeId) => {
    const g = (STATE?.calendar?.games || []).find((x) => x.id === gameId);
    const n = (g?.notices || []).find((x) => x.id === noticeId);
    if (!n) return;
    const art = mediaUrl(n.cover);
    document.getElementById("actDetailBody").innerHTML = `
      <header class="ad-head">
        <div class="ad-head-title">
          <h3>${esc(n.title)}</h3>
          <div class="ad-head-meta">
            <span>${esc(n.sourceName)}</span>
            ${n.publishedAt ? `<span>· ${new Date(n.publishedAt).toLocaleDateString("zh-CN")}</span>` : ""}
          </div>
        </div>
        ${n.url ? `<a href="${esc(n.url)}" target="_blank" rel="noopener" style="text-decoration:none;"><button class="btn-sm">查看原文 ↗</button></a>` : ""}
        <button class="mg-close-btn" onclick="document.getElementById('actDetailModal').close()">✕</button>
      </header>
      <div style="padding:18px 20px; display:flex; flex-direction:column; gap:12px; max-height:70vh; overflow-y:auto;">
        ${art ? `<img src="${esc(art)}" alt="" style="width:100%; max-height:240px; object-fit:cover; border-radius:10px;" onerror="this.style.display='none'" />` : ""}
        ${n.summary ? `<div class="tl-exp-desc">${esc(n.summary)}</div>` : `<div class="muted-sm">暂未收录正文摘要，可点右上角「查看原文」前往官方公告页。</div>`}
      </div>
    `;
    const dlg = document.getElementById("actDetailModal");
    if (!dlg.open) dlg.showModal();
  };
})();
