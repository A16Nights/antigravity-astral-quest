import fs from "node:fs";
import path from "node:path";

function parseCnDateMs(val, endOfDay = false) {
  if (!val) return 0;
  if (typeof val === "number") return val > 1e12 ? val : val * 1000;
  const s = String(val).trim();
  if (!s) return 0;
  let normalized = s.replace(/\//g, "-").replace(" ", "T");
  if (/^\d{4}-\d{2}-\d{2}$/.test(normalized)) {
    normalized += endOfDay ? "T23:59:59+08:00" : "T00:00:00+08:00";
  } else if (!/[zZ]|[+-]\d{2}:?\d{2}$/.test(normalized)) {
    normalized += "+08:00";
  }
  const t = Date.parse(normalized);
  return Number.isNaN(t) ? 0 : t;
}

function stripHtml(html) {
  return String(html || "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

export function resolveAutoPoolProviderKey(game) {
  const id = String(game?.id || "").trim().toLowerCase();
  const name = String(game?.name || "").trim();
  if (["ys", "zzz", "ww", "ak", "infinitynikki"].includes(id)) return id;
  if (id === "bandori" || /bang\s*dream|邦邦|少女乐团派对/i.test(name)) return "bandori";
  return "";
}

export const AUTO_POOL_SOURCE_META = {
  ys: { id: "auto-pool-ys", name: "米游社官方公告（自动卡池）", homepage: "https://ys.mihoyo.com/", auto: true, added: false },
  zzz: { id: "auto-pool-zzz", name: "米游社官方公告（自动卡池）", homepage: "https://zzz.mihoyo.com/", auto: true, added: false },
  ww: { id: "auto-pool-ww", name: "库洛官方公告（自动卡池）", homepage: "https://mc.kurogames.com/", auto: true, added: false },
  ak: { id: "auto-pool-ak", name: "PRTS Wiki 卡池一览（自动卡池）", homepage: "https://prts.wiki/w/%E5%8D%A1%E6%B1%A0%E4%B8%80%E8%A7%88", auto: true, added: false },
  infinitynikki: { id: "auto-pool-in", name: "MaaNikki 本地热更新目录（自动卡池）", homepage: "https://maanikki.cn/", auto: true, added: false },
  bandori: { id: "auto-pool-bandori", name: "Bestdori 国服卡池 API（自动卡池）", homepage: "https://bestdori.com/info/gacha", auto: true, added: false }
};

async function fetchYsPools(now) {
  const url = "https://hk4e-ann-api.mihoyo.com/common/hk4e_cn/announcement/api/getAnnList?game=hk4e&game_biz=hk4e_cn&lang=zh-cn&bundle_id=hk4e_cn&platform=pc&region=cn_gf01&level=55&uid=100000000";
  const r = await fetch(url, { headers: { "User-Agent": "AstralQuest/1.3" }, signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error(`YS Ann HTTP ${r.status}`);
  const j = await r.json();
  const pools = [];
  for (const grp of j?.data?.list || []) {
    for (const a of grp.list || []) {
      if (a.tag_label !== "扭蛋") continue;
      const startsAt = parseCnDateMs(a.start_time);
      const endsAt = parseCnDateMs(a.end_time);
      if (endsAt && endsAt <= now) continue;
      const title = String(a.title || "").trim();
      const subtitle = String(a.subtitle || "").trim();
      const name = subtitle || title;
      const type = /神铸赋形|武器/.test(title + subtitle)
        ? "武器活动祈愿"
        : /集录/.test(title + subtitle)
          ? "集录祈愿"
          : /奇域秘藏|颂愿/.test(title + subtitle)
            ? "奇域秘藏颂愿"
            : "角色活动祈愿";
      const upPart = title.includes("：") ? title.split("：").slice(1).join("：") : title;
      const ups = [];
      for (const m of upPart.matchAll(/「([^」]+)」/g)) {
        const raw = m[1].trim();
        const cleaned = raw.includes("·") ? raw.split("·").pop().trim() : raw;
        if (cleaned && !ups.includes(cleaned)) ups.push(cleaned);
      }
      pools.push({
        name,
        type,
        startsAt,
        endsAt,
        cover: String(a.banner || "").trim(),
        upCharacters: ups,
        source: "auto:ys"
      });
    }
  }
  return pools;
}

async function fetchZzzPools(now) {
  const qs = "game=nap&game_biz=nap_cn&lang=zh-cn&bundle_id=nap_cn&platform=pc&region=prod_gf_cn&level=55&uid=100000000";
  const [rList, rContent] = await Promise.all([
    fetch(`https://announcement-api.mihoyo.com/common/nap_cn/announcement/api/getAnnList?${qs}`, { headers: { "User-Agent": "AstralQuest/1.3" }, signal: AbortSignal.timeout(10000) }),
    fetch(`https://announcement-api.mihoyo.com/common/nap_cn/announcement/api/getAnnContent?${qs}`, { headers: { "User-Agent": "AstralQuest/1.3" }, signal: AbortSignal.timeout(10000) })
  ]);
  if (!rList.ok) throw new Error(`ZZZ Ann HTTP ${rList.status}`);
  const listJson = await rList.json();
  const contentJson = rContent.ok ? await rContent.json().catch(() => null) : null;
  const contentById = new Map();
  for (const item of [...(contentJson?.data?.pic_list || []), ...(contentJson?.data?.list || [])]) {
    if (item?.ann_id) contentById.set(item.ann_id, item);
  }

  const pools = [];
  for (const grp of listJson?.data?.pic_list || []) {
    for (const t of grp.type_list || []) {
      for (const a of t.list || []) {
        const title = stripHtml(a.title || a.subtitle || "");
        if (!/频段|调频/.test(title)) continue;
        let startsAt = parseCnDateMs(a.start_time);
        let endsAt = parseCnDateMs(a.end_time);
        if (endsAt && endsAt <= now) continue;
        const cover = String(a.img || a.banner || "").trim();
        const detail = contentById.get(a.ann_id);
        const plain = stripHtml(detail?.content || "");

        const rangeM = plain.match(/(\d{4}\/\d{1,2}\/\d{1,2}\s+\d{1,2}:\d{2})[^~～]*[~～]\s*(\d{4}\/\d{1,2}\/\d{1,2}\s+\d{1,2}:\d{2})/);
        if (rangeM) {
          const s2 = parseCnDateMs(rangeM[1]);
          const e2 = parseCnDateMs(rangeM[2]);
          if (s2) startsAt = s2;
          if (e2) endsAt = e2;
        }
        if (endsAt && endsAt <= now) continue;

        const subMatches = Array.from(plain.matchAll(/「([^」]+)」调频活动[\s\S]{0,90}?限定S级(代理人|音擎)\s*\[([^\]]+)\]/g));
        if (subMatches.length > 0) {
          for (const m of subMatches) {
            const upName = m[3].replace(/\(.*?\)|（.*?）/g, "").trim();
            pools.push({
              name: m[1].trim(),
              type: m[2] === "音擎" ? "音擎频段" : "独家频段",
              startsAt,
              endsAt,
              cover,
              upCharacters: upName ? [upName] : [],
              source: "auto:zzz"
            });
          }
        } else {
          pools.push({
            name: title,
            type: "限时频段",
            startsAt,
            endsAt,
            cover,
            upCharacters: [],
            source: "auto:zzz"
          });
        }
      }
    }
  }
  return pools;
}

async function fetchWwPools(now) {
  const url = "https://aki-gm-resources-back.aki-game.com/gamenotice/G152/76402e5b20be2c39f095a152090afddc/zh-Hans.json";
  const r = await fetch(url, { headers: { "User-Agent": "AstralQuest/1.3" }, signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error(`WW Notice HTTP ${r.status}`);
  const j = await r.json();
  const pools = [];
  for (const a of j?.recommend || []) {
    const rawTitle = String(a.tabTitle || "").trim();
    if (!/唤取/.test(rawTitle)) continue;
    const startsAt = Number(a.startTimeMs) || 0;
    const endsAt = Number(a.endTimeMs) || 0;
    if (endsAt && endsAt <= now) continue;
    const lines = rawTitle.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    let name = lines[0] || rawTitle;
    let type = lines[1] || "";
    const singleLineM = !type && name.match(/^[「『\[]([^」』\]]+)[」』\]]\s*(.+)$/);
    if (singleLineM) {
      name = singleLineM[1].trim();
      type = singleLineM[2].trim();
    } else {
      name = name.replace(/^[\[\「『]+|[\]\」』]+$/g, "").trim();
    }
    if (!type) type = /武器/.test(rawTitle) ? "武器活动唤取" : "角色活动唤取";
    const plain = stripHtml(a.content || "");
    const ups = [];
    const m5 = plain.match(/5星(?:角色|武器)((?:「[^」]+」[、，,\s]*)+)/);
    if (m5) {
      for (const cm of m5[1].matchAll(/「([^」]+)」/g)) {
        if (cm[1] && !ups.includes(cm[1])) ups.push(cm[1]);
      }
    }
    pools.push({
      name,
      type,
      startsAt,
      endsAt,
      cover: String(a.tabBanner || a.foldBanner || "").trim(),
      upCharacters: ups,
      source: "auto:ww"
    });
  }
  return pools;
}

async function fetchAkPools(now) {
  const url = "https://prts.wiki/api.php?action=parse&page=%E5%8D%A1%E6%B1%A0%E4%B8%80%E8%A7%88&prop=wikitext&format=json";
  const r = await fetch(url, { headers: { "User-Agent": "AstralQuest/1.3" }, signal: AbortSignal.timeout(12000) });
  if (!r.ok) throw new Error(`PRTS HTTP ${r.status}`);
  const j = await r.json();
  const wt = j?.parse?.wikitext?.["*"] || "";
  if (!wt) return [];

  const pools = [];
  const secParts = wt.split(/(?=^==[^=].*?==\s*$)/m);
  for (const sec of secParts) {
    const hMatch = sec.match(/^==\s*([^=]+?)\s*==/);
    const secTitle = hMatch ? hMatch[1].trim() : "";
    if (!/限时寻访|常驻标准寻访|中坚寻访/.test(secTitle)) continue;
    const defaultType = /限时/.test(secTitle)
      ? "限时寻访"
      : /中坚/.test(secTitle)
        ? "中坚寻访"
        : "常驻标准寻访";

    const rows = sec.split(/\n\|-/);
    for (const row of rows) {
      const tm = row.match(/(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2})\s*~\s*(?:<br\s*\/?>|\s)*(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2})/);
      if (!tm) continue;
      const startsAt = parseCnDateMs(tm[1]);
      const endsAt = parseCnDateMs(tm[2]);
      if (!endsAt || endsAt <= now) continue;
      if (startsAt && startsAt > now + 14 * 86400 * 1000) continue;

      const fileM = row.match(/\[\[文件:([^|\]]+)/);
      const fileName = fileM ? fileM[1].trim() : "";
      const linkMatches = Array.from(row.matchAll(/\[\[(?!文件:)([^|\]]+)(?:\|([^\]]+))?\]\]/g));
      let name = "";
      for (const lm of linkMatches) {
        const cand = (lm[2] || lm[1] || "").trim();
        if (cand && !/寻访规则|中坚获取规则/.test(cand)) {
          name = cand;
          break;
        }
      }
      if (!name && fileName) name = fileName.replace(/\.[a-z0-9]+$/i, "").trim();
      if (!name) continue;

      // 拆出包含 6 星干员的单元格（时间单元格之后的第一个单元格）
      const afterTime = row.slice(row.indexOf(tm[0]) + tm[0].length);
      const sixCell = afterTime.split(/\n\|/)[1] || afterTime;
      const ups = [];
      for (const cm of sixCell.matchAll(/\{\{干员头像\|([^|}\n]+)/g)) {
        const op = cm[1].trim();
        if (op && !ups.includes(op)) ups.push(op);
        if (ups.length >= 6) break;
      }

      pools.push({
        name,
        type: defaultType,
        startsAt,
        endsAt,
        cover: fileName ? `https://prts.wiki/index.php?title=Special:FilePath/${encodeURIComponent(fileName)}` : "",
        upCharacters: ups,
        source: "auto:ak"
      });
    }
  }
  return pools;
}

function fetchInfinityNikkiPools(now, gamesConfig = []) {
  const nikkiGame = (gamesConfig || []).find((g) => String(g.id || "").toLowerCase() === "maanikki");
  const baseDir = nikkiGame?.dir && fs.existsSync(nikkiGame.dir) ? nikkiGame.dir : "";
  if (!baseDir || !fs.existsSync(baseDir)) return [];

  let catPath = "";
  const activePath = path.join(baseDir, "data_overlay", "active.json");
  if (fs.existsSync(activePath)) {
    try {
      const act = JSON.parse(fs.readFileSync(activePath, "utf8"));
      const slot = String(act?.slot || "").trim();
      if (slot) {
        const p = path.join(baseDir, "data_overlay", "slots", slot, "resource", "data", "resonance_catalog.json");
        if (fs.existsSync(p)) catPath = p;
      }
    } catch {}
  }
  if (!catPath) {
    const fallback = path.join(baseDir, "resource", "data", "resonance_catalog.json");
    if (fs.existsSync(fallback)) catPath = fallback;
  }
  if (!catPath) return [];

  const cat = JSON.parse(fs.readFileSync(catPath, "utf8"));
  const outfits = cat?.outfits && typeof cat.outfits === "object" ? cat.outfits : {};
  const kindMap = { 5: "五星限定共鸣", 4: "四星限定共鸣", 3: "四星限时共鸣", 2: "限时共鸣" };
  const pools = [];

  for (const b of cat?.banners || []) {
    for (const run of b?.runs || []) {
      const startsAt = parseCnDateMs(run.start, false);
      const endsAt = parseCnDateMs(run.end, true);
      if (!endsAt || endsAt <= now) continue;
      if (startsAt && startsAt > now + 14 * 86400 * 1000) continue;
      const ups = (b.outfits || [])
        .map((oid) => outfits[String(oid)]?.name)
        .filter(Boolean);
      pools.push({
        name: String(b.name || "").trim(),
        type: kindMap[b.kind] || "限时共鸣",
        startsAt,
        endsAt,
        cover: "",
        upCharacters: ups,
        source: "auto:infinitynikki"
      });
    }
  }
  return pools;
}

async function fetchBandoriPools(now) {
  const url = "https://bestdori.com/api/gacha/all.5.json";
  const r = await fetch(url, { headers: { "User-Agent": "AstralQuest/1.3" }, signal: AbortSignal.timeout(12000) });
  if (!r.ok) throw new Error(`Bestdori HTTP ${r.status}`);
  const j = await r.json();
  const typeMap = {
    limited: "限定招募",
    dreamfes: "DreamFes 招募",
    kirafes: "KiraFes 招募",
    birthday: "生日招募",
    permanent: "当期招募",
    special: "特别招募"
  };
  const pools = [];
  for (const [id, g] of Object.entries(j || {})) {
    const name = String(g?.gachaName?.[3] || "").trim();
    const startsAt = Number(g?.publishedAt?.[3] || 0);
    const endsAt = Number(g?.closedAt?.[3] || 0);
    if (!name || !startsAt || !endsAt) continue;
    if (endsAt <= now || startsAt > now + 7 * 86400 * 1000) continue;
    if (endsAt - startsAt > 60 * 86400 * 1000) continue;
    const banner = g.bannerAssetBundleName ? `https://bestdori.com/assets/cn/homebanner_rip/${g.bannerAssetBundleName}.png` : "";
    pools.push({
      id: `bandori-${id}`,
      name,
      type: typeMap[g.type] || "当期招募",
      startsAt,
      endsAt,
      cover: banner,
      upCharacters: [],
      source: "auto:bandori"
    });
  }
  pools.sort((a, b) => (a.endsAt || 0) - (b.endsAt || 0));
  return pools;
}

export async function fetchAutoPoolsForGame(game, { gamesConfig = [], now = Date.now() } = {}) {
  const key = resolveAutoPoolProviderKey(game);
  if (!key) return { supported: false, key: "", pools: [] };
  if (key === "ys") return { supported: true, key, pools: await fetchYsPools(now) };
  if (key === "zzz") return { supported: true, key, pools: await fetchZzzPools(now) };
  if (key === "ww") return { supported: true, key, pools: await fetchWwPools(now) };
  if (key === "ak") return { supported: true, key, pools: await fetchAkPools(now) };
  if (key === "infinitynikki") return { supported: true, key, pools: fetchInfinityNikkiPools(now, gamesConfig) };
  if (key === "bandori") return { supported: true, key, pools: await fetchBandoriPools(now) };
  return { supported: false, key: "", pools: [] };
}

/**
 * 通用兜底：从某游戏当前进行中（或 14 天内将开）的活动日程里，自动识别扭蛋/招募/卡池投影到卡池区块。
 */
export function extractPoolsFromActivities(activities, now = Date.now()) {
  const out = [];
  for (const a of activities || []) {
    const endsAt = Number(a.endsAt || a.effectiveEnd || 0);
    const startsAt = Number(a.startsAt || 0);
    if (endsAt && endsAt <= now) continue;
    if (startsAt && startsAt > now + 14 * 86400 * 1000) continue;
    const kind = String(a.kind || "").trim();
    const name = String(a.name || "").trim();
    const isPoolKind = /扭蛋|卡池|招募|祈愿|唤取|调频|寻访|共鸣/.test(kind);
    const isPoolName = /特殊招募|选择招募|精选白金扭蛋|精选扭蛋|StepUp|附奖扭蛋|限定卡池|定向采购|军备提升|活动唤取|活动祈愿|限时共鸣/i.test(name);
    if (!isPoolKind && !isPoolName) continue;
    out.push({
      name,
      type: kind && kind !== "活动" ? kind : (/招募/.test(name) ? "限时招募" : /扭蛋/.test(name) ? "精选扭蛋" : "限定卡池"),
      startsAt,
      endsAt,
      cover: String(a.cover || "").trim(),
      upCharacters: [],
      source: "auto:activity"
    });
  }
  return out;
}
