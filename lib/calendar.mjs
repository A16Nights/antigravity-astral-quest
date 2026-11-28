import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR, getCalendarState, saveCalendarState, getGamesState } from "./store.mjs";
import {
  AUTO_POOL_SOURCE_META,
  resolveAutoPoolProviderKey,
  fetchAutoPoolsForGame,
  extractPoolsFromActivities
} from "./pool-sources.mjs";

export const LOCAL_MEDIA_DIR = path.join(DATA_DIR, "media");

export function saveUploadedMedia(imageObj, prefix = "img") {
  if (!imageObj || !imageObj.data) return "";
  const mime = String(imageObj.mediaType || "image/png").toLowerCase();
  const ext = mime.includes("jpeg") || mime.includes("jpg")
    ? ".jpg"
    : mime.includes("webp")
      ? ".webp"
      : mime.includes("gif")
        ? ".gif"
        : mime.includes("avif")
          ? ".avif"
          : ".png";
  const buf = Buffer.from(String(imageObj.data), "base64");
  if (buf.length > 8 * 1024 * 1024) throw new Error("图片太大（最多 8 MB）");
  fs.mkdirSync(LOCAL_MEDIA_DIR, { recursive: true });
  const hash = crypto.createHash("md5").update(buf).digest("hex").slice(0, 14);
  const filename = `${prefix}-${hash}${ext}`;
  fs.writeFileSync(path.join(LOCAL_MEDIA_DIR, filename), buf);
  return `local:${filename}`;
}

// 完整 18 款 SRA 公共 API 游戏目录（顺序与原版「更多游戏」3 列网格一致，全部经实测 HTTP 200 验证）
export const SRA_CATALOG = [
  { id: "sr", name: "崩坏：星穹铁道", badge: "星", color: "#6888ff", sraCode: "sr", defaultFollowed: false },
  { id: "ys", name: "原神", badge: "原", color: "#38b8a6", sraCode: "ys", defaultFollowed: true },
  { id: "zzz", name: "绝区零", badge: "绝", color: "#d6a944", sraCode: "zzz", defaultFollowed: true },
  { id: "ww", name: "鸣潮", badge: "鸣", color: "#c47952", sraCode: "ww", defaultFollowed: true },
  { id: "nte", name: "异环", badge: "异", color: "#a56cf2", sraCode: "nte", defaultFollowed: true },
  { id: "ak", name: "明日方舟", badge: "明", color: "#4da3ff", sraCode: "ak", defaultFollowed: true },
  { id: "end", name: "明日方舟：终末地", badge: "明", color: "#c89b5e", sraCode: "end", defaultFollowed: true },
  { id: "ba-cn", name: "蔚蓝档案（国服）", badge: "档", color: "#4db8ff", sraCode: "ba-cn", defaultFollowed: false },
  { id: "ba-jp", name: "蔚蓝档案（日服）", badge: "档", color: "#5899ff", sraCode: "ba-jp", defaultFollowed: false },
  { id: "ba-global", name: "蔚蓝档案（国际服）", badge: "档", color: "#38bdf8", sraCode: "ba-global", defaultFollowed: false },
  { id: "xtlr", name: "星塔旅人", badge: "星", color: "#f093fb", sraCode: "xtlr", defaultFollowed: false },
  { id: "infinitynikki", name: "无限暖暖", badge: "暖", color: "#f48fb1", sraCode: "infinitynikki", defaultFollowed: false },
  { id: "gf2", name: "少女前线2：追放", badge: "少", color: "#95b842", sraCode: "gf2", defaultFollowed: true },
  { id: "pgr", name: "战双帕弥什", badge: "战", color: "#ef5350", sraCode: "pgr", defaultFollowed: false },
  { id: "czn", name: "卡厄斯梦境（国际服）", badge: "卡", color: "#9c7cf4", sraCode: "czn", defaultFollowed: false },
  { id: "bd2", name: "棕色尘埃2", badge: "棕", color: "#d49b6a", sraCode: "bd2", defaultFollowed: false },
  { id: "nikke-global", name: "NIKKE（国际服）", badge: "妮", color: "#a78bfa", sraCode: "nikke", defaultFollowed: false },
  { id: "hyrz", name: "火影忍者", badge: "火", color: "#fb923c", sraCode: "hyrz", defaultFollowed: false }
];

// 默认自带的非 SRA 国服游戏包
export const DEFAULT_CUSTOM_GAMES = [
  { id: "pcr", name: "公主连结Re:Dive (国服)", badge: "公", color: "#52c47d", sraCode: "", isCustom: true },
  { id: "hbr", name: "炽焰天穹 (国服)", badge: "炽", color: "#ef7a3c", sraCode: "", isCustom: true },
  { id: "nikke", name: "胜利女神：新的希望", badge: "胜", color: "#8a75f5", sraCode: "", isCustom: true }
];

// 左侧导航的经典展示顺序权重（优先贴合原版顺序）
const PREFERRED_DISPLAY_ORDER = [
  "ak", "end", "pcr", "hbr", "nikke", "ww", "gf2", "ys", "nte", "zzz",
  "sr", "ba-cn", "ba-jp", "ba-global", "xtlr", "infinitynikki", "pgr", "czn", "bd2", "nikke-global", "hyrz"
];

const CUSTOM_COLOR_PALETTE = [
  "#4da3ff", "#38b8a6", "#a56cf2", "#f48fb1", "#d6a944",
  "#ef7a3c", "#52c47d", "#60a5fa", "#c47952", "#95b842"
];

const GAME_ID_ALIASES = {
  "sra-ak": "ak",
  arknights: "ak",
  "sra-end": "end",
  endfield: "end",
  "game-661b3de9": "pcr",
  "maa-pcr": "pcr",
  "game-fe3099fb": "hbr",
  "maa-hbr": "hbr",
  maanikke: "nikke",
  "sra-ww": "ww",
  "ok-ww": "ww",
  "sra-gf2": "gf2",
  "ok-gf2": "gf2",
  "sra-ys": "ys",
  bettergi: "ys",
  "sra-nte": "nte",
  "ok-nte": "nte",
  "sra-zzz": "zzz",
  "zenlesszonezero-onedragon": "zzz",
  "sra-sr": "sr",
  "sra-ba-cn": "ba-cn",
  "sra-ba-jp": "ba-jp",
  "sra-ba-global": "ba-global",
  "sra-xtlr": "xtlr",
  "sra-infinitynikki": "infinitynikki",
  "sra-pgr": "pgr",
  "sra-czn": "czn",
  "sra-bd2": "bd2",
  "sra-nikke": "nikke-global",
  "sra-hyrz": "hyrz"
};

export function normalizeCalendarGameId(raw) {
  const k = String(raw || "").trim().toLowerCase();
  if (!k) return "other";
  if (GAME_ID_ALIASES[k]) return GAME_ID_ALIASES[k];
  if (k.startsWith("sra-")) return k.slice(4);
  return k;
}

export function normalizeNameKey(name) {
  return String(name || "")
    .toLowerCase()
    .replace(/sidestory|限时复刻|复刻|活动|[\s「」『』【】《》·.,，。!！?？:：\-—_()（）'"]/g, "");
}

function parseDateMs(val) {
  if (!val) return 0;
  if (typeof val === "number") return val > 1e12 ? val : val * 1000;
  const s = String(val).trim();
  if (!s) return 0;
  const normalized = s.replace(/\//g, "-").replace(" ", "T");
  const withTz = /[zZ]|[+-]\d{2}:?\d{2}$/.test(normalized) ? normalized : `${normalized}+08:00`;
  const t = Date.parse(withTz);
  if (!Number.isNaN(t)) return t;
  const t2 = Date.parse(s);
  return Number.isNaN(t2) ? 0 : t2;
}

export function getFollowedSraSet(cal) {
  if (Array.isArray(cal.followedSraGames)) {
    return new Set(cal.followedSraGames.map(normalizeCalendarGameId));
  }
  const defaults = new Set(SRA_CATALOG.filter((g) => g.defaultFollowed).map((g) => g.id));
  // 兼容旧版通过 cal.games 添加过的 SRA 游戏
  for (const cg of cal.games || []) {
    const nid = normalizeCalendarGameId(cg.id);
    if (SRA_CATALOG.some((s) => s.id === nid)) defaults.add(nid);
  }
  return defaults;
}

export function getCalendarGameList(cal) {
  const followedSra = getFollowedSraSet(cal);
  const removedCustom = new Set((cal.removedCustomGames || []).map(normalizeCalendarGameId));
  const map = new Map();

  // 1. 已勾选的 SRA 公共 API 游戏
  for (const g of SRA_CATALOG) {
    if (followedSra.has(g.id)) {
      map.set(g.id, { ...g, hasAutoSource: true, isSra: true, isCustom: false });
    }
  }

  // 2. 默认非 SRA 国服游戏包（若未被用户移除）
  for (const g of DEFAULT_CUSTOM_GAMES) {
    if (!removedCustom.has(g.id)) {
      map.set(g.id, { ...g, hasAutoSource: false, isSra: false, isCustom: true });
    }
  }

  // 3. 用户自定义按名字添加的游戏
  for (const custom of cal.games || []) {
    const id = normalizeCalendarGameId(custom.id);
    if (!id || SRA_CATALOG.some((s) => s.id === id)) continue;
    if (removedCustom.has(id)) continue;
    const base = map.get(id) || {
      id,
      name: custom.name || id,
      badge: (custom.name || id).slice(0, 1),
      color: "#7c8ea6",
      sraCode: custom.sraCode || "",
      hasAutoSource: Boolean(custom.sraCode || resolveAutoPoolProviderKey({ id, name: custom.name || id })),
      isSra: false,
      isCustom: true
    };
    const merged = { ...base, ...custom, id, isCustom: true };
    if (!merged.hasAutoSource && resolveAutoPoolProviderKey(merged)) {
      merged.hasAutoSource = true;
    }
    map.set(id, merged);
  }

  // 4. 应用用户自定义改名/徽章覆盖（对 SRA 内置、国服包、自定义游戏全部生效，不改变 gameId 不断链）
  const overrides = cal.gameOverrides && typeof cal.gameOverrides === "object" ? cal.gameOverrides : {};
  for (const [id, g] of map.entries()) {
    const ov = overrides[id];
    if (ov && typeof ov === "object") {
      const nextName = String(ov.name || "").trim();
      const nextBadge = String(ov.badge || "").trim();
      if (nextName) {
        g.defaultName = g.defaultName || g.name;
        g.name = nextName;
        g.renamed = true;
      }
      if (nextBadge) {
        g.badge = nextBadge.slice(0, 2);
      } else if (nextName) {
        g.badge = nextName.slice(0, 1);
      }
    }
  }

  const orderIdx = new Map(PREFERRED_DISPLAY_ORDER.map((id, idx) => [id, idx]));
  return Array.from(map.values()).sort((a, b) => {
    const ia = orderIdx.has(a.id) ? orderIdx.get(a.id) : 500;
    const ib = orderIdx.has(b.id) ? orderIdx.get(b.id) : 500;
    if (ia !== ib) return ia - ib;
    return a.name.localeCompare(b.name, "zh-CN");
  });
}

export function deduplicateActivities(activities) {
  const byKey = new Map();
  for (const raw of activities || []) {
    if (!raw || !raw.name) continue;
    const game = normalizeCalendarGameId(raw.game);
    const nameKey = normalizeNameKey(raw.name) || raw.id;
    const key = `${game}::${nameKey}`;
    const item = {
      id: String(raw.id || `${game}/${nameKey}`),
      game,
      name: String(raw.name).trim(),
      kind: String(raw.kind || "活动").trim(),
      startsAt: parseDateMs(raw.startsAt),
      endsAt: parseDateMs(raw.endsAt),
      shopEndsAt: parseDateMs(raw.shopEndsAt),
      cover: String(raw.cover || "").trim(),
      url: String(raw.url || "").trim(),
      description: String(raw.description || "").trim(),
      source: String(raw.source || "本地导入").trim(),
      sourceAt: Number(raw.sourceAt) || 0,
      own: raw.own && typeof raw.own === "object" ? raw.own : null,
      todo: Array.isArray(raw.todo) ? raw.todo.map(String).filter(Boolean) : [],
      done: Array.isArray(raw.done) ? raw.done.map(String).filter(Boolean) : []
    };

    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, item);
      continue;
    }

    const mergedTodo = Array.from(new Set([...(prev.todo || []), ...(item.todo || [])]));
    const mergedDone = Array.from(new Set([...(prev.done || []), ...(item.done || [])])).filter((t) => mergedTodo.includes(t));
    const preferNewDates = item.shopEndsAt > 0 || (!prev.shopEndsAt && item.source === "SRA 公共 API");
    const keepOwn = prev.own || item.own || null;
    byKey.set(key, {
      id: prev.shopEndsAt ? prev.id : item.id,
      game,
      name: keepOwn?.fields?.includes("name") ? (prev.own ? prev.name : item.name) : (item.name.length >= prev.name.length ? item.name : prev.name),
      kind: keepOwn?.fields?.includes("kind") ? (prev.own ? prev.kind : item.kind) : (item.kind !== "活动" ? item.kind : prev.kind),
      startsAt: keepOwn?.fields?.includes("startsAt") ? (prev.own ? prev.startsAt : item.startsAt) : (preferNewDates ? (item.startsAt || prev.startsAt) : (prev.startsAt || item.startsAt)),
      endsAt: keepOwn?.fields?.includes("endsAt") ? (prev.own ? prev.endsAt : item.endsAt) : (preferNewDates ? (item.endsAt || prev.endsAt) : (prev.endsAt || item.endsAt)),
      shopEndsAt: Math.max(prev.shopEndsAt || 0, item.shopEndsAt || 0),
      cover: keepOwn?.fields?.includes("cover") ? (prev.own ? prev.cover : item.cover) : (item.cover || prev.cover),
      url: keepOwn?.fields?.includes("url") ? (prev.own ? prev.url : item.url) : (item.url || prev.url),
      description: keepOwn?.fields?.includes("description") ? (prev.own ? prev.description : item.description) : (item.description.length >= prev.description.length ? item.description : prev.description),
      source: prev.shopEndsAt && !item.shopEndsAt ? prev.source : (item.source || prev.source),
      sourceAt: Math.max(prev.sourceAt || 0, item.sourceAt || 0),
      own: keepOwn,
      todo: mergedTodo,
      done: mergedDone
    });
  }
  return Array.from(byKey.values());
}

function extractSraBundle(body, gameId) {
  const activities = [];
  const pools = [];
  let version = null;
  if (!body || typeof body !== "object") return { version, activities, pools };

  if (body.version || body.versionName) {
    version = {
      name: String(body.version || "").trim(),
      title: String(body.versionName || "").trim(),
      startsAt: parseDateMs(body.startTime || body.startsAt),
      endsAt: parseDateMs(body.endTime || body.endsAt),
      cover: String(body.cover || body.banner || "").trim(),
      source: "SRA 公共 API",
      at: Date.now()
    };
  }

  const buckets = [];
  if (Array.isArray(body)) buckets.push({ kind: "限时活动", list: body });
  if (Array.isArray(body.activities)) buckets.push({ kind: "活动", list: body.activities });
  if (Array.isArray(body.events)) buckets.push({ kind: "限时活动", list: body.events });
  if (Array.isArray(body.data)) buckets.push({ kind: "限时活动", list: body.data });
  if (Array.isArray(body?.data?.activities)) buckets.push({ kind: "活动", list: body.data.activities });
  if (Array.isArray(body?.data?.events)) buckets.push({ kind: "限时活动", list: body.data.events });

  for (const b of buckets) {
    for (const item of b.list) {
      if (!item || typeof item !== "object") continue;
      const name = String(item.name || item.title || item.activity_name || "").trim();
      if (!name) continue;
      activities.push({
        id: `${gameId}/${normalizeNameKey(name) || name}`,
        game: gameId,
        name,
        kind: String(item.kind || item.type || b.kind).trim(),
        startsAt: parseDateMs(item.startsAt || item.start_time || item.startTime || item.start),
        endsAt: parseDateMs(item.endsAt || item.end_time || item.endTime || item.end),
        shopEndsAt: parseDateMs(item.shopEndsAt || item.shopEndTime || item.shop_end_time),
        cover: String(item.cover || item.banner || item.img || item.image || "").trim(),
        url: String(item.url || item.link || "").trim(),
        description: String(item.description || item.desc || item.summary || "").trim().slice(0, 600),
        source: "SRA 公共 API",
        sourceAt: Date.now()
      });
    }
  }

  const rawPools = Array.isArray(body.pools)
    ? body.pools
    : (Array.isArray(body?.data?.pools) ? body.data.pools : []);
  for (const p of rawPools) {
    if (!p || typeof p !== "object") continue;
    const name = String(p.name || p.title || "").trim();
    if (!name) continue;
    pools.push({
      name,
      type: String(p.type || p.kind || "限定卡池").trim(),
      startsAt: parseDateMs(p.startTime || p.startsAt),
      endsAt: parseDateMs(p.endTime || p.endsAt),
      cover: String(p.cover || p.banner || "").trim(),
      upCharacters: Array.isArray(p.upCharacters) ? p.upCharacters.map(String) : []
    });
  }

  return { version, activities, pools };
}

export async function refreshCalendarFromSra({ gameId = "" } = {}) {
  const cal = getCalendarState();
  const base = String(cal.sraApiBase || "https://starrailassistant.top/api/v1").replace(/\/+$/, "");
  const allGames = getCalendarGameList(cal);
  const filterId = gameId ? normalizeCalendarGameId(gameId) : "";
  const sraTargets = allGames.filter((g) => {
    if (!g.sraCode) return false;
    if (filterId) return g.id === filterId;
    return true;
  });
  const poolTargets = allGames.filter((g) => {
    if (!resolveAutoPoolProviderKey(g)) return false;
    if (filterId) return g.id === filterId;
    return true;
  });

  cal.versions = cal.versions && typeof cal.versions === "object" ? cal.versions : {};
  cal.pools = cal.pools && typeof cal.pools === "object" ? cal.pools : {};
  cal.refreshed = cal.refreshed && typeof cal.refreshed === "object" ? cal.refreshed : {};

  const now = Date.now();
  const gamesConfig = getGamesState()?.games || [];
  const refreshedGameIds = new Set();
  const fetchedActivities = [];
  const errors = [];

  const mergeGamePools = (gid, incomingPools, { replaceAuto = true } = {}) => {
    const prev = Array.isArray(cal.pools[gid]) ? cal.pools[gid] : [];
    const manualKept = prev.filter((p) => p?.source === "manual" && (!p.endsAt || p.endsAt > now));
    const autoList = (incomingPools || []).filter((p) => p?.name && (!p.endsAt || p.endsAt > now));
    if (autoList.length > 0) {
      const seen = new Set(autoList.map((p) => normalizeNameKey(p.name)));
      const merged = [...autoList, ...manualKept.filter((m) => !seen.has(normalizeNameKey(m.name)))];
      cal.pools[gid] = merged;
    } else if (replaceAuto) {
      cal.pools[gid] = manualKept;
    } else {
      cal.pools[gid] = prev.filter((p) => !p.endsAt || p.endsAt > now);
    }
  };

  await Promise.all([
    ...sraTargets.map(async (g) => {
      const url = `${base}/activity/${encodeURIComponent(g.sraCode)}.json`;
      try {
        const res = await fetch(url, {
          headers: { "User-Agent": "AstralQuest/1.2", Accept: "application/json" },
          signal: AbortSignal.timeout(10000)
        });
        if (!res.ok) {
          errors.push({ game: g.id, error: `HTTP ${res.status}` });
          return;
        }
        const json = await res.json();
        const bundle = extractSraBundle(json, g.id);
        if (bundle.version) {
          cal.versions[g.id] = bundle.version;
        }
        if (bundle.pools.length > 0) {
          mergeGamePools(g.id, bundle.pools.map((p) => ({ ...p, source: "sra" })), { replaceAuto: true });
        } else if (!resolveAutoPoolProviderKey(g)) {
          mergeGamePools(g.id, [], { replaceAuto: false });
        }
        cal.refreshed[g.id] = { at: Date.now(), ok: true, count: bundle.activities.length };
        refreshedGameIds.add(g.id);
        fetchedActivities.push(...bundle.activities);
      } catch (err) {
        errors.push({ game: g.id, error: err?.message || String(err) });
      }
    }),
    ...poolTargets.map(async (g) => {
      try {
        const res = await fetchAutoPoolsForGame(g, { gamesConfig, now });
        if (res.supported) {
          mergeGamePools(g.id, res.pools, { replaceAuto: true });
          if (!g.sraCode) {
            cal.refreshed[g.id] = { at: Date.now(), ok: true, count: res.pools.length };
          }
        }
      } catch (err) {
        errors.push({ game: g.id, error: `卡池刷新失败: ${err?.message || String(err)}` });
      }
    })
  ]);

  const kept = (cal.activities || []).filter((old) => {
    const gid = normalizeCalendarGameId(old.game);
    if (!refreshedGameIds.has(gid)) return true;
    if (old.source && old.source !== "SRA 公共 API") return true;
    return false;
  });

  // 刷新时保留原有活动上用户自己记下的 todo / done 待办清单
  const prevTodoByKey = new Map();
  for (const old of cal.activities || []) {
    if ((old.todo && old.todo.length) || (old.done && old.done.length)) {
      const k = `${normalizeCalendarGameId(old.game)}::${normalizeNameKey(old.name) || old.id}`;
      prevTodoByKey.set(k, { todo: old.todo || [], done: old.done || [] });
    }
  }
  for (const item of fetchedActivities) {
    const k = `${normalizeCalendarGameId(item.game)}::${normalizeNameKey(item.name) || item.id}`;
    const saved = prevTodoByKey.get(k);
    if (saved) {
      item.todo = saved.todo;
      item.done = saved.done;
    }
  }

  cal.activities = deduplicateActivities([...kept, ...fetchedActivities]);
  cal.updatedAt = Date.now();
  saveCalendarState(cal);

  return {
    total: cal.activities.length,
    fetchedCount: fetchedActivities.length,
    refreshedGames: Array.from(refreshedGameIds),
    errors,
    updatedAt: cal.updatedAt
  };
}

function getProgressForItem(cal, item) {
  const map = cal.progressMap && typeof cal.progressMap === "object" ? cal.progressMap : {};
  const explicit = map[item.id] || (Array.isArray(cal.checkedIds) && cal.checkedIds.includes(item.id) ? "done" : "");
  const todo = Array.isArray(item.todo) ? item.todo : [];
  const done = Array.isArray(item.done) ? item.done : [];
  if (explicit === "done") return "done";
  if (todo.length > 0) {
    if (done.length >= todo.length) return "done";
    if (done.length > 0) return "partial";
  }
  if (explicit === "partial") return "partial";
  return "none";
}

export function listCalendarActivities({ includeEnded = false, gameId = "" } = {}) {
  const cal = getCalendarState();
  const now = Date.now();
  const followedSra = getFollowedSraSet(cal);
  const games = getCalendarGameList(cal);
  const gameMap = new Map(games.map((g) => [g.id, g]));
  const hiddenSet = new Set((cal.hiddenGames || []).map(normalizeCalendarGameId));
  const versionsRaw = cal.versions && typeof cal.versions === "object" ? cal.versions : {};
  const poolsRaw = cal.pools && typeof cal.pools === "object" ? cal.pools : {};

  const versions = {};
  for (const [k, v] of Object.entries(versionsRaw)) {
    const nid = normalizeCalendarGameId(k);
    if (!versions[nid] || (v?.at || 0) >= (versions[nid]?.at || 0)) {
      versions[nid] = v;
    }
  }
  const pools = {};
  for (const [k, v] of Object.entries(poolsRaw)) {
    const nid = normalizeCalendarGameId(k);
    if (Array.isArray(v) && v.length) pools[nid] = v;
  }
  const noticesRaw = cal.notices && typeof cal.notices === "object" ? cal.notices : {};
  const noticesByGame = {};
  for (const [k, v] of Object.entries(noticesRaw)) {
    const nid = normalizeCalendarGameId(k);
    if (Array.isArray(v) && v.length) {
      noticesByGame[nid] = v.map((n) => ({
        id: String(n.id || n.title || Math.random()),
        game: nid,
        kind: String(n.kind || "notice"),
        title: String(n.title || "未命名公告"),
        summary: String(n.summary || ""),
        url: String(n.url || ""),
        cover: String(n.cover || ""),
        version: String(n.version || ""),
        lasting: Boolean(n.lasting),
        publishedAt: Number(n.publishedAt) || 0,
        at: Number(n.at) || 0,
        sourceName: String(n.source?.name || n.sourceName || "官方公告")
      }));
    }
  }
  const sourcesRaw = cal.sources && typeof cal.sources === "object" ? cal.sources : {};
  const bannersRaw = cal.banners && typeof cal.banners === "object" ? cal.banners : {};
  const soonDays = Math.max(1, Number(cal.soonDays || 3));

  const deduped = deduplicateActivities(cal.activities || []);
  const filterGid = gameId ? normalizeCalendarGameId(gameId) : "";

  // 只展示当前已启用游戏列表内的活动（取消勾选的 SRA 游戏数据保留在文件中但不出现在界面）
  const activeGameIds = new Set(games.map((g) => g.id));
  const allMapped = deduped
    .filter((a) => activeGameIds.has(a.game))
    .map((a) => {
      const g = gameMap.get(a.game);
      const effectiveEnd = Math.max(a.endsAt || 0, a.shopEndsAt || 0);
      const mainEnded = a.endsAt ? a.endsAt < now : false;
      const shopOnly = Boolean(mainEnded && a.shopEndsAt && a.shopEndsAt >= now);
      const ended = effectiveEnd ? effectiveEnd < now : false;
      const upcoming = a.startsAt ? a.startsAt > now : false;
      const remainMs = effectiveEnd ? effectiveEnd - now : null;
      const mainRemainMs = a.endsAt ? a.endsAt - now : null;
      const progress = getProgressForItem(cal, a);
      const sourceAt = a.sourceAt || cal.refreshed?.[a.game]?.at || cal.updatedAt || 0;
      const urgent = Boolean(!ended && !upcoming && remainMs !== null && remainMs <= 3 * 24 * 3600 * 1000);
      return {
        ...a,
        sourceAt,
        gameLabel: g?.name || a.game,
        gameBadge: g?.badge || (g?.name || a.game).slice(0, 1),
        gameColor: g?.color || "#7c8ea6",
        progress,
        checked: progress === "done",
        mainEnded,
        shopOnly,
        effectiveEnd,
        ended,
        upcoming,
        remainMs,
        mainRemainMs,
        urgent
      };
    });

  const activeAll = allMapped.filter((a) => !a.ended);
  const gamesSummary = games.map((g) => {
    const gActs = activeAll.filter((a) => a.game === g.id);
    const ongoingActs = gActs.filter((a) => !a.upcoming);
    const urgentPending = ongoingActs.filter((a) => a.urgent && a.progress !== "done").length;
    const ver = versions[g.id] || null;
    const verRemainMs = ver?.endsAt ? ver.endsAt - now : null;
    const customSources = Array.isArray(sourcesRaw[g.id]) ? sourcesRaw[g.id] : [];
    const builtInSources = [];
    if (g.sraCode) {
      builtInSources.push({
        id: "sra",
        name: "SRA 公共 API",
        homepage: "https://starrailassistant.top/",
        auto: true,
        added: false
      });
    }
    const poolKey = resolveAutoPoolProviderKey(g);
    if (poolKey && AUTO_POOL_SOURCE_META[poolKey]) {
      builtInSources.push(AUTO_POOL_SOURCE_META[poolKey]);
    } else if (g.id === "ak") {
      builtInSources.push({
        id: "prts",
        name: "PRTS Wiki",
        homepage: "https://prts.wiki/",
        auto: false,
        added: false
      });
    }
    const sources = [...builtInSources, ...customSources];
    const fallbackCover = gActs.find((a) => a.cover)?.cover || "";
    const storedPools = (pools[g.id] || []).filter((p) => !p.endsAt || p.endsAt > now);
    const effectivePools = storedPools.length > 0 ? storedPools : extractPoolsFromActivities(gActs, now);
    return {
      ...g,
      banner: String(bannersRaw[g.id] || ""),
      fallbackCover,
      sources,
      notices: noticesByGame[g.id] || [],
      hidden: hiddenSet.has(g.id),
      ongoingCount: ongoingActs.length,
      upcomingCount: gActs.filter((a) => a.upcoming).length,
      urgentCount: urgentPending,
      version: ver
        ? {
            ...ver,
            remainDays: verRemainMs !== null && verRemainMs > 0 ? Math.ceil(verRemainMs / 86400000) : null
          }
        : null,
      pools: effectivePools,
      refreshedAt: cal.refreshed?.[g.id]?.at || 0
    };
  });

  const items = allMapped
    .filter((a) => includeEnded || !a.ended)
    .filter((a) => !filterGid || a.game === filterGid)
    .sort((a, b) => {
      const ea = a.effectiveEnd || Number.MAX_SAFE_INTEGER;
      const eb = b.effectiveEnd || Number.MAX_SAFE_INTEGER;
      if (ea !== eb) return ea - eb;
      return a.name.localeCompare(b.name, "zh-CN");
    });

  const visibleOngoing = items.filter((a) => !a.ended && !a.upcoming && (filterGid || !hiddenSet.has(a.game)));
  const stats = {
    ongoing: visibleOngoing.length,
    urgentPending: visibleOngoing.filter((a) => a.urgent && a.progress !== "done").length,
    done: visibleOngoing.filter((a) => a.progress === "done").length,
    partial: visibleOngoing.filter((a) => a.progress === "partial").length,
    none: visibleOngoing.filter((a) => a.progress === "none").length
  };

  const sraCatalog = SRA_CATALOG.map((g) => ({
    id: g.id,
    name: g.name,
    badge: g.badge,
    color: g.color,
    sraCode: g.sraCode,
    followed: followedSra.has(g.id)
  }));

  return {
    updatedAt: cal.updatedAt,
    soonDays,
    games: gamesSummary,
    sraCatalog,
    hiddenGames: Array.from(hiddenSet),
    stats,
    items
  };
}

export async function toggleSraGameFollowed(gameId, followed) {
  const nid = normalizeCalendarGameId(gameId);
  const entry = SRA_CATALOG.find((g) => g.id === nid);
  if (!entry) throw new Error("未知的 SRA 游戏项: " + gameId);

  const cal = getCalendarState();
  const set = getFollowedSraSet(cal);
  if (followed) set.add(nid);
  else set.delete(nid);
  cal.followedSraGames = Array.from(set);
  saveCalendarState(cal);

  let refreshReport = null;
  if (followed) {
    refreshReport = await refreshCalendarFromSra({ gameId: nid });
  }
  return { id: nid, followed: set.has(nid), refreshReport };
}

export function addCalendarGame({ id = "", name = "", badge = "", color = "", sraCode = "" }) {
  const cleanName = String(name || "").trim();
  if (!cleanName && !id) throw new Error("请输入游戏名称");

  // 若输入的名字正好匹配某款 SRA 目录游戏，直接勾选启用它
  const matchedSra = SRA_CATALOG.find(
    (g) => g.id === normalizeCalendarGameId(id) || g.name.toLowerCase() === cleanName.toLowerCase()
  );
  if (matchedSra && !id) {
    const cal = getCalendarState();
    const set = getFollowedSraSet(cal);
    set.add(matchedSra.id);
    cal.followedSraGames = Array.from(set);
    saveCalendarState(cal);
    return { ...matchedSra, hasAutoSource: true, isSra: true };
  }

  const hash = crypto.createHash("md5").update(cleanName || id).digest("hex").slice(0, 8);
  const nid = id ? normalizeCalendarGameId(id) : `game-${hash}`;
  const cal = getCalendarState();
  const list = Array.isArray(cal.games) ? cal.games : [];

  // 若曾被移除则恢复
  if (Array.isArray(cal.removedCustomGames)) {
    cal.removedCustomGames = cal.removedCustomGames.filter((x) => normalizeCalendarGameId(x) !== nid);
  }

  const colorIdx = parseInt(hash.slice(0, 2), 16) % CUSTOM_COLOR_PALETTE.length;
  const entry = {
    id: nid,
    name: cleanName || nid,
    badge: String(badge || (cleanName || nid).slice(0, 1)).trim(),
    color: String(color || CUSTOM_COLOR_PALETTE[colorIdx]).trim(),
    sraCode: String(sraCode || "").trim(),
    hasAutoSource: Boolean(sraCode),
    isCustom: true
  };
  const idx = list.findIndex((g) => normalizeCalendarGameId(g.id) === nid);
  if (idx >= 0) list[idx] = { ...list[idx], ...entry };
  else list.push(entry);
  cal.games = list;
  saveCalendarState(cal);
  return entry;
}

export function removeCalendarGame(gameId) {
  const nid = normalizeCalendarGameId(gameId);
  const cal = getCalendarState();
  if (SRA_CATALOG.some((g) => g.id === nid)) {
    const set = getFollowedSraSet(cal);
    set.delete(nid);
    cal.followedSraGames = Array.from(set);
  } else {
    cal.games = (cal.games || []).filter((g) => normalizeCalendarGameId(g.id) !== nid);
    if (DEFAULT_CUSTOM_GAMES.some((g) => g.id === nid)) {
      const rem = new Set((cal.removedCustomGames || []).map(normalizeCalendarGameId));
      rem.add(nid);
      cal.removedCustomGames = Array.from(rem);
    }
  }
  if (cal.gameOverrides && typeof cal.gameOverrides === "object") {
    delete cal.gameOverrides[nid];
  }
  saveCalendarState(cal);
  return { id: nid, removed: true };
}

export function renameCalendarGame(gameId, { name = "", badge = "", reset = false } = {}) {
  const nid = normalizeCalendarGameId(gameId);
  if (!nid) throw new Error("缺少游戏 ID");
  const cal = getCalendarState();
  cal.gameOverrides = cal.gameOverrides && typeof cal.gameOverrides === "object" ? cal.gameOverrides : {};

  if (reset) {
    delete cal.gameOverrides[nid];
    saveCalendarState(cal);
    return { id: nid, reset: true };
  }

  const cleanName = String(name || "").trim();
  if (!cleanName) throw new Error("游戏名称不能为空");
  const cleanBadge = String(badge || "").trim().slice(0, 2) || cleanName.slice(0, 1);

  cal.gameOverrides[nid] = { name: cleanName, badge: cleanBadge };
  // 若该游戏在 cal.games 自定义列表里，同步更新其 name/badge 保持一致
  if (Array.isArray(cal.games)) {
    const idx = cal.games.findIndex((g) => normalizeCalendarGameId(g.id) === nid);
    if (idx >= 0) {
      cal.games[idx] = { ...cal.games[idx], name: cleanName, badge: cleanBadge };
    }
  }
  saveCalendarState(cal);
  return { id: nid, name: cleanName, badge: cleanBadge };
}

export function setActivityProgress(activityId, progress) {
  const valid = ["none", "partial", "done"].includes(progress) ? progress : "none";
  const cal = getCalendarState();
  cal.progressMap = cal.progressMap && typeof cal.progressMap === "object" ? cal.progressMap : {};
  if (valid === "none") delete cal.progressMap[activityId];
  else cal.progressMap[activityId] = valid;

  const checkedSet = new Set(cal.checkedIds || []);
  if (valid === "done") checkedSet.add(activityId);
  else checkedSet.delete(activityId);
  cal.checkedIds = Array.from(checkedSet);

  saveCalendarState(cal);
  return { id: activityId, progress: valid, checked: valid === "done" };
}

export function toggleActivityChecked(activityId, checked) {
  return setActivityProgress(activityId, checked ? "done" : "none");
}

export function toggleGameHidden(gameId, hidden) {
  const nid = normalizeCalendarGameId(gameId);
  const cal = getCalendarState();
  const set = new Set((cal.hiddenGames || []).map(normalizeCalendarGameId));
  if (hidden) set.add(nid);
  else set.delete(nid);
  cal.hiddenGames = Array.from(set);
  saveCalendarState(cal);
  return { gameId: nid, hidden: set.has(nid), hiddenGames: cal.hiddenGames };
}

export function setGameBanner(gameId, imageObj = null) {
  const nid = normalizeCalendarGameId(gameId);
  const cal = getCalendarState();
  cal.banners = cal.banners && typeof cal.banners === "object" ? cal.banners : {};
  if (!imageObj || !imageObj.data) {
    delete cal.banners[nid];
  } else {
    cal.banners[nid] = saveUploadedMedia(imageObj, `banner-${nid}`);
  }
  saveCalendarState(cal);
  return { gameId: nid, banner: cal.banners[nid] || "" };
}

export function addGameSourceUrl(gameId, rawUrl) {
  const nid = normalizeCalendarGameId(gameId);
  const val = String(rawUrl || "").trim();
  if (!val) throw new Error("请输入网址");
  const full = /^https?:\/\//i.test(val) ? val : `https://${val}`;
  let hostName = full;
  try { hostName = new URL(full).hostname.replace(/^www\./, ""); } catch { throw new Error("网址格式不正确"); }
  const cal = getCalendarState();
  cal.sources = cal.sources && typeof cal.sources === "object" ? cal.sources : {};
  const list = Array.isArray(cal.sources[nid]) ? [...cal.sources[nid]] : [];
  const id = `link-${crypto.createHash("md5").update(full).digest("hex").slice(0, 8)}`;
  if (!list.some((s) => s.homepage === full)) {
    list.push({ id, name: hostName, homepage: full, auto: false, added: true });
    cal.sources[nid] = list;
    saveCalendarState(cal);
  }
  return { gameId: nid, sources: cal.sources[nid] };
}

export function removeGameSourceUrl(gameId, sourceId) {
  const nid = normalizeCalendarGameId(gameId);
  const cal = getCalendarState();
  cal.sources = cal.sources && typeof cal.sources === "object" ? cal.sources : {};
  if (Array.isArray(cal.sources[nid])) {
    cal.sources[nid] = cal.sources[nid].filter((s) => s.id !== sourceId);
    saveCalendarState(cal);
  }
  return { gameId: nid, sources: cal.sources[nid] || [] };
}

export function upsertCalendarActivity(payload) {
  const game = normalizeCalendarGameId(payload.game);
  const name = String(payload.name || "").trim();
  if (!game || !name) throw new Error("游戏和活动名称不能为空");
  const cal = getCalendarState();
  const list = Array.isArray(cal.activities) ? [...cal.activities] : [];
  const existingIdx = payload.id ? list.findIndex((a) => a.id === payload.id) : -1;
  const prev = existingIdx >= 0 ? list[existingIdx] : null;
  const id = String(payload.id || `${game}/${normalizeNameKey(name) || Date.now()}`);

  let cover = payload.cover !== undefined ? String(payload.cover || "").trim() : (prev?.cover || "");
  if (payload.dropCover) cover = "";
  if (payload.image && payload.image.data) {
    cover = saveUploadedMedia(payload.image, `act-${game}`);
  }

  const ownFields = new Set(prev?.own?.fields || []);
  for (const f of ["name", "kind", "startsAt", "endsAt", "url", "description"]) {
    if (payload[f] !== undefined) ownFields.add(f);
  }
  if (payload.image || payload.dropCover || (payload.cover !== undefined && payload.cover !== prev?.cover)) {
    ownFields.add("cover");
  }

  const item = {
    ...(prev || {}),
    id,
    game,
    name,
    kind: payload.kind !== undefined ? String(payload.kind || "").trim() : (prev?.kind || "限时活动"),
    startsAt: payload.startsAt !== undefined ? parseDateMs(payload.startsAt) : (prev?.startsAt || Date.now()),
    endsAt: payload.endsAt !== undefined ? parseDateMs(payload.endsAt) : (prev?.endsAt || 0),
    shopEndsAt: payload.shopEndsAt !== undefined ? parseDateMs(payload.shopEndsAt) : (prev?.shopEndsAt || 0),
    cover,
    url: payload.url !== undefined ? String(payload.url || "").trim() : (prev?.url || ""),
    description: payload.description !== undefined ? String(payload.description || "").trim() : (prev?.description || ""),
    source: prev?.source || String(payload.source || "我添加的").trim(),
    sourceAt: prev?.sourceAt || Date.now(),
    own: { at: Date.now(), fields: Array.from(ownFields) }
  };
  if (existingIdx >= 0) list[existingIdx] = item;
  else list.push(item);
  cal.activities = deduplicateActivities(list);
  cal.updatedAt = Date.now();
  saveCalendarState(cal);
  return item;
}

export function updateActivityTodo(activityId, { op = "add", text = "", done = false } = {}) {
  const cal = getCalendarState();
  const deduped = deduplicateActivities(cal.activities || []);
  const idx = deduped.findIndex((a) => a.id === activityId);
  if (idx < 0) throw new Error("未找到对应活动: " + activityId);
  const item = deduped[idx];
  const todo = Array.isArray(item.todo) ? [...item.todo] : [];
  const doneSet = new Set(Array.isArray(item.done) ? item.done : []);
  const cleanText = String(text || "").trim();

  if (op === "add") {
    if (!cleanText) throw new Error("待办内容不能为空");
    if (!todo.includes(cleanText)) todo.push(cleanText);
  } else if (op === "toggle") {
    if (!cleanText) throw new Error("缺少待办项内容");
    if (!todo.includes(cleanText)) todo.push(cleanText);
    if (done) doneSet.add(cleanText);
    else doneSet.delete(cleanText);
  } else if (op === "remove") {
    const i = todo.indexOf(cleanText);
    if (i >= 0) todo.splice(i, 1);
    doneSet.delete(cleanText);
  }

  item.todo = todo;
  item.done = todo.filter((t) => doneSet.has(t));
  cal.activities = deduped;

  // 若待办项全部勾完则自动标记 done，若取消了某一项且此前是 done 则自动降回 partial/none
  cal.progressMap = cal.progressMap && typeof cal.progressMap === "object" ? cal.progressMap : {};
  const checkedSet = new Set(cal.checkedIds || []);
  if (todo.length > 0 && item.done.length >= todo.length) {
    cal.progressMap[activityId] = "done";
    checkedSet.add(activityId);
  } else if (todo.length === 0 || item.done.length === 0) {
    if (cal.progressMap[activityId] === "partial" || (op === "toggle" && !done)) {
      delete cal.progressMap[activityId];
      checkedSet.delete(activityId);
    }
  } else if (op === "toggle" && !done && cal.progressMap[activityId] === "done") {
    cal.progressMap[activityId] = "partial";
    checkedSet.delete(activityId);
  }
  cal.checkedIds = Array.from(checkedSet);

  saveCalendarState(cal);
  return { id: activityId, todo: item.todo, done: item.done };
}

export function deleteCalendarActivity(activityId) {
  const cal = getCalendarState();
  const before = (cal.activities || []).length;
  cal.activities = (cal.activities || []).filter((a) => a.id !== activityId);
  if (cal.progressMap) delete cal.progressMap[activityId];
  cal.checkedIds = (cal.checkedIds || []).filter((x) => x !== activityId);
  saveCalendarState(cal);
  return { deleted: before !== cal.activities.length };
}
