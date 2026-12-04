import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const HOME = process.env.USERPROFILE || os.homedir();
export const STORAGE_REGISTRY_PATH = path.join(HOME, ".gemini", "azure-storage.json");

function normalizePathForCompare(p) {
  const resolved = path.resolve(String(p || ""));
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

export function isSubPath(parentDir, childDir) {
  const parent = normalizePathForCompare(parentDir);
  const child = normalizePathForCompare(childDir);
  if (parent === child) return false;
  const rel = path.relative(parent, child);
  return Boolean(rel) && !rel.startsWith("..") && !path.isAbsolute(rel);
}

export function readStorageRegistry(registryPath = STORAGE_REGISTRY_PATH) {
  try {
    if (!fs.existsSync(registryPath)) {
      return { version: 1, paths: {} };
    }
    const raw = fs.readFileSync(registryPath, "utf8");
    const parsed = raw.trim() ? JSON.parse(raw) : {};
    const paths = parsed && typeof parsed.paths === "object" && !Array.isArray(parsed.paths)
      ? { ...parsed.paths }
      : {};
    return {
      version: 1,
      paths,
      updatedAt: parsed.updatedAt || null
    };
  } catch {
    return { version: 1, paths: {} };
  }
}

export function writeStorageRegistry(registry, registryPath = STORAGE_REGISTRY_PATH) {
  fs.mkdirSync(path.dirname(registryPath), { recursive: true });
  const payload = {
    version: 1,
    paths: registry.paths || {},
    updatedAt: new Date().toISOString()
  };
  const tmp = `${registryPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), "utf8");
  fs.renameSync(tmp, registryPath);
  return payload;
}

export function resolvePluginDataDir(pluginKey, envVarName, defaultDir, registryPath = STORAGE_REGISTRY_PATH) {
  const envVal = envVarName ? String(process.env[envVarName] || "").trim() : "";
  if (envVal) {
    return path.resolve(envVal);
  }
  const reg = readStorageRegistry(registryPath);
  const custom = String(reg.paths?.[pluginKey] || "").trim();
  if (custom) {
    return path.resolve(custom);
  }
  return path.resolve(defaultDir);
}

export function measureDirStats(dirPath, opts = {}) {
  const maxEntries = opts.maxEntries || 50000;
  let files = 0;
  let bytes = 0;
  let truncated = false;
  if (!dirPath || !fs.existsSync(dirPath)) {
    return { exists: false, files: 0, bytes: 0, truncated: false };
  }
  const stack = [dirPath];
  while (stack.length > 0) {
    const cur = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (files >= maxEntries) {
        truncated = true;
        return { exists: true, files, bytes, truncated };
      }
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) {
        stack.push(full);
      } else if (ent.isFile()) {
        files += 1;
        try {
          bytes += fs.statSync(full).size;
        } catch {}
      }
    }
  }
  return { exists: true, files, bytes, truncated };
}

export function getStorageInfo(pluginKey, envVarName, defaultDir, registryPath = STORAGE_REGISTRY_PATH) {
  const envVal = envVarName ? String(process.env[envVarName] || "").trim() : "";
  const reg = readStorageRegistry(registryPath);
  const registryDir = String(reg.paths?.[pluginKey] || "").trim();
  const currentDir = resolvePluginDataDir(pluginKey, envVarName, defaultDir, registryPath);
  const resolvedDefault = path.resolve(defaultDir);
  const isCustom = normalizePathForCompare(currentDir) !== normalizePathForCompare(resolvedDefault);
  const stats = measureDirStats(currentDir);
  return {
    pluginKey,
    currentDir,
    defaultDir: resolvedDefault,
    registryDir: registryDir ? path.resolve(registryDir) : "",
    isCustom,
    overriddenByEnv: Boolean(envVal),
    envVarName: envVarName || "",
    registryPath,
    stats
  };
}

function copyDirRecursive(srcDir, dstDir, skipPatterns = []) {
  let copiedFiles = 0;
  let copiedBytes = 0;
  const skipped = [];
  fs.mkdirSync(dstDir, { recursive: true });

  const walk = (src, dst) => {
    fs.mkdirSync(dst, { recursive: true });
    const entries = fs.readdirSync(src, { withFileTypes: true });
    for (const ent of entries) {
      const name = ent.name;
      if (skipPatterns.some((rx) => rx.test(name))) {
        skipped.push(path.join(src, name));
        continue;
      }
      const srcFull = path.join(src, name);
      const dstFull = path.join(dst, name);
      if (ent.isDirectory()) {
        walk(srcFull, dstFull);
      } else if (ent.isFile()) {
        try {
          fs.copyFileSync(srcFull, dstFull);
          const st = fs.statSync(dstFull);
          copiedFiles += 1;
          copiedBytes += st.size;
        } catch (err) {
          // Transient lock files (e.g. browser/sqlite shm) should not corrupt copy unless critical
          throw new Error(`复制文件失败 (${srcFull}): ${err.message}`);
        }
      }
    }
  };

  walk(srcDir, dstDir);
  return { copiedFiles, copiedBytes, skipped };
}

function makeTimestampTag() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

export async function migratePluginDataDir({
  pluginKey,
  envVarName,
  defaultDir,
  targetDir,
  migrate = true,
  keepBackup = true,
  skipPatterns = [],
  registryPath = STORAGE_REGISTRY_PATH,
  beforeCopy = null,
  afterSwitch = null
}) {
  const rawTarget = String(targetDir || "").trim();
  if (!rawTarget) {
    throw new Error("目标存储路径不能为空");
  }
  if (!path.isAbsolute(rawTarget)) {
    throw new Error("目标存储路径必须是绝对路径（例如 D:\\AntigravityData\\soul-md）");
  }
  const resolvedTarget = path.resolve(rawTarget);
  const previousDir = resolvePluginDataDir(pluginKey, envVarName, defaultDir, registryPath);

  if (normalizePathForCompare(resolvedTarget) === normalizePathForCompare(previousDir)) {
    throw new Error("新路径与当前存储路径相同，无需迁移");
  }
  if (isSubPath(previousDir, resolvedTarget)) {
    throw new Error("新路径不能位于当前数据目录内部（会造成嵌套循环复制）");
  }
  if (isSubPath(resolvedTarget, previousDir)) {
    throw new Error("新路径不能是当前数据目录的父级目录");
  }

  if (typeof beforeCopy === "function") {
    await beforeCopy(previousDir, resolvedTarget);
  }

  let copiedFiles = 0;
  let copiedBytes = 0;
  let backupDir = "";
  let backupNote = "";

  if (migrate && fs.existsSync(previousDir)) {
    const res = copyDirRecursive(previousDir, resolvedTarget, skipPatterns);
    copiedFiles = res.copiedFiles;
    copiedBytes = res.copiedBytes;
  } else {
    fs.mkdirSync(resolvedTarget, { recursive: true });
  }

  // Update shared pointer registry atomically
  const reg = readStorageRegistry(registryPath);
  const resolvedDefault = path.resolve(defaultDir);
  if (normalizePathForCompare(resolvedTarget) === normalizePathForCompare(resolvedDefault)) {
    delete reg.paths[pluginKey];
  } else {
    reg.paths[pluginKey] = resolvedTarget;
  }
  writeStorageRegistry(reg, registryPath);

  // Rename old directory to .migrated-bak-* (reversible safety net)
  if (migrate && keepBackup && fs.existsSync(previousDir)) {
    const candidate = `${previousDir}.migrated-bak-${makeTimestampTag()}`;
    try {
      fs.renameSync(previousDir, candidate);
      backupDir = candidate;
    } catch (err) {
      backupNote = `数据已安全复制到新目录并生效，但旧目录因进程占用未能自动改名（${err.code || err.message}），已原样保留供手动清理。`;
    }
  }

  if (typeof afterSwitch === "function") {
    await afterSwitch(resolvedTarget, previousDir);
  }

  const envVal = envVarName ? String(process.env[envVarName] || "").trim() : "";
  return {
    ok: true,
    pluginKey,
    previousDir,
    currentDir: resolvedTarget,
    migrated: Boolean(migrate),
    copiedFiles,
    copiedBytes,
    backupDir,
    backupNote,
    overriddenByEnv: Boolean(envVal)
  };
}
