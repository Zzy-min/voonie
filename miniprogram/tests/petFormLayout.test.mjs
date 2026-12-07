import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

for (const [file, rowClass] of [["pages/pet/index.wxml", "composer"], ["components/pet-chat-drawer/index.wxml", "chat-input-bar"]]) {
  test(`${file} keeps the native form controls in a real view layout row`, () => {
    const wxml = fs.readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    const form = wxml.match(/<form\b([^>]*)>([\s\S]*?)<\/form>/);
    assert.ok(form, "Native form still supplies the final committed input value");
    assert.match(form[1], /bindsubmit="onSend"/);
    assert.doesNotMatch(form[1], new RegExp(`class="${rowClass}"`));
    assert.match(form[2], new RegExp(`^\\s*<view class="${rowClass}">`));
    assert.match(form[2], /<input\b[\s\S]*?name="message"/);
    assert.match(form[2], /form-type="submit"/);
    assert.match(form[2], /<\/view>\s*$/);
  });
}
