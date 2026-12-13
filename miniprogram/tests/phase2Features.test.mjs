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

test("subscribe helper handles unconfigured, accepted, and rejected states cleanly", async () => {
  const filePath = path.join(root, "pages/generation/subscribe.ts");
  const js = ts.transpileModule(fs.readFileSync(filePath, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const mod = { exports: {} };
  vm.runInContext(js, vm.createContext({
    module: mod,
    exports: mod.exports,
    require: (spec) => {
      if (spec === "../../utils/featureFlags") return { DIARY_READY_SUBSCRIBE_TMPL_ID: "" };
      throw new Error(`Unexpected require: ${spec}`);
    },
  }));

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
  const filePath = path.join(root, "pages/generation/subscribe.ts");
  const js = ts.transpileModule(fs.readFileSync(filePath, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const mod = { exports: {} };
  vm.runInContext(js, vm.createContext({
    module: mod,
    exports: mod.exports,
    require: (spec) => {
      if (spec === "../../utils/featureFlags") return { DIARY_READY_SUBSCRIBE_TMPL_ID: "tmpl_123" };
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
