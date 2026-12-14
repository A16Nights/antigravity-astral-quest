import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { scoreConversationTitleForScope } from "../lib/agy-bridge.mjs";

const labels = ["脚本更新专席", "批量更新", "更新脚本"];
const score = title => scoreConversationTitleForScope(title, "scriptUpdate", labels);

test("脚本更新优先认领专席，兼容单款和批量更新旧标题", () => {
  const dedicated = score("[星辉委托板] 脚本更新专席");
  for (const title of ["更新脚本: MAA", "批量更新 3 款脚本"]) {
    const legacy = score(title);
    assert.ok(legacy > 0 && legacy < dedicated, title);
  }
  assert.equal(score("批量更新 3 款游戏"), 0);
});

test("其他业务标题即使含脚本更新关键词也不认领", () => {
  for (const title of ["[星辉委托板] 每日活动日报总结", "查询活动公告: 原神", "[干预] MAA",
    "[异常排查] MAA", "[异常专席] MAA", "日常任务完成总结汇报"]) {
    assert.equal(score(title), 0, title);
    assert.equal(score(`${title} · 脚本更新专席`), 0, title);
  }
});

test("单款更新和一键全更派发到同一脚本更新固定会话", () => {
  const src = readFileSync(new URL("../sidecars/board/app.js", import.meta.url), "utf8");
  for (const name of ["askAgyUpdate", "askAgyUpdateAll"]) {
    const body = src.split(`window.${name} =`)[1]?.split(/\r?\n};/)[0];
    const call = body?.match(/dispatchAgyTask\(\{([\s\S]*?)\}\);/)?.[1];
    assert.ok(call, name);
    assert.match(call, /sessionKey:\s*"update:all"/, name);
    assert.match(call, /sessionScope:\s*"scriptUpdate"/, name);
  }
});
