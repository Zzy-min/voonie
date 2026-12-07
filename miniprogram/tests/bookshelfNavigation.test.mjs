import assert from "node:assert/strict";
import test from "node:test";
import { loadMiniProgram } from "./helpers/loadMiniProgram.mjs";

test("bookshelf back button returns to the previous page", () => {
  const calls = [];
  const page = loadMiniProgram("pages/bookshelf/index.ts", { wx: {
    navigateBack: (options) => calls.push(options), switchTab: () => assert.fail("unexpected home fallback"),
  }, api: {} });
  page.onBack();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].delta, 1);
});

test("bookshelf opened directly can return to the diary tab", () => {
  const calls = [];
  const page = loadMiniProgram("pages/bookshelf/index.ts", { wx: {
    navigateBack: (options) => options.fail(), switchTab: (options) => calls.push(options.url),
  }, api: {} });
  page.onBack();
  assert.deepEqual(calls, ["/pages/diary-home/index"]);
});
