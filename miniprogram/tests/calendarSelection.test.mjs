import assert from "node:assert/strict";
import test from "node:test";
import { loadMiniProgram } from "./helpers/loadMiniProgram.mjs";

const flush = () => new Promise((resolve) => setImmediate(resolve));
const placeholder = "/assets/images/voonie/vonnie-writing-desk-hd.jpg";
const diary = (id, day, image = `/${id}.png`) => ({ id, title: id, entry_date: `2026-10-${day}`, created_at: `2026-10-${day}T12:00:00+08:00`, full_content: `${id} content`, panels: image ? [{ image_url: image }] : [] });
function setup(list, wxOverrides = {}) {
  const state = { scope: "a", token: "token", list: async () => list };
  const pending = [];
  const page = loadMiniProgram("pages/calendar/index.ts", { wx: { setStorageSync() {}, ...wxOverrides }, api: {
    getSessionScope: () => state.scope, getAccessToken: () => state.token,
    listDiaries: () => state.list(),
    authenticatedMediaUrl: (url) => new Promise((resolve, reject) => pending.push({ url, resolve, reject })),
  } });
  const setData = page.setData.bind(page);
  page.setData = (patch, callback) => { setData(patch); callback?.(); };
  page.setData({ year: 2026, month: 10, selectedDate: 1 });
  const select = (day) => page.onSelectDay({ currentTarget: { dataset: { day, isCur: true } } });
  return { page, state, pending, select };
}

test("calendar publishes selected-day text immediately while covers are pending", async () => {
  const { page, select } = setup([diary("first", "01"), diary("second", "02")]);
  await page.fetchDiaries();
  select(2);
  assert.equal(page.data.selectedDate, 2);
  assert.equal(page.data.dayMemories[0]?.id, "second");
  assert.equal(page.data.dayMemories[0].summary, "second content");
  assert.equal(page.data.dayMemories[0].image_url, placeholder);
});

test("late cover from another selected date cannot replace the current cards", async () => {
  const { page, pending, select } = setup([diary("first", "01"), diary("second", "02")]);
  await page.fetchDiaries();
  select(2);
  pending[1].resolve("/saved/second.png"); await flush();
  pending[0].resolve("/saved/first.png"); await flush();
  assert.equal(page.data.dayMemories[0].id, "second");
  assert.equal(page.data.dayMemories[0].image_url, "/saved/second.png");
});

test("revisiting a date ignores a cover from its older render", async () => {
  const { page, pending, select } = setup([diary("first", "01"), diary("second", "02")]);
  await page.fetchDiaries(); select(2); select(1);
  pending[2].resolve("/saved/new-first.png"); await flush();
  pending[0].resolve("/saved/old-first.png"); await flush();
  assert.equal(page.data.dayMemories[0].image_url, "/saved/new-first.png");
});

test("one failing cover leaves text and independently resolved covers visible", async () => {
  const { page, pending } = setup([diary("first", "01"), diary("other", "01")]);
  // Call the renderer directly so a legacy rejection is observed instead of unhandled.
  page.diariesByDate = { "2026-10-01": [diary("first", "01"), diary("other", "01")] };
  const render = Promise.resolve(page.renderTodayMemories()).catch(() => {});
  pending[0].reject(new Error("cover failed"));
  pending[1].resolve("/saved/other.png");
  await render; await flush();
  assert.equal(page.data.dayMemories.length, 2);
  assert.equal(page.data.dayMemories[0].image_url, placeholder);
  assert.equal(page.data.dayMemories[1].image_url, "/saved/other.png");
  assert.equal(page.data.failed, false);
});

test("account refresh clears previous cards before the next account list resolves", async () => {
  const { page, state, pending } = setup([diary("private-a", "01")]);
  await page.fetchDiaries(); pending[0].resolve("/saved/private-a.png"); await flush();
  state.scope = "b";
  let release;
  state.list = () => new Promise((resolve) => release = resolve);
  const refresh = page.fetchDiaries();
  assert.equal(page.data.dayMemories.length, 0);
  assert.equal(page.allDiaries.length, 0);
  release([]); await refresh;
});

test("logout and account changes reject outstanding media publication", async () => {
  const { page, state, pending } = setup([diary("private-a", "01")]);
  await page.fetchDiaries();
  state.scope = ""; state.token = "";
  await page.fetchDiaries();
  pending[0].resolve("/saved/private-a.png"); await flush();
  assert.equal(page.data.dayMemories.length, 0);
  assert.equal(page.data.currentMonthDiaries, 0);
});

test("unloaded calendar does not receive a late cover", async () => {
  const { page, pending } = setup([diary("first", "01")]);
  await page.fetchDiaries();
  page.onUnload();
  let updates = 0; page.setData = () => updates++;
  pending[0].resolve("/saved/first.png"); await flush();
  assert.equal(updates, 0);
});

test("a list refresh uses the latest selection even when the date changed while loading", async () => {
  const { page, state, select } = setup([]);
  let release;
  state.list = () => new Promise((resolve) => release = resolve);
  const refresh = page.fetchDiaries(); select(2);
  release([diary("first", "01"), diary("second", "02")]); await refresh;
  assert.equal(page.data.dayMemories[0]?.id, "second");
  assert.equal(page.data.dayMemories[0].image_url, placeholder);
});

test("an old account list cannot replace the newly fetched account cards", async () => {
  const { page, state } = setup([]);
  let release;
  state.list = () => new Promise((resolve) => release = resolve);
  const oldRefresh = page.fetchDiaries();
  state.scope = "b"; state.list = async () => [diary("private-b", "01", "")];
  await page.fetchDiaries();
  release([diary("private-a", "01", "")]); await oldRefresh;
  assert.equal(page.data.dayMemories[0]?.id, "private-b");
  assert.equal(page.allDiaries[0].id, "private-b");
});

test("a cover cannot publish into a changed account before the next refresh", async () => {
  const { page, state, pending } = setup([diary("private-a", "01")]);
  await page.fetchDiaries(); state.scope = "b";
  pending[0].resolve("/saved/private-a.png"); await flush();
  assert.equal(page.data.dayMemories[0]?.image_url, placeholder);
});

test("calendar storage quota cannot interrupt a selected-day card change", async () => {
  let writes = 0;
  const { page, select } = setup([diary("first", "01", ""), diary("second", "02", "")], {
    setStorageSync() { writes++; throw new Error("storage quota exceeded"); },
  });
  await page.fetchDiaries();
  assert.doesNotThrow(() => select(2));
  assert.equal(page.data.dayMemories[0]?.id, "second");
  assert.equal(writes, 0, "optional persistence must not run on the tap stack");
  assert.doesNotThrow(() => page.onHide());
});

test("one native bridge patch publishes selected day and its cards together", async () => {
  const { page, select } = setup([diary("first", "01", ""), diary("second", "02", "")]);
  await page.fetchDiaries();
  const snapshots = [], apply = page.setData.bind(page);
  page.setData = (patch, callback) => { apply(patch, callback); snapshots.push(structuredClone(page.data)); };
  select(2);
  assert.equal(snapshots.length, 1);
  assert.equal(snapshots[0].selectedDate, 2);
  assert.equal(snapshots[0].dayMemories[0]?.id, "second");
  page.onUnload();
});

test("scroll bursts do not feed scrollTop back to the bridge or write storage per event", () => {
  const writes = [], { page } = setup([], { setStorageSync: (key, value) => writes.push({ key, value }) });
  let patches = 0; page.setData = () => patches++;
  for (let scrollTop = 1; scrollTop <= 60; scrollTop++) page.onCalendarScroll({ detail: { scrollTop } });
  assert.equal(patches, 0);
  assert.equal(writes.length, 0);
  page.onHide();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].value.scrollTop, 60);
});

test("real API media access waits for the selected-day native render callback", async () => {
  const first = diary("first", "01"), second = diary("second", "02");
  const storage = new Map([
    ["voonie_access_token", "token"], ["voling_session_user", "a"],
    ["voling_local_diaries_v1:a", { schema: 1, savedAt: 1, listed: true, ids: [first.id, second.id], items: { first, second }, pins: {} }],
  ]);
  let mediaAccesses = 0;
  const page = loadMiniProgram("pages/calendar/index.ts", { wx: {
    env: { USER_DATA_PATH: "/user" },
    getStorageSync: (key) => storage.get(key), setStorageSync: (key, value) => storage.set(key, value),
    getSystemInfoSync: () => ({ platform: "devtools" }), request() {},
    getFileSystemManager: () => ({
      readFileSync() { throw new Error("fallback to wx storage"); },
      access({ fail }) { mediaAccesses++; fail(new Error("missing")); },
    }),
  }, app: { globalData: {} } });
  const callbacks = [], patches = [], apply = page.setData.bind(page);
  page.setData = (patch, callback) => { apply(patch); patches.push(patch); if (callback) callbacks.push(callback); };
  page.setData({ year: 2026, month: 10, selectedDate: 1 });
  await page.fetchDiaries();
  page.onSelectDay({ currentTarget: { dataset: { day: 2, isCur: true } } });
  assert.equal(page.data.dayMemories[0]?.id, "second");
  assert.equal(mediaAccesses, 0, "real authenticatedMediaUrl must not execute on the tap/render stack");
  assert.equal(patches.at(-1).selectedDate, 2);
  assert.equal(patches.at(-1).dayMemories[0].id, "second");
  callbacks.forEach((callback) => callback());
  assert.equal(mediaAccesses, 1, "only the current date starts media after native render");
  page.onUnload();
});

test("native image failures fall back to HD without replacing another date's cover", async () => {
  const { page, pending, select } = setup([diary("first", "01"), diary("second", "02")]);
  await page.fetchDiaries(); pending[0].resolve('/saved/first.png'); await flush();
  page.onCoverError({ currentTarget: { dataset: { id: 'first', source: '/saved/first.png' } } });
  assert.equal(page.data.dayMemories[0].image_url, placeholder);
  select(2); pending[1].resolve('/saved/second.png'); await flush();
  page.onCoverError({ currentTarget: { dataset: { id: 'first', source: '/saved/first.png' } } });
  assert.equal(page.data.dayMemories[0].image_url, '/saved/second.png');
  page.onCoverError({ currentTarget: { dataset: { id: 'second', source: '/stale/second.png' } } });
  assert.equal(page.data.dayMemories[0].image_url, '/saved/second.png');
  page.onCoverError({ currentTarget: { dataset: { id: 'second', source: '/saved/second.png' } } });
  assert.equal(page.data.dayMemories[0].image_url, placeholder);
});

test("summary landing keeps date range and clears private statistics on logout", async () => {
  const { page, state } = setup([{ ...diary("one","01"), entry_date: new Date().toISOString(), mood:"期待" }]);
  page.agentEntry = true;
  page.setData({ summaryDays: 30 });
  await page.fetchDiaries();
  assert.equal(page.data.moodStats.entryCount, 1);
  assert.equal(page.data.moodStats.dominantMood, "期待");
  assert.equal(page.data.dayMemories.length, 0);
  state.token = "";
  await page.fetchDiaries();
  assert.equal(page.data.moodStats, null);
});
