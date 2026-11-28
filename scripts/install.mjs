import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { importFromLegacyDsh, DATA_DIR, LEGACY_DSH_ADG_DIR } from "../lib/store.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC_ROOT = path.resolve(__dirname, "..");
const DEST_ROOT = path.join(os.homedir(), ".gemini", "config", "plugins", "sweetquest");

const SKIP_DIRS = new Set([".git", "node_modules", ".tmp"]);

function copyRecursive(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      copyRecursive(s, d);
    } else if (entry.isFile()) {
      fs.copyFileSync(s, d);
    }
  }
}

console.log(`[sweetquest] 同步插件到: ${DEST_ROOT}`);
copyRecursive(SRC_ROOT, DEST_ROOT);
console.log("[sweetquest] 插件文件同步完成");

const report = importFromLegacyDsh({ overwrite: false });

// 顺手单向迁移旧库已缓存的活动/版本封面图片，离线也能秒开
const legacyImgDir = path.join(LEGACY_DSH_ADG_DIR, "games", "images");
const dstImgDir = path.join(DATA_DIR, "images");
let copiedImages = 0;
if (fs.existsSync(legacyImgDir)) {
  fs.mkdirSync(dstImgDir, { recursive: true });
  for (const f of fs.readdirSync(legacyImgDir)) {
    const sf = path.join(legacyImgDir, f);
    const df = path.join(dstImgDir, f);
    if (!fs.existsSync(df) && fs.statSync(sf).isFile()) {
      fs.copyFileSync(sf, df);
      copiedImages += 1;
    }
  }
}

console.log(`[sweetquest] 独立数据目录: ${DATA_DIR}`);
console.log("[sweetquest] 旧配置单向导入结果:", JSON.stringify({ ...report, copiedImages }));
