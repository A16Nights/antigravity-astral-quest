import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {
  resolvePluginDataDir,
  getStorageInfo,
  migratePluginDataDir,
  readStorageRegistry
} from "../lib/storage-path.mjs";

test("storage-path: default -> custom registry -> env override -> migrate & backup -> reset", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "az-storage-test-"));
  const registryPath = path.join(root, "azure-storage.json");
  const defaultDir = path.join(root, "default-soul");
  const customDir = path.join(root, "custom-soul");

  fs.mkdirSync(path.join(defaultDir, "cards"), { recursive: true });
  fs.writeFileSync(path.join(defaultDir, "cards", "yui.md"), "# 小仓唯\n", "utf8");
  fs.writeFileSync(path.join(defaultDir, "config.json"), '{"defaultCard":"yui"}', "utf8");

  try {
    // 1. 默认解析
    const r0 = resolvePluginDataDir("soul-md", "TEST_SOUL_STORAGE_ENV", defaultDir, registryPath);
    assert.equal(r0, path.resolve(defaultDir));

    // 2. 禁止嵌套子目录
    await assert.rejects(
      () =>
        migratePluginDataDir({
          pluginKey: "soul-md",
          envVarName: "TEST_SOUL_STORAGE_ENV",
          defaultDir,
          targetDir: path.join(defaultDir, "sub"),
          registryPath
        }),
      /不能位于当前数据目录内部/
    );

    // 3. 迁移拷贝 + 指针切换 + 旧目录留备份
    let switchedTo = "";
    const res = await migratePluginDataDir({
      pluginKey: "soul-md",
      envVarName: "TEST_SOUL_STORAGE_ENV",
      defaultDir,
      targetDir: customDir,
      migrate: true,
      registryPath,
      afterSwitch: (newDir) => {
        switchedTo = newDir;
      }
    });
    assert.equal(res.ok, true);
    assert.equal(res.copiedFiles, 2);
    assert.equal(switchedTo, path.resolve(customDir));
    assert.equal(fs.existsSync(path.join(customDir, "cards", "yui.md")), true);
    assert.equal(Boolean(res.backupDir && fs.existsSync(res.backupDir)), true);

    const reg = readStorageRegistry(registryPath);
    assert.equal(reg.paths["soul-md"], path.resolve(customDir));

    const info = getStorageInfo("soul-md", "TEST_SOUL_STORAGE_ENV", defaultDir, registryPath);
    assert.equal(info.isCustom, true);
    assert.equal(info.stats.files, 2);

    // 4. 环境变量优先
    process.env.TEST_SOUL_STORAGE_ENV = path.join(root, "env-dir");
    const rEnv = resolvePluginDataDir("soul-md", "TEST_SOUL_STORAGE_ENV", defaultDir, registryPath);
    assert.equal(rEnv, path.resolve(path.join(root, "env-dir")));
    delete process.env.TEST_SOUL_STORAGE_ENV;

    // 5. 恢复默认
    const resetRes = await migratePluginDataDir({
      pluginKey: "soul-md",
      envVarName: "TEST_SOUL_STORAGE_ENV",
      defaultDir,
      targetDir: defaultDir,
      migrate: false,
      registryPath
    });
    assert.equal(resetRes.ok, true);
    assert.equal(readStorageRegistry(registryPath).paths["soul-md"], undefined);
  } finally {
    delete process.env.TEST_SOUL_STORAGE_ENV;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
