import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

for (const [path, className] of [["pages/pet/index.wxml", "send-button"], ["components/pet-chat-drawer/index.wxml", "send-btn"]]) {
  test(`${path} lets a view allocate send width independently of native button defaults`, () => {
    const wxml = fs.readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
    const slot = wxml.match(new RegExp(`<view class="${className}[^\"]*">([\\s\\S]*?)<\\/view>`));
    assert.ok(slot, "The fixed-width flex item must be a view, not a native button");
    assert.match(slot[1], /<button\b[^>]*form-type="submit"/);
    assert.match(slot[1], /position:absolute/);
    assert.match(slot[1], /width:100%;height:100%/);
    assert.match(slot[1], /opacity:0/);
    assert.match(slot[1], /aria-label="发送消息"/);
  });
}
