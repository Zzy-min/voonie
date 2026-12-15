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

function createWxEnv({ token = "tok-1", requests = [], uploads = [], storageInit = {}, subscribeAccept = true, privacyAuthorized = true } = {}) {
  const storage = new Map(Object.entries({ voonie_access_token: token, ...storageInit }));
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
    const middlewares = [];
    let replyObserver = null;
    const { wx } = createWxEnv();

    const indexPath = path.join(skillDir, "index.ts");
    const indexJs = ts.transpileModule(fs.readFileSync(indexPath, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    }).outputText;

    vm.runInNewContext(indexJs, {
      wx: {
        ...wx,
        modelContext: {
          createSkill(skillPath) {
            assert.equal(skillPath, skill.path);
            return {
              use(fn) {
                assert.equal(typeof fn, "function");
                middlewares.push(fn);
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

test("diary-review searchDiaryEntries & getMoodSummary return L1 metadata/stats without full_content", async () => {
  const env = createWxEnv({
    requests: [
      {
        match: (o) => o.url.endsWith("/api/v1/diaries"),
        reply: () => ({
          statusCode: 200,
          data: [
            {
              id: "d-101",
              title: "滕王阁序·口述",
              mood: "平静",
              entry_date: new Date().toISOString().slice(0, 10),
              full_content: "绝密私人正文内容绝不能出现在返回值里",
              tags: ["古文"],
            },
          ],
        }),
      },
    ],
  });

  const search = loadSkillApi(path.join(root, "skills/diary-review"), "apis/searchDiaryEntries.ts", env.wx);
  const res = await search({ keyword: "滕王阁序" });
  assert.equal(res.isError, false);
  assert.equal(res.structuredContent.total, 1);
  assert.equal(res.structuredContent.items[0].pagePath, "/pages/diary/index?id=d-101&fromAgent=1");
  assert.equal(JSON.stringify(res).includes("绝密私人正文"), false);

  const summary = loadSkillApi(path.join(root, "skills/diary-review"), "apis/getMoodSummary.ts", env.wx);
  const sumRes = await summary({ days: 7 });
  assert.equal(sumRes.isError, false);
  assert.equal(sumRes.structuredContent.entryCount, 1);
  assert.equal(sumRes.structuredContent.dominantMood, "平静");
  assert.equal(JSON.stringify(sumRes).includes("绝密私人正文"), false);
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

test("pet-companion, character-style, and diary-generation skills integrate cleanly with v1 endpoints", async () => {
  const posted = [];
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
        reply: () => ({ statusCode: 200, data: [{ id: "custom-9", name: "小橘", description: "橘色毛衣" }] }),
      },
      {
        match: (o) => o.url.endsWith("/api/v1/entries/text"),
        reply: (o) => { posted.push(o.url); return { statusCode: 201, data: { id: "entry-88" } }; },
      },
      {
        match: (o) => o.url.endsWith("/api/v1/entries/entry-88/comic-jobs"),
        reply: (o) => { posted.push(o.url); return { statusCode: 202, data: { job_id: "job-77", status: "queued" } }; },
      },
      {
        match: (o) => o.url.endsWith("/api/v1/jobs/job-77/subscribe"),
        reply: (o) => { posted.push(o.url); return { statusCode: 200, data: { ok: true } }; },
      },
      {
        match: (o) => o.url.endsWith("/api/v1/jobs/job-77"),
        reply: () => ({ statusCode: 200, data: { job_id: "job-77", status: "succeeded", diary_id: "diary-99" } }),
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

  const setChar = loadSkillApi(path.join(root, "skills/character-style"), "apis/setDefaultCharacter.ts", env.wx);
  const setRes = await setChar({ characterId: "南乔" });
  assert.equal(setRes.structuredContent.activeCharacterId, "official:nan");
  assert.equal(env.storage.get("voling_active_character_id"), "official:nan");

  const triggerGen = loadSkillApi(path.join(root, "skills/diary-generation"), "apis/triggerDiaryGeneration.ts", env.wx);
  const genRes = await triggerGen({ text: "傍晚散步看到了很好看的晚霞", stylePreset: "warm_watercolor" });
  assert.equal(genRes.structuredContent.jobId, "job-77");
  assert.equal(genRes.structuredContent.subscribeAccepted, true);
  assert.equal(posted.length, 3);

  const checkGen = loadSkillApi(path.join(root, "skills/diary-generation"), "apis/checkGenerationJob.ts", env.wx);
  const checkRes = await checkGen({ jobId: "job-77" });
  assert.equal(checkRes.structuredContent.status, "succeeded");
  assert.equal(checkRes.structuredContent.pagePath, "/pages/diary/index?id=diary-99&fromAgent=1");

  const missingCheck = await checkGen({ jobId: "nonexistent_smoke_check" });
  assert.equal(missingCheck.isError, false);
  assert.equal(missingCheck.structuredContent.status, "not_found");
});
