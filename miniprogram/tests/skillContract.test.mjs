import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ts = (() => {
  try {
    return require("typescript");
  } catch {
    return require(path.resolve(root, "../web-v2/node_modules/typescript"));
  }
})();

const handoff = require(path.join(root, "utils/agent-handoff.js"));

function compileSkillFile(filePath, customRequire, wxMock = {}) {
  const source = fs.readFileSync(filePath, "utf8");
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(js, {
    module,
    exports: module.exports,
    require: customRequire,
    wx: wxMock,
    console,
    Date,
    Math,
    Set,
    Map,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    Promise,
    JSON,
    Intl,
    encodeURIComponent,
    decodeURIComponent,
  });
  return module.exports;
}

function loadSkillApi(skillDir, relApiFile, wxMock = {}) {
  const cache = new Map();
  const loadResolved = (fullPath) => {
    const tsPath = fullPath.replace(/\.js$/, ".ts");
    if (cache.has(tsPath)) return cache.get(tsPath);
    const exportsObj = compileSkillFile(
      tsPath,
      (specifier) => loadResolved(path.resolve(path.dirname(tsPath), specifier)),
      wxMock,
    );
    cache.set(tsPath, exportsObj);
    return exportsObj;
  };
  return loadResolved(path.resolve(skillDir, relApiFile));
}

function createWxEnv({
  token = "tok-1",
  sessionUser = "user-default",
  requests = [],
  uploads = [],
  uploadFails = false,
  storageInit = {},
  subscribeAccept = true,
  privacyAuthorized = true,
} = {}) {
  const storage = new Map(
    Object.entries({
      ...(token ? { voonie_access_token: token, ...(sessionUser ? { voling_session_user: sessionUser } : {}) } : {}),
      ...storageInit,
    }),
  );
  return {
    storage,
    requests,
    uploads,
    wx: {
      getDeviceInfo: () => ({ platform: "ios" }),
      getAccountInfoSync: () => ({ miniProgram: { envVersion: "trial" } }),
      getStorageSync: (k) => storage.get(k) ?? "",
      setStorageSync: (k, v) => storage.set(k, v),
      removeStorageSync: (k) => storage.delete(k),
      requestAgentPrivacyAuthorization: ({ success }) => success({ authorized: privacyAuthorized }),
      login: ({ success }) => success({ code: "wx-code-123" }),
      requestSubscribeMessage: ({ tmplIds, success }) => success({ [tmplIds[0]]: subscribeAccept ? "accept" : "reject" }),
      request: (opts) => {
        const idx = requests.findIndex((r) => r.match(opts));
        if (idx >= 0) {
          const item = requests[idx];
          if (item.once) requests.splice(idx, 1);
          opts.success(item.reply(opts));
          return;
        }
        opts.success({ statusCode: 404, data: { detail: "unmocked" } });
      },
      uploadFile: (opts) => {
        uploads.push(opts);
        if (uploadFails) {
          opts.success({ statusCode: 500, data: JSON.stringify({ detail: "upload failed" }) });
          return;
        }
        opts.success({ statusCode: 201, data: JSON.stringify({ id: "ref-up-1" }) });
      },
    },
  };
}

test("all 6 declared skills register every mcp.json API and stay within WeChat byte limits", async () => {
  const appJson = JSON.parse(fs.readFileSync(path.join(root, "app.json"), "utf8"));
  assert.equal(Boolean(appJson.agent?.events?.agentReply), true);
  assert.deepEqual(
    appJson.agent.skills.map((s) => s.name),
    ["diary-review", "diary-writing", "voling-pages", "diary-generation", "pet-companion", "character-style"],
  );

  const agentsSize = fs.statSync(path.join(root, "skills/AGENTS.md")).size;
  assert.ok(agentsSize > 100 && agentsSize <= 10000, `AGENTS.md bytes=${agentsSize}`);
  const pageMetaSize = fs.statSync(path.join(root, "page-meta.json")).size;
  assert.ok(pageMetaSize <= 8000, `page-meta.json bytes=${pageMetaSize}`);

  for (const skill of appJson.agent.skills) {
    const skillDir = path.join(root, skill.path);
    const skillMdSize = fs.statSync(path.join(skillDir, "SKILL.md")).size;
    assert.ok(skillMdSize <= 16000, `${skill.name} SKILL.md bytes=${skillMdSize}`);

    const manifest = JSON.parse(fs.readFileSync(path.join(skillDir, "mcp.json"), "utf8"));
    const strippedManifest = JSON.stringify({
      ...manifest,
      apis: (manifest.apis || []).map(({ outputSchema, ...rest }) => rest),
    });
    assert.ok(Buffer.byteLength(strippedManifest, "utf8") <= 24000, `${skill.name} mcp.json too large`);

    const registered = [];
    let replyObserver = null;
    const { wx } = createWxEnv();

    const indexPath = path.join(skillDir, "index.ts");
    const indexJs = ts.transpileModule(fs.readFileSync(indexPath, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    }).outputText;

    const indexMod = { exports: {} };
    vm.runInNewContext(indexJs, {
      module: indexMod,
      exports: indexMod.exports,
      wx: {
        ...wx,
        modelContext: {
          createSkill(skillPath) {
            assert.equal(skillPath, skill.path);
            return {
              use(fn) {
                assert.equal(typeof fn, "function");
              },
              onAgentReply(fn) {
                replyObserver = fn;
              },
              registerAPI(name, fn) {
                assert.equal(typeof fn, "function");
                registered.push(name);
              },
            };
          },
        },
      },
      require(rel) {
        return loadSkillApi(skillDir, rel, wx);
      },
      console,
    });

    assert.equal(typeof replyObserver, "function", `${skill.name} should attach agentReply observer`);
    assert.deepEqual(
      registered.slice().sort(),
      manifest.apis.map((a) => a.name).sort(),
    );
  }
});

test("authMiddleware handles privacy rejection and silent wechat-login", async () => {
  const deniedEnv = createWxEnv({ token: "", privacyAuthorized: false });
  const deniedAuth = loadSkillApi(path.join(root, "skills/shared"), "authMiddleware.ts", deniedEnv.wx);
  const deniedRes = await deniedAuth.ensureSkillAuth();
  assert.equal(deniedRes.ok, false);
  assert.equal(deniedRes.response.structuredContent.status, "privacy_rejected");

  const okEnv = createWxEnv({
    token: "",
    privacyAuthorized: true,
    requests: [
      {
        match: (o) => o.url.endsWith("/api/v1/auth/wechat") && o.method === "POST",
        reply: () => ({ statusCode: 200, data: { access_token: "fresh-jwt", refresh_token: "fresh-rt" } }),
      },
    ],
  });
  const okAuth = loadSkillApi(path.join(root, "skills/shared"), "authMiddleware.ts", okEnv.wx);
  const okRes = await okAuth.ensureSkillAuth();
  assert.equal(okRes.ok, true);
  assert.equal(okEnv.storage.get("voonie_access_token"), "fresh-jwt");
});

test("diary-review masks quick-note prose titles, reads emotion.emotion_label_zh, and buckets Beijing early-morning dates", async () => {
  const todayUtc = new Date().toISOString().slice(0, 10);
  const env = createWxEnv({
    requests: [
      {
        match: (o) => o.url.endsWith("/api/v1/diaries"),
        reply: () => ({
          statusCode: 200,
          data: [
            {
              job_id: "job-101",
              task_id: "job-101",
              entry_id: "entry-101",
              title: "滕王阁序·口述",
              emotion: { emotion_label_zh: "开心", mood_score: 8 },
              entry_date: `${todayUtc}T04:00:00Z`,
              timezone: "Asia/Shanghai",
              raw_transcript: "今天背诵了滕王阁序全文，心情很好。",
              organized_diary: "绝密绘本正文绝不能泄露",
              panels: [{ panel_id: 1, image_url: "/panel1.png" }],
            },
            {
              job_id: "note-202",
              task_id: "note-202",
              entry_id: "entry-202",
              title: "秘密短日记完整正文",
              emotion: { emotion_label_zh: "开心", mood_score: 7 },
              entry_date: "2026-12-14T16:30:00Z", // 北京时间 2026-12-15 00:30
              timezone: "Asia/Shanghai",
              raw_transcript: "秘密短日记完整正文",
              organized_diary: "秘密短日记完整正文",
              panels: [],
            },
          ],
        }),
      },
    ],
  });

  const search = loadSkillApi(path.join(root, "skills/diary-review"), "apis/searchDiaryEntries.ts", env.wx);
  const happyRes = await search({ mood: "开心" });
  assert.equal(happyRes.isError, false);
  assert.equal(happyRes.structuredContent.total, 2);
  assert.equal(happyRes.structuredContent.items[0].pagePath, "/pages/diary/index?id=job-101&fromAgent=1");
  assert.equal(happyRes.structuredContent.items[1].title, "手帐记录（2026-12-15）");
  assert.equal(JSON.stringify(happyRes).includes("秘密短日记完整正文"), false);
  assert.equal(JSON.stringify(happyRes).includes("绝密绘本正文"), false);

  // Searching by prose of quick note must NOT match or leak
  const leakProbe = await search({ keyword: "秘密短日记" });
  assert.equal(leakProbe.structuredContent.total, 0);

  // Beijing early morning 2026-12-14T16:30:00Z should appear on 2026-12-15
  const beijingRes = await search({ dateFrom: "2026-12-15", dateTo: "2026-12-15" });
  assert.ok(beijingRes.structuredContent.items.some((i) => i.diaryId === "note-202"));

  const summary = loadSkillApi(path.join(root, "skills/diary-review"), "apis/getMoodSummary.ts", env.wx);
  const sumRes = await summary({ days: 7 });
  assert.equal(sumRes.isError, false);
  assert.equal(sumRes.structuredContent.dominantMood, "开心");
  assert.equal(JSON.stringify(sumRes).includes("秘密短日记完整正文"), false);
});

test("diary-writing prepareDiaryDraft supports context.query passthrough + imagePath and handoff validation", async () => {
  const prepare = loadSkillApi(path.join(root, "skills/diary-writing"), "apis/prepareDiaryDraft.ts", {});
  const ok = await prepare({ imagePath: "wxfile://tmp_photo_01.jpg", date: "2026-12-15" }, { query: "今天加班后去吃了火锅" });
  assert.equal(ok.isError, false);
  assert.equal(ok.structuredContent.hasImage, true);
  const parsed = handoff.parseHandoff({ path: "/pages/record/index", query: ok.handoff.query });
  assert.equal(parsed?.text, "今天加班后去吃了火锅");
  assert.equal(parsed?.imagePath, "wxfile://tmp_photo_01.jpg");
  assert.equal(parsed?.date, "2026-12-15");

  const badImg = await prepare({ text: "hello", imagePath: "javascript:alert(1)" });
  assert.equal(badImg.isError, true);
  assert.equal(handoff.parseHandoff({ path: "/pages/record/index", query: "imagePath=wxfile%3A%2F%2F..%2Fsecret.png" }), null);
  assert.equal(handoff.parseHandoff({ path: "/pages/diary/index", query: "id=d-101&fromAgent=1" })?.id, "d-101");
  assert.equal(handoff.parseHandoff({ path: "/pages/generation/index", query: "jobId=j1&entryId=e1&fromAgent=1" })?.jobId, "j1");
});

test("diary-generation enforces confirmed===true, sends UTC-offset entry_date, fails closed on image upload, checks subscribed===true, and recognizes status==='done'", async () => {
  let capturedEntryBody = null;
  let comicJobCalls = 0;
  let subscribeResult = { job_id: "job-77", subscribed: false };

  const makeRequests = () => [
    {
      match: (o) => o.url.endsWith("/api/v1/entries/text"),
      reply: (o) => {
        capturedEntryBody = o.data;
        return { statusCode: 201, data: { id: "entry-88" } };
      },
    },
    {
      match: (o) => o.url.endsWith("/api/v1/entries/entry-88/comic-jobs"),
      reply: () => {
        comicJobCalls += 1;
        return { statusCode: 202, data: { job_id: "job-77", status: "queued" } };
      },
    },
    {
      match: (o) => o.url.endsWith("/api/v1/jobs/job-77/subscribe"),
      reply: () => ({ statusCode: 200, data: subscribeResult }),
    },
    {
      match: (o) => o.url.endsWith("/api/v1/jobs/job-77"),
      reply: () => ({ statusCode: 200, data: { job_id: "job-77", status: "done", progress: 1.0, result: { job_id: "job-77" } } }),
    },
    {
      match: (o) => o.url.endsWith("/api/v1/jobs/job-running"),
      reply: () => ({ statusCode: 200, data: { job_id: "job-running", status: "running", progress: 0.65 } }),
    },
  ];

  // 1. Unconfirmed -> confirmation_required, 0 network calls
  const unconfirmedEnv = createWxEnv({ requests: makeRequests() });
  const trigger1 = loadSkillApi(path.join(root, "skills/diary-generation"), "apis/triggerDiaryGeneration.ts", unconfirmedEnv.wx);
  const unconf = await trigger1({ text: "今天晚霞很美", confirmed: false });
  assert.equal(unconf.structuredContent.status, "confirmation_required");
  assert.equal(comicJobCalls, 0);

  // 2. Reference upload fails -> fail closed, 0 comic-jobs calls
  const failUploadEnv = createWxEnv({ requests: makeRequests(), uploadFails: true });
  const trigger2 = loadSkillApi(path.join(root, "skills/diary-generation"), "apis/triggerDiaryGeneration.ts", failUploadEnv.wx);
  const failUploadRes = await trigger2({ text: "今天晚霞很美", imagePath: "wxfile://ref1.jpg", confirmed: true });
  assert.equal(failUploadRes.structuredContent.status, "reference_upload_failed");
  assert.equal(comicJobCalls, 0);
  assert.equal(failUploadEnv.uploads[0].name, "image_file");
  assert.equal(failUploadEnv.uploads[0].formData.reference_type, "combined");

  // 3. Confirmed + backend subscribed=false -> subscribeAccepted=false; UTC-offset entry_date verified
  const okEnv = createWxEnv({ requests: makeRequests() });
  const trigger3 = loadSkillApi(path.join(root, "skills/diary-generation"), "apis/triggerDiaryGeneration.ts", okEnv.wx);
  const okRes = await trigger3({ text: "傍晚散步看到了很好看的晚霞", date: "2026-12-15", imagePath: "wxfile://ref1.jpg", confirmed: true });
  assert.equal(okRes.structuredContent.jobId, "job-77");
  assert.equal(okRes.structuredContent.subscribeAccepted, false);
  assert.ok(!JSON.stringify(okRes).includes("晚霞"));
  let owner = "user-default";
  const progressPage = evaluationPage("generation", okEnv.wx, {
    getSessionScope: () => owner,
    waitForJob: (id, notify) => {
      assert.equal(id, "job-77");
      notify({ status: "running", stage: "rendering", progress: 0.45 });
      return new Promise(() => {});
    },
  });
  progressPage.onLoad({ fromAgent: "1", jobId: "job-77" });
  assert.match(progressPage.data.jobPreview, /晚霞/);
  assert.match(progressPage.data.jobFormat, /4:3.*治愈水彩/);
  assert.equal(progressPage.data.jobStage, "绘制插图");
  assert.equal(progressPage.data.percent, 45);
  owner = "other";
  progressPage.onShow();
  assert.equal(progressPage.data.jobPreview, "");
  assert.equal(capturedEntryBody.entry_date, "2026-12-15T12:00:00+08:00");
  assert.equal(comicJobCalls, 1);

  // 4. Backend subscribed=true -> subscribeAccepted=true
  subscribeResult = { job_id: "job-77", subscribed: true };
  const okRes2 = await trigger3({ text: "再次确认生成绘本", confirmed: true });
  assert.equal(okRes2.structuredContent.subscribeAccepted, true);

  // 5. checkGenerationJob recognizes status === 'done', normalizes 0..1 progress, handles 404
  const checkGen = loadSkillApi(path.join(root, "skills/diary-generation"), "apis/checkGenerationJob.ts", okEnv.wx);
  const doneRes = await checkGen({ jobId: "job-77" });
  assert.equal(doneRes.structuredContent.status, "done");
  assert.equal(doneRes.structuredContent.progress, 100);
  assert.equal(doneRes.structuredContent.pagePath, "/pages/diary/index?id=job-77&fromAgent=1");

  const runRes = await checkGen({ jobId: "job-running" });
  assert.equal(runRes.structuredContent.progress, 65);

  const missingRes = await checkGen({ jobId: "nonexistent_smoke_check" });
  assert.equal(missingRes.isError, false);
  assert.equal(missingRes.structuredContent.status, "not_found");
});

test("pet-companion and character-style enforce unified auth, return avatars, and persist character/style", async () => {
  const unauthEnv = createWxEnv({ token: "", privacyAuthorized: false });
  const unauthSetChar = loadSkillApi(path.join(root, "skills/character-style"), "apis/setDefaultCharacter.ts", unauthEnv.wx);
  const deniedChar = await unauthSetChar({ confirmed: true, characterId: "南乔" });
  assert.equal(deniedChar.structuredContent.status, "privacy_rejected");
  assert.equal(unauthEnv.storage.get("voling_active_character_id"), undefined);

  const env = createWxEnv({
    requests: [
      {
        match: (o) => o.url.endsWith("/api/v1/pet/chat"),
        reply: () => ({ statusCode: 200, data: { reply: "汪！今天辛苦啦。", pet_action: "wag_tail" } }),
      },
      {
        match: (o) => o.url.includes("/api/v1/pet/weekly-letter"),
        reply: () => ({ statusCode: 200, data: { title: "周信", entry_count: 3, active_days: 2, dominant_mood: "开心", closing_note: "下周也一起" } }),
      },
      {
        match: (o) => o.url.endsWith("/api/v1/characters"),
        reply: () => ({ statusCode: 200, data: [{ id: "custom-9", name: "小橘", description: "橘色毛衣", avatar_url: "/char9.jpg" }] }),
      },
    ],
  });

  const chat = loadSkillApi(path.join(root, "skills/pet-companion"), "apis/chatWithVonnie.ts", env.wx);
  const chatRes = await chat({}, { query: "今天有点累" });
  assert.equal(chatRes.structuredContent.reply, "汪！今天辛苦啦。");

  const weekly = loadSkillApi(path.join(root, "skills/pet-companion"), "apis/getWeeklyLetterOverview.ts", env.wx);
  const weeklyRes = await weekly({ days: 7 });
  assert.equal(weeklyRes.structuredContent.entryCount, 3);

  const listChars = loadSkillApi(path.join(root, "skills/character-style"), "apis/listDiaryCharacters.ts", env.wx);
  const charsRes = await listChars({});
  assert.equal(charsRes.structuredContent.characters.length, 5);
  assert.ok(charsRes.structuredContent.characters[0].avatar.includes("/assets/images/characters/"));

  const setChar = loadSkillApi(path.join(root, "skills/character-style"), "apis/setDefaultCharacter.ts", env.wx);
  const setRes = await setChar({ confirmed: true, characterId: "南乔" });
  assert.equal(setRes.structuredContent.activeCharacterId, "official:nan");
  assert.equal(env.storage.get("voling_active_character_id"), "official:nan");

  const setStyle = loadSkillApi(path.join(root, "skills/character-style"), "apis/setDefaultStyle.ts", env.wx);
  const styleRes = await setStyle({ confirmed: true, stylePreset: "复古手帐" });
  assert.equal(styleRes.structuredContent.activeStylePreset, "retro_comic");
  assert.equal(env.storage.get("voling_default_style_preset"), "retro_comic");
});

test("audit-2 & audit-3 fixes: account-scoped multi-draft recovery, logout cleanup, entryId preservation, cancelled job, style sync, coverUrl", async () => {
  const { parseHandoff } = require(path.join(root, "utils/agent-handoff.js"));

  // Helper replicating pages/record/index.ts consumeScopedRecoveryDraft behavior against mock wx storage
  const consumeOnRecord = (wxMock, draftId) => {
    const token = wxMock.getStorageSync("voonie_access_token");
    const scope = token ? wxMock.getStorageSync("voling_session_user") || "" : "";
    if (!scope || !draftId) return null;
    const key = `voling_agent_recovery_drafts:${scope}`;
    const rawMap = wxMock.getStorageSync(key);
    if (!rawMap || typeof rawMap !== "object" || Array.isArray(rawMap)) return null;
    const map = { ...rawMap };
    const record = map[draftId];
    delete map[draftId];
    if (Object.keys(map).length > 0) wxMock.setStorageSync(key, map);
    else wxMock.removeStorageSync(key);
    if (!record || record.ownerScope !== scope || record.draftId !== draftId || record.consumed === true) return null;
    return record;
  };

  // 1. P0 Cross-account isolation: Account A draft cannot be read by Account B
  const sharedStorage = new Map([
    ["voonie_access_token", "tok-a"],
    ["voling_session_user", "user-a"],
  ]);
  const makeSharedWx = () => ({
    getDeviceInfo: () => ({ platform: "ios" }),
    getAccountInfoSync: () => ({ miniProgram: { envVersion: "trial" } }),
    getStorageSync: (k) => sharedStorage.get(k) ?? "",
    setStorageSync: (k, v) => sharedStorage.set(k, v),
    removeStorageSync: (k) => sharedStorage.delete(k),
  });
  const wxA = makeSharedWx();
  const triggerA = loadSkillApi(path.join(root, "skills/diary-generation"), "apis/triggerDiaryGeneration.ts", wxA);
  const unconfA = await triggerA({ text: "synthetic secret-A", date: "2026-12-15", confirmed: false });
  assert.equal(unconfA.structuredContent.status, "confirmation_required");
  const unconfJson = JSON.stringify(unconfA);
  assert.equal(unconfJson.includes("synthetic"), false);
  assert.equal(unconfJson.includes("secret-A"), false);
  assert.equal(sharedStorage.get("voling_pending_agent_recovery_draft"), undefined);

  const recParsedA = parseHandoff({ path: "/pages/record/index", query: unconfA.structuredContent.pagePath.split("?")[1] });
  assert.ok(recParsedA && recParsedA.draftId && recParsedA.fromAgent === true);

  // Switch active session to Account B without manually deleting user-a's key
  sharedStorage.set("voonie_access_token", "tok-b");
  sharedStorage.set("voling_session_user", "user-b");
  assert.equal(consumeOnRecord(wxA, recParsedA.draftId), null);

  // Switch back to Account A: draft A is still intact and readable ONLY by Account A
  sharedStorage.set("voonie_access_token", "tok-a");
  sharedStorage.set("voling_session_user", "user-a");
  const restoredA = consumeOnRecord(wxA, recParsedA.draftId);
  assert.equal(restoredA.text, "synthetic secret-A");
  assert.equal(restoredA.date, "2026-12-15");

  // 2. P1 Consecutive drafts do not overwrite each other & each draft is single-use
  const draftRes1 = await triggerA({ text: "first draft content", confirmed: false });
  const draftRes2 = await triggerA({ text: "second draft content", confirmed: false });
  const id1 = parseHandoff({ path: "/pages/record/index", query: draftRes1.handoff.query }).draftId;
  const id2 = parseHandoff({ path: "/pages/record/index", query: draftRes2.handoff.query }).draftId;
  assert.notEqual(id1, id2);
  assert.notEqual(draftRes1.structuredContent.pagePath, draftRes2.structuredContent.pagePath);
  assert.equal(consumeOnRecord(wxA, id1).text, "first draft content");
  assert.equal(consumeOnRecord(wxA, id2).text, "second draft content");
  assert.equal(consumeOnRecord(wxA, id1), null);

  // 3. P0 Logout cleanup wired in utils/api.ts clearTokens & setSessionUser
  const apiSrc = fs.readFileSync(path.join(root, "utils/api.ts"), "utf8");
  assert.match(apiSrc, /clearRecoveryDraftsForScope\(previousScope\)/);
  assert.match(apiSrc, /voling_agent_recovery_drafts:\$\{scope\}/);

  // 4. P1 Reference upload failure preserves entryId + draftId and leaks zero prose
  const failUploadEnv = createWxEnv({
    sessionUser: "user-99",
    requests: [
      { match: (o) => o.url.endsWith("/api/v1/entries/text"), reply: () => ({ statusCode: 201, data: { id: "entry-99" } }) },
    ],
    uploadFails: true,
  });
  const trigger2 = loadSkillApi(path.join(root, "skills/diary-generation"), "apis/triggerDiaryGeneration.ts", failUploadEnv.wx);
  const failRes = await trigger2({ text: "synthetic secret with photo", imagePath: "wxfile://ref1.jpg", confirmed: true });
  assert.equal(failRes.structuredContent.status, "reference_upload_failed");
  const failJson = JSON.stringify(failRes);
  assert.equal(failJson.includes("synthetic"), false);
  assert.equal(failJson.includes("secret"), false);
  const genParsed2 = parseHandoff({ path: "/pages/generation/index", query: failRes.handoff.query });
  assert.ok(genParsed2 && genParsed2.entryId === "entry-99" && genParsed2.draftId);
  const savedFail = consumeOnRecord(failUploadEnv.wx, genParsed2.draftId);
  assert.equal(savedFail.text, "synthetic secret with photo");
  assert.equal(savedFail.imagePath, "wxfile://ref1.jpg");
  assert.equal(savedFail.entryId, "entry-99");

  // 5. Cancelled job is handled explicitly
  const cancelEnv = createWxEnv({
    requests: [
      { match: (o) => o.url.endsWith("/api/v1/jobs/job-cancelled"), reply: () => ({ statusCode: 200, data: { job_id: "job-cancelled", status: "cancelled", progress: 0 } }) },
    ],
  });
  const checkGen = loadSkillApi(path.join(root, "skills/diary-generation"), "apis/checkGenerationJob.ts", cancelEnv.wx);
  const cancelRes = await checkGen({ jobId: "job-cancelled" });
  assert.equal(cancelRes.structuredContent.status, "cancelled");
  assert.match(cancelRes.content[0].text, /已取消/);
  assert.equal(cancelRes.content[0].text.includes("正在为你绘制中"), false);

  // 6. setDefaultStyle accepts pages/record alias ("经典手绘") and pages/record + pages/generation wire storage/redirect/entryId
  const styleEnv = createWxEnv();
  const setStyle = loadSkillApi(path.join(root, "skills/character-style"), "apis/setDefaultStyle.ts", styleEnv.wx);
  const aliasRes = await setStyle({ confirmed: true, stylePreset: "经典手绘" });
  assert.equal(aliasRes.structuredContent.activeStylePreset, "chibi_manga");
  assert.equal(styleEnv.storage.get("voling_default_style_preset"), "chibi_manga");

  const recordSrc = fs.readFileSync(path.join(root, "pages/record/index.ts"), "utf8");
  assert.match(recordSrc, /voling_default_style_preset/);
  assert.match(recordSrc, /voling_agent_recovery_drafts:/);
  assert.match(recordSrc, /entryId:\s*recovered\.entryId/);

  const genSrc = fs.readFileSync(path.join(root, "pages/generation/index.ts"), "utf8");
  assert.match(genSrc, /options\.draftId/);
  assert.match(genSrc, /buildRecordRecoveryUrl/);

  // 7. searchDiaryEntries filters both /media/ and /api/v1/ auth-gated URLs from coverUrl
  const searchEnv = createWxEnv({
    requests: [
      {
        match: (o) => o.url.endsWith("/api/v1/diaries"),
        reply: () => ({
          statusCode: 200,
          data: [
            { job_id: "d-auth-api", title: "鉴权API封面", entry_date: "2026-12-15T12:00:00+08:00", panels: [{ image_url: "https://vonnie.xyz/api/v1/media/p1.jpg" }] },
            { job_id: "d-auth-media", title: "鉴权Media封面", entry_date: "2026-12-15T12:00:00+08:00", panels: [{ image_url: "https://vonnie.xyz/media/panel_1.jpg" }] },
            { job_id: "d-pub", title: "公开封面", entry_date: "2026-12-15T12:00:00+08:00", panels: [{ image_url: "https://cdn.example.com/public/cover.jpg" }] },
          ],
        }),
      },
    ],
  });
  const search = loadSkillApi(path.join(root, "skills/diary-review"), "apis/searchDiaryEntries.ts", searchEnv.wx);
  const searchRes = await search({});
  assert.equal(searchRes.structuredContent.items[0].coverUrl, "");
  assert.equal(searchRes.structuredContent.items[1].coverUrl, "");
  assert.equal(searchRes.structuredContent.items[2].coverUrl, "https://cdn.example.com/public/cover.jpg");

  // 8. AGENTS.md lists setDefaultStyle
  const agentsMd = fs.readFileSync(path.join(root, "skills/AGENTS.md"), "utf8");
  assert.match(agentsMd, /setDefaultStyle/);
});

test("audit-4 fixes: async account-switch isolation, modal cancel preserves draft, comic-jobs failure preserves jobKey", async () => {
  // 1. P0 Async account switch mid-flight (on /entries/text failure and /comic-jobs failure)
  for (const failStage of ["entries_text", "comic_jobs"]) {
    const storage = new Map([
      ["voonie_access_token", "tok-a"],
      ["voling_session_user", "user-a"],
    ]);
    const wxMock = {
      getDeviceInfo: () => ({ platform: "ios" }),
      getAccountInfoSync: () => ({ miniProgram: { envVersion: "trial" } }),
      getStorageSync: (k) => storage.get(k) ?? "",
      setStorageSync: (k, v) => storage.set(k, v),
      removeStorageSync: (k) => storage.delete(k),
      request: (opts) => {
        if (opts.url.endsWith("/api/v1/entries/text")) {
          if (failStage === "entries_text") {
            storage.set("voonie_access_token", "tok-b");
            storage.set("voling_session_user", "user-b");
            opts.success({ statusCode: 500, data: { detail: "boom" } });
            return;
          }
          opts.success({ statusCode: 201, data: { id: "entry-a-1" } });
          return;
        }
        if (opts.url.includes("/comic-jobs")) {
          storage.set("voonie_access_token", "tok-b");
          storage.set("voling_session_user", "user-b");
          opts.success({ statusCode: 504, data: { detail: "timeout" } });
          return;
        }
        opts.success({ statusCode: 404, data: { detail: "unmocked" } });
      },
    };
    const trigger = loadSkillApi(path.join(root, "skills/diary-generation"), "apis/triggerDiaryGeneration.ts", wxMock);
    const res = await trigger({ text: "secret-A-in-flight", confirmed: true });
    assert.equal(res.structuredContent.status, "session_changed", `expected session_changed on ${failStage}`);
    assert.equal(JSON.stringify(res).includes("secret-A-in-flight"), false);
    assert.equal(storage.get("voling_agent_recovery_drafts:user-b"), undefined);
    assert.equal(storage.get("voling_agent_recovery_drafts:user-a"), undefined);
  }

  // 2. P1 Comic job timeout preserves comicIdempotencyKey + comicRequestSnapshot + entryId
  let capturedJobKey = "";
  const timeoutEnv = createWxEnv({
    sessionUser: "user-a",
    requests: [
      { match: (o) => o.url.endsWith("/api/v1/entries/text"), reply: () => ({ statusCode: 201, data: { id: "entry-77" } }) },
      {
        match: (o) => o.url.includes("/comic-jobs"),
        reply: (o) => {
          capturedJobKey = o.header["Idempotency-Key"] || "";
          return { statusCode: 504, data: { detail: "gateway timeout" } };
        },
      },
    ],
  });
  const triggerTimeout = loadSkillApi(path.join(root, "skills/diary-generation"), "apis/triggerDiaryGeneration.ts", timeoutEnv.wx);
  const timeoutRes = await triggerTimeout({
    text: "傍晚的晚霞",
    stylePreset: "retro_comic",
    aspectRatio: "1:1",
    confirmed: true,
  });
  assert.equal(timeoutRes.structuredContent.status, "navigation_pending");
  assert.equal(timeoutRes.structuredContent.entryId, "entry-77");
  const parsedTimeout = handoff.parseHandoff({ path: "/pages/record/index", query: timeoutRes.handoff.query });
  assert.ok(parsedTimeout && parsedTimeout.draftId && parsedTimeout.entryId === "entry-77");
  const storedMap = timeoutEnv.storage.get("voling_agent_recovery_drafts:user-a");
  const savedRecord = storedMap[parsedTimeout.draftId];
  assert.equal(savedRecord.comicIdempotencyKey, capturedJobKey);
  assert.equal(savedRecord.stylePreset, "retro_comic");
  assert.equal(savedRecord.aspectRatio, "1:1");
  assert.equal(
    savedRecord.comicRequestSnapshot,
    JSON.stringify({ text: "傍晚的晚霞", ids: [], style: "retro_comic", aspect: "1:1", character: "official:xia" }),
  );

  // 3. P1 Real pages/record/index.ts consumeAgentHandoff: non-blocking notice bar applies agent draft, restore puts local draft & recovery record back
  const recordSource = fs.readFileSync(path.join(root, "pages/record/index.ts"), "utf8");
  const recordJs = ts.transpileModule(recordSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;

  const pageStorage = timeoutEnv.storage;
  let recordUser = "user-a";
  const draftWrites = new Map();
  let pageConfig = null;
  const wxPageMock = {
    getStorageSync: (k) => pageStorage.get(k) ?? "",
    setStorageSync: (k, v) => pageStorage.set(k, v),
    removeStorageSync: (k) => pageStorage.delete(k),
    showToast: () => {},
    showModal: () => { throw new Error("consumeAgentHandoff must not show blocking wx.showModal"); },
  };
  const appMock = { globalData: { agentHandoffState: null } };
  const recordRequire = (specifier) => {
    if (specifier === "../../utils/agent-handoff") return handoff;
    if (specifier === "../../utils/api") {
      return {
        diaryDraftKey: () => "voonie_diary_draft:" + recordUser,
        ensureIdempotencyKey: () => "k-1",
        getSessionScope: () => recordUser,
        uploadVoiceFile: () => {}, polishTranscript: () => {}, confirmVoiceEntry: () => {},
        createTextEntry: () => {}, saveQuickNoteDiary: () => {}, createComicJob: () => {},
        uploadDiaryReference: () => {}, localTimezone: () => "Asia/Shanghai", nowIsoDate: () => "",
        getCurrentUser: () => {}, getActiveCharacterId: () => "official:xia", findJobByKey: () => {},
        invalidateDiaryCache: () => {}, registerLocalRecording: () => {},
      };
    }
    if (specifier === "../../utils/draftStorage") {
      return {
        readDiaryDraft: (k) => draftWrites.get(k) || {},
        writeDiaryDraft: (k, v) => { draftWrites.set(k, v); return true; },
        removeDiaryDraft: (k) => draftWrites.delete(k),
        writeTextDraft: () => true,
      };
    }
    if (specifier === "../../utils/recorder") return { recorderInstance: { setCallbacks() {}, stop() {}, pause() {} } };
    if (specifier === "../../utils/nav") return { getNavInfo: () => ({ statusBarHeight: 20, navBarHeight: 44, navRightPadding: 96 }) };
    if (specifier === "../../utils/privacy") return { ensurePrivacyAuthorized: async () => true };
    if (specifier === "../../utils/transcriptLayout") return { paragraphizeTranscript: (s) => [s] };
    if (specifier === "../../utils/asyncPool") return { createPool: () => async (fn) => fn() };
    if (specifier === "../../utils/referenceDraft") return { normalizeReferences: () => [], paragraphAnchor: () => "" };
    if (specifier === "../../utils/homeShare") return { enableHomeShareMenu: () => {}, homeShareHandlers: {} };
    if (specifier === "../../utils/subscribe") return { isDiaryReadyNotifyEnabled: () => true, requestDiaryReadySubscribe: async () => ({}), resolveMiniProgramState: () => "trial" };
    throw new Error(`Unexpected require: ${specifier}`);
  };
  vm.runInNewContext(recordJs, {
    module: { exports: {} },
    exports: {},
    require: recordRequire,
    wx: wxPageMock,
    getApp: () => appMock,
    Page: (cfg) => { pageConfig = cfg; },
    console, Date, Math, Set, Map, Array, Object, String, Number, Boolean, RegExp, Error, Promise, JSON,
    setTimeout, clearTimeout, encodeURIComponent, decodeURIComponent,
  });

  const pageInstance = {
    ...pageConfig,
    data: { ...pageConfig.data, draftText: "原稿内容", references: [] },
    setData(patch) { Object.assign(this.data, patch); },
    onDraftTextInput(e) { this.data.draftText = e.detail.value; },
    flushTextDraft() { return true; },
    persistReference: async (p) => p,
    saveReferences(next) { this.data.references = next; },
  };

  // First handoff: non-blocking banner shows, agent draft applies immediately without wx.showModal
  pageInstance.agentDraftQuery = parsedTimeout;
  pageInstance.consumeAgentHandoff();
  assert.equal(pageInstance.data.draftText, "傍晚的晚霞");
  assert.equal(pageInstance.data.stylePreset, "retro_comic");
  assert.equal(pageInstance.data.aspectRatio, "1:1");
  assert.equal(pageInstance.data.showAgentDraftNotice, true);
  assert.equal(pageStorage.get("voling_agent_recovery_drafts:user-a"), undefined);
  const restoredDraft = draftWrites.get("voonie_diary_draft:user-a");
  assert.equal(restoredDraft.entryId, "entry-77");
  assert.equal(restoredDraft.comicIdempotencyKey, capturedJobKey);

  // User taps "恢复原稿" on the non-blocking banner -> local draft & recovery record restored
  pageInstance.onRestoreStashedDraft();
  assert.equal(pageInstance.data.draftText, "原稿内容");
  assert.equal(pageInstance.data.showAgentDraftNotice, false);
  assert.ok(pageStorage.get("voling_agent_recovery_drafts:user-a")[parsedTimeout.draftId]);

  // Re-applying handoff succeeds again and deletes recovery record
  pageInstance.agentDraftQuery = parsedTimeout;
  pageInstance.consumeAgentHandoff();
  assert.equal(pageInstance.data.draftText, "傍晚的晚霞");
  assert.equal(pageStorage.get("voling_agent_recovery_drafts:user-a"), undefined);

  // A stale tap can arrive after a session change, before the next onShow.
  pageInstance.draftOwnerKey = "voonie_diary_draft:user-a";
  const previousStash = pageInstance.stashedLocalDraft;
  assert.ok(previousStash);
  recordUser = "user-b";
  pageInstance.onRestoreStashedDraft();
  assert.equal(pageInstance.data.draftText, "");
  assert.equal(pageInstance.stashedLocalDraft, null);
  assert.equal(pageInstance.data.showAgentDraftNotice, false);
  pageInstance.stashedLocalDraft = previousStash;
  pageInstance.draftOwnerKey = "voonie_diary_draft:user-a";
  pageInstance.data.showAgentDraftNotice = true;
  pageInstance.restoreAudioDraft();
  assert.equal(pageInstance.stashedLocalDraft, null);
  assert.equal(pageInstance.data.showAgentDraftNotice, false);
  assert.equal(pageInstance.data.draftText, "");
  assert.equal(draftWrites.has("voonie_diary_draft:user-b"), false);
});

test("audit-5 fixes: 401 refresh session pinning, storage-fail preserves recovery draft, undated entryDate+timezone reuse", async () => {
  // 1. P0: 401 during mid-flight account switch must NOT refresh with Account B or replay Account A's payload
  for (const switchDuring of ["entries_401", "refresh_inflight"]) {
    const sentRequests = [];
    const storage = new Map([
      ["voonie_access_token", "tok-a"],
      ["voonie_refresh_token", "ref-a"],
      ["voling_session_user", "user-a"],
    ]);
    const wxMock = {
      getDeviceInfo: () => ({ platform: "ios" }),
      getAccountInfoSync: () => ({ miniProgram: { envVersion: "trial" } }),
      getStorageSync: (k) => storage.get(k) ?? "",
      setStorageSync: (k, v) => storage.set(k, v),
      removeStorageSync: (k) => storage.delete(k),
      request: (opts) => {
        sentRequests.push({ url: opts.url, auth: opts.header?.Authorization, data: opts.data });
        if (opts.url.endsWith("/api/v1/entries/text")) {
          if (switchDuring === "entries_401") {
            storage.set("voonie_access_token", "tok-b");
            storage.set("voonie_refresh_token", "ref-b");
            storage.set("voling_session_user", "user-b");
          }
          opts.success({ statusCode: 401, data: { detail: "expired" } });
          return;
        }
        if (opts.url.endsWith("/api/v1/auth/refresh")) {
          if (switchDuring === "refresh_inflight") {
            storage.set("voonie_access_token", "tok-b");
            storage.set("voonie_refresh_token", "ref-b");
            storage.set("voling_session_user", "user-b");
          }
          opts.success({ statusCode: 200, data: { access_token: "tok-a-new", refresh_token: "ref-a-new" } });
          return;
        }
        opts.success({ statusCode: 404, data: { detail: "unmocked" } });
      },
    };
    const trigger = loadSkillApi(path.join(root, "skills/diary-generation"), "apis/triggerDiaryGeneration.ts", wxMock);
    const res = await trigger({ text: "secret-A-401", confirmed: true });
    assert.equal(res.structuredContent.status, "session_changed");
    assert.equal(sentRequests.filter((r) => r.url.endsWith("/api/v1/entries/text")).length, 1);
    if (switchDuring === "entries_401") {
      assert.equal(sentRequests.filter((r) => r.url.endsWith("/api/v1/auth/refresh")).length, 0);
    } else {
      // Account B's tokens must never be overwritten by Account A's stale refresh
      assert.equal(storage.get("voonie_access_token"), "tok-b");
      assert.equal(storage.get("voling_session_user"), "user-b");
    }
    assert.equal(storage.get("voling_agent_recovery_drafts:user-a"), undefined);
    assert.equal(storage.get("voling_agent_recovery_drafts:user-b"), undefined);
  }

  // 2. P1: Undated /entries/text timeout preserves exact entryDate+timezone, and storage-fail keeps recovery draft intact
  let capturedSentEntry = null;
  const timeoutEnv = createWxEnv({
    sessionUser: "user-a",
    requests: [
      {
        match: (o) => o.url.endsWith("/api/v1/entries/text"),
        reply: (o) => {
          capturedSentEntry = o.data;
          return { statusCode: 504, data: { detail: "gateway timeout" } };
        },
      },
    ],
  });
  const triggerTimeout = loadSkillApi(path.join(root, "skills/diary-generation"), "apis/triggerDiaryGeneration.ts", timeoutEnv.wx);
  const timeoutRes = await triggerTimeout({ text: "今晚的风很舒服", confirmed: true });
  assert.equal(timeoutRes.structuredContent.status, "navigation_pending");
  const parsedTimeout = handoff.parseHandoff({ path: "/pages/record/index", query: timeoutRes.handoff.query });
  assert.ok(parsedTimeout && parsedTimeout.draftId);

  const recordSource = fs.readFileSync(path.join(root, "pages/record/index.ts"), "utf8");
  const recordJs = ts.transpileModule(recordSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;

  let allowWrite = false;
  const pageStorage = timeoutEnv.storage;
  const draftWrites = new Map();
  let pageConfig = null;
  const wxPageMock = {
    getStorageSync: (k) => pageStorage.get(k) ?? "",
    setStorageSync: (k, v) => pageStorage.set(k, v),
    removeStorageSync: (k) => pageStorage.delete(k),
    showToast: () => {},
    showModal: ({ success }) => success({ confirm: true }),
  };
  const recordRequire = (specifier) => {
    if (specifier === "../../utils/agent-handoff") return handoff;
    if (specifier === "../../utils/api") {
      return {
        diaryDraftKey: () => "voonie_diary_draft:user-a",
        ensureIdempotencyKey: () => "k-1",
        getSessionScope: () => "user-a",
        uploadVoiceFile: () => {}, polishTranscript: () => {}, confirmVoiceEntry: () => {},
        createTextEntry: () => {}, saveQuickNoteDiary: () => {}, createComicJob: () => {},
        uploadDiaryReference: () => {}, localTimezone: () => "UTC", nowIsoDate: () => "1999-01-01T00:00:00Z",
        getCurrentUser: () => {}, getActiveCharacterId: () => "official:xia", findJobByKey: () => {},
        invalidateDiaryCache: () => {}, registerLocalRecording: () => {},
      };
    }
    if (specifier === "../../utils/draftStorage") {
      return {
        readDiaryDraft: (k) => draftWrites.get(k) || {},
        writeDiaryDraft: (k, v) => {
          if (!allowWrite) return false;
          draftWrites.set(k, v);
          return true;
        },
        removeDiaryDraft: (k) => draftWrites.delete(k),
        writeTextDraft: (k, v) => {
          if (!allowWrite) return false;
          draftWrites.set(k, v);
          return true;
        },
      };
    }
    if (specifier === "../../utils/recorder") return { recorderInstance: { setCallbacks() {}, stop() {}, pause() {} } };
    if (specifier === "../../utils/nav") return { getNavInfo: () => ({ statusBarHeight: 20, navBarHeight: 44, navRightPadding: 96 }) };
    if (specifier === "../../utils/privacy") return { ensurePrivacyAuthorized: async () => true };
    if (specifier === "../../utils/transcriptLayout") return { paragraphizeTranscript: (s) => [s] };
    if (specifier === "../../utils/asyncPool") return { createPool: () => async (fn) => fn() };
    if (specifier === "../../utils/referenceDraft") return { normalizeReferences: () => [], paragraphAnchor: () => "" };
    if (specifier === "../../utils/homeShare") return { enableHomeShareMenu: () => {}, homeShareHandlers: {} };
    if (specifier === "../../utils/subscribe") return { isDiaryReadyNotifyEnabled: () => true, requestDiaryReadySubscribe: async () => ({}), resolveMiniProgramState: () => "trial" };
    throw new Error(`Unexpected require: ${specifier}`);
  };
  vm.runInNewContext(recordJs, {
    module: { exports: {} },
    exports: {},
    require: recordRequire,
    wx: wxPageMock,
    getApp: () => ({ globalData: { agentHandoffState: null } }),
    Page: (cfg) => { pageConfig = cfg; },
    console, Date, Math, Set, Map, Array, Object, String, Number, Boolean, RegExp, Error, Promise, JSON,
    setTimeout, clearTimeout, encodeURIComponent, decodeURIComponent,
  });

  const pageInstance = {
    ...pageConfig,
    data: { ...pageConfig.data, draftText: "", references: [] },
    setData(patch) { Object.assign(this.data, patch); },
    persistReference: async (p) => p,
    saveReferences(next) { this.data.references = next; },
  };

  // First attempt: storage write fails -> draftStorageFailed = true & recovery draft is NOT deleted
  allowWrite = false;
  pageInstance.agentDraftQuery = parsedTimeout;
  pageInstance.consumeAgentHandoff();
  assert.equal(pageInstance.data.draftStorageFailed, true);
  assert.ok(pageStorage.get("voling_agent_recovery_drafts:user-a")[parsedTimeout.draftId]);

  // Second attempt: storage succeeds -> recovery draft deleted & exact entryDate+timezone reused
  allowWrite = true;
  pageInstance.agentDraftQuery = parsedTimeout;
  pageInstance.consumeAgentHandoff();
  assert.equal(pageInstance.data.draftStorageFailed, false);
  assert.equal(pageInstance.data.draftText, "今晚的风很舒服");
  assert.equal(pageStorage.get("voling_agent_recovery_drafts:user-a"), undefined);
  const meta = pageInstance.getEntryMetadata();
  assert.equal(meta.entryDate, capturedSentEntry.entry_date);
  assert.equal(meta.timezone, capturedSentEntry.timezone);
  assert.equal(draftWrites.get("voonie_diary_draft:user-a").localId, capturedSentEntry.local_id);
});

test("ux-3 fixes: direct native share button, full-bleed pet quick-prompts, fast cached record tap", async () => {
  // 1. Diary page uses native <button open-type="share"> for 分享小程序
  const diaryWxml = fs.readFileSync(path.join(root, "pages/diary/index.wxml"), "utf8");
  assert.match(diaryWxml, /<button[^>]*open-type="share"[^>]*>[\s\S]*?分享小程序/);
  assert.equal(diaryWxml.includes('bindtap="onShare"'), false);

  // 2. Pet chat quick-prompts use full-bleed wrap with edge fade, enable-flex (not enhanced), and flex-shrink: 0
  const petWxml = fs.readFileSync(path.join(root, "pages/pet/index.wxml"), "utf8");
  const petWxss = fs.readFileSync(path.join(root, "pages/pet/index.wxss"), "utf8");
  assert.match(petWxml, /class="quick-prompts-wrap"/);
  assert.match(petWxml, /scroll-x\s+enable-flex/);
  assert.equal(petWxml.includes("enhanced"), false);
  assert.match(petWxss, /\.quick-prompts-wrap::before/);
  assert.match(petWxss, /\.quick-row\s*\{[^}]*padding:\s*0\s+24rpx/);
  assert.match(petWxss, /\.quick-chip\s*\{[^}]*flex-shrink:\s*0/);

  // 3. Record page onPrimaryRecordTap starts recording immediately without awaiting canGenerateDiary when user is cached
  const recordSource = fs.readFileSync(path.join(root, "pages/record/index.ts"), "utf8");
  const recordJs = ts.transpileModule(recordSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  let pageConfig = null;
  let startedCount = 0;
  let canGenCalls = 0;
  const recordRequire = (specifier) => {
    if (specifier === "../../utils/agent-handoff") return handoff;
    if (specifier === "../../utils/api") {
      return {
        diaryDraftKey: () => "voonie_diary_draft:user-a",
        ensureIdempotencyKey: () => "k-1",
        getSessionScope: () => "user-a",
        uploadVoiceFile: () => {}, polishTranscript: () => {}, confirmVoiceEntry: () => {},
        createTextEntry: () => {}, saveQuickNoteDiary: () => {}, createComicJob: () => {},
        uploadDiaryReference: () => {}, localTimezone: () => "Asia/Shanghai", nowIsoDate: () => "",
        getCurrentUser: () => {}, getActiveCharacterId: () => "official:xia", findJobByKey: () => {},
        invalidateDiaryCache: () => {}, registerLocalRecording: () => {},
      };
    }
    if (specifier === "../../utils/draftStorage") return { readDiaryDraft: () => ({}), writeDiaryDraft: () => true, removeDiaryDraft: () => {}, writeTextDraft: () => true };
    if (specifier === "../../utils/recorder") return { recorderInstance: { setCallbacks() {}, stop() {}, pause() {}, start: async () => { startedCount++; } } };
    if (specifier === "../../utils/nav") return { getNavInfo: () => ({ statusBarHeight: 20, navBarHeight: 44, navRightPadding: 96 }) };
    if (specifier === "../../utils/privacy") return { ensurePrivacyAuthorized: async () => true };
    if (specifier === "../../utils/transcriptLayout") return { paragraphizeTranscript: (s) => [s] };
    if (specifier === "../../utils/asyncPool") return { createPool: () => async (fn) => fn() };
    if (specifier === "../../utils/referenceDraft") return { normalizeReferences: () => [], paragraphAnchor: () => "" };
    if (specifier === "../../utils/homeShare") return { enableHomeShareMenu: () => {}, homeShareHandlers: {} };
    if (specifier === "../../utils/subscribe") return { isDiaryReadyNotifyEnabled: () => true, requestDiaryReadySubscribe: async () => ({}), resolveMiniProgramState: () => "trial" };
    throw new Error(`Unexpected require: ${specifier}`);
  };
  vm.runInNewContext(recordJs, {
    module: { exports: {} },
    exports: {},
    require: recordRequire,
    wx: { getStorageSync: () => "", setStorageSync: () => {}, removeStorageSync: () => {} },
    getApp: () => ({ globalData: { currentUser: { id: "u1", wechat_bound: true, guest_generations_remaining: 2 }, agentHandoffState: null } }),
    Page: (cfg) => { pageConfig = cfg; },
    console, Date, Math, Set, Map, Array, Object, String, Number, Boolean, RegExp, Error, Promise, JSON,
    setTimeout, clearTimeout, encodeURIComponent, decodeURIComponent,
  });

  const pageInstance = {
    ...pageConfig,
    pageActive: true,
    data: { ...pageConfig.data },
    setData(patch) { Object.assign(this.data, patch); },
    flushTextDraft() { return true; },
    canGenerateDiary: async () => { canGenCalls++; return true; },
  };
  await pageInstance.onPrimaryRecordTap();
  assert.equal(canGenCalls, 0);
  assert.equal(startedCount, 1);

  // 4. Diary floating bar balances 3 equal columns without WeChat UA 184px button width
  const diaryWxss = fs.readFileSync(path.join(root, "pages/diary/index.wxss"), "utf8");
  assert.match(diaryWxss, /\.tool-btn\s*\{[^}]*flex:\s*1/);
  assert.match(diaryWxss, /\.share-tool-btn\s*\{[^}]*width:\s*auto\s*!important/);

  // 5. Diary-home and calendar use native <picker> for month/year instead of 12-item showActionSheet
  for (const relWxml of ["pages/diary-home/index.wxml", "pages/calendar/index.wxml"]) {
    const wxml = fs.readFileSync(path.join(root, relWxml), "utf8");
    assert.match(wxml, /<picker[^>]*mode="selector"[^>]*range="\{\{monthOptions\}\}"[^>]*bindchange="onMonthPickerChange"/);
    assert.match(wxml, /<picker[^>]*mode="date"[^>]*fields="year"[^>]*bindchange="onYearPickerChange"/);
  }
});

test("ux-5 fixes: auto-cancel short/unrecognizable voice recording and pet chat bottom clearance", async () => {
  const petWxss = fs.readFileSync(path.join(root, "pages/pet/index.wxss"), "utf8");
  assert.match(petWxss, /\.chat-bottom-space\s*\{\s*height:\s*224rpx/);

  const recordSource = fs.readFileSync(path.join(root, "pages/record/index.ts"), "utf8");
  const recordJs = ts.transpileModule(recordSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;

  let pageConfig = null;
  let stopCount = 0;
  let unlinkedPaths = [];
  let removedKeys = [];
  let drafts = new Map();
  let uploadBehavior = { type: "empty" };

  const recordRequire = (specifier) => {
    if (specifier === "../../utils/agent-handoff") return handoff;
    if (specifier === "../../utils/api") {
      return {
        diaryDraftKey: () => "voonie_diary_draft:user-a",
        ensureIdempotencyKey: () => "k-1",
        getSessionScope: () => "user-a",
        uploadVoiceFile: async () => {
          if (uploadBehavior.type === "empty") return { entry_id: "e-1", transcript: "   " };
          const err = new Error("no_speech");
          err.status = 422;
          throw err;
        },
        polishTranscript: () => {}, confirmVoiceEntry: () => {},
        createTextEntry: () => {}, saveQuickNoteDiary: () => {}, createComicJob: () => {},
        uploadDiaryReference: () => {}, localTimezone: () => "Asia/Shanghai", nowIsoDate: () => "2026-12-15T12:00:00+08:00",
        getCurrentUser: () => {}, getActiveCharacterId: () => "official:xia", findJobByKey: () => {},
        invalidateDiaryCache: () => {}, registerLocalRecording: () => {},
      };
    }
    if (specifier === "../../utils/draftStorage") {
      return {
        readDiaryDraft: (k) => drafts.get(k) || {},
        writeDiaryDraft: (k, v) => { drafts.set(k, v); return true; },
        removeDiaryDraft: (k) => { removedKeys.push(k); drafts.delete(k); },
        writeTextDraft: () => true,
      };
    }
    if (specifier === "../../utils/recorder") {
      return { recorderInstance: { setCallbacks() {}, stop() { stopCount++; }, pause() {}, getDuration: () => 1 } };
    }
    if (specifier === "../../utils/nav") return { getNavInfo: () => ({ statusBarHeight: 20, navBarHeight: 44, navRightPadding: 96 }) };
    if (specifier === "../../utils/privacy") return { ensurePrivacyAuthorized: async () => true };
    if (specifier === "../../utils/transcriptLayout") return { paragraphizeTranscript: (s) => s };
    if (specifier === "../../utils/asyncPool") return { createPool: () => async (fn) => fn() };
    if (specifier === "../../utils/referenceDraft") return { normalizeReferences: () => [], paragraphAnchor: () => "" };
    if (specifier === "../../utils/homeShare") return { enableHomeShareMenu: () => {}, homeShareHandlers: {} };
    if (specifier === "../../utils/subscribe") return { isDiaryReadyNotifyEnabled: () => true, requestDiaryReadySubscribe: async () => ({}), resolveMiniProgramState: () => "trial" };
    throw new Error(`Unexpected require: ${specifier}`);
  };
  vm.runInNewContext(recordJs, {
    module: { exports: {} },
    exports: {},
    require: recordRequire,
    wx: {
      getStorageSync: () => "",
      setStorageSync: () => {},
      removeStorageSync: () => {},
      showToast: () => {},
      showModal: () => { throw new Error("must not show retry modal"); },
      getFileSystemManager: () => ({ unlinkSync: (p) => unlinkedPaths.push(p) }),
    },
    getApp: () => ({ globalData: { agentHandoffState: null } }),
    Page: (cfg) => { pageConfig = cfg; },
    console, Date, Math, Set, Map, Array, Object, String, Number, Boolean, RegExp, Error, Promise, JSON,
    setTimeout, clearTimeout, encodeURIComponent, decodeURIComponent,
  });

  const pageInstance = {
    ...pageConfig,
    pageActive: true,
    data: { ...pageConfig.data, isRecording: true },
    setData(patch) { Object.assign(this.data, patch); },
    flushTextDraft() { return true; },
  };

  const timed = { ...pageConfig, data: { ...pageConfig.data }, setData: pageInstance.setData };
  const ownerKey = "voonie_diary_draft:user-a";
  drafts.set(ownerKey, { text: "原文", entryId: "old-entry" });
  timed.data.draftText = "原文";
  timed.agentDraftQuery = { fromAgent: true, date: "2026-12-01", time: "20:00", text: "新原文" };
  timed.consumeAgentHandoff();
  assert.equal(timed.getEntryMetadata().entryDate, "2026-12-01T20:00:00+08:00");
  assert.equal(drafts.get(ownerKey).entryDate, "2026-12-01T20:00:00+08:00");
  assert.equal(drafts.get(ownerKey).entryId, undefined);
  timed.onRestoreStashedDraft();
  assert.equal(drafts.get(ownerKey).entryId, "old-entry");
  assert.equal(drafts.get(ownerKey).text, "原文");
  drafts.clear();

  // 1. Short recording (<2s) sets discardNextStop and stops recorder
  pageInstance.onFinishRecord();
  assert.equal(pageInstance.discardNextStop, true);
  assert.equal(stopCount, 1);

  // 2. Empty transcript auto-discards audio and removes empty draft
  pageInstance.data.isRecording = false;
  uploadBehavior = { type: "empty" };
  await pageInstance.handleRecordFinished("wxfile://short1.aac", "loc-1");
  assert.equal(pageInstance.data.uploadFailed, false);
  assert.equal(pageInstance.data.tempAudioPath, "");
  assert.ok(unlinkedPaths.includes("wxfile://short1.aac"));
  assert.ok(removedKeys.includes("voonie_diary_draft:user-a"));

  // 3. 422 no_speech auto-discards audio without showing retry modal
  uploadBehavior = { type: "error422" };
  await pageInstance.handleRecordFinished("wxfile://short2.aac", "loc-2");
  assert.equal(pageInstance.data.uploadFailed, false);
  assert.ok(unlinkedPaths.includes("wxfile://short2.aac"));
});

test("ux-6 fixes: settings headers & scroll-view inner wrappers, discard failed audio button, retry auto-cancel", async () => {
  // 1. All 4 settings/detail pages use left-aligned flex headers, padding-bottom:0 on root, height:0 on scroll-view, and inner wrapper
  for (const [page, scrollCls] of [
    ["legal", "legal-scroll"],
    ["feedback", "feedback-scroll"],
    ["account-security", "security-scroll"],
    ["characters", "character-scroll"],
  ]) {
    const wxml = fs.readFileSync(path.join(root, `pages/${page}/index.wxml`), "utf8");
    const wxss = fs.readFileSync(path.join(root, `pages/${page}/index.wxss`), "utf8");
    assert.match(wxml, new RegExp(`class="${scrollCls}-inner"`));
    assert.equal(wxss.includes("position:absolute"), false);
    assert.match(wxss, /padding-bottom:\s*0/);
    assert.match(wxss, new RegExp(`\\.${scrollCls}\\s*\\{[^}]*height:\\s*0`));
  }

  // 2. Record page exposes 放弃录音 button and auto-cancels when retry fails with 500 upload_failed
  const recordWxml = fs.readFileSync(path.join(root, "pages/record/index.wxml"), "utf8");
  assert.match(recordWxml, /bindtap="onDiscardFailedAudio"[^>]*>放弃录音/);

  const recordSource = fs.readFileSync(path.join(root, "pages/record/index.ts"), "utf8");
  const recordJs = ts.transpileModule(recordSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;

  let pageConfig = null;
  let unlinked = [];
  let drafts = new Map([["voonie_diary_draft:user-a", { audioPath: "wxfile://retry1.aac", localId: "loc-r1", status: "upload_failed" }]]);
  const recordRequire = (specifier) => {
    if (specifier === "../../utils/agent-handoff") return handoff;
    if (specifier === "../../utils/api") {
      return {
        diaryDraftKey: () => "voonie_diary_draft:user-a",
        ensureIdempotencyKey: () => "k-1",
        getSessionScope: () => "user-a",
        uploadVoiceFile: async () => {
          const err = new Error("语音上传转写失败，请稍后重试");
          err.status = 500;
          err.code = "upload_failed";
          throw err;
        },
        polishTranscript: () => {}, confirmVoiceEntry: () => {},
        createTextEntry: () => {}, saveQuickNoteDiary: () => {}, createComicJob: () => {},
        uploadDiaryReference: () => {}, localTimezone: () => "Asia/Shanghai", nowIsoDate: () => "2026-12-15T12:00:00+08:00",
        getCurrentUser: () => {}, getActiveCharacterId: () => "official:xia", findJobByKey: () => {},
        invalidateDiaryCache: () => {}, registerLocalRecording: () => {},
      };
    }
    if (specifier === "../../utils/draftStorage") {
      return {
        readDiaryDraft: (k) => drafts.get(k) || {},
        writeDiaryDraft: (k, v) => { drafts.set(k, v); return true; },
        removeDiaryDraft: (k) => drafts.delete(k),
        writeTextDraft: () => true,
      };
    }
    if (specifier === "../../utils/recorder") return { recorderInstance: { setCallbacks() {}, stop() {}, pause() {} } };
    if (specifier === "../../utils/nav") return { getNavInfo: () => ({ statusBarHeight: 20, navBarHeight: 44, navRightPadding: 96 }) };
    if (specifier === "../../utils/privacy") return { ensurePrivacyAuthorized: async () => true };
    if (specifier === "../../utils/transcriptLayout") return { paragraphizeTranscript: (s) => s };
    if (specifier === "../../utils/asyncPool") return { createPool: () => async (fn) => fn() };
    if (specifier === "../../utils/referenceDraft") return { normalizeReferences: () => [], paragraphAnchor: () => "" };
    if (specifier === "../../utils/homeShare") return { enableHomeShareMenu: () => {}, homeShareHandlers: {} };
    if (specifier === "../../utils/subscribe") return { isDiaryReadyNotifyEnabled: () => true, requestDiaryReadySubscribe: async () => ({}), resolveMiniProgramState: () => "trial" };
    throw new Error(`Unexpected require: ${specifier}`);
  };
  vm.runInNewContext(recordJs, {
    module: { exports: {} },
    exports: {},
    require: recordRequire,
    wx: {
      getStorageSync: () => "",
      setStorageSync: () => {},
      removeStorageSync: () => {},
      showToast: () => {},
      showModal: () => { throw new Error("must not show retry modal"); },
      getFileSystemManager: () => ({ accessSync: () => {}, unlinkSync: (p) => unlinked.push(p) }),
    },
    getApp: () => ({ globalData: { agentHandoffState: null } }),
    Page: (cfg) => { pageConfig = cfg; },
    console, Date, Math, Set, Map, Array, Object, String, Number, Boolean, RegExp, Error, Promise, JSON,
    setTimeout, clearTimeout, encodeURIComponent, decodeURIComponent,
  });

  const pageInstance = {
    ...pageConfig,
    pageActive: true,
    data: { ...pageConfig.data, tempAudioPath: "wxfile://retry1.aac", draftLocalId: "loc-r1", uploadFailed: true },
    setData(patch) { Object.assign(this.data, patch); },
    flushTextDraft() { return true; },
  };
  await pageInstance.onRetryUpload();
  assert.equal(pageInstance.data.uploadFailed, false);
  assert.equal(pageInstance.data.tempAudioPath, "");
  assert.ok(unlinked.includes("wxfile://retry1.aac"));
  assert.equal(drafts.get("voonie_diary_draft:user-a"), undefined);

  // 3. Explicit onDiscardFailedAudio() also removes saved failed audio
  drafts.set("voonie_diary_draft:user-a", { audioPath: "wxfile://manual.aac", localId: "loc-m1", status: "upload_failed" });
  pageInstance.data.tempAudioPath = "wxfile://manual.aac";
  pageInstance.data.draftLocalId = "loc-m1";
  pageInstance.data.uploadFailed = true;
  pageInstance.onDiscardFailedAudio();
  assert.equal(pageInstance.data.uploadFailed, false);
  assert.ok(unlinked.includes("wxfile://manual.aac"));
  assert.equal(drafts.get("voonie_diary_draft:user-a"), undefined);
});

test("eval-1.0.7 fixes: openDiaryDetail, openDiaryLogin official auth, pages/auth privacy-dialog, handoffs, 403 quota, and negative-case docs", async () => {
  // 1. openDiaryDetail: diaryId, date lookup with zero prose leakage, not_found, invalid args
  const detailEnv = createWxEnv({
    requests: [
      {
        match: (o) => o.url.endsWith("/api/v1/diaries"),
        reply: () => ({
          statusCode: 200,
          data: [
            {
              job_id: "job-detail-1",
              title: "西湖散步",
              emotion: { emotion_label_zh: "平静" },
              entry_date: "2026-12-15T12:00:00+08:00",
              timezone: "Asia/Shanghai",
              raw_transcript: "绝密日记正文不能出现在对话里",
              organized_diary: "绝密整理正文不能出现在对话里",
              panels: [{ panel_id: 1, image_url: "/panel1.png" }],
            },
          ],
        }),
      },
    ],
  });
  const openDetail = loadSkillApi(path.join(root, "skills/diary-review"), "apis/openDiaryDetail.ts", detailEnv.wx);
  const byIdRes = await openDetail({ diaryId: "job-detail-1" });
  assert.equal(byIdRes.isError, false);
  assert.equal(byIdRes.structuredContent.status, "ok");
  assert.equal(byIdRes.structuredContent.pagePath, "/pages/diary/index?id=job-detail-1&fromAgent=1");

  const byDateRes = await openDetail({ date: "2026-12-15" });
  assert.equal(byDateRes.isError, false);
  assert.equal(byDateRes.structuredContent.status, "ok");
  assert.equal(byDateRes.structuredContent.diaryId, "job-detail-1");
  assert.equal(byDateRes.structuredContent.title, "西湖散步");
  assert.equal(byDateRes.structuredContent.mood, "平静");
  assert.equal(byDateRes.structuredContent.pagePath, "/pages/diary/index?id=job-detail-1&fromAgent=1");
  assert.equal(JSON.stringify(byDateRes).includes("绝密"), false);

  const notFoundRes = await openDetail({ date: "2026-12-01" });
  assert.equal(notFoundRes.isError, false);
  assert.equal(notFoundRes.structuredContent.status, "not_found");

  const invalidDetail = await openDetail({});
  assert.equal(invalidDetail.isError, true);

  // 2. openDiaryLogin: privacy rejection stops without /pages/auth/index; accepted returns calendar; unsupported env falls back
  const rejectedLoginEnv = createWxEnv({ token: "", privacyAuthorized: false });
  const rejectedLogin = loadSkillApi(path.join(root, "skills/diary-review"), "apis/login.ts", rejectedLoginEnv.wx);
  const rejRes = await rejectedLogin({ mode: "authorize",});
  assert.equal(rejRes.isError, false);
  assert.equal(rejRes.structuredContent.status, "privacy_rejected");
  assert.equal(rejRes.handoff, undefined);
  assert.equal(JSON.stringify(rejRes).includes("/pages/auth/index"), false);

  const okLoginEnv = createWxEnv({
    token: "",
    privacyAuthorized: true,
    requests: [
      {
        match: (o) => o.url.endsWith("/api/v1/auth/wechat") && o.method === "POST",
        reply: () => ({ statusCode: 200, data: { access_token: "jwt-login-1", refresh_token: "rt-1", user: { id: "u-login-1", wechat_bound: true } } }),
      },
    ],
  });
  const okLogin = loadSkillApi(path.join(root, "skills/diary-review"), "apis/login.ts", okLoginEnv.wx);
  const okLoginRes = await okLogin({ mode: "authorize", date: "2026-12-15" });
  assert.equal(okLoginRes.isError, false);
  assert.equal(okLoginRes.structuredContent.status, "authenticated");
  assert.equal(okLoginRes.structuredContent.pagePath, "/pages/calendar/index?fromAgent=1&date=2026-12-15");
  assert.equal(okLoginEnv.storage.get("voling_profile:u-login-1")?.wechat_bound, true);

  const fallbackLogin = loadSkillApi(path.join(root, "skills/diary-review"), "apis/login.ts", {});
  const fbRes = await fallbackLogin({ mode: "authorize", date: "2026-12-15" });
  assert.equal(fbRes.isError, false);
  assert.equal(fbRes.structuredContent.status, "navigation_pending");
  assert.equal(fbRes.handoff.query, "fromAgent=1&date=2026-12-15");

  // 2b. Guest device token must NOT falsely report authenticated in openDiaryLogin
  let guestPrivacyCalls = 0;
  const guestRejectedEnv = createWxEnv({
    token: "guest-device-tok",
    sessionUser: "guest-u1",
    privacyAuthorized: false,
    requests: [
      {
        match: (o) => o.url.endsWith("/api/v1/auth/identities"),
        reply: () => ({ statusCode: 200, data: { wechat_bound: false, email_bound: false, phone_bound: false } }),
      },
    ],
  });
  const origReqPriv = guestRejectedEnv.wx.requestAgentPrivacyAuthorization;
  guestRejectedEnv.wx.requestAgentPrivacyAuthorization = (opts) => {
    guestPrivacyCalls += 1;
    return origReqPriv(opts);
  };
  const guestRejectedLogin = loadSkillApi(path.join(root, "skills/diary-review"), "apis/login.ts", guestRejectedEnv.wx);
  const guestRejRes = await guestRejectedLogin({ mode: "authorize",});
  assert.equal(guestPrivacyCalls, 1);
  assert.equal(guestRejRes.structuredContent.status, "privacy_rejected");
  assert.equal(guestRejRes.handoff, undefined);

  const guestFailUpgradeEnv = createWxEnv({
    token: "guest-device-tok-2",
    sessionUser: "guest-u2",
    storageInit: { "voling_profile:guest-u2": { id: "guest-u2", wechat_bound: false, email: null, phone: null } },
    privacyAuthorized: true,
    requests: [
      {
        match: (o) => o.url.endsWith("/api/v1/auth/wechat") && o.method === "POST",
        reply: () => ({ statusCode: 500, data: { detail: "wechat_failed" } }),
      },
    ],
  });
  const guestFailLogin = loadSkillApi(path.join(root, "skills/diary-review"), "apis/login.ts", guestFailUpgradeEnv.wx);
  const guestFailRes = await guestFailLogin({ mode: "authorize", date: "2026-12-15" });
  assert.notEqual(guestFailRes.structuredContent.status, "authenticated");
  assert.equal(guestFailRes.structuredContent.status, "navigation_pending");
  assert.equal(guestFailRes.handoff.query, "fromAgent=1&date=2026-12-15");

  const guestOkUpgradeEnv = createWxEnv({
    token: "guest-device-tok-3",
    sessionUser: "guest-u3",
    storageInit: { "voling_profile:guest-u3": { id: "guest-u3", wechat_bound: false, email: null, phone: null } },
    privacyAuthorized: true,
    requests: [
      {
        match: (o) => o.url.endsWith("/api/v1/auth/wechat") && o.method === "POST",
        reply: () => ({ statusCode: 200, data: { access_token: "upgraded-jwt", refresh_token: "rt-up", user: { id: "real-u3", wechat_bound: true } } }),
      },
    ],
  });
  const guestOkLogin = loadSkillApi(path.join(root, "skills/diary-review"), "apis/login.ts", guestOkUpgradeEnv.wx);
  const guestOkRes = await guestOkLogin({ mode: "authorize",});
  assert.equal(guestOkRes.structuredContent.status, "authenticated");
  assert.equal(guestOkRes.structuredContent.pagePath, "/pages/calendar/index?fromAgent=1");

  // Stale cache (wechat_bound:false) re-verifies against /api/v1/auth/identities without triggering privacy prompt
  let stalePrivacyCalls = 0;
  const staleCacheEnv = createWxEnv({
    token: "bound-tok-1",
    sessionUser: "bound-u1",
    storageInit: { "voling_profile:bound-u1": { id: "bound-u1", wechat_bound: false, email: null, phone: null } },
    requests: [
      {
        match: (o) => o.url.endsWith("/api/v1/auth/identities"),
        reply: () => ({ statusCode: 200, data: { wechat_bound: true, email_bound: false, phone_bound: false } }),
      },
    ],
  });
  staleCacheEnv.wx.requestAgentPrivacyAuthorization = () => { stalePrivacyCalls += 1; };
  const staleLogin = loadSkillApi(path.join(root, "skills/diary-review"), "apis/login.ts", staleCacheEnv.wx);
  const staleRes = await staleLogin({ mode: "authorize",});
  assert.equal(stalePrivacyCalls, 0);
  assert.equal(staleRes.structuredContent.status, "authenticated");

  // 3. pages/auth wires official <privacy-dialog /> & ensurePrivacyAuthorized
  const authJson = JSON.parse(fs.readFileSync(path.join(root, "pages/auth/index.json"), "utf8"));
  assert.equal(authJson.usingComponents?.["privacy-dialog"], "/components/privacy-dialog/index");
  const authWxml = fs.readFileSync(path.join(root, "pages/auth/index.wxml"), "utf8");
  assert.match(authWxml, /<privacy-dialog\s*\/>/);
  const authTs = fs.readFileSync(path.join(root, "pages/auth/index.ts"), "utf8");
  assert.match(authTs, /ensurePrivacyAuthorized/);

  // 4. Weekly letter & bookshelf handoff params + setDefaultStyle pagePath
  const petParsed = handoff.parseHandoff({ path: "/pages/pet/index", query: "fromAgent=1&showWeeklyLetter=1&days=7" });
  assert.equal(petParsed?.showWeeklyLetter, true);
  assert.equal(petParsed?.days, 7);
  const shelfParsed = handoff.parseHandoff({ path: "/pages/bookshelf/index", query: "fromAgent=1&mood=%E5%BC%80%E5%BF%83&keyword=%E7%81%AB%E9%94%85" });
  assert.equal(shelfParsed?.mood, "开心");
  assert.equal(shelfParsed?.keyword, "火锅");

  const weeklyEnv = createWxEnv({
    requests: [
      {
        match: (o) => o.url.includes("/api/v1/pet/weekly-letter"),
        reply: () => ({ statusCode: 200, data: { title: "周信", entry_count: 2, active_days: 2, dominant_mood: "平静", closing_note: "晚安" } }),
      },
    ],
  });
  const weeklyApi = loadSkillApi(path.join(root, "skills/pet-companion"), "apis/getWeeklyLetterOverview.ts", weeklyEnv.wx);
  const weeklyRes = await weeklyApi({ days: 7 });
  assert.equal(weeklyRes.structuredContent.pagePath, "/pages/pet/index?fromAgent=1&showWeeklyLetter=1&days=7");

  const styleApi = loadSkillApi(path.join(root, "skills/character-style"), "apis/setDefaultStyle.ts", createWxEnv().wx);
  const styleRes = await styleApi({ confirmed: true, stylePreset: "治愈水彩" });
  assert.equal(styleRes.structuredContent.pagePath, "/pages/characters/index?fromAgent=1");

  // 5. triggerDiaryGeneration 403 guest quota error surfaces clear 2-diary trial limit guidance
  const quotaEnv = createWxEnv({
    requests: [
      { match: (o) => o.url.endsWith("/api/v1/entries/text"), reply: () => ({ statusCode: 201, data: { id: "entry-q1" } }) },
      { match: (o) => o.url.includes("/comic-jobs"), reply: () => ({ statusCode: 403, data: { detail: "wechat_login_required_after_trial" } }) },
    ],
  });
  const triggerQuota = loadSkillApi(path.join(root, "skills/diary-generation"), "apis/triggerDiaryGeneration.ts", quotaEnv.wx);
  const quotaRes = await triggerQuota({ text: "今天吃了拉面", confirmed: true });
  assert.equal(quotaRes.isError, false);
  assert.match(quotaRes.content[0].text, /游客体验的 2 篇绘本额度已用完/);

  // 6. Skill docs & AGENTS.md document openDiaryDetail and negative-case first-turn parameter limits
  const agentsMd = fs.readFileSync(path.join(root, "skills/AGENTS.md"), "utf8");
  const reviewMd = fs.readFileSync(path.join(root, "skills/diary-review/SKILL.md"), "utf8");
  const genMd = fs.readFileSync(path.join(root, "skills/diary-generation/SKILL.md"), "utf8");
  assert.match(agentsMd, /openDiaryDetail/);
  assert.match(agentsMd, /4:3.*1:1.*3:4/);
  assert.match(reviewMd, /openDiaryDetail/);
  assert.match(genMd, /4:3.*1:1.*3:4/);
  assert.match(genMd, /治愈水彩.*软萌 Q 版.*日系手绘.*复古手帐/);
});

// Exercise the actual landing pages with isolated WeChat storage and no live user data.
function evaluationPage(name, wx, api = {}) {
  let page;
  const source = fs.readFileSync(path.join(root, "pages", name, "index.ts"), "utf8");
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  vm.runInNewContext(js, {
    exports: {}, wx, console, Page(config) { page = config; },
    getApp: () => ({ globalData: { currentUser: { id: "demo" } } }),
    require(id) {
      if (id.endsWith("/api")) return api;
      if (id.endsWith("/agent-handoff")) return handoff;
      if (id.endsWith("/nav")) return { getNavInfo: () => ({}) };
      if (id.endsWith("/homeShare")) return { enableHomeShareMenu() {} };
      if (id.endsWith("/draftStorage")) return { readDiaryDraft: () => assert.fail("旧草稿被读取") };
      return {};
    },
  });
  page.setData = (data) => Object.assign(page.data, data);
  return page;
}

test("1.0.7 #7 #15 #17 #49: date and keywords survive handoff, empty shelf keeps filters", async () => {
  const { wx } = createWxEnv();
  const review = (file) => loadSkillApi(path.join(root, "skills/diary-review"), "apis/" + file + ".ts", wx);
  const date = "2026-12-13";
  const calendar = await review("open")({ date });
  assert.equal(handoff.parseHandoff({ path: "/pages/calendar/index", ...calendar.handoff }).date, date);
  for (const keyword of ["毕业旅行", "复盘"]) {
    for (const statusCode of [200, 503]) {
      wx.request = (o) => o.success({ statusCode, data: [] });
      const result = await review("searchDiaryEntries")({ keyword });
      assert.equal(handoff.parseHandoff({ path: "/pages/bookshelf/index", ...result.handoff }).keyword, keyword);
    }
  }
  const shelf = evaluationPage("bookshelf", wx, { getSessionScope: () => "", getAccessToken: () => "" });
  await shelf.loadBookshelf();
  assert.ok(shelf.data.empty && shelf.data.emotionFilters.includes("开心"));
});

test("1.0.7 #34 #35: weekly letter respects 7/14 days, latest request and account", async () => {
  const { wx } = createWxEnv();
  let scope = "A";
  const pending = new Map();
  const pet = evaluationPage("pet", wx, {
    getSessionScope: () => scope,
    getWeeklyLetter: days => new Promise(resolve => pending.set(days, resolve)),
  });
  for (const days of [7, 14]) {
    const p = pet.loadWeeklyLetterBanner(days);
    pending.get(days)({ title: String(days) });
    await p;
    assert.equal(pet.data.weeklyLetterBanner.title, String(days));
  }
  const first = pet.loadWeeklyLetterBanner(7);
  const second = pet.loadWeeklyLetterBanner(14);
  pending.get(14)({ title: "new" });
  pending.get(7)({ title: "old" });
  await Promise.all([first, second]);
  assert.equal(pet.data.weeklyLetterBanner.title, "new");
  const stale = pet.loadWeeklyLetterBanner(7);
  scope = "B";
  pending.get(7)({ title: "A" });
  await stale;
  assert.equal(pet.data.weeklyLetterBanner, null);
});

test("1.0.7 #38 #41–44: every style label and selected value matches the landing page", async () => {
  const { wx } = createWxEnv();
  const style = (name) => loadSkillApi(path.join(root, "skills/character-style"), "apis/" + name + ".ts", wx);
  const page = evaluationPage("characters", wx, { getActiveCharacterId: () => "official:xia" });
  const list = await style("listDiaryCharacters")({});
  assert.equal(list.structuredContent.styles.length, 4);
  for (const { id, label } of list.structuredContent.styles) {
    const result = await style("setDefaultStyle")({ confirmed: true, stylePreset: id });
    page.onShow();
    assert.equal(page.data.activeStylePreset, id);
    assert.equal(page.data.activeStyleLabel, label);
    assert.match(result.structuredContent.pagePath, /^\/pages\/characters\//);
  }
});

test("1.0.7 #45 #46 #62: progress belongs to this job, unsupported combinations never submit", async () => {
  const { wx } = createWxEnv();
  let poll;
  const page = evaluationPage("generation", wx, { getSessionScope: () => "user-default", waitForJob: async (id) => { poll = id; } });
  page.onLoad({ fromAgent: "1", jobId: "job-new" });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(poll, "job-new");
  assert.equal(page.data.draftText, "");
  assert.equal(page.data.percent, 100);
  assert.equal(page.data.completed, true);
  let calls = 0;
  wx.request = () => { calls++; throw Error("no request expected"); };
  const trigger = loadSkillApi(path.join(root, "skills/diary-generation"), "apis/triggerDiaryGeneration.ts", wx);
  const invalid = await trigger({ text: "示例", stylePreset: "油画", aspectRatio: "16:9", confirmed: true });
  assert.equal(invalid.isError, true);
  assert.match(invalid.content[0].text, /治愈水彩.*4:3/);
  assert.equal(calls, 0);
});

test("1.0.7 default changes require explicit boolean confirmation before auth or storage", async () => {
  const { wx, storage } = createWxEnv();
  const initial = [...storage];
  for (const [api, args] of [["setDefaultCharacter", { characterId: "南乔" }], ["setDefaultStyle", { stylePreset: "复古手帐" }]]) {
    const set = loadSkillApi(path.join(root, "skills/character-style"), "apis/" + api + ".ts", wx);
    for (const confirmed of [undefined, false, "true", 1]) {
      const result = await set({ ...args, confirmed });
      assert.equal(result.isError, true);
      assert.match(result.content[0].text, /确认/);
      assert.deepEqual([...storage], initial);
    }
  }
});

test("1.0.7 #20 requesting the login page never authorizes or signs in", async () => {
  const { wx } = createWxEnv();
  let calls = 0;
  wx.login = wx.request = wx.requestAgentPrivacyAuthorization = () => { calls++; throw Error("no auth"); };
  const login = loadSkillApi(path.join(root, "skills/diary-review"), "apis/login.ts", wx);
  for (const args of [{}, { mode: "manual" }]) {
    const result = await login({ ...args, date: "2026-12-01" });
    assert.equal(result.structuredContent.status, "navigation_pending");
    assert.match(result.structuredContent.pagePath, /^\/pages\/auth\/index/);
    assert.equal(handoff.parseHandoff({ path: "/pages/auth/index", ...result.handoff }).date, "2026-12-01");
  }
  assert.equal(calls, 0);
});

test("1.0.7 #7 #8 date lookup selects only a unique entry and preserves empty or multiple days", async () => {
  const { wx } = createWxEnv();
  const date = "2026-12-16";
  const rows = [];
  wx.request = o => o.success({ statusCode: 200, data: rows });
  const lookup = loadSkillApi(path.join(root, "skills/diary-review"), "apis/openDiaryDetail.ts", wx);
  for (const status of ["not_found", "ok", "multiple"]) {
    const res = await lookup({ date });
    assert.equal(res.structuredContent.status, status);
    const target = handoff.parseHandoff({ path: "/pages/diary/index", ...res.handoff });
    assert.equal(status === "ok" ? target.id : target.date, status === "ok" ? "note-0" : date);
    rows.push({ job_id: "note-" + rows.length, entry_date: "2026-12-15T16:30:00Z" });
  }
});

test("1.0.7 #10 #11 #13 mood statistics preserve period and percentages", async () => {
  const { wx } = createWxEnv();
  const today = new Date().toISOString();
  const rows = ["好奇","好奇","好奇","开心","开心","平静","期待","满足"].map(mood => ({ mood, entry_date: today }));
  rows.push({ mood: "未来", entry_date: "2099-01-01" }, { mood: "无日期" });
  wx.request = o => o.success({ statusCode: 200, data: rows });
  const summary = loadSkillApi(path.join(root, "skills/diary-review"), "apis/getMoodSummary.ts", wx);
  for (const days of [14, 30, 90]) {
    const res = await summary({ days });
    assert.equal(res.structuredContent.entryCount, 8);
    assert.equal(res.structuredContent.activeDays, 1);
    assert.equal(res.structuredContent.dominantPercent, 37.5);
    assert.match(res.content[0].text, /37[.]5%/);
    assert.equal(handoff.parseHandoff({ path: "/pages/calendar/index", ...res.handoff }).days, days);
  }
  assert.equal(handoff.parseHandoff({ path: "/pages/calendar/index", query: "days=91" }), null);
});

test("1.0.7 #25 explicit time survives handoff without changing original text", async () => {
  const prepare = loadSkillApi(path.join(root, "skills/diary-writing"), "apis/prepareDiaryDraft.ts");
  const text = " 今天 & 明天 ";
  const date = "2026-12-01";
  const res = await prepare({ text, date, time: "20:00" });
  const parsed = handoff.parseHandoff({ path: "/pages/record/index", ...res.handoff });
  assert.equal(parsed.text, text);
  assert.equal(parsed.time, "20:00");
  assert.equal(parsed.date, date);
  for (const time of ["24:00", "08:60", "8pm"]) {
    assert.equal((await prepare({ text, date, time })).isError, true);
    assert.equal(handoff.parseHandoff({ path: "/pages/record/index", query: { date, time } }), null);
  }
  assert.equal((await prepare({ text, time: "20:00" })).isError, true);
});

test("mood summaries stay identical across the independent skill package and main page", () => {
  const source = file => fs.readFileSync(path.join(root, file), "utf8").replace(/\r\n/g, "\n");
  assert.equal(source("skills/shared/moodSummary.ts"), source("utils/moodSummary.ts"));
  assert.doesNotMatch(source("pages/calendar/index.ts"), /[.][.]\/skills\//);
  const { summarizeMoods } = compileSkillFile(path.join(root, "utils/moodSummary.ts"), require);
  const now = Date.parse("2026-12-17T16:01:00Z");
  const rows = ["2026-12-04","2026-12-05","2026-12-18","2026-12-19"].map(date => ({date,mood:"期待"}));
  const result = summarizeMoods(14, rows, now);
  assert.equal(result.entryCount, 2);
  assert.equal(result.activeDays, 2);
  assert.equal(result.dominantPercent, 100);
  assert.equal(summarizeMoods(14, [], now).dominantPercent, 0);
});
