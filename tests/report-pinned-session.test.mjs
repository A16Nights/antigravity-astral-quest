import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { findMatchingExistingConversation, scoreConversationTitleForScope } from "../lib/agy-bridge.mjs";

const personal = ["每日活动日报总结", "每日活动日报"];
const groupA = ["QQ群活动日报(测试群A)", "QQ群活动日报(12345)", "测试群A", "12345"];

test("个人日报认领带日期旧标题和固定新标题，排除群日报", () => {
  const score = title => scoreConversationTitleForScope(title, "report", personal);
  assert.ok(score("每日活动日报总结 (2026-12-12)") > 0);
  assert.ok(score("[星辉委托板] 每日活动日报总结") > 0);
  assert.equal(score("QQ群活动日报(测试群) (2026-12-12)"), 0);
  assert.equal(score("QQ群活动日报(每日活动日报总结)"), 0);
});

test("群日报只匹配完整群名或群号", () => {
  const score = title => scoreConversationTitleForScope(title, "report", groupA);
  assert.ok(score("QQ群活动日报(测试群A) (2026-12-12)") > 0);
  assert.ok(score("[星辉委托板] QQ群活动日报(12345)") > 0);
  for (const other of ["测试群B", "测试群AB", "123456"]) {
    assert.equal(score(`QQ群活动日报(${other}) (2026-12-12)`), 0);
  }
  assert.equal(score("每日活动日报总结 (2026-12-12)"), 0);
});

test("历史认领不会将括号内的群名扩展为通用标签", async () => {
  const hit = await findMatchingExistingConversation(null, { scope: "report", labels: groupA }, [
    { id: "b", annotations: { title: "QQ群活动日报(测试群B)" } },
    { id: "a", annotations: { title: "QQ群活动日报(测试群A) (2026-12-12)" } }
  ]);
  assert.equal(hit?.conversationId, "a");
});

test("个人和群日报派发均使用稳定的固定会话键", () => {
  const src = readFileSync(new URL("../lib/report.mjs", import.meta.url), "utf8");
  const calls = [...src.matchAll(/dispatchToAntigravity\(\{([\s\S]*?)\n\s*\}\);/g)].map(m => m[1]);
  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.match(call, /sessionScope:\s*"report"/);
    assert.doesNotMatch(call, /todayKey/);
  }
  assert.match(calls.find(c => c.includes("每日活动日报总结")), /sessionKey:\s*"report:personal"/);
  assert.match(calls.find(c => c.includes("QQ群活动日报")), /sessionKey:\s*`report:group:\$\{String\(gid\)\}`/);
});
