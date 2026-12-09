import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// 隔离临时数据目录，绝不触碰真实用户数据
const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sq-cruise-exclude-test-"));
process.env.SWEETQUEST_DATA_DIR = tmpDataDir;

const store = await import("../lib/store.mjs");
const { savePlan, checkPlanConflicts } = await import("../lib/pipelines.mjs");
const { questRunner } = await import("../lib/runner.mjs");

const GAMES = [
  { id: "gameA", name: "游戏 A", inputMode: "desktop" },
  { id: "gameB", name: "游戏 B", inputMode: "desktop" },
  { id: "gameC", name: "游戏 C", inputMode: "adb" }
];

function writeGamesState(games) {
  store.saveGamesState({ version: 1, updatedAt: Date.now(), games });
}

function writePipelineState({ order, disabled }) {
  store.savePipelineState({
    version: 1,
    updatedAt: Date.now(),
    order,
    disabled,
    notifyOnComplete: true,
    notifyOnError: true,
    continueOnError: true
  });
}

function makePlan(overrides = {}) {
  return {
    id: `plan_test_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    name: "测试方案",
    stages: [
      { id: "st_1", name: "阶段 1", gameIds: ["gameA", "gameB"] },
      { id: "st_2", name: "阶段 2", gameIds: ["gameC"] }
    ],
    ...overrides
  };
}

test("checkPlanConflicts: disabledGameIds 跳过冲突检测", () => {
  const plan = makePlan();
  // gameA 与 gameB 同阶段且均为 desktop 前台脚本 -> 应有并行冲突警告
  const base = checkPlanConflicts(plan, GAMES);
  assert.equal(base.ok, true);
  assert.ok(base.issues.some((i) => /并行/.test(i.message)));

  // 跳过 gameB 后不再冲突
  const skipPlan = makePlan({ disabledGameIds: ["gameB"] });
  const r = checkPlanConflicts(skipPlan, GAMES);
  assert.equal(r.ok, true, JSON.stringify(r.issues));
  assert.equal(r.issues.length, 0);
});

test("checkPlanConflicts: 全部跳过时报错", () => {
  const plan = makePlan({ disabledGameIds: ["gameA", "gameB", "gameC"] });
  const r = checkPlanConflicts(plan, GAMES);
  assert.equal(r.ok, false);
  const err = r.issues.find((i) => i.level === "error");
  assert.ok(err);
  assert.equal(err.stageIndex, -1);
  assert.match(err.message, /全部设为跳过/);
});

test("savePlan: disabledGameIds 归一化与保留", () => {
  const created = savePlan({
    name: "禁用测试",
    disabledGameIds: ["gameA", "gameA", " gameB ", "", null],
    stages: [{ id: "st_1", name: "阶段 1", gameIds: ["gameA", "gameB"] }]
  }).plan;
  assert.deepEqual(created.disabledGameIds, ["gameA", "gameB"]);

  // 未传 disabledGameIds 时保留原值
  const updated = savePlan({ id: created.id, name: "禁用测试-改名" }).plan;
  assert.deepEqual(updated.disabledGameIds, ["gameA", "gameB"]);

  // 显式传入空数组则清空
  const cleared = savePlan({ id: created.id, name: "禁用测试-清空", disabledGameIds: [] }).plan;
  assert.deepEqual(cleared.disabledGameIds, []);
});

test("startPipeline: excludeIds 过滤与空队列报错", async () => {
  writeGamesState(GAMES);
  writePipelineState({ order: ["gameA", "gameB"], disabled: [] });

  const calls = [];
  const orig = questRunner._startStages;
  questRunner._startStages = function (stages, opts) {
    calls.push({ stages, opts });
    return { stubbed: true };
  };
  try {
    // gameC 不在 pipe.order 中（模拟新导入脚本），应被追加到末尾
    await questRunner.startPipeline();
    assert.deepEqual(
      calls.at(-1).stages.flatMap((s) => s.games.map((g) => g.id)),
      ["gameA", "gameB", "gameC"]
    );

    // excludeIds 过滤
    await questRunner.startPipeline(null, { excludeIds: ["gameB"] });
    assert.deepEqual(
      calls.at(-1).stages.flatMap((s) => s.games.map((g) => g.id)),
      ["gameA", "gameC"]
    );

    // 旧式 customIds 仍兼容
    await questRunner.startPipeline(["gameB"]);
    assert.deepEqual(
      calls.at(-1).stages.flatMap((s) => s.games.map((g) => g.id)),
      ["gameB"]
    );

    // pipe.disabled 过滤
    writePipelineState({ order: ["gameA", "gameB"], disabled: ["gameA"] });
    await questRunner.startPipeline();
    assert.deepEqual(
      calls.at(-1).stages.flatMap((s) => s.games.map((g) => g.id)),
      ["gameB", "gameC"]
    );

    // 全部被跳过 -> 报错
    await assert.rejects(
      () => questRunner.startPipeline(null, { excludeIds: ["gameA", "gameB", "gameC"] }),
      (err) => {
        assert.match(err.message, /没有已启用的游戏/);
        return true;
      }
    );
    assert.equal(calls.length, 4);
  } finally {
    questRunner._startStages = orig;
  }
});

test("startPlan: disabledGameIds 与 excludeIds 合并跳过", async () => {
  writeGamesState(GAMES);
  const calls = [];
  const orig = questRunner._startStages;
  questRunner._startStages = function (stages, opts) {
    calls.push({ stages, opts });
    return { stubbed: true };
  };
  try {
    const plan = makePlan({ disabledGameIds: ["gameB"] });
    await questRunner.startPlan(plan);
    assert.deepEqual(
      calls.at(-1).stages.map((s) => [s.name, ...s.games.map((g) => g.id)]),
      [["阶段 1", "gameA"], ["阶段 2", "gameC"]]
    );

    // excludeIds 与 disabledGameIds 合并
    await questRunner.startPlan(plan, { excludeIds: ["gameC"] });
    assert.deepEqual(
      calls.at(-1).stages.map((s) => [s.name, ...s.games.map((g) => g.id)]),
      [["阶段 1", "gameA"]]
    );

    // 全部被跳过 -> 友好报错（含方案名）
    await assert.rejects(
      () => questRunner.startPlan(plan, { excludeIds: ["gameA", "gameC"] }),
      (err) => {
        assert.match(err.message, /测试方案/);
        assert.match(err.message, /跳过/);
        return true;
      }
    );

    // startStageIndex 指向被全部跳过的尾部阶段 -> 报错
    await assert.rejects(
      () => questRunner.startPlan(plan, { startStageIndex: 1, excludeIds: ["gameC"] }),
      /没有已启用的脚本步骤/
    );
    assert.equal(calls.length, 2);
  } finally {
    questRunner._startStages = orig;
  }
});

test.after(() => {
  try {
    fs.rmSync(tmpDataDir, { recursive: true, force: true });
  } catch {}
});
