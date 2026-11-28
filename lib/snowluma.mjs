import fs from "node:fs";
import path from "node:path";
import { getNotifyState, saveNotifyState } from "./store.mjs";

/**
 * 遵守 SnowLuma EULA §5.4：只探测本机已运行的 SnowLuma OneBot v11 HTTP 接口，绝不自动部署或打包 SnowLuma。
 * 自动扫描用户配置的 SnowLuma/config/onebot_*.json 探测当前有效 HTTP accessToken，
 * 绝不将 token 原文写入任何日志、配置或回复中。
 */

function discoverSnowLumaCandidates(cfg) {
  const candidates = [];
  const seen = new Set();
  const add = (url, token, uin = "") => {
    const key = `${url}|${token}`;
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push({ url: url.replace(/\/+$/, ""), token: String(token || ""), uin });
  };

  // 1. 扫描用户配置的 SnowLuma 目录或环境变量 SNOWLUMA_HOME（不保存其 token，仅运行时临时探测）
  const homeDirs = [];
  if (cfg?.snowlumaHomeDir) homeDirs.push(cfg.snowlumaHomeDir);
  if (process.env.SNOWLUMA_HOME) homeDirs.push(process.env.SNOWLUMA_HOME);

  for (const dir of homeDirs) {
    const confDir = path.join(dir, "config");
    if (!fs.existsSync(confDir)) continue;
    try {
      for (const e of fs.readdirSync(confDir, { withFileTypes: true })) {
        if (!e.isFile()) continue;
        const m = /^onebot_(\d+)\.json$/i.exec(e.name);
        if (!m) continue;
        const j = JSON.parse(fs.readFileSync(path.join(confDir, e.name), "utf8"));
        const httpSrv = Array.isArray(j?.networks?.httpServers) ? j.networks.httpServers[0] : null;
        if (httpSrv) {
          const host = httpSrv.host && httpSrv.host !== "0.0.0.0" ? httpSrv.host : "127.0.0.1";
          const port = Number(httpSrv.port) || 3000;
          add(`http://${host}:${port}`, String(httpSrv.accessToken || ""), m[1]);
        }
      }
    } catch {}
  }

  // 2. 兜底无 token 本地默认端口
  add(cfg?.httpUrl || "http://127.0.0.1:3000", "");
  return candidates;
}

export function detectDefaultOwnerQQ(cfg) {
  if (cfg?.ownerQQ) return String(cfg.ownerQQ).trim();
  return "";
}

async function oneBotPost(baseUrl, token, action, body = {}) {
  const headers = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}/${action}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(5000)
  });
  const json = await res.json().catch(() => null);
  return { httpStatus: res.status, json };
}

export async function probeSnowLuma() {
  const cfg = getNotifyState();
  const candidates = discoverSnowLumaCandidates(cfg);
  for (const c of candidates) {
    try {
      const { httpStatus, json } = await oneBotPost(c.url, c.token, "get_login_info", {});
      if (httpStatus === 200 && json && (json.retcode === 0 || json.status === "ok")) {
        return {
          online: true,
          url: c.url,
          loginUin: String(json?.data?.user_id || c.uin || ""),
          nickname: String(json?.data?.nickname || ""),
          ownerQQ: detectDefaultOwnerQQ(cfg),
          _token: c.token
        };
      }
    } catch {}
  }
  return {
    online: false,
    url: cfg.httpUrl || "http://127.0.0.1:3000",
    ownerQQ: detectDefaultOwnerQQ(cfg),
    error: "本机 SnowLuma OneBot HTTP 接口未响应（请确认 SnowLuma 已启动登录）"
  };
}

export async function sendQQNotify(message, { targetQQ = "" } = {}) {
  const cfg = getNotifyState();
  const toQQ = String(targetQQ || detectDefaultOwnerQQ(cfg)).trim();
  if (!toQQ || !/^\d{5,13}$/.test(toQQ)) {
    return { ok: false, error: "未配置有效的接收 QQ 号（请在设置中填写 ownerQQ）" };
  }

  const probe = await probeSnowLuma();
  if (!probe.online) {
    cfg.lastStatus = `发送失败：${probe.error}`;
    saveNotifyState(cfg);
    return { ok: false, error: probe.error };
  }

  try {
    const { httpStatus, json } = await oneBotPost(probe.url, probe._token, "send_private_msg", {
      user_id: Number(toQQ),
      message: String(message || "").slice(0, 1500)
    });
    const ok = httpStatus === 200 && json && (json.retcode === 0 || json.status === "ok");
    cfg.lastSentAt = Date.now();
    cfg.lastStatus = ok ? `已推送至 QQ(${toQQ.slice(0, 3)}***${toQQ.slice(-2)})` : `retcode=${json?.retcode ?? httpStatus}`;
    saveNotifyState(cfg);
    return ok
      ? { ok: true, messageId: json?.data?.message_id ?? null, loginUin: probe.loginUin }
      : { ok: false, error: `OneBot 返回异常 (${cfg.lastStatus})` };
  } catch (err) {
    cfg.lastStatus = `异常：${err?.message || String(err)}`;
    saveNotifyState(cfg);
    return { ok: false, error: err?.message || String(err) };
  }
}
