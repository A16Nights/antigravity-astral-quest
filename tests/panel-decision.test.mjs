import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const dir = new URL("../sidecars/board/", import.meta.url);
const html = fs.readFileSync(new URL("index.html", dir), "utf8");

test("panel actions await in-frame decisions", () => {
  const files = fs.readdirSync(dir).filter(name => name === "index.html" || name.endsWith(".js"));
  const sources = files.map(name => fs.readFileSync(new URL(name, dir), "utf8")).join("\n");
  assert.doesNotMatch(sources, /\b(?:confirm|prompt)\s*\(/);
  assert.equal(sources.match(/await window\.askPanel\(/g)?.length, 9);
});

test("cancel and Escape never reuse a previous confirmation", async () => {
  const window = {};
  const input = { focus() {}, select() {} };
  const message = {}, cancel = { focus() {} }, ok = {};
  const dialog = {
    querySelector: name => name === "p" ? message : input,
    querySelectorAll: () => [cancel, ok],
    showModal() { this.open = true; },
    close(value) {
      this.open = false;
      if (value !== undefined) this.returnValue = value;
      this.onclose();
    }
  };
  const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].find(m => m[1].includes("window.askPanel ="))[1];
  vm.runInNewContext(script, { window, document: { getElementById: () => dialog } });
  const first = window.askPanel("<title>");
  assert.equal(message.textContent, "<title>");
  assert.equal(await window.askPanel("duplicate"), false);
  ok.onclick();
  assert.equal(await first, true);
  const escape = window.askPanel("second");
  dialog.close();
  assert.equal(await escape, false);
  const cancelled = window.askPanel("third");
  cancel.onclick();
  assert.equal(await cancelled, false);
});
