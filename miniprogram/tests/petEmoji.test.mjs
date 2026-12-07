import assert from "node:assert/strict";
import test from "node:test";
import { loadMiniProgram } from "./helpers/loadMiniProgram.mjs";

function page() {
  const p = loadMiniProgram("pages/pet/index.ts", {
    wx: { nextTick: (fn) => fn(), hideKeyboard() {}, showToast() {} },
    api: { getSessionScope: () => "emoji-test", chatWithPet: async () => ({ reply: "收到啦" }) },
    app: { initSession: async () => {}, globalData: { currentUser: { id: "test" } } },
  });
  const setData = p.setData.bind(p);
  p.setData = (values, cb) => { setData(values); cb?.(); };
  return p;
}

test("keyboard face labels normalize without corrupting existing emoji or trailing text", () => {
  const p = page();
  p.onInput({ detail: { value: "今天🙂开心", cursor: 4 } });
  p.onInput({ detail: { value: "今天🙂[害羞]开心", cursor: 8 } });
  assert.equal(p.data.inputValue, "今天🙂☺️开心");
  assert.equal(p.data.inputCursor, 6);
});

test("emoji-only draft sends unchanged and pending send preserves the next draft", async () => {
  const p = page(); let sent;
  p.sendMessage = async (text) => { sent = text; };
  p.onInput({ detail: { value: "😢", cursor: 2 } });
  await p.onSend();
  assert.equal(sent, "😢");
  assert.equal(p.data.inputValue, "");
  p.setData({ inputValue: "🥹", loading: true });
  await p.onSend();
  assert.equal(p.data.inputValue, "🥹");
});

test("native focus preserves the current keyboard and input draft", () => {
  const p = page();
  p.applyKeyboardHeight(320);
  p.onInput({ detail: { value: "今天[微笑]", cursor: 6 } });
  p.onInputFocus();
  assert.equal(p.data.keyboardHeight, 320);
  assert.equal(p.data.inputValue, "今天🙂");
});

test("native emoji input near the message limit survives leaving the page", () => {
  const p = page();
  p.setData({ inputValue: "字".repeat(3999), inputCursor: 3999 });
  p.onInput({ detail: { value: "字".repeat(3998) + "🙂", cursor: 4000 } });
  p.onHide();
  assert.equal(p.data.inputValue.length, 4000);
  assert.ok(p.data.inputValue.endsWith("🙂"));
});

test("moving only the native caret is captured on blur", () => {
  const p = page();
  p.onInput({ detail: { value: "abcd", cursor: 4 } });
  p.onInputBlur({ detail: { value: "abcd", cursor: 2 } });
  assert.equal(p.data.inputCursor, 2);
  assert.equal(p.data.inputValue, "abcd");
});
