import fs from "node:fs";
import path from "node:path";
import { getNotifyState, saveNotifyState } from "./store.mjs";

/**
 * 遵守 SnowLuma EULA §5.4：只探测本机已运行的 SnowLuma OneBot v11 HTTP 接口，绝不自动部署或打包 SnowLuma。
 * 参考本机 qq-bridge 实测机制：自动扫描 SnowLuma/config/onebot_*.json 探测当前有效 HTTP accessToken，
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

  // 1. 尝试扫描用户配置的 SnowLuma 目录或从本机 qq-bridge 配置推导目录（不保存其 token，仅运行时临时探测）
  const homeDirs = [];
  if (cfg?.snowlumaHomeDir) homeDirs.push(cfg.snowlumaHomeDir);
  if (process.env.SNOWLUMA_HOME) homeDirs.push(process.env.SNOWLUMA_HOME);

  // 常见本机位置探测（只读）
  const qqBridgeCfg = "D:\\qq-bridge\\config.json";
  if (fs.existsSync(qqBridgeCfg)) {
    try {
      const qj = JSON.parse(fs.readFileSync(qqBridgeCfg, "utf8"));
      const sl = qj?.snowluma || {};
      if (sl.homeDir) homeDirs.push(String(sl.homeDir));
      if (sl.launcherPath) homeDirs.push(path.dirname(String(sl.launcherPath)));
      if (sl.httpUrl && sl.accessToken) add(String(sl.httpUrl), String(sl.accessToken), "bridge-cfg");
    } catch {}
  }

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
  const qqBridgeCfg = "D:\\qq-bridge\\config.json";
  if (fs.existsSync(qqBridgeCfg)) {
    try {
      const qj = JSON.parse(fs.readFileSync(qqBridgeCfg, "utf8"));
      const owner = qj?.ownerQQ || qj?.adminQQ || qj?.qq?.ownerQQ || "";
      if (owner) return String(owner).trim();
    } catch {}
  }
  return "";
}

async function oneBotPost(baseUrl, token, action, body = {}, { timeoutMs = 5000 } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}/${action}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs)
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

export function parseGroupIdsInput(raw) {
  const list = Array.isArray(raw)
    ? raw
    : String(raw || "").split(/[\s,，;；\r\n]+/);
  return Array.from(
    new Set(
      list
        .map((x) => String(x || "").trim())
        .filter((x) => /^\d{5,13}$/.test(x))
    )
  );
}

export async function listSnowLumaGroups() {
  const probe = await probeSnowLuma();
  if (!probe.online) {
    return { ok: false, groups: [], error: probe.error };
  }
  try {
    const { httpStatus, json } = await oneBotPost(probe.url, probe._token, "get_group_list", {});
    const ok = httpStatus === 200 && json && (json.retcode === 0 || json.status === "ok");
    const arr = Array.isArray(json?.data) ? json.data : [];
    const personalIds = new Set([probe.loginUin, probe.ownerQQ].map((x) => String(x || "").trim()).filter(Boolean));
    const cleanBidi = (s) => String(s || "").replace(/[\u202A-\u202E\u2066-\u2069\u200E\u200F\u115F\u1160]/g, "").replace(/\s{2,}/g, " ").trim();
    const groups = arr
      .map((g) => ({
        groupId: String(g.group_id || "").trim(),
        groupName: cleanBidi(g.group_name || g.group_memo || g.group_id || ""),
        memberCount: Number(g.member_count) || 0
      }))
      .filter((g) => /^\d{5,13}$/.test(g.groupId) && !personalIds.has(g.groupId));
    return ok
      ? { ok: true, groups }
      : { ok: false, groups: [], error: `OneBot 返回异常 (retcode=${json?.retcode ?? httpStatus})` };
  } catch (err) {
    return { ok: false, groups: [], error: err?.message || String(err) };
  }
}

function buildOneBotPayloadMessage(text, { imageBase64 = "", imageOnly = false } = {}) {
  const b64 = String(imageBase64 || "").replace(/^base64:\/\//i, "").trim();
  if (!b64) return text;
  const segments = [];
  if (!imageOnly && text) {
    segments.push({ type: "text", data: { text } });
  }
  segments.push({ type: "image", data: { file: `base64://${b64}` } });
  return segments;
}

export async function sendQQGroupNotify(message, { groupIds = null, imageBase64 = "", imageOnly = false } = {}) {
  const cfg = getNotifyState();
  const targets = groupIds && (Array.isArray(groupIds) ? groupIds.length > 0 : String(groupIds).trim())
    ? parseGroupIdsInput(groupIds)
    : parseGroupIdsInput(cfg.groupIds || []);
  if (!targets.length) {
    return { ok: false, sentCount: 0, total: 0, results: [], error: "未配置有效的 QQ 群号（请在「QQ 与设置」填写接收日报的群号）" };
  }

  const probe = await probeSnowLuma();
  if (!probe.online) {
    cfg.lastGroupStatus = `发送失败：${probe.error}`;
    saveNotifyState(cfg);
    return { ok: false, sentCount: 0, total: targets.length, results: [], error: probe.error };
  }

  const text = String(message || "").slice(0, 1800);
  const payloadMsg = buildOneBotPayloadMessage(text, { imageBase64, imageOnly });
  const timeoutMs = imageBase64 ? 20000 : 6000;
  const results = [];
  for (const gid of targets) {
    try {
      const { httpStatus, json } = await oneBotPost(probe.url, probe._token, "send_group_msg", {
        group_id: Number(gid),
        message: payloadMsg
      }, { timeoutMs });
      const ok = httpStatus === 200 && json && (json.retcode === 0 || json.status === "ok");
      results.push({
        groupId: gid,
        ok,
        messageId: json?.data?.message_id ?? null,
        error: ok ? "" : `retcode=${json?.retcode ?? httpStatus}`
      });
    } catch (err) {
      results.push({
        groupId: gid,
        ok: false,
        messageId: null,
        error: err?.message || String(err)
      });
    }
  }

  const okList = results.filter((r) => r.ok);
  const maskGid = (g) => (g.length > 5 ? `${g.slice(0, 3)}***${g.slice(-2)}` : g);
  const modeTag = imageBase64 ? "（图片）" : "";
  cfg.lastGroupSentAt = okList.length > 0 ? Date.now() : cfg.lastGroupSentAt;
  cfg.lastGroupStatus = okList.length === targets.length
    ? `已推送${modeTag}至 ${okList.length} 个群（${okList.map((r) => maskGid(r.groupId)).join(", ")}）`
    : okList.length > 0
      ? `部分成功${modeTag} ${okList.length}/${targets.length} 个群`
      : `全部失败：${results[0]?.error || "未知原因"}`;
  saveNotifyState(cfg);

  return {
    ok: okList.length > 0,
    allOk: okList.length === targets.length,
    sentCount: okList.length,
    total: targets.length,
    results,
    asImage: Boolean(imageBase64),
    error: okList.length > 0 ? "" : (results[0]?.error || "群消息发送失败")
  };
}

export async function sendQQNotify(message, { targetQQ = "", imageBase64 = "", imageOnly = false } = {}) {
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

  const text = String(message || "").slice(0, 1500);
  const payloadMsg = buildOneBotPayloadMessage(text, { imageBase64, imageOnly });
  const timeoutMs = imageBase64 ? 20000 : 6000;

  try {
    const { httpStatus, json } = await oneBotPost(probe.url, probe._token, "send_private_msg", {
      user_id: Number(toQQ),
      message: payloadMsg
    }, { timeoutMs });
    const ok = httpStatus === 200 && json && (json.retcode === 0 || json.status === "ok");
    cfg.lastSentAt = Date.now();
    const modeTag = imageBase64 ? "（图片）" : "";
    cfg.lastStatus = ok ? `已推送${modeTag}至 QQ(${toQQ.slice(0, 3)}***${toQQ.slice(-2)})` : `retcode=${json?.retcode ?? httpStatus}`;
    saveNotifyState(cfg);
    return ok
      ? { ok: true, messageId: json?.data?.message_id ?? null, loginUin: probe.loginUin, asImage: Boolean(imageBase64) }
      : { ok: false, error: `OneBot 返回异常 (${cfg.lastStatus})` };
  } catch (err) {
    cfg.lastStatus = `异常：${err?.message || String(err)}`;
    saveNotifyState(cfg);
    return { ok: false, error: err?.message || String(err) };
  }
}
