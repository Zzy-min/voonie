import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { loadMiniProgram } from "./helpers/loadMiniProgram.mjs";

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ts = (() => {
  try {
    return require("typescript");
  } catch {
    return require(path.resolve(root, "../web-v2/node_modules/typescript"));
  }
})();

test("skills/AGENTS.md exists, is under 10KB, and is wired in app.json", () => {
  const appJson = JSON.parse(fs.readFileSync(path.join(root, "app.json"), "utf8"));
  assert.equal(appJson.agent.instruction, "skills/AGENTS.md");
  const agentsPath = path.join(root, appJson.agent.instruction);
  assert.ok(fs.existsSync(agentsPath));
  const bytes = fs.statSync(agentsPath).size;
  assert.ok(bytes > 100 && bytes < 10000, `Unexpected AGENTS.md size: ${bytes}`);
});

test("bookshelf, diary, and index WXML enable lazy-load on feed/detail images", () => {
  for (const rel of ["pages/bookshelf/index.wxml", "pages/diary/index.wxml", "pages/index/index.wxml"]) {
    const wxml = fs.readFileSync(path.join(root, rel), "utf8");
    assert.ok(wxml.includes('lazy-load="true"'), `${rel} should include lazy-load="true"`);
  }
});

test("subscribe helper handles unconfigured, accepted, rejected, and default-on preference cleanly", async () => {
  const filePath = path.join(root, "utils/subscribe.ts");
  const js = ts.transpileModule(fs.readFileSync(filePath, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const mod = { exports: {} };
  vm.runInContext(js, vm.createContext({
    module: mod,
    exports: mod.exports,
    require: (spec) => {
      if (spec === "./featureFlags") return { DIARY_READY_SUBSCRIBE_TMPL_ID: "" };
      throw new Error(`Unexpected require: ${spec}`);
    },
  }));

  const store = new Map();
  const wxPref = {
    getStorageSync: (k) => store.get(k),
    setStorageSync: (k, v) => store.set(k, v),
  };
  assert.equal(mod.exports.isDiaryReadyNotifyEnabled(wxPref), true);
  mod.exports.setDiaryReadyNotifyEnabled(false, wxPref);
  assert.equal(mod.exports.isDiaryReadyNotifyEnabled(wxPref), false);
  mod.exports.setDiaryReadyNotifyEnabled(true, wxPref);
  assert.equal(mod.exports.isDiaryReadyNotifyEnabled(wxPref), true);

  const unconfigured = await mod.exports.requestDiaryReadySubscribe({}, "");
  assert.deepEqual({ ...unconfigured }, { requested: false, accepted: false, status: "unconfigured" });

  const accepted = await mod.exports.requestDiaryReadySubscribe({
    requestSubscribeMessage: ({ tmplIds, success }) => success({ [tmplIds[0]]: "accept" }),
  }, "tmpl_123");
  assert.deepEqual({ ...accepted }, { requested: true, accepted: true, status: "accept" });

  const rejected = await mod.exports.requestDiaryReadySubscribe({
    requestSubscribeMessage: ({ tmplIds, success }) => success({ [tmplIds[0]]: "reject" }),
  }, "tmpl_123");
  assert.deepEqual({ ...rejected }, { requested: true, accepted: false, status: "reject" });
});

test("pages/record onSaveQuickNote saves lightweight entry without calling createComicJob", async () => {
  const storage = new Map();
  const createdEntries = [];
  const savedQuickNotes = [];
  const comicJobs = [];

  const wxMock = {
    getStorageSync: (k) => storage.get(k),
    setStorageSync: (k, v) => storage.set(k, v),
    removeStorageSync: (k) => storage.delete(k),
    showToast: () => {},
    showShareMenu: () => {},
    redirectTo: () => {},
    navigateBack: () => {},
    switchTab: () => {},
    getMenuButtonBoundingClientRect: () => ({ top: 24, height: 32, left: 280 }),
    getWindowInfo: () => ({ statusBarHeight: 20, windowWidth: 375 }),
    getRecorderManager: () => ({ onStart() {}, onPause() {}, onResume() {}, onStop() {}, onError() {}, onFrameRecorded() {} }),
  };

  const apiStub = {
    uploadVoiceFile: async () => ({}),
    polishTranscript: async () => ({}),
    confirmVoiceEntry: async () => ({}),
    createTextEntry: async (text, entryDate, timezone, localId) => {
      createdEntries.push({ text, entryDate, timezone, localId });
      return { id: "entry-quick-1" };
    },
    saveQuickNoteDiary: (params) => {
      savedQuickNotes.push(params);
      return { id: `note-${params.entryId}` };
    },
    createComicJob: async (...args) => {
      comicJobs.push(args);
      return { job_id: "should-not-run" };
    },
    uploadDiaryReference: async () => ({}),
    diaryDraftKey: () => "voling_diary_draft:u1",
    ensureIdempotencyKey: () => "idem-quick-1",
    localTimezone: () => "Asia/Shanghai",
    nowIsoDate: () => "2026-12-13",
    getCurrentUser: async () => ({ id: "u1", nickname: "Voling" }),
    getActiveCharacterId: () => "xia",
    findJobByKey: async () => null,
    invalidateDiaryCache: () => {},
    registerLocalRecording: () => {},
  };

  const page = loadMiniProgram("pages/record/index.ts", { wx: wxMock, api: apiStub, app: { globalData: { currentUser: { id: "u1" } } } });
  page.setData({ draftText: "今晚的风很舒服，简单记一笔就睡觉。" });
  await page.onSaveQuickNote();

  assert.equal(createdEntries.length, 1);
  assert.equal(createdEntries[0].text, "今晚的风很舒服，简单记一笔就睡觉。");
  assert.equal(comicJobs.length, 0);
  assert.equal(savedQuickNotes.length, 1);
  assert.equal(savedQuickNotes[0].entryId, "entry-quick-1");
  assert.equal(page.data.draftText, "");
});

test("saveQuickNoteDiary keeps quick note visible in listDiaries even if server list omits it", async () => {
  const storage = new Map([
    ["voonie_access_token", "tok"],
    ["voling_session_user", "u1"],
  ]);
  const files = new Map();
  const wxMock = {
    env: { USER_DATA_PATH: "/user" },
    getStorageSync: (k) => storage.get(k),
    setStorageSync: (k, v) => storage.set(k, v),
    removeStorageSync: (k) => storage.delete(k),
    getFileSystemManager: () => ({
      readFileSync: (p) => { if (!files.has(p)) throw new Error("ENOENT"); return files.get(p); },
      writeFileSync: (p, v) => files.set(p, v),
      renameSync: (a, b) => { files.set(b, files.get(a)); files.delete(a); },
      unlinkSync: (p) => files.delete(p),
      statSync: (p) => ({ size: (files.get(p) || "").length || 128 }),
      readdirSync: () => [],
    }),
    request: ({ url, method, success }) => {
      if (url.endsWith("/api/v1/diaries") && (!method || method === "GET")) {
        success({ statusCode: 200, data: [] });
        return;
      }
      if (url.includes("/api/v1/diaries/note-") && method === "DELETE") {
        success({ statusCode: 404, data: { detail: "Not Found" } });
        return;
      }
      success({ statusCode: 200, data: {} });
    },
  };

  const api = loadMiniProgram("utils/api.ts", { wx: wxMock, rawModule: true });
  const saved = api.saveQuickNoteDiary({
    entryId: "e-quick-9",
    text: "晚风很温柔，记一笔。",
    entryDate: "2026-12-13T12:00:00Z",
    timezone: "Asia/Shanghai",
  });
  assert.equal(saved.id, "note-e-quick-9");

  const list = await api.listDiaries(true);
  assert.equal(list.some((d) => d.id === "note-e-quick-9"), true);

  const detail = await api.getDiaryDetail("note-e-quick-9");
  assert.equal(detail.full_content, "晚风很温柔，记一笔。");

  await api.deleteDiary("note-e-quick-9");
  const afterDelete = await api.listDiaries(true);
  assert.equal(afterDelete.some((d) => d.id === "note-e-quick-9"), false);
});

test("weeklyLetterLocal builds weekly letter and companion growth from local diaries", () => {
  const filePath = path.join(root, "utils/weeklyLetterLocal.ts");
  const js = ts.transpileModule(fs.readFileSync(filePath, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const mod = { exports: {} };
  vm.runInContext(js, vm.createContext({ module: mod, exports: mod.exports }));

  const now = new Date(2026, 11, 13, 12, 0, 0);
  const emptyLetter = mod.exports.buildLocalWeeklyLetter([], 7, now);
  assert.equal(emptyLetter.entry_count, 0);
  assert.ok(emptyLetter.letter_body.includes("仅存文字"));

  const sampleDiaries = [
    { id: "d1", entry_id: "e1", title: "公园热咖啡", summary: "", mood: "开心", full_content: "今天很开心", created_at: "2026-12-13T10:00:00Z", entry_date: "2026-12-13", panels: [] },
    { id: "d2", entry_id: "e2", title: "夜跑吹风", summary: "", mood: "平静", full_content: "晚风很舒服", created_at: "2026-12-12T10:00:00Z", entry_date: "2026-12-12", panels: [] },
    { id: "d3", entry_id: "e3", title: "周末烘焙", summary: "", mood: "开心", full_content: "烤了小饼干", created_at: "2026-12-11T10:00:00Z", entry_date: "2026-12-11", panels: [] },
  ];
  const letter = mod.exports.buildLocalWeeklyLetter(sampleDiaries, 7, now);
  assert.equal(letter.entry_count, 3);
  assert.equal(letter.active_days, 3);
  assert.equal(letter.dominant_mood, "开心");
  assert.equal(letter.companion_growth.stage, "陪伴伙伴");
  assert.ok(letter.companion_growth.unlocked_items.includes("彩虹贴纸"));
});

test("pages/pet onOpenWeeklyLetter renders weekly letter directly into chat without modal", async () => {
  const storage = new Map();
  let modalCalls = 0;
  const mockLetter = {
    period_days: 7,
    start_date: "2026-12-07",
    end_date: "2026-12-13",
    entry_count: 2,
    active_days: 2,
    dominant_mood: "开心",
    mood_breakdown: { "开心": 2 },
    highlights: ["2026-12-13：公园热咖啡"],
    title: "本周 Vonnie 来信（12月7日-12月13日）",
    letter_body: "这周你一共记录了 2 篇日记。",
    closing_note: "下周也一起温柔珍藏。",
    companion_growth: {
      total_diaries: 2,
      streak_days: 2,
      stage: "初遇小狗",
      unlocked_items: ["暖茶杯"],
      next_milestone: 3,
    },
  };

  const wxMock = {
    getStorageSync: (k) => storage.get(k),
    setStorageSync: (k, v) => storage.set(k, v),
    removeStorageSync: (k) => storage.delete(k),
    showToast: () => {},
    showModal: () => { modalCalls += 1; },
    showShareMenu: () => {},
    redirectTo: () => {},
    getMenuButtonBoundingClientRect: () => ({ top: 24, height: 32, left: 280 }),
    getWindowInfo: () => ({ statusBarHeight: 20, windowWidth: 375, windowHeight: 667 }),
    createSelectorQuery: () => ({
      select: () => ({ boundingClientRect: () => ({ exec: () => {} }) }),
    }),
  };

  const apiStub = {
    getSessionScope: () => "u-letter-1",
    chatWithPet: async () => ({ reply: "ok" }),
    getCompanionGrowth: async () => mockLetter.companion_growth,
    getPetStatus: async () => ({ status: "ready", greeting: "hi" }),
    getWeeklyLetter: async () => mockLetter,
  };

  const page = loadMiniProgram("pages/pet/index.ts", { wx: wxMock, api: apiStub, app: { globalData: { currentUser: { id: "u-letter-1" } } } });
  page.onLoad();
  await page.onOpenWeeklyLetter();

  assert.equal(modalCalls, 0);
  const msgs = page.data.messages || [];
  assert.equal(msgs.length, 2);
  assert.equal(msgs[0].role, "user");
  assert.equal(msgs[0].content, "看看本周来信");
  assert.equal(msgs[1].role, "pet");
  assert.equal(msgs[1].kind, "weekly_letter");
  assert.equal(msgs[1].letter.title, mockLetter.title);
  assert.equal(page.data.unlockedItem, "暖茶杯");
});

test("resolveMiniProgramState maps WeChat envVersion to subscribe miniprogram_state", () => {
  const filePath = path.join(root, "utils/subscribe.ts");
  const js = ts.transpileModule(fs.readFileSync(filePath, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const mod = { exports: {} };
  vm.runInContext(js, vm.createContext({
    module: mod,
    exports: mod.exports,
    require: (spec) => {
      if (spec === "./featureFlags") return { DIARY_READY_SUBSCRIBE_TMPL_ID: "tmpl_123" };
      throw new Error(`Unexpected require: ${spec}`);
    },
  }));

  assert.equal(mod.exports.resolveMiniProgramState({ getAccountInfoSync: () => ({ miniProgram: { envVersion: "develop" } }) }), "developer");
  assert.equal(mod.exports.resolveMiniProgramState({ getAccountInfoSync: () => ({ miniProgram: { envVersion: "trial" } }) }), "trial");
  assert.equal(mod.exports.resolveMiniProgramState({ getAccountInfoSync: () => ({ miniProgram: { envVersion: "release" } }) }), "formal");
  assert.equal(mod.exports.resolveMiniProgramState({}), "formal");
});

test("pages/generation onRequestSubscribe registers accepted subscribe consent with backend", async () => {
  const registerCalls = [];
  const toasts = [];
  const wxMock = {
    getStorageSync: () => undefined,
    setStorageSync: () => {},
    removeStorageSync: () => {},
    showToast: (opts) => toasts.push(opts.title),
    showShareMenu: () => {},
    redirectTo: () => {},
    getMenuButtonBoundingClientRect: () => ({ top: 24, height: 32, left: 280 }),
    getWindowInfo: () => ({ statusBarHeight: 20, windowWidth: 375 }),
    getAccountInfoSync: () => ({ miniProgram: { envVersion: "develop" } }),
    requestSubscribeMessage: ({ tmplIds, success }) => success({ [tmplIds[0]]: "accept" }),
  };

  let responseToReturn = { job_id: "job-sub-1", subscribed: true, delivered: false, reason: null };
  const apiStub = {
    invalidateDiaryCache: () => {},
    cancelJob: async () => ({}),
    diaryDraftKey: () => "draft",
    waitForJob: async () => {},
    listDiaries: async () => [],
    getDiaryDetail: async () => ({}),
    retryJob: async () => ({}),
    JobCanceledError: class extends Error {},
    registerJobSubscribeNotification: async (jobId, tmplId, state) => {
      registerCalls.push({ jobId, tmplId, state });
      return responseToReturn;
    },
  };

  const page = loadMiniProgram("pages/generation/index.ts", { wx: wxMock, api: apiStub });
  page.setData({ jobId: "job-sub-1" });
  await page.onRequestSubscribe();

  assert.equal(registerCalls.length, 1);
  assert.equal(registerCalls[0].jobId, "job-sub-1");
  assert.equal(registerCalls[0].state, "developer");
  assert.ok(registerCalls[0].tmplId.length > 10);
  assert.equal(page.data.subscribed, true);

  responseToReturn = { job_id: "job-sub-2", subscribed: false, delivered: false, reason: "wechat_binding_required" };
  page.setData({ jobId: "job-sub-2", subscribed: false, subscribing: false });
  await page.onRequestSubscribe();
  assert.equal(page.data.subscribed, false);
  assert.ok(toasts.some((t) => t.includes("微信登录")));
});

test("pages/record onSubmitText requests subscribe synchronously by default and passes autoSubscribed=1", async () => {
  const storage = new Map();
  const events = [];
  const navigated = [];
  const comicJobs = [];

  const wxMock = {
    getStorageSync: (k) => storage.get(k),
    setStorageSync: (k, v) => storage.set(k, v),
    removeStorageSync: (k) => storage.delete(k),
    showToast: () => {},
    showShareMenu: () => {},
    navigateTo: ({ url }) => navigated.push(url),
    getAccountInfoSync: () => ({ miniProgram: { envVersion: "trial" } }),
    getMenuButtonBoundingClientRect: () => ({ top: 24, height: 32, left: 280 }),
    getWindowInfo: () => ({ statusBarHeight: 20, windowWidth: 375 }),
    getRecorderManager: () => ({ onStart() {}, onPause() {}, onResume() {}, onStop() {}, onError() {}, onFrameRecorded() {} }),
    requestSubscribeMessage: ({ tmplIds, success }) => {
      events.push("subscribe_called");
      success({ [tmplIds[0]]: "accept" });
    },
  };

  const apiStub = {
    uploadVoiceFile: async () => ({}),
    polishTranscript: async () => ({}),
    confirmVoiceEntry: async () => ({}),
    createTextEntry: async () => {
      events.push("create_entry_called");
      return { id: "entry-sub-1" };
    },
    saveQuickNoteDiary: () => ({}),
    createComicJob: async (_entryId, _key, _charId, _ref, generation) => {
      comicJobs.push(generation);
      return { job_id: "job-auto-1", status: "queued" };
    },
    uploadDiaryReference: async () => ({}),
    diaryDraftKey: () => "voling_diary_draft:u1",
    ensureIdempotencyKey: () => "idem-sub-1",
    localTimezone: () => "Asia/Shanghai",
    nowIsoDate: () => "2026-12-14",
    getCurrentUser: async () => ({ id: "u1", nickname: "Voling", wechat_bound: true }),
    getActiveCharacterId: () => "xia",
    findJobByKey: async () => null,
    invalidateDiaryCache: () => {},
    registerLocalRecording: () => {},
  };

  const page = loadMiniProgram("pages/record/index.ts", { wx: wxMock, api: apiStub, app: { globalData: { currentUser: { id: "u1" } }, initSession: async () => {} } });
  page.setData({ draftText: "今天天气真好，想生成一篇绘本日记。" });
  await page.onSubmitText();

  assert.equal(events[0], "subscribe_called");
  assert.equal(events[1], "create_entry_called");
  assert.equal(comicJobs.length, 1);
  assert.equal(comicJobs[0].notifyOnComplete, true);
  assert.equal(comicJobs[0].miniprogramState, "trial");
  assert.equal(navigated[0], "/pages/generation/index?jobId=job-auto-1&entryId=entry-sub-1&autoSubscribed=1");
});

test("pages/generation honors autoSubscribed=1 and re-arms subscribe on onRetry", async () => {
  const retryCalls = [];
  let subscribeCalls = 0;
  const wxMock = {
    getStorageSync: () => undefined,
    setStorageSync: () => {},
    removeStorageSync: () => {},
    showToast: () => {},
    showShareMenu: () => {},
    redirectTo: () => {},
    getMenuButtonBoundingClientRect: () => ({ top: 24, height: 32, left: 280 }),
    getWindowInfo: () => ({ statusBarHeight: 20, windowWidth: 375 }),
    getAccountInfoSync: () => ({ miniProgram: { envVersion: "develop" } }),
    requestSubscribeMessage: ({ tmplIds, success }) => {
      subscribeCalls += 1;
      success({ [tmplIds[0]]: "accept" });
    },
  };
  const apiStub = {
    invalidateDiaryCache: () => {},
    cancelJob: async () => ({}),
    diaryDraftKey: () => "draft",
    waitForJob: async () => {},
    listDiaries: async () => [],
    getDiaryDetail: async () => ({}),
    retryJob: async (jobId, opts) => {
      retryCalls.push({ jobId, opts });
      return { job_id: jobId };
    },
    JobCanceledError: class extends Error {},
    registerJobSubscribeNotification: async () => ({ subscribed: true }),
  };

  const page = loadMiniProgram("pages/generation/index.ts", { wx: wxMock, api: apiStub });
  page.onLoad({ jobId: "job-gen-1", entryId: "entry-gen-1", autoSubscribed: "1" });
  assert.equal(page.data.subscribed, true);

  page.setData({ failed: true, subscribed: false });
  await page.onRetry();
  assert.equal(subscribeCalls, 1);
  assert.equal(retryCalls.length, 1);
  assert.equal(retryCalls[0].opts.notifyOnComplete, true);
  assert.equal(retryCalls[0].opts.miniprogramState, "developer");
  assert.equal(page.data.subscribed, true);
  page.onUnload();
});

test("pages/profile defaults diaryNotifyEnabled to true and toggles global preference", async () => {
  const storage = new Map();
  let subscribeCalls = 0;
  const wxMock = {
    getStorageSync: (k) => storage.get(k),
    setStorageSync: (k, v) => storage.set(k, v),
    removeStorageSync: (k) => storage.delete(k),
    showToast: () => {},
    showShareMenu: () => {},
    redirectTo: () => {},
    getMenuButtonBoundingClientRect: () => ({ top: 24, height: 32, left: 280 }),
    getWindowInfo: () => ({ statusBarHeight: 20, windowWidth: 375 }),
    requestSubscribeMessage: ({ tmplIds, success }) => {
      subscribeCalls += 1;
      success({ [tmplIds[0]]: "accept" });
    },
  };
  const apiStub = {
    diaryDraftKey: () => "draft",
    getAccessToken: () => "",
    getCurrentUser: async () => null,
    getPreferences: async () => ({ memory_opt_in: true }),
    logoutUser: async () => {},
    listDiaries: async () => [],
    updatePreferences: async () => ({}),
    getSessionScope: () => "u1",
    getSavedUser: () => null,
  };

  const page = loadMiniProgram("pages/profile/index.ts", { wx: wxMock, api: apiStub });
  page.onLoad();
  assert.equal(page.data.diaryNotifyEnabled, true);

  await page.onToggleDiaryNotify({ detail: { value: false } });
  assert.equal(page.data.diaryNotifyEnabled, false);
  assert.equal(storage.get("voling_diary_notify_enabled"), false);

  await page.onToggleDiaryNotify({ detail: { value: true } });
  assert.equal(page.data.diaryNotifyEnabled, true);
  assert.equal(storage.get("voling_diary_notify_enabled"), true);
  assert.equal(subscribeCalls, 1);
});

test("utils/nav.ts computes +16 capsule padding and exports getSafeNavMetrics", () => {
  const { getNavInfo, getSafeNavMetrics } = loadMiniProgram("utils/nav.ts", {
    wx: {
      getWindowInfo: () => ({ statusBarHeight: 44, windowWidth: 390 }),
      getMenuButtonBoundingClientRect: () => ({ top: 48, height: 32, left: 294 }),
    },
  });
  assert.equal(getSafeNavMetrics, getNavInfo);
  const info = getNavInfo();
  assert.equal(info.statusBarHeight, 44);
  assert.equal(info.navRightPadding, 390 - 294 + 16);
});

test("custom-tab-bar detects iOS platform for liquid glass styling", () => {
  const iosBar = loadMiniProgram("custom-tab-bar/index.ts", {
    wx: { getDeviceInfo: () => ({ platform: "ios" }) },
    app: { globalData: { activeTab: 1 } },
  });
  iosBar.attached();
  assert.equal(iosBar.data.isIOS, true);
  assert.equal(iosBar.data.selected, 1);

  const androidBar = loadMiniProgram("custom-tab-bar/index.ts", {
    wx: { getDeviceInfo: () => ({ platform: "android" }) },
    app: { globalData: { activeTab: 2 } },
  });
  androidBar.attached();
  assert.equal(androidBar.data.isIOS, false);
});

test("final UI spec contracts across bookshelf, record, pet, calendar, and profile", async () => {
  const bookshelfJson = JSON.parse(fs.readFileSync(path.join(root, "pages/bookshelf/index.json"), "utf8"));
  assert.equal(bookshelfJson.navigationBarTextStyle, "black");

  const bookshelfWxml = fs.readFileSync(path.join(root, "pages/bookshelf/index.wxml"), "utf8");
  assert.ok(bookshelfWxml.includes("cover-mood-pill"));
  assert.ok(bookshelfWxml.includes("hub-segment"));

  const recordWxml = fs.readFileSync(path.join(root, "pages/record/index.wxml"), "utf8");
  assert.ok(recordWxml.includes("reference-card"));
  assert.ok(recordWxml.includes("onPrimaryRecordTap"));
  assert.ok(recordWxml.includes("onSaveQuickNote"));
  assert.ok(recordWxml.includes("onSubmitText"));
  assert.equal(recordWxml.includes("page-container"), false);
  assert.equal(recordWxml.includes("compact"), false);

  const recordWxss = fs.readFileSync(path.join(root, "pages/record/index.wxss"), "utf8");
  assert.equal(recordWxss.includes(".record-stage.compact"), false);

  const petWxss = fs.readFileSync(path.join(root, "pages/pet/index.wxss"), "utf8");
  assert.ok(petWxss.includes("124rpx"));

  const redirects = [];
  const calendarPage = loadMiniProgram("pages/calendar/index.ts", {
    wx: {
      redirectTo: (opts) => redirects.push(opts.url),
      setStorageSync: () => {},
      getStorageSync: () => ({}),
    },
    api: {
      getSessionScope: () => "u-cal",
      getAccessToken: () => "tok",
      thumbnailUrl: (u) => `${u}?thumb=1`,
      authenticatedMediaUrl: async (u) => `/cached${u}`,
      listDiaries: async () => [
        { id: "d-cal", title: "日历绘本", entry_date: "2026-10-05", panels: [{ image_url: "/p1.png" }] },
      ],
    },
  });
  const applyCalSetData = calendarPage.setData.bind(calendarPage);
  calendarPage.setData = (patch, cb) => { applyCalSetData(patch); cb?.(); };
  calendarPage.onOpenBookshelf();
  assert.deepEqual(redirects, ["/pages/bookshelf/index"]);
  calendarPage.setData({ year: 2026, month: 10, selectedDate: 5 });
  await calendarPage.fetchDiaries();
  await new Promise((r) => setTimeout(r, 15));
  await new Promise((r) => setImmediate(r));
  const day5 = calendarPage.data.calendarDays.find((d) => d.isCurrentMonth && d.day === 5);
  assert.equal(day5?.cover, "/cached/p1.png?thumb=1");
  calendarPage.onUnload();

  const selectedChars = [];
  const profilePage = loadMiniProgram("pages/profile/index.ts", {
    wx: {
      getStorageSync: () => undefined,
      setStorageSync: () => {},
      showToast: () => {},
      showShareMenu: () => {},
      getMenuButtonBoundingClientRect: () => ({ top: 24, height: 32, left: 280 }),
      getWindowInfo: () => ({ statusBarHeight: 20, windowWidth: 375 }),
    },
    api: {
      diaryDraftKey: () => "draft",
      getAccessToken: () => "",
      getActiveCharacterId: () => "official:xia",
      setActiveCharacterId: (id) => selectedChars.push(id),
      getCurrentUser: async () => null,
      getPreferences: async () => ({ memory_opt_in: true }),
      logoutUser: async () => {},
      listDiaries: async () => [],
      updatePreferences: async () => ({}),
      getSessionScope: () => "u1",
      getSavedUser: () => null,
    },
  });
  profilePage.onLoad();
  assert.equal(profilePage.data.characterPreviewList.length, 4);
  profilePage.onQuickSelectCharacter({ currentTarget: { dataset: { id: "official:chen" } } });
  assert.equal(profilePage.data.activeCharacterId, "official:chen");
  assert.deepEqual(selectedChars, ["official:chen"]);
});

test("pages/diary-home enters calendar directly with in-tab bookshelf toggle and native proportional scroll", async () => {
  for (const rel of [
    "pages/index/index.json",
    "pages/profile/index.json",
  ]) {
    const cfg = JSON.parse(fs.readFileSync(path.join(root, rel), "utf8"));
    assert.notEqual(cfg.disableScroll, true, `${rel} should allow natural native scrolling`);
  }

  const diaryHubJson = JSON.parse(fs.readFileSync(path.join(root, "pages/diary-home/index.json"), "utf8"));
  assert.equal(diaryHubJson.disableScroll, true, "diary-home should pin top header via disableScroll");

  const diaryHubWxml = fs.readFileSync(path.join(root, "pages/diary-home/index.wxml"), "utf8");
  assert.ok(diaryHubWxml.includes('<scroll-view class="diary-hub-scroll" scroll-y>'));
  assert.equal(diaryHubWxml.includes('bounces="{{false}}"'), false);

  const indexWxss = fs.readFileSync(path.join(root, "pages/index/index.wxss"), "utf8");
  assert.ok(indexWxss.includes("min-height: 212rpx"));
  assert.ok(indexWxss.includes("width: 176rpx"));

  const diaryHubWxss = fs.readFileSync(path.join(root, "pages/diary-home/index.wxss"), "utf8");
  assert.ok(diaryHubWxss.includes("height: 74rpx"), "diary-home should use spacious hub-segment");
  assert.ok(diaryHubWxss.includes("padding: 4rpx 36rpx var(--tabbar-safe-bottom)"), "diary-home scroll content should clear tabbar");

  const diaryPage = loadMiniProgram("pages/diary-home/index.ts", {
    wx: {
      getStorageSync: () => ({ year: 2026, month: 10, selectedDate: 5 }),
      setStorageSync: () => {},
      showShareMenu: () => {},
      getWindowInfo: () => ({ statusBarHeight: 20, windowWidth: 375 }),
      getMenuButtonBoundingClientRect: () => ({ top: 24, height: 32, left: 280 }),
    },
    api: {
      getSessionScope: () => "u-hub",
      getAccessToken: () => "tok",
      thumbnailUrl: (u) => `${u}?thumb=1`,
      authenticatedMediaUrl: async (u) => `/cached${u}`,
      subscribeDiaryUpdates: () => () => {},
      diarySyncLabel: () => "",
      listDiaries: async () => [
        { id: "d-hub-1", title: "十月秋风", mood: "开心", entry_date: "2026-10-05", panels: [{ image_url: "/hub1.png" }] },
      ],
    },
  });
  const applySetData = diaryPage.setData.bind(diaryPage);
  diaryPage.setData = (patch, cb) => { applySetData(patch); cb?.(); };
  diaryPage.onLoad();
  await new Promise((r) => setTimeout(r, 20));
  await new Promise((r) => setImmediate(r));

  assert.equal(diaryPage.data.activeView, "calendar");
  assert.equal(diaryPage.data.dayMemories[0]?.id, "d-hub-1");
  const day5 = diaryPage.data.calendarDays.find((d) => d.isCurrentMonth && d.day === 5);
  assert.equal(day5?.cover, "/cached/hub1.png?thumb=1");
  assert.equal(diaryPage.data.books[0]?.id, "d-hub-1");

  diaryPage.onSwitchView({ currentTarget: { dataset: { view: "bookshelf" } } });
  assert.equal(diaryPage.data.activeView, "bookshelf");

  // Warm onShow refresh should preserve resolved covers without flashing loading=true
  let diarySetDataCalls = 0;
  const origDiarySetData = diaryPage.setData.bind(diaryPage);
  diaryPage.setData = (patch, cb) => {
    diarySetDataCalls += 1;
    assert.notEqual(patch.loading, true, "warm refresh should not flash loading spinner");
    origDiarySetData(patch, cb);
  };
  await diaryPage.fetchDiaries();
  await new Promise((r) => setTimeout(r, 15));
  await new Promise((r) => setImmediate(r));
  const day5Warm = diaryPage.data.calendarDays.find((d) => d.isCurrentMonth && d.day === 5);
  assert.equal(day5Warm?.cover, "/cached/hub1.png?thumb=1");
  assert.equal(diaryPage.data.books[0]?.image, "/cached/hub1.png?thumb=1");
  diaryPage.onUnload();
});

test("tab switch does not flicker custom-tab-bar or wipe home covers on warm refresh", async () => {
  const switched = [];
  const bar = loadMiniProgram("custom-tab-bar/index.ts", {
    wx: {
      getDeviceInfo: () => ({ platform: "ios" }),
      switchTab: ({ url }) => switched.push(url),
    },
    app: { globalData: { activeTab: 0 } },
  });
  bar.attached();
  assert.equal(bar.data.selected, 0);

  let setDataCalls = 0;
  const origBarSetData = bar.setData.bind(bar);
  bar.setData = (patch) => {
    setDataCalls += 1;
    origBarSetData(patch);
  };
  bar.methods.setSelected.call(bar, 0);
  assert.equal(setDataCalls, 0);

  bar.methods.switchTab.call(bar, { currentTarget: { dataset: { index: "0", path: "/pages/index/index" } } });
  assert.equal(switched.length, 0);

  bar.methods.switchTab.call(bar, { currentTarget: { dataset: { index: "1", path: "/pages/diary-home/index" } } });
  assert.deepEqual(switched, ["/pages/diary-home/index"]);
  // Leaving page's tab bar instance should NOT mutate selected away from 0
  assert.equal(bar.data.selected, 0);
  assert.equal(setDataCalls, 0);

  const homePage = loadMiniProgram("pages/index/index.ts", {
    wx: {
      getStorageSync: () => undefined,
      setStorageSync: () => {},
      showShareMenu: () => {},
      hideToast: () => {},
      getWindowInfo: () => ({ statusBarHeight: 20, windowWidth: 375 }),
      getMenuButtonBoundingClientRect: () => ({ top: 24, height: 32, left: 280 }),
    },
    api: {
      getSessionScope: () => "u-home",
      getAccessToken: () => "tok",
      localTimezone: () => "Asia/Shanghai",
      diaryDateKey: () => "2026-12-14",
      thumbnailUrl: (u) => `${u}?thumb=1`,
      authenticatedMediaUrl: async (u) => `/cached${u}`,
      subscribeDiaryUpdates: () => () => {},
      diarySyncLabel: () => "",
      diaryDraftKey: () => "draft",
      listDiaries: async () => [
        { id: "d-home-1", title: "今日晴", mood: "开心", entry_date: new Date().toISOString(), panels: [{ image_url: "/home1.png" }] },
      ],
    },
  });
  await homePage.loadHomeDiaries();
  await new Promise((r) => setImmediate(r));
  assert.equal(homePage.data.todayDiary?.cover, "/cached/home1.png?thumb=1");

  const origHomeSetData = homePage.setData.bind(homePage);
  homePage.setData = (patch) => {
    assert.notEqual(patch.diaryLoading, true, "warm home refresh should not flash diaryLoading=true");
    if (patch.todayDiary) {
      assert.equal(patch.todayDiary.cover, "/cached/home1.png?thumb=1", "warm refresh should preserve today cover");
    }
    origHomeSetData(patch);
  };
  await homePage.loadHomeDiaries();
  await new Promise((r) => setImmediate(r));
  homePage.onUnload();

  const tabBarWxss = fs.readFileSync(path.join(root, "custom-tab-bar/index.wxss"), "utf8");
  const tabBarWxml = fs.readFileSync(path.join(root, "custom-tab-bar/index.wxml"), "utf8");
  assert.equal(/backdrop-filter/i.test(tabBarWxss), false, "custom-tab-bar must avoid backdrop-filter to prevent iOS WKWebView flicker");
  assert.equal(/\.tab-item:active\s*\{[^}]*transform:\s*scale/i.test(tabBarWxss), false, "custom-tab-bar must avoid active scale transition flicker");
  assert.match(tabBarWxss, /\.tab-bar-shell/);
  assert.match(tabBarWxml, /tab-bar-shell/);
  assert.match(tabBarWxml, /icon-default/);
  assert.match(tabBarWxml, /icon-active/);
});

test("utils/nav.ts centers Dynamic Island capsule and avoids caching cold-start zero rect", () => {
  let menuCalls = 0;
  const { getNavInfo } = loadMiniProgram("utils/nav.ts", {
    wx: {
      getWindowInfo: () => ({ statusBarHeight: 59, windowWidth: 393, screenHeight: 852, safeArea: { bottom: 818 } }),
      getMenuButtonBoundingClientRect: () => {
        menuCalls += 1;
        if (menuCalls === 1) return { top: 0, height: 0, left: 0 };
        return { top: 54, height: 32, left: 296 };
      },
    },
  });
  const cold = getNavInfo();
  assert.equal(cold.safeAreaBottom, 34);
  const warm = getNavInfo();
  assert.equal(warm.statusBarHeight + warm.navBarHeight / 2, 54 + 16);
  assert.equal(warm.navRightPadding, 393 - 296 + 16);
});

test("custom-tab-bar resolves route on attached without initial Tab 0 flash, and diary-home skips no-op warm fetch", async () => {
  const bar = loadMiniProgram("custom-tab-bar/index.ts", {
    wx: {
      getDeviceInfo: () => ({ platform: "ios" }),
      getWindowInfo: () => ({ screenHeight: 852, safeArea: { bottom: 818 } }),
    },
    app: { globalData: { activeTab: 0 } },
    globals: {
      getCurrentPages: () => [{ route: "pages/pet/index" }],
    },
  });
  assert.equal(bar.data.selected, -1);
  assert.equal(bar.data.bottomInset, 34);
  bar.attached();
  assert.equal(bar.data.selected, 2);

  const diaryPage = loadMiniProgram("pages/diary-home/index.ts", {
    wx: {
      getStorageSync: () => undefined,
      setStorageSync: () => {},
      showShareMenu: () => {},
      getWindowInfo: () => ({ statusBarHeight: 47, windowWidth: 390 }),
      getMenuButtonBoundingClientRect: () => ({ top: 51, height: 32, left: 294 }),
    },
    api: {
      getSessionScope: () => "u-cal",
      getAccessToken: () => "tok",
      thumbnailUrl: (u) => `${u}?thumb=1`,
      authenticatedMediaUrl: async (u) => `/cached${u}`,
      subscribeDiaryUpdates: () => () => {},
      diarySyncLabel: () => "",
      listDiaries: async () => [
        { id: "d-cal-1", title: "日历第一条", mood: "平静", entry_date: "2026-12-14", created_at: "2026-12-14T10:00:00Z", panels: [] },
      ],
    },
  });
  await diaryPage.fetchDiaries();
  let warmSetDataCalls = 0;
  const origSetData = diaryPage.setData.bind(diaryPage);
  diaryPage.setData = (patch, cb) => {
    warmSetDataCalls += 1;
    origSetData(patch, cb);
  };
  await diaryPage.fetchDiaries();
  assert.equal(warmSetDataCalls, 0);
  diaryPage.onUnload();
});
