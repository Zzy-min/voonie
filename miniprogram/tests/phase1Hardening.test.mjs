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

function loadTsModule(relativePath, extraContext = {}) {
  const filePath = path.join(root, relativePath);
  const js = ts.transpileModule(fs.readFileSync(filePath, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const module = { exports: {} };
  const context = vm.createContext({
    module,
    exports: module.exports,
    Buffer,
    TextDecoder,
    console,
    setTimeout,
    clearTimeout,
    ...extraContext,
  });
  vm.runInContext(js, context, { filename: filePath });
  return module.exports;
}

function toUnpaddedBase64Url(obj) {
  return Buffer.from(JSON.stringify(obj), "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

test("decodeJwtPayload handles unpadded URL-safe Base64 and UTF-8 claims", () => {
  const { decodeJwtPayload } = loadTsModule("utils/apiJwt.ts");
  for (const sub of ["u1", "user-12", "用户_abc_测试"]) {
    const token = `${toUnpaddedBase64Url({ alg: "HS256" })}.${toUnpaddedBase64Url({ sub, role: "owner" })}.sig`;
    const claims = decodeJwtPayload(token, {
      base64ToArrayBuffer: (b64) => {
        const buf = Buffer.from(b64, "base64");
        return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
      },
    });
    assert.equal(claims?.sub, sub);
    assert.equal(claims?.role, "owner");
  }
  assert.equal(decodeJwtPayload("not-a-jwt"), null);
});

test("privacy helper coordinates getPrivacySetting, requirePrivacyAuthorize, and presenter", async () => {
  const privacy = loadTsModule("utils/privacy.ts");

  // Case 1: needAuthorization = false resolves true without prompting
  privacy.resetPrivacyStateForTest();
  const ok1 = await privacy.ensurePrivacyAuthorized({
    getPrivacySetting: ({ success }) => success({ needAuthorization: false }),
  });
  assert.equal(ok1, true);

  // Case 2: needAuthorization = true -> presenter shows -> user agrees -> resolves true
  privacy.resetPrivacyStateForTest();
  let shown = false;
  let hidden = false;
  let systemResolution = null;
  let needHandler = null;
  privacy.registerPrivacyPresenter({
    show: () => { shown = true; },
    hide: () => { hidden = true; },
  });
  const wxMock = {
    onNeedPrivacyAuthorization: (cb) => { needHandler = cb; },
    getPrivacySetting: ({ success }) => success({ needAuthorization: true }),
    requirePrivacyAuthorize: ({ success, fail }) => {
      needHandler((res) => {
        systemResolution = res;
        if (res.event === "agree") success();
        else fail();
      }, { referrer: "chooseMedia" });
    },
  };
  const promise = privacy.ensurePrivacyAuthorized(wxMock);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(shown, true);
  privacy.resolvePrivacyDecision(true, "voling-privacy-agree-btn");
  assert.equal(await promise, true);
  assert.equal(hidden, true);
  assert.equal(systemResolution?.event, "agree");
  assert.equal(systemResolution?.buttonId, "voling-privacy-agree-btn");
});

test("app.ts registers lifecycle error handlers, UpdateManager, and agentHandoffState", () => {
  let appConfig;
  const relaunched = [];
  const errors = [];
  const warns = [];
  let updateReadyCb;
  const wxMock = {
    getStorageSync: () => "",
    setStorageSync: () => {},
    onNetworkStatusChange: () => {},
    onNeedPrivacyAuthorization: () => {},
    getFileSystemManager: () => ({ readdirSync: () => [], unlinkSync: () => {} }),
    reLaunch: (opts) => relaunched.push(opts.url),
    showModal: () => {},
    getRealtimeLogManager: () => ({
      info: () => {},
      warn: (...args) => warns.push(args),
      error: (...args) => errors.push(args),
      addFilterMsg: () => {},
    }),
    getUpdateManager: () => ({
      onCheckForUpdate: () => {},
      onUpdateReady: (cb) => { updateReadyCb = cb; },
      onUpdateFailed: () => {},
      applyUpdate: () => {},
    }),
  };

  const filePath = path.join(root, "app.ts");
  const js = ts.transpileModule(fs.readFileSync(filePath, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;

  const cache = new Map();
  function customRequire(fromFile, spec) {
    if (spec === "./utils/api") {
      return {
        ensureSession: async () => true,
        getCurrentUser: async () => ({ id: "u1", nickname: "Voling" }),
        getSavedUser: () => null,
        getSessionScope: () => "",
        trimLocalImageCache: () => {},
        getApiBase: () => "https://vonnie.xyz",
        setApiBase: () => {},
        startGuestSession: async () => null,
      };
    }
    const base = path.resolve(path.dirname(fromFile), spec);
    const target = [base, `${base}.ts`, `${base}.js`].find((c) => fs.existsSync(c) && fs.statSync(c).isFile());
    if (!target) throw new Error(`Cannot resolve ${spec} from ${fromFile}`);
    if (cache.has(target)) return cache.get(target).exports;
    const mod = { exports: {} };
    cache.set(target, mod);
    const src = fs.readFileSync(target, "utf8");
    const out = target.endsWith(".ts")
      ? ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText
      : src;
    vm.runInContext(out, vm.createContext({
      wx: wxMock,
      App: (cfg) => { appConfig = cfg; },
      getCurrentPages: () => [],
      console: { info() {}, warn() {}, error() {} },
      module: mod,
      exports: mod.exports,
      require: (nextSpec) => customRequire(target, nextSpec),
    }));
    return mod.exports;
  }

  vm.runInContext(js, vm.createContext({
    wx: wxMock,
    App: (cfg) => { appConfig = cfg; },
    getCurrentPages: () => [],
    console: { info() {}, warn() {}, error() {} },
    module: { exports: {} },
    exports: {},
    require: (spec) => customRequire(filePath, spec),
  }));

  assert.equal(typeof appConfig.onError, "function");
  assert.equal(typeof appConfig.onUnhandledRejection, "function");
  assert.equal(typeof appConfig.onPageNotFound, "function");
  appConfig.onLaunch();
  assert.equal(typeof appConfig.globalData.agentHandoffState?.take, "function");
  assert.equal(typeof updateReadyCb, "function");

  appConfig.onError("boom");
  appConfig.onUnhandledRejection({ reason: new Error("async-boom") });
  appConfig.onPageNotFound({ path: "pages/missing/index" });
  assert.equal(errors.length, 2);
  assert.equal(warns.length, 1);
  assert.deepEqual(relaunched, ["/pages/index/index"]);
});

test("app.json subPackages and referenced local assets are valid", () => {
  const appJson = JSON.parse(fs.readFileSync(path.join(root, "app.json"), "utf8"));
  assert.equal(appJson.lazyCodeLoading, "requiredComponents");
  assert.equal(appJson.__usePrivacyCheck__, true);
  assert.ok(Array.isArray(appJson.subPackages) && appJson.subPackages.length === 8);

  const mainSet = new Set(appJson.pages);
  for (const pkg of appJson.subPackages) {
    for (const p of pkg.pages) {
      assert.equal(mainSet.has(`${pkg.root}/${p}`), false, `Overlap: ${pkg.root}/${p}`);
    }
  }

  // Every /assets/... path referenced in source/templates must exist on disk
  const missing = [];
  for (const dir of ["pages", "components", "custom-tab-bar", "utils"]) {
    const walk = (d) => {
      for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, entry.name);
        if (entry.isDirectory()) walk(p);
        else if (/\.(ts|js|wxml|wxss)$/.test(entry.name)) {
          const text = fs.readFileSync(p, "utf8");
          for (const m of text.matchAll(/\/assets\/[^\s"'`)]+\.(?:png|jpg|jpeg|svg|webp)/g)) {
            const target = path.join(root, m[0].slice(1));
            if (!fs.existsSync(target)) missing.push(`${path.relative(root, p)} -> ${m[0]}`);
          }
        }
      }
    };
    walk(path.join(root, dir));
  }
  assert.deepEqual(missing, []);
});
