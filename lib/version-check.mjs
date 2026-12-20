import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { getGamesState, saveGamesState } from "./store.mjs";

const execFileAsync = promisify(execFile);

export function cleanDisplayVersion(v) {
  const s = String(v || "").trim();
  if (!s) return "";
  // 剥离 .NET PE ProductVersion 自带的 +7~40位 Git Commit Hash（如 1.0.0+1080d3e...）
  return s.replace(/\+[0-9a-f]{7,40}$/i, "").trim();
}

export function normalizeVersion(v) {
  if (!v) return "";
  const cleaned = String(v).trim().replace(/^v/i, "").split("+")[0].split("-")[0];
  return cleaned;
}

export function compareVersions(localVer, remoteVer) {
  const a = normalizeVersion(localVer);
  const b = normalizeVersion(remoteVer);
  if (!a || !b) return 0;
  const pa = a.split(".").map((n) => parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const va = pa[i] || 0;
    const vb = pb[i] || 0;
    if (va < vb) return -1;
    if (va > vb) return 1;
  }
  return 0;
}

/**
 * 探测本地脚本实际版本：优先 interface.json / version 文件 / Maa-PCR revision，再兜底读取 .exe PE 版本号。
 */
export async function detectLocalVersion(game) {
  if (!game?.dir || !fs.existsSync(game.dir)) return game?.localVersion || "";

  // 1. Maa-PCR 等带 package-manifest.json 的版本探测
  const pkgManifest = path.join(game.dir, "package-manifest.json");
  if (fs.existsSync(pkgManifest)) {
    try {
      const m = JSON.parse(fs.readFileSync(pkgManifest, "utf8"));
      const v = m?.update?.version || m?.version || m?.tag;
      if (v) return String(v);
    } catch {}
  }

  // 2. interface.json (MaaFramework 系列: MaaNikke, Maa-HBR 等，兼容根目录与 resource/ 子目录)
  for (const rel of ["interface.json", path.join("resource", "interface.json")]) {
    const ifacePath = path.join(game.dir, rel);
    if (!fs.existsSync(ifacePath)) continue;
    try {
      const j = JSON.parse(fs.readFileSync(ifacePath, "utf8"));
      if (j.version && !String(j.version).includes("alpha")) return cleanDisplayVersion(j.version);
    } catch {}
  }

  // 2.5 & 3. PyAppify (data/apps/<name>/app.json) 与根目录 VERSION / pyappify-files.json 联合探测
  // 若脚本已升级为根目录 PyInstaller 直出版（exe 不在 data/apps 下，或根目录存在 pyappify-files.json），优先取根目录版本，避免被残留的旧 data/apps/app.json 覆盖
  let pyappifyVer = "";
  const appsRoot = path.join(game.dir, "data", "apps");
  if (fs.existsSync(appsRoot)) {
    const appJsonCandidates = [];
    if (game.id) appJsonCandidates.push(path.join(appsRoot, game.id, "app.json"));
    try {
      for (const ent of fs.readdirSync(appsRoot, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        const p = path.join(appsRoot, ent.name, "app.json");
        if (!appJsonCandidates.includes(p)) appJsonCandidates.push(p);
      }
    } catch {}
    for (const appJsonPath of appJsonCandidates) {
      if (!fs.existsSync(appJsonPath)) continue;
      try {
        const j = JSON.parse(fs.readFileSync(appJsonPath, "utf8"));
        const v = j?.current_version || j?.app_starting_version || j?.version;
        if (v) {
          pyappifyVer = cleanDisplayVersion(v);
          break;
        }
      } catch {}
    }
  }

  let rootVer = "";
  for (const vf of ["version", "VERSION", "version.txt"]) {
    const p = path.join(game.dir, vf);
    if (fs.existsSync(p)) {
      try {
        const t = fs.readFileSync(p, "utf8").replace(/^\uFEFF/, "").trim().split(/\r?\n/)[0].trim();
        if (t && t.length <= 40) {
          rootVer = cleanDisplayVersion(t);
          break;
        }
      } catch {}
    }
  }
  if (!rootVer) {
    const pfPath = path.join(game.dir, "pyappify-files.json");
    if (fs.existsSync(pfPath)) {
      try {
        const pf = JSON.parse(fs.readFileSync(pfPath, "utf8"));
        if (pf?.version) rootVer = cleanDisplayVersion(pf.version);
      } catch {}
    }
  }

  const exeNorm = String(game.exe || "").replace(/\\/g, "/").toLowerCase();
  const usesLegacyAppsExe = exeNorm.startsWith("data/apps/");
  if (usesLegacyAppsExe) {
    if (pyappifyVer) return pyappifyVer;
    if (rootVer) return rootVer;
  } else {
    if (rootVer) return rootVer;
    if (pyappifyVer) return pyappifyVer;
  }

  // 4. 读取可执行文件 Windows PE VersionInfo（跳过通用解释器/Shell，避免把 python.exe 版本误当脚本版本）
  if (game.exe) {
    const exePath = path.join(game.dir, game.exe);
    const exeBase = path.basename(exePath).toLowerCase();
    const isGenericRuntime = /^(pythonw?|powershell|pwsh|cmd|node|wscript|cscript)\.exe$/i.test(exeBase);
    if (!isGenericRuntime && fs.existsSync(exePath)) {
      try {
        const ps = `(Get-Item -LiteralPath '${exePath.replace(/'/g, "''")}').VersionInfo.ProductVersion`;
        const { stdout } = await execFileAsync(
          "powershell.exe",
          ["-NoProfile", "-Command", ps],
          { timeout: 6000, windowsHide: true }
        );
        const v = cleanDisplayVersion(stdout);
        if (v) return v;
      } catch {}
    }
  }

  return cleanDisplayVersion(game.localVersion || "");
}

function decodeHtmlEntities(s) {
  return String(s || "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/<[^>]+>/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

async function fetchGithubLatestViaAtom(repo) {
  const url = `https://github.com/${repo}/releases.atom`;
  const res = await fetch(url, {
    headers: { "User-Agent": "AstralQuest-Antigravity-Plugin/1.0", Accept: "application/atom+xml, application/xml, text/xml" },
    signal: AbortSignal.timeout(12000)
  });
  if (!res.ok) throw new Error(`GitHub Atom HTTP ${res.status}`);
  const xml = await res.text();
  const entryMatch = xml.match(/<entry>([\s\S]*?)<\/entry>/);
  if (!entryMatch) throw new Error("Atom Feed 中未找到任何 Release");
  const entry = entryMatch[1];

  const hrefMatch = entry.match(/<link[^>]+href="([^"]+)"/);
  const htmlUrl = hrefMatch ? hrefMatch[1] : `https://github.com/${repo}/releases`;
  const tagFromUrl = htmlUrl.match(/\/releases\/tag\/([^/?#]+)/);
  const titleMatch = entry.match(/<title>([\s\S]*?)<\/title>/);
  const updMatch = entry.match(/<updated>([\s\S]*?)<\/updated>/);
  const contentMatch = entry.match(/<content[^>]*>([\s\S]*?)<\/content>/);

  const tag = tagFromUrl ? decodeURIComponent(tagFromUrl[1]) : (titleMatch ? titleMatch[1].trim() : "");
  const name = titleMatch ? decodeHtmlEntities(titleMatch[1]) : tag;
  const body = contentMatch ? decodeHtmlEntities(contentMatch[1]).slice(0, 1800) : "";

  return {
    tag,
    name,
    publishedAt: updMatch ? updMatch[1].trim() : "",
    htmlUrl,
    body,
    assets: [],
    via: "releases.atom"
  };
}

async function fetchGithubLatestRelease(repo, { includePrerelease = false } = {}) {
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "AstralQuest-Antigravity-Plugin/1.0"
  };
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || "";
  if (token) headers.Authorization = `Bearer ${token}`;

  const url = includePrerelease
    ? `https://api.github.com/repos/${repo}/releases?per_page=5`
    : `https://api.github.com/repos/${repo}/releases/latest`;

  try {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(10000) });
    if (res.status === 404 && !includePrerelease) {
      return fetchGithubLatestRelease(repo, { includePrerelease: true });
    }
    if (res.status === 403 || res.status === 429) {
      // 触发 GitHub REST API 匿名限流时，自动无缝回退到免限流的 releases.atom
      return await fetchGithubLatestViaAtom(repo);
    }
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`GitHub API ${res.status}: ${text.slice(0, 120)}`);
    }
    const data = await res.json();
    const rel = Array.isArray(data) ? data[0] : data;
    if (!rel) throw new Error("未找到任何 Release");

    return {
      tag: String(rel.tag_name || ""),
      name: String(rel.name || rel.tag_name || ""),
      publishedAt: String(rel.published_at || ""),
      htmlUrl: String(rel.html_url || `https://github.com/${repo}/releases`),
      body: String(rel.body || "").slice(0, 1800),
      assets: Array.isArray(rel.assets)
        ? rel.assets.slice(0, 8).map((a) => ({
            name: a.name,
            size: a.size,
            url: a.browser_download_url
          }))
        : []
    };
  } catch (err) {
    // 网络或 REST API 异常时尝试 Atom 兜底
    try {
      return await fetchGithubLatestViaAtom(repo);
    } catch {
      throw err;
    }
  }
}

export async function checkGameUpdate(gameId) {
  const st = getGamesState();
  const game = (st.games || []).find((g) => g.id === gameId);
  if (!game) throw new Error(`未找到游戏配置: ${gameId}`);

  const localVer = await detectLocalVersion(game);
  if (localVer) game.localVersion = localVer;

  if (!game.github) {
    game.lastCheckedAt = Date.now();
    game.checkError = "未配置 GitHub 仓库";
    saveGamesState(st);
    return { id: game.id, name: game.name, localVersion: game.localVersion, skipped: true, reason: "未配置 GitHub 仓库" };
  }

  try {
    const rel = await fetchGithubLatestRelease(game.github);
    game.latestVersion = rel.tag;
    game.latestReleaseUrl = rel.htmlUrl;
    game.latestReleaseNotes = rel.body;
    game.latestPublishedAt = rel.publishedAt;
    game.latestAssets = rel.assets;
    game.hasUpdate = compareVersions(game.localVersion, rel.tag) < 0;
    game.checkError = "";
    game.lastCheckedAt = Date.now();
    saveGamesState(st);
    return {
      id: game.id,
      name: game.name,
      github: game.github,
      localVersion: game.localVersion,
      latestVersion: rel.tag,
      hasUpdate: game.hasUpdate,
      publishedAt: rel.publishedAt,
      htmlUrl: rel.htmlUrl
    };
  } catch (err) {
    game.checkError = err?.message || String(err);
    game.lastCheckedAt = Date.now();
    saveGamesState(st);
    return {
      id: game.id,
      name: game.name,
      github: game.github,
      localVersion: game.localVersion,
      error: game.checkError
    };
  }
}

export async function checkAllGamesUpdates() {
  const st = getGamesState();
  const ids = (st.games || []).map((g) => g.id);
  const results = [];
  for (const id of ids) {
    results.push(await checkGameUpdate(id));
  }
  return results;
}
