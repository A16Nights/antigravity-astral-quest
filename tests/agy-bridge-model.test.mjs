import test from "node:test";
import assert from "node:assert/strict";
import {
  resolveCascadeModelOrAlias,
  buildCascadeConfigForModel
} from "../lib/agy-bridge.mjs";

const MODELS = [
  {
    id: "gemini-2.5-pro",
    label: "Gemini 2.5 Pro",
    modelOrAlias: { model: "MODEL_GEMINI_2_5_PRO" }
  },
  {
    id: "custom-glm",
    label: "GLM 4.6",
    modelOrAlias: { alias: "glm-4.6" }
  },
  {
    id: "no-moa",
    label: "No ModelOrAlias",
    modelOrAlias: null
  }
];

test("resolveCascadeModelOrAlias: 按 modelId 命中", () => {
  const r = resolveCascadeModelOrAlias("custom-glm", MODELS);
  assert.deepEqual(r, { alias: "glm-4.6" });
});

test("resolveCascadeModelOrAlias: 按枚举值 model 命中", () => {
  const r = resolveCascadeModelOrAlias("MODEL_GEMINI_2_5_PRO", MODELS);
  assert.deepEqual(r, { model: "MODEL_GEMINI_2_5_PRO" });
});

test("resolveCascadeModelOrAlias: 按 alias 命中", () => {
  const r = resolveCascadeModelOrAlias("glm-4.6", MODELS);
  assert.deepEqual(r, { alias: "glm-4.6" });
});

test("resolveCascadeModelOrAlias: 按 label 命中", () => {
  const r = resolveCascadeModelOrAlias("GLM 4.6", MODELS);
  assert.deepEqual(r, { alias: "glm-4.6" });
});

test("resolveCascadeModelOrAlias: 对象入参规范化为浅拷贝", () => {
  const input = { model: " MODEL_X ", alias: "  ", extra: 1 };
  const r = resolveCascadeModelOrAlias(input, MODELS);
  assert.deepEqual(r, { model: "MODEL_X" });
  assert.notEqual(r, input);
  assert.equal(input.model, " MODEL_X ");
});

test("resolveCascadeModelOrAlias: 对象入参含 alias", () => {
  assert.deepEqual(resolveCascadeModelOrAlias({ alias: "y" }, MODELS), { alias: "y" });
});

test("resolveCascadeModelOrAlias: 对象入参无效返回 null", () => {
  assert.equal(resolveCascadeModelOrAlias({}, MODELS), null);
  assert.equal(resolveCascadeModelOrAlias({ model: "", alias: "" }, MODELS), null);
});

test("resolveCascadeModelOrAlias: MODEL_ 前缀兜底", () => {
  assert.deepEqual(resolveCascadeModelOrAlias("MODEL_UNKNOWN", MODELS), { model: "MODEL_UNKNOWN" });
  assert.deepEqual(resolveCascadeModelOrAlias("model_unknown", []), { model: "model_unknown" });
});

test("resolveCascadeModelOrAlias: 命中条目但 modelOrAlias 无效不兜底 MODEL_", () => {
  // no-moa 命中 id 但无 modelOrAlias，且 ref 不满足 MODEL_ 前缀
  assert.equal(resolveCascadeModelOrAlias("no-moa", MODELS), null);
});

test("resolveCascadeModelOrAlias: 命中条目 modelOrAlias 无效但满足 MODEL_ 兜底", () => {
  const models = [{ id: "MODEL_ONLY", label: "x", modelOrAlias: null }];
  assert.deepEqual(resolveCascadeModelOrAlias("MODEL_ONLY", models), { model: "MODEL_ONLY" });
});

test("resolveCascadeModelOrAlias: 未知名称 / 空值返回 null", () => {
  assert.equal(resolveCascadeModelOrAlias("不存在的模型", MODELS), null);
  assert.equal(resolveCascadeModelOrAlias("", MODELS), null);
  assert.equal(resolveCascadeModelOrAlias("   ", MODELS), null);
  assert.equal(resolveCascadeModelOrAlias(null, MODELS), null);
  assert.equal(resolveCascadeModelOrAlias(undefined, MODELS), null);
});

test("resolveCascadeModelOrAlias: models 参数缺省/非数组", () => {
  assert.equal(resolveCascadeModelOrAlias("custom-glm"), null);
  assert.equal(resolveCascadeModelOrAlias("custom-glm", null), null);
  assert.deepEqual(resolveCascadeModelOrAlias("MODEL_A"), { model: "MODEL_A" });
});

test("resolveCascadeModelOrAlias: 返回浅拷贝不污染原 models", () => {
  const r = resolveCascadeModelOrAlias("gemini-2.5-pro", MODELS);
  r.model = "changed";
  assert.equal(MODELS[0].modelOrAlias.model, "MODEL_GEMINI_2_5_PRO");
});

test("buildCascadeConfigForModel: 有效 model / alias", () => {
  assert.deepEqual(buildCascadeConfigForModel({ model: "M" }), {
    plannerConfig: { requestedModel: { model: "M" } }
  });
  assert.deepEqual(buildCascadeConfigForModel({ alias: "A" }), {
    plannerConfig: { requestedModel: { alias: "A" } }
  });
  assert.deepEqual(buildCascadeConfigForModel({ model: "M", alias: "A" }), {
    plannerConfig: { requestedModel: { model: "M", alias: "A" } }
  });
});

test("buildCascadeConfigForModel: 同时含 model 与 alias 均保留", () => {
  assert.deepEqual(buildCascadeConfigForModel({ model: " M ", alias: " A " }), {
    plannerConfig: { requestedModel: { model: "M", alias: "A" } }
  });
});

test("buildCascadeConfigForModel: 无效入参返回 undefined", () => {
  assert.equal(buildCascadeConfigForModel(null), undefined);
  assert.equal(buildCascadeConfigForModel(undefined), undefined);
  assert.equal(buildCascadeConfigForModel({}), undefined);
  assert.equal(buildCascadeConfigForModel({ model: "", alias: "  " }), undefined);
  assert.equal(buildCascadeConfigForModel("MODEL_X"), undefined);
});

test("buildCascadeConfigForModel: 不污染入参对象", () => {
  const input = { model: "M", extra: 1 };
  const cfg = buildCascadeConfigForModel(input);
  cfg.plannerConfig.requestedModel.model = "changed";
  assert.equal(input.model, "M");
  assert.equal("extra" in cfg.plannerConfig.requestedModel, false);
});
