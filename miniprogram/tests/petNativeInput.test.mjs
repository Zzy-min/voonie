import assert from "node:assert/strict";
import test from "node:test";
import { loadMiniProgram } from "./helpers/loadMiniProgram.mjs";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { normalizeChatInput } = require("../utils/chatInput.js");
const { cancelChatScroll } = require("../utils/chatScroll.js");

function makePage(options = {}) {
  const ticks = [];
  const storage = new Map();
  const page = loadMiniProgram("pages/pet/index.ts", {
    wx: {
      nextTick: (fn) => ticks.push(fn), showShareMenu() {}, showToast() {},
      getStorageSync: (key) => storage.get(key),
      setStorageSync: (key, value) => storage.set(key, structuredClone(value)),
    },
    api: { getSessionScope: () => "native-input-test", chatWithPet: options.sender || (async () => ({ reply: "收到" })) },
    app: options.app || { globalData: { currentUser: { id: "native-input-test" } }, initSession: options.initSession || (async () => {}) },
  });
  const original = page.setData.bind(page);
  page.setData = (values, callback) => { original(values); callback?.(); };
  return { page, ticks };
}

for (const value of ["🙂", "今天很开心🥹", "我想静一静👨‍👩‍👧‍👦❤️", "👍🏽收到", "今天[微笑][捂脸]"]) {
  for (const source of ["confirm", "form"]) {
    test(`native ${source} final value preserves emoji: ${value}`, async () => {
      const { page } = makePage(); let sent;
      page.setData({ inputValue: "上一次的文字" });
      page.sendMessage = async (text) => { sent = text; };
      await page.onSend({ detail: { value: source === "confirm" ? value : { message: value } } });
      assert.equal(sent, value === "今天[微笑][捂脸]" ? "今天🙂🤦" : value);
      assert.equal(page.data.inputValue, "");
    });
  }
}

test("system-keyboard face labels become emoji in the input and return value", () => {
  const { page } = makePage();
  const value = "今天[微笑][捂脸]";
  const result = page.onInput({ detail: { value, cursor: value.length } });
  assert.equal(page.data.inputValue, "今天🙂🤦");
  assert.equal(page.data.inputCursor, "今天🙂🤦".length);
  assert.equal(result, "今天🙂🤦");
  page.onInput({ detail: { value: "[普通文字]🙂", cursor: 6 } });
  assert.equal(page.data.inputValue, "[普通文字]🙂");
});

test("an empty native submission cannot accidentally resend a stale draft", async () => {
  const { page } = makePage(); let sent = false;
  page.setData({ inputValue: "旧草稿" });
  page.sendMessage = async () => { sent = true; };
  await page.onSend({ detail: { value: { message: "" } } });
  assert.equal(sent, false);
});

test("a logged-in sender renders and scrolls the outgoing message while reply is unresolved", async () => {
  let resolveReply, initCalls = 0;
  const { page, ticks } = makePage({
    initSession: async () => { initCalls++; },
    sender: () => new Promise((resolve) => { resolveReply = resolve; }),
  });
  page.onLoad();
  while (ticks.length) ticks.shift()();
  const previousTarget = page.data.scrollEndId;
  page.setData({ inputValue: "新消息🙂" });
  const sending = page.onSend();
  try {
    assert.equal(page.data.messages.at(-1)?.content, "新消息🙂");
    assert.equal(page.data.messages.at(-1)?.status, "pending");
    assert.equal(page.data.loading, true);
    while (ticks.length) ticks.shift()();
    assert.notEqual(page.data.scrollEndId, previousTarget);
    assert.equal(initCalls, 0);
  } finally {
    for (let i = 0; i < 8 && !resolveReply; i++) await Promise.resolve();
    resolveReply?.({ reply: "收到啦" });
    await sending;
    page.onUnload();
  }
});

test("late keyboard ticks cannot replace a more recent scroll target", () => {
  const { page, ticks } = makePage();
  page.scrollToLatest();
  const firstAnchor = page.data.bottomAnchorId;
  page.scrollToLatest();
  const secondAnchor = page.data.bottomAnchorId;
  assert.notEqual(firstAnchor, secondAnchor);
  ticks.shift()();
  assert.notEqual(page.data.scrollEndId, firstAnchor);
  ticks.shift()();
  assert.equal(page.data.scrollEndId, secondAnchor);
});

test("normalizing labels moves the caret correctly before, inside and after them", () => {
  assert.deepEqual(normalizeChatInput("A[微笑]B[捂脸]C", 1), { inputValue: "A🙂B🤦C", inputCursor: 1 });
  assert.deepEqual(normalizeChatInput("A[微笑]B[捂脸]C", 3), { inputValue: "A🙂B🤦C", inputCursor: 3 });
  assert.deepEqual(normalizeChatInput("A[微笑]B[捂脸]C", 6), { inputValue: "A🙂B🤦C", inputCursor: 4 });
  assert.equal(normalizeChatInput("[代码][自定义]👨‍👩‍👧‍👦").inputValue, "[代码][自定义]👨‍👩‍👧‍👦");
});

test("unloading cancels pending native scroll updates", () => {
  const { page, ticks } = makePage();
  page.scrollToLatest();
  cancelChatScroll(page);
  ticks.shift()();
  assert.equal(page.data.scrollEndId, "");
});

test("new typing while initial login is pending is preserved after the earlier message sends", async () => {
  let release, sent;
  const app = {
    globalData: { currentUser: null },
    initSession: () => new Promise((resolve) => { release = () => { app.globalData.currentUser = { id: "ready" }; resolve(); }; }),
  };
  const { page } = makePage({ app });
  page.sendMessage = async (text) => { sent = text; };
  page.setData({ inputValue: "first" });
  const sending = page.onSend();
  page.onInput({ detail: { value: "next draft[微笑]", cursor: 15 } });
  release(); await sending;
  assert.equal(sent, "first");
  assert.equal(page.data.inputValue, "next draft🙂");
});

test("home chat drawer also normalizes labels and renders outgoing messages before replies", async () => {
  const ticks = [], storage = new Map(); let resolveReply, sent;
  const drawer = loadMiniProgram("components/pet-chat-drawer/index.ts", {
    wx: { nextTick: (fn) => ticks.push(fn), getStorageSync: (key) => storage.get(key), setStorageSync: (key, value) => storage.set(key, value) },
    api: { getSessionScope: () => "drawer-test", chatWithPet: (text) => { sent = text; return new Promise((resolve) => { resolveReply = resolve; }); } },
  });
  Object.assign(drawer, drawer.methods);
  const original = drawer.setData.bind(drawer);
  drawer.setData = (values, callback) => { original(values); callback?.(); };
  drawer.lifetimes.attached.call(drawer);
  assert.equal(drawer.onInput({ detail: { value: "今天[微笑]" } }), "今天🙂");
  const sending = drawer.onSend({ detail: { value: { message: "今天[微笑][捂脸]" } } });
  try {
    assert.equal(sent, "今天🙂🤦");
    assert.equal(drawer.data.messages.at(-1).content, sent);
    assert.equal(drawer.data.loading, true);
    while (ticks.length) ticks.shift()();
    assert.equal(drawer.data.scrollEndId, drawer.data.bottomAnchorId);
  } finally {
    resolveReply({ reply: "收到" });
    await sending;
    drawer.lifetimes.detached.call(drawer);
  }
});
