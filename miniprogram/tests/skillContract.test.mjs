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
  const deniedChar = await unauthSetChar({ characterId: "南乔" });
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
  const setRes = await setChar({ characterId: "南乔" });
  assert.equal(setRes.structuredContent.activeCharacterId, "official:nan");
  assert.equal(env.storage.get("voling_active_character_id"), "official:nan");

  const setStyle = loadSkillApi(path.join(root, "skills/character-style"), "apis/setDefaultStyle.ts", env.wx);
  const styleRes = await setStyle({ stylePreset: "复古手帐" });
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
  const aliasRes = await setStyle({ stylePreset: "经典手绘" });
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

  // 3. P1 Real pages/record/index.ts consumeAgentHandoff: cancelling overwrite ("保留原稿") keeps draft, confirming deletes it and restores jobKey
  const recordSource = fs.readFileSync(path.join(root, "pages/record/index.ts"), "utf8");
  const recordJs = ts.transpileModule(recordSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;

  let modalConfirmNext = false;
  const pageStorage = timeoutEnv.storage;
  const draftWrites = new Map();
  let pageConfig = null;
  const wxPageMock = {
    getStorageSync: (k) => pageStorage.get(k) ?? "",
    setStorageSync: (k, v) => pageStorage.set(k, v),
    removeStorageSync: (k) => pageStorage.delete(k),
    showModal: ({ success }) => success({ confirm: modalConfirmNext }),
  };
  const appMock = { globalData: { agentHandoffState: null } };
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

  // First click: user taps "保留原稿" (confirm: false) -> draft stays in storage & editor keeps "原稿内容"
  modalConfirmNext = false;
  pageInstance.agentDraftQuery = parsedTimeout;
  pageInstance.consumeAgentHandoff();
  assert.equal(pageInstance.data.draftText, "原稿内容");
  assert.ok(pageStorage.get("voling_agent_recovery_drafts:user-a")[parsedTimeout.draftId]);

  // Second click: user taps "替换草稿" (confirm: true) -> editor updates, jobKey/entryId restored, draft deleted
  modalConfirmNext = true;
  pageInstance.agentDraftQuery = parsedTimeout;
  pageInstance.consumeAgentHandoff();
  assert.equal(pageInstance.data.draftText, "傍晚的晚霞");
  assert.equal(pageInstance.data.stylePreset, "retro_comic");
  assert.equal(pageInstance.data.aspectRatio, "1:1");
  assert.equal(pageStorage.get("voling_agent_recovery_drafts:user-a"), undefined);
  const restoredDraft = draftWrites.get("voonie_diary_draft:user-a");
  assert.equal(restoredDraft.entryId, "entry-77");
  assert.equal(restoredDraft.comicIdempotencyKey, capturedJobKey);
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
