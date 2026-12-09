import readline from "node:readline";
import {
  getGamesState,
  getPipelineState,
  readRuntimeInfo,
  importFromLegacyDsh
} from "./lib/store.mjs";
import { checkAllGamesUpdates, checkGameUpdate } from "./lib/version-check.mjs";
import { listCalendarActivities, refreshCalendarFromSra } from "./lib/calendar.mjs";
import { probeSnowLuma, sendQQNotify, sendQQGroupNotify } from "./lib/snowluma.mjs";
import { renderReportCardPng } from "./lib/report-image.mjs";
import { questRunner } from "./lib/runner.mjs";

const PROTOCOL_VERSION = "2024-11-05";
const BOARD_URI = "ui://sweetquest/board.html";

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

function buildBoardShellHtml(rt) {
  const online = Boolean(rt?.alive && rt?.url);
  const rawUrl = online ? String(rt.url) : "";
  const iframeUrl = rawUrl
    ? rawUrl + (rawUrl.includes("?") ? "&" : "?") + "embed=global"
    : "";
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>星辉委托板 · AstralQuest</title>
<style>
  html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: #101216; color: #edf1f7; color-scheme: dark; font-family: "Segoe UI", "Microsoft YaHei", sans-serif; }
  iframe { position: fixed; inset: 0; width: 100%; height: 100%; border: 0; display: block; background: #101216; }
  .fallback { height: 100%; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 14px; padding: 28px; text-align: center; box-sizing: border-box; }
  .badge { font-size: 13px; padding: 4px 12px; border-radius: 999px; background: rgba(255,213,132,0.16); color: #ffd584; border: 1px solid rgba(255,213,132,0.35); }
  h2 { margin: 0; font-size: 22px; color: #ffe3b0; }
  p { margin: 0; max-width: 460px; line-height: 1.6; color: #c7bdd8; font-size: 14px; }
  button { cursor: pointer; border: 0; border-radius: 10px; padding: 10px 20px; font-size: 14px; font-weight: 600; background: linear-gradient(135deg, #ffd584, #f7a8c4); color: #241935; }
</style>
</head>
<body>
${
  online
    ? `<iframe id="sqBoardFrame" src="${iframeUrl.replace(/"/g, "&quot;")}" allow="clipboard-read; clipboard-write"></iframe>
<script>
(function(){
  var frame = document.getElementById("sqBoardFrame");
  window.addEventListener("message", function(ev){
    if (!ev || !ev.data || typeof ev.data !== "object") return;
    if (frame && ev.source === frame.contentWindow) {
      if (ev.data.type === "toggle-conversation" || ev.data.type === "toggle-aux-pane") {
        try { window.parent.postMessage(ev.data, "*"); } catch {}
      }
    }
  });
})();
</script>`
    : `<div class="fallback">
        <span class="badge">星辉委托板 · AstralQuest</span>
        <h2>面板服务正在唤醒中</h2>
        <p>请先在 Antigravity 右侧辅栏点开一次「星辉委托板」以拉起本地 Sidecar 服务，然后点下方按钮刷新即可载入全页委托板。</p>
        <button onclick="location.reload()">重新载入面板</button>
      </div>`
}
</body>
</html>`;
}

// 严格遵守 Antigravity MCP 工具名 <= 64 字符限制：
// mcp_sweetquest_sq_<name> 最长 34 字符
const TOOLS = [
  {
    name: "sq_open_board",
    description: "打开星辉委托板（AstralQuest）可视化管理面板，支持左侧全页入口与右侧辅栏。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    _meta: {
      ui: {
        resourceUri: BOARD_URI,
        visibility: ["app", "model"]
      },
      "com.google.antigravity/ui": {
        entrypoints: [
          { type: "global", title: "星辉委托板" }
        ]
      }
    }
  },
  {
    name: "sq_list_games",
    description: "查看星辉委托板已管理的全部二游脚本清单、版本、队列顺序与最近运行结果。",
    inputSchema: {
      type: "object",
      properties: {
        autoImportLegacy: { type: "boolean", description: "当清单为空时是否自动从旧 .dsh/adg/data 单向导入" }
      },
      additionalProperties: false
    }
  },
  {
    name: "sq_check_updates",
    description: "通过 GitHub Releases 检测二游脚本更新（可指定单个 gameId 或全部）。",
    inputSchema: {
      type: "object",
      properties: {
        gameId: { type: "string", description: "可选，仅检测指定游戏 ID；不填则检测全部游戏" }
      },
      additionalProperties: false
    }
  },
  {
    name: "sq_run_pipeline",
    description: "执行星辉委托板的日常任务：启动单个游戏、启动完整顺序队列、查看当前运行状态或停止任务。",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["status", "start_all", "start_one", "stop"], description: "操作类型，默认 status" },
        gameId: { type: "string", description: "当 action=start_one 时必填的目标游戏 ID" },
        excludeIds: { type: "array", items: { type: "string" }, description: "可选，start_all 时本次临时跳过不执行的游戏 ID 列表" }
      },
      additionalProperties: false
    }
  },
  {
    name: "sq_calendar",
    description: "查询星辉委托板记录的二游限时活动日历与剩余倒计时，支持触发 SRA 公共 API 实时刷新。",
    inputSchema: {
      type: "object",
      properties: {
        refresh: { type: "boolean", description: "是否先向 SRA 公共 API 拉取最新活动，默认 false" },
        includeEnded: { type: "boolean", description: "是否包含已结束活动，默认 false" }
      },
      additionalProperties: false
    }
  },
  {
    name: "sq_notify_qq",
    description: "通过本机已运行的 SnowLuma OneBot HTTP 接口探活，或向用户个人 QQ / 指定 QQ 群发送精简的日常完工、异常或活动日报播报。",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["probe", "send", "send_group"], description: "probe 探活，send 发送私聊消息，send_group 发送群消息" },
        message: { type: "string", description: "send / send_group 时要发送的消息正文" },
        asImage: { type: "boolean", description: "可选：是否将消息自动渲染为深色日报长图卡片发送（避免活动过多刷屏），默认 false" },
        title: { type: "string", description: "可选：asImage=true 时的卡片标题" },
        targetQQ: { type: "string", description: "可选接收 QQ 号，默认读插件配置中的 ownerQQ" },
        groupId: { type: "string", description: "可选接收 QQ 群号（多个用逗号分隔），不填则使用配置中全部群日报目标群" }
      },
      additionalProperties: false
    }
  }
];

async function handleToolCall(name, args = {}) {
  switch (name) {
    case "sq_open_board": {
      const rt = readRuntimeInfo();
      const games = getGamesState().games || [];
      return {
        content: [
          {
            type: "text",
            text: rt.alive
              ? `星辉委托板已就绪（共管理 ${games.length} 款游戏），可在左侧全页或右侧辅栏查看：[星辉委托板](sidecar://sweetquest/board/)`
              : `星辉委托板配置已就绪（共 ${games.length} 款游戏），可打开侧栏唤醒面板：[星辉委托板](sidecar://sweetquest/board/)`
          }
        ],
        structuredContent: { alive: rt.alive, url: rt.url, gameCount: games.length }
      };
    }

    case "sq_list_games": {
      let st = getGamesState();
      if ((st.games || []).length === 0 && args.autoImportLegacy !== false) {
        importFromLegacyDsh();
        st = getGamesState();
      }
      const pipe = getPipelineState();
      const summary = (st.games || []).map((g) => ({
        id: g.id,
        name: g.name,
        dir: g.dir,
        exe: g.exe,
        github: g.github,
        localVersion: g.localVersion,
        latestVersion: g.latestVersion,
        hasUpdate: Boolean(g.hasUpdate),
        requireAdmin: Boolean(g.requireAdmin),
        keepGameOpenAfterDone: Boolean(g.keepGameOpenAfterDone),
        preLaunchNote: g.preLaunchNote || "",
        lastRunStatus: g.lastRunStatus || "idle"
      }));
      return {
        content: [{ type: "text", text: JSON.stringify({ games: summary, pipelineOrder: pipe.order, disabled: pipe.disabled }, null, 2) }],
        structuredContent: { games: summary, pipeline: pipe }
      };
    }

    case "sq_check_updates": {
      const gameResults = args.gameId ? [await checkGameUpdate(args.gameId)] : await checkAllGamesUpdates();
      const updatable = gameResults.filter((r) => r.hasUpdate);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                checkedGames: gameResults.length,
                updatableCount: updatable.length,
                games: gameResults
              },
              null,
              2
            )
          }
        ]
      };
    }

    case "sq_run_pipeline": {
      const act = args.action || "status";
      if (act === "status") {
        return { content: [{ type: "text", text: JSON.stringify(questRunner.getSnapshot(), null, 2) }] };
      }
      if (act === "stop") {
        const snap = await questRunner.stop();
        return { content: [{ type: "text", text: JSON.stringify(snap, null, 2) }] };
      }
      if (act === "start_one") {
        if (!args.gameId) throw new Error("start_one 需要提供 gameId");
        const snap = await questRunner.startSingle(args.gameId);
        return { content: [{ type: "text", text: JSON.stringify(snap, null, 2) }] };
      }
      if (act === "start_all") {
        const excludeIds = Array.isArray(args.excludeIds) ? args.excludeIds : [];
        const snap = await questRunner.startPipeline(null, { excludeIds });
        return { content: [{ type: "text", text: JSON.stringify(snap, null, 2) }] };
      }
      throw new Error(`未知 action: ${act}`);
    }

    case "sq_calendar": {
      let refreshReport = null;
      if (args.refresh) {
        refreshReport = await refreshCalendarFromSra();
      }
      const cal = listCalendarActivities({ includeEnded: Boolean(args.includeEnded) });
      const games = (cal.games || []).map((g) => ({
        id: g.id,
        name: g.name,
        version: g.version ? `${g.version.name} ${g.version.title}`.trim() : null,
        versionRemainDays: g.version?.remainDays ?? null,
        ongoingCount: g.ongoingCount,
        urgentCount: g.urgentCount
      }));
      const top = cal.items.slice(0, 35).map((a) => ({
        id: a.id,
        game: a.gameLabel,
        name: a.name,
        kind: a.kind,
        urgent: a.urgent,
        shopOnly: a.shopOnly,
        progress: a.progress,
        remainHours: a.remainMs !== null ? Math.round(a.remainMs / 3600000) : null
      }));
      return {
        content: [{ type: "text", text: JSON.stringify({ refreshReport, stats: cal.stats, games, count: cal.items.length, items: top }, null, 2) }]
      };
    }

    case "sq_notify_qq": {
      const act = args.action || "probe";
      if (act === "probe") {
        const p = await probeSnowLuma();
        const safe = { online: p.online, url: p.url, loginUin: p.loginUin, nickname: p.nickname, ownerQQ: p.ownerQQ, error: p.error };
        return { content: [{ type: "text", text: JSON.stringify(safe, null, 2) }] };
      }
      if (act === "send") {
        if (!args.message) throw new Error("send 需要提供 message");
        let opts = { targetQQ: args.targetQQ || "" };
        if (args.asImage) {
          const rendered = await renderReportCardPng({
            channel: "personal",
            title: args.title || "今日活动日报",
            text: args.message
          });
          if (rendered.ok && rendered.base64) {
            opts = { ...opts, imageBase64: rendered.base64, imageOnly: true };
          }
        }
        const res = await sendQQNotify(args.message, opts);
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }
      if (act === "send_group") {
        if (!args.message) throw new Error("send_group 需要提供 message");
        let opts = { groupIds: args.groupId || null };
        if (args.asImage) {
          const rendered = await renderReportCardPng({
            channel: "group",
            title: args.title || "今日二游活动群日报",
            text: args.message
          });
          if (rendered.ok && rendered.base64) {
            opts = { ...opts, imageBase64: rendered.base64, imageOnly: true };
          }
        }
        const res = await sendQQGroupNotify(args.message, opts);
        return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
      }
      throw new Error(`未知 action: ${act}`);
    }

    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

async function handleMessage(msg) {
  if (!msg || typeof msg !== "object") return;
  const { id, method, params } = msg;
  if (id === undefined || id === null) return;

  try {
    switch (method) {
      case "initialize":
        send({
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: params?.protocolVersion || PROTOCOL_VERSION,
            capabilities: { tools: {}, resources: {} },
            serverInfo: { name: "sweetquest-sq", version: "1.0.0" }
          }
        });
        return;

      case "ping":
        send({ jsonrpc: "2.0", id, result: {} });
        return;

      case "tools/list":
        send({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
        return;

      case "resources/list":
        // 纯内存零阻塞，防止拖慢宿主启动扫描
        send({
          jsonrpc: "2.0",
          id,
          result: {
            resources: [
              {
                uri: BOARD_URI,
                name: "星辉委托板面板",
                description: "星辉委托板全页与侧栏可视化界面",
                mimeType: "text/html;profile=mcp-app"
              }
            ]
          }
        });
        return;

      case "resources/read": {
        if (params?.uri !== BOARD_URI) throw new Error(`Unknown resource: ${params?.uri}`);
        const rt = readRuntimeInfo();
        const frameDomains = [];
        if (rt.alive && rt.url) {
          try {
            frameDomains.push(new URL(rt.url).origin);
          } catch {}
        }
        send({
          jsonrpc: "2.0",
          id,
          result: {
            contents: [
              {
                uri: BOARD_URI,
                mimeType: "text/html;profile=mcp-app",
                text: buildBoardShellHtml(rt),
                _meta: {
                  ui: {
                    prefersBorder: false,
                    csp: {
                      frameDomains
                    }
                  }
                }
              }
            ]
          }
        });
        return;
      }

      case "tools/call": {
        const result = await handleToolCall(params?.name, params?.arguments || {});
        send({ jsonrpc: "2.0", id, result });
        return;
      }

      default:
        send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } });
    }
  } catch (err) {
    send({ jsonrpc: "2.0", id, error: { code: -32000, message: err?.message || String(err) } });
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    handleMessage(JSON.parse(trimmed));
  } catch {}
});
