import test from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { loadMiniProgram } from "./helpers/loadMiniProgram.mjs";

test("concurrent privacy completions never prompt on a subsequent mount", async () => {
  const privacy = loadMiniProgram("utils/privacy.ts");
  await fc.assert(fc.asyncProperty(fc.array(fc.boolean(), { minLength: 1, maxLength: 30 }), async decisions => {
    privacy.resetPrivacyStateForTest();
    const calls = [];
    const wx = { requirePrivacyAuthorize: options => calls.push(options) };
    const result = Promise.all(decisions.map(() => privacy.ensurePrivacyAuthorized(wx)));
    let shown = 0;
    const presenter = { show() { shown++; }, hide() {} };
    privacy.registerPrivacyPresenter(presenter);
    for (let i = calls.length - 1; i >= 0; i--) calls[i][decisions[i] ? "success" : "fail"]();
    assert.deepEqual(await result, decisions);
    privacy.registerPrivacyPresenter(presenter);
    assert.equal(shown, 0);
  }));
});

test("weekly window uses local midnight and bounded whole days", () => {
  const { buildLocalWeeklyLetter } = loadMiniProgram("utils/weeklyLetterLocal.ts");
  fc.assert(fc.property(fc.integer({ min: 1, max: 365 }), fc.integer({ min: -200, max: 500 }), (day, n) => {
    const midnight = new Date(2026, 0, day);
    const days = n / 10;
    const result = buildLocalWeeklyLetter([{ created_at: midnight.toISOString() }], days, midnight);
    assert.equal(result.period_days, Math.max(1, Math.min(30, Math.trunc(days))));
    assert.equal(result.entry_count, 1);
    assert.equal(result.companion_growth.streak_days, 1);
  }));
});

test("handoff rejects prototype keys, C1 and bidi controls", () => {
  const { parseHandoff } = loadMiniProgram("utils/agent-handoff.js");
  const parse = query => parseHandoff({ path: "pages/record/index", query });
  assert.equal(parse("__proto__=evil"), null);
  assert.equal(parse(encodeURIComponent("text=ok&__proto__=evil")), null);
  fc.assert(fc.property(fc.oneof(fc.integer({ min: 127, max: 159 }), fc.integer({ min: 0x202a, max: 0x202e }),
    fc.integer({ min: 0x2066, max: 0x2069 }), fc.constantFrom(0x061c, 0x200e, 0x200f)), code => {
    const text = "a" + String.fromCharCode(code) + "b";
    assert.equal(parse({ text }), null);
    assert.equal(parse("text=" + encodeURIComponent(text)), null);
  }));
});

test("even a retried first message survives local insertions at capacity with its reply", async () => {
  const { createConversationStore } = loadMiniProgram("utils/petConversation.js");
  await fc.assert(fc.asyncProperty(fc.integer({ min: 1, max: 45 }), async count => {
    let saved = Array.from({ length: 40 }, (_, id) => ({ id: String(id), role: "user", content: "hi", status: "failed" }));
    let finish;
    const store = createConversationStore({ getStorageSync: () => saved, setStorageSync: (_, value) => saved = structuredClone(value) },
      () => "u", () => new Promise(resolve => finish = resolve));
    const sent = store.send("", {}, "0");
    for (let i = 0; i < count; i++) store.appendLocalExchange("letter", { content: "local" });
    finish({ reply: "answer" });
    await sent;
    assert.equal(saved.length, 40);
    const index = saved.findIndex(m => m.id === "0");
    assert.ok(index >= 0);
    assert.equal(saved[index].status, "sent");
    assert.equal(saved[index + 1].content, "answer");
  }), { numRuns: 20 });
});

test("malformed dates and optional reference fields cannot break the diary adapter", () => {
  const { mapDiary, formatDateLabel } = loadMiniProgram("utils/apiAdapter.ts");
  fc.assert(fc.property(fc.jsonValue(), value => {
    assert.doesNotMatch(formatDateLabel(value), /NaN|undefined/);
    assert.doesNotMatch(mapDiary({ created_at: value, reference_images: value }).date_label, /NaN|undefined/);
  }));
  assert.equal(formatDateLabel("invalid"), "");
});

test("cancel before privacy, microphone permission or native start never delivers audio", async () => {
  const events = {};
  let permission, starts = 0, stops = 0;
  const manager = { start() { starts++; }, stop() { events.onStop({}); } };
  for (const event of ["onStart", "onStop", "onPause", "onResume", "onError", "onFrameRecorded"]) manager[event] = fn => events[event] = fn;
  const wx = { getRecorderManager: () => manager, authorize: options => permission = options };
  const { recorderInstance: recorder } = loadMiniProgram("utils/recorder.ts", { wx });
  recorder.setCallbacks({ onStop: () => stops++ });
  let starting = recorder.start();
  recorder.stop();
  await starting;
  assert.equal(permission, undefined);
  starting = recorder.start();
  await new Promise(resolve => setImmediate(resolve));
  recorder.stop();
  permission.success();
  await starting;
  assert.equal(starts, 0);
  starting = recorder.start();
  await new Promise(resolve => setImmediate(resolve));
  permission.success();
  await starting;
  recorder.stop();
  events.onStart();
  assert.equal(starts, 1);
  assert.equal(stops, 0);
});

test("draft typing coalesces, hide flushes, late backup and account change cannot overwrite", () => {
  const timers = new Set(), storage = new Map(), writes = [];
  let key = "a", published = 0;
  const fs = { writeFile: request => writes.push(request), writeFileSync() {}, renameSync() { published++; }, unlinkSync() {} };
  const wx = { env: { USER_DATA_PATH: "/user" }, getRecorderManager: () => new Proxy({}, { get: () => () => {} }),
    getFileSystemManager: () => fs, getStorageSync: k => storage.get(k), setStorageSync: (k,v) => storage.set(k,v) };
  const page = loadMiniProgram("pages/record/index.ts", { wx, api: { diaryDraftKey: () => key },
    globals: { setTimeout(fn, ms) { assert.equal(ms, 500); timers.add(fn); return fn; }, clearTimeout: fn => timers.delete(fn) } });
  const type = value => page.onDraftTextInput({ detail: { value } });
  type("a"); type("ab"); type("abc");
  assert.equal(storage.size, 0);
  assert.equal(timers.size, 1);
  [...timers][0]();
  assert.equal(storage.get("a").text, "abc");
  assert.equal(writes.length, 1);
  type("abcd");
  page.onHide();
  writes[0].success();
  assert.equal(published, 0);
  assert.equal(storage.get("a").text, "abcd");
  type("private");
  key = "b";
  page.onUnload();
  assert.equal(storage.has("b"), false);
});

test("bookshelf appends new covers without invalidating earlier deferred images", async () => {
  const requests = [];
  const page = loadMiniProgram("pages/bookshelf/index.ts", { api: { getSessionScope: () => "a", thumbnailUrl: url => url,
    authenticatedMediaUrl: () => new Promise(resolve => requests.push(resolve)) } });
  page.displayedDiaries = [1,2].map(id => ({ id, panels: [{ image_url: "/" + id }] }));
  page.visibleCount = 1;
  await page.renderBooks(page.displayedDiaries.slice(0,1));
  await page.onLoadMore();
  assert.equal(requests.length, 2);
  requests[1]("new"); requests[0]("old");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(page.data.books[0].image, "old");
  assert.equal(page.data.books[1].image, "new");
});

test("window resize invalidates navigation dimensions, date formatting reuses its timezone", () => {
  let reads = 0, resize, formatters = 0;
  const wx = {
    onWindowResize: fn => resize = fn,
    getSystemInfoSync: () => ({ statusBarHeight: ++reads * 20 }),
  };
  const { getNavInfo } = loadMiniProgram("utils/nav.ts", { wx });
  assert.equal(getNavInfo().statusBarHeight, 20);
  assert.equal(getNavInfo().statusBarHeight, 20);
  resize();
  assert.equal(getNavInfo().statusBarHeight, 40);
  const { diaryDateKey } = loadMiniProgram("utils/diaryDate.ts", { globals: { Intl: {
    DateTimeFormat: class extends Intl.DateTimeFormat { constructor(...args) { super(...args); formatters++; } },
  } } });
  for (const zone of ["UTC", "Asia/Shanghai", "UTC", "Asia/Shanghai"]) diaryDateKey("2026-10-01T18:00:00Z", zone);
  assert.equal(formatters, 2);
});

test("loading an image updates content and preview together in one patch", async () => {
  const page = loadMiniProgram("pages/diary/index.ts", { api: {
    getSessionScope: () => "a", authenticatedMediaUrl: async () => "/complete",
  } });
  page.data.contentBlocks = [{ key: "a", type: "image", imageStatus: "loading", sourceUrl: "/a" }];
  const update = page.setData.bind(page);
  let count = 0;
  page.setData = values => { count++; update(values); };
  await page.loadDiaryImage("a");
  assert.equal(count, 1);
  assert.equal(page.data.contentBlocks[0].imageStatus, "ready");
  assert.equal(page.data.illustrationUrl, "/complete");
});

test("pause stops both waveform and duration updates, resume starts exactly one pair", async () => {
  const timers = new Map(), events = {};
  let next = 0;
  const manager = { start: () => events.onStart(), pause: () => events.onPause(), resume: () => events.onResume() };
  for (const name of ["onStart", "onStop", "onPause", "onResume", "onError", "onFrameRecorded"]) manager[name] = fn => events[name] = fn;
  const page = loadMiniProgram("pages/record/index.ts", { wx: { getRecorderManager: () => manager, authorize: options => options.success() },
    api: { ensureIdempotencyKey: () => "key" }, globals: {
      setInterval(fn, ms) { timers.set(++next, ms); return next; }, clearInterval(id) { timers.delete(id); },
    } });
  page.pageActive = true;
  page.setupRecorder();
  await page.startRecording();
  assert.deepEqual([...timers.values()].sort(), [1000, 1000, 480]);
  page.onTogglePause();
  assert.equal(timers.size, 0);
  page.onTogglePause();
  assert.deepEqual([...timers.values()].sort(), [1000, 1000, 480]);
  page.onHide();
  assert.equal(timers.size, 0);
});
