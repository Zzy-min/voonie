import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { createConversationStore } = require("../utils/petConversation.js");
const { normalizeChatInput } = require("../utils/chatInput.js");

function storage() {
  const data = new Map();
  return { getStorageSync: (key) => structuredClone(data.get(key)), setStorageSync: (key, value) => data.set(key, structuredClone(value)) };
}

test("screenshot phrases display as emoji even when loaded from existing messages", () => {
  const wx = storage();
  const old = [
    { id: "one", role: "user", content: "你可以主动一点吗[害羞]", status: "sent" },
    { id: "two", role: "user", content: "你可以讲一下你最近的经历吗[皱眉]", status: "sent" },
  ];
  wx.setStorageSync("voling_pet_chat:a", old);
  const store = createConversationStore(wx, () => "a", async () => ({ reply: "收到" }));
  const state = store.sync();
  assert.equal(state.messages[0].content, "你可以主动一点吗☺️");
  assert.equal(state.messages[1].content, "你可以讲一下你最近的经历吗😟");
  assert.deepEqual(wx.getStorageSync("voling_pet_chat:a"), old);
});

test("direct shared sends normalize keyboard labels before pending display and API submission", async () => {
  const wx = storage(); let finish, wire;
  const store = createConversationStore(wx, () => "a", (text) => { wire = text; return new Promise((resolve) => { finish = resolve; }); });
  const sending = store.send("你可以主动一点吗[害羞][皱眉]");
  try {
    assert.equal(wire, "你可以主动一点吗☺️😟");
    assert.equal(store.sync().messages.at(-1).content, wire);
    assert.equal(store.sync().loading, true);
  } finally {
    finish({ reply: "好[微笑]" }); await sending;
  }
  assert.equal(store.sync().messages.at(-1).content, "好🙂");
});

test("old face labels are rendered and normalized in request history without rewriting originals", async () => {
  const wx = storage(); let history;
  wx.setStorageSync("voling_pet_chat:a", [{ id: "one", role: "user", content: "今天[害羞]", status: "sent" }]);
  const store = createConversationStore(wx, () => "a", async (_text, opts) => { history = opts.history; return { reply: "嗯" }; });
  await store.send("后来呢");
  assert.equal(history[0].content, "今天☺️");
  assert.equal(wx.getStorageSync("voling_pet_chat:a")[0].content, "今天[害羞]");
});

test("current keyboard faces include screenshot variants and preserve literal brackets", () => {
  assert.equal(normalizeChatInput("[害羞][皱眉][苦涩][脸红][普通文字]").inputValue, "☺️😟🥲😳[普通文字]");
});

test("chat page offers the system keyboard without an extra app emoji button", () => {
  const wxml = fs.readFileSync(new URL("../pages/pet/index.wxml", import.meta.url), "utf8");
  assert.doesNotMatch(wxml, /emoji-toggle|emoji-grid|onToggleEmoji/);
});
