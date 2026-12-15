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
  requests = [],
  uploads = [],
  uploadFails = false,
  storageInit = {},
  subscribeAccept = true,
  privacyAuthorized = true,
} = {}) {
  const storage = new Map(Object.entries({ ...(token ? { voonie_access_token: token } : {}), ...storageInit }));
  return {
    storage,
    requests,
    uploads,
    wx: {
      getDeviceInfo: () => ({ platform: "ios" }),
      getAccountInfoSync: () => ({ miniProgram: { envVersion: "trial" } }),
      getStorageSync: (k) => storage.get(k) ?? "",
      setStorageSync: (k, v) => storage.set(k, v),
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

test("audit-2 fixes: zero-prose-leak recovery handoff, cancelled job, style sync, coverUrl, AGENTS.md", async () => {
  const { parseHandoff } = require(path.join(root, "utils/agent-handoff.js"));

  // 1. Unconfirmed generation never leaks private text in pagePath or handoff.query
  const unconfEnv = createWxEnv({ requests: [] });
  const trigger1 = loadSkillApi(path.join(root, "skills/diary-generation"), "apis/triggerDiaryGeneration.ts", unconfEnv.wx);
  const unconfRes = await trigger1({ text: "synthetic secret diary line", date: "2026-12-15", confirmed: false });
  assert.equal(unconfRes.structuredContent.status, "confirmation_required");
  const unconfJson = JSON.stringify(unconfRes);
  assert.equal(unconfJson.includes("synthetic"), false);
  assert.equal(unconfJson.includes("secret"), false);
  const savedUnconf = unconfEnv.storage.get("voling_pending_agent_recovery_draft");
  assert.equal(savedUnconf.text, "synthetic secret diary line");
  assert.equal(savedUnconf.date, "2026-12-15");
  const genParsed1 = parseHandoff({ path: "/pages/generation/index", query: unconfRes.handoff.query });
  assert.ok(genParsed1 && genParsed1.recoverDraft === true && genParsed1.fromAgent === true);
  const recParsed1 = parseHandoff({ path: "/pages/record/index", query: unconfRes.structuredContent.pagePath.split("?")[1] });
  assert.ok(recParsed1 && recParsed1.recoverDraft === true && recParsed1.fromAgent === true);

  // 2. Reference upload failure saves recovery draft, leaks zero prose, and parses cleanly on /pages/generation/index
  const failUploadEnv = createWxEnv({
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
  const savedFail = failUploadEnv.storage.get("voling_pending_agent_recovery_draft");
  assert.equal(savedFail.text, "synthetic secret with photo");
  assert.equal(savedFail.imagePath, "wxfile://ref1.jpg");
  const genParsed2 = parseHandoff({ path: "/pages/generation/index", query: failRes.handoff.query });
  assert.ok(genParsed2 && genParsed2.recoverDraft === true && genParsed2.entryId === "entry-99");

  // 3. Cancelled job is handled explicitly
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

  // 4. setDefaultStyle accepts pages/record alias ("经典手绘") and pages/record + pages/generation wire storage/redirect
  const styleEnv = createWxEnv();
  const setStyle = loadSkillApi(path.join(root, "skills/character-style"), "apis/setDefaultStyle.ts", styleEnv.wx);
  const aliasRes = await setStyle({ stylePreset: "经典手绘" });
  assert.equal(aliasRes.structuredContent.activeStylePreset, "chibi_manga");
  assert.equal(styleEnv.storage.get("voling_default_style_preset"), "chibi_manga");

  const recordSrc = fs.readFileSync(path.join(root, "pages/record/index.ts"), "utf8");
  assert.match(recordSrc, /voling_default_style_preset/);
  assert.match(recordSrc, /voling_pending_agent_recovery_draft/);
  assert.match(recordSrc, /setStorageSync\(DEFAULT_STYLE_STORAGE_KEY/);

  const genSrc = fs.readFileSync(path.join(root, "pages/generation/index.ts"), "utf8");
  assert.match(genSrc, /options\.recoverDraft === "1"/);
  assert.match(genSrc, /\/pages\/record\/index\?fromAgent=1&recoverDraft=1/);

  // 5. searchDiaryEntries emits coverUrl only for public non-/api/v1/ https URLs
  const searchEnv = createWxEnv({
    requests: [
      {
        match: (o) => o.url.endsWith("/api/v1/diaries"),
        reply: () => ({
          statusCode: 200,
          data: [
            { job_id: "d-auth", title: "鉴权封面", entry_date: "2026-12-15T12:00:00+08:00", panels: [{ image_url: "https://vonnie.xyz/api/v1/media/p1.jpg" }] },
            { job_id: "d-pub", title: "公开封面", entry_date: "2026-12-15T12:00:00+08:00", panels: [{ image_url: "https://cdn.example.com/cover.jpg" }] },
          ],
        }),
      },
    ],
  });
  const search = loadSkillApi(path.join(root, "skills/diary-review"), "apis/searchDiaryEntries.ts", searchEnv.wx);
  const searchRes = await search({});
  assert.equal(searchRes.structuredContent.items[0].coverUrl, "");
  assert.equal(searchRes.structuredContent.items[1].coverUrl, "https://cdn.example.com/cover.jpg");

  // 6. AGENTS.md lists setDefaultStyle
  const agentsMd = fs.readFileSync(path.join(root, "skills/AGENTS.md"), "utf8");
  assert.match(agentsMd, /setDefaultStyle/);
});
