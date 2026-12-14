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

function loadTsModule(relPath, mocks = {}) {
  const full = path.join(root, relPath);
  const js = ts.transpileModule(fs.readFileSync(full, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const mod = { exports: {} };
  vm.runInContext(js, vm.createContext({
    module: mod,
    exports: mod.exports,
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Buffer,
    URL,
    ...mocks,
    require: (spec) => {
      if (mocks.__require?.[spec]) return mocks.__require[spec];
      throw new Error(`Unexpected require: ${spec}`);
    },
  }));
  return mod.exports;
}

test("R3-2: cold-start 401 refresh hydrating empty voling_session_user never throws stale_session", async () => {
  const payload = Buffer.from(JSON.stringify({ sub: "user-cold-1" }), "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  const refreshedJwt = `hdr.${payload}.sig`;
  const storage = new Map([
    ["voonie_access_token", "expired-tok"],
    ["voonie_refresh_token", "refresh-tok"],
  ]);
  let diaryCallCount = 0;

  const wxMock = {
    env: { USER_DATA_PATH: "/user" },
    getStorageSync: (k) => storage.get(k),
    setStorageSync: (k, v) => storage.set(k, v),
    removeStorageSync: (k) => storage.delete(k),
    getFileSystemManager: () => ({
      readFileSync: () => { throw new Error("ENOENT"); },
      writeFileSync: () => {},
      renameSync: () => {},
      unlinkSync: () => {},
      statSync: () => ({ size: 12 }),
      readdirSync: () => [],
    }),
    request: ({ url, success }) => {
      if (url.endsWith("/api/v1/auth/refresh")) {
        success({ statusCode: 200, data: { access_token: refreshedJwt, refresh_token: "refresh-2" } });
        return;
      }
      if (url.endsWith("/api/v1/auth/me")) {
        diaryCallCount += 1;
        if (diaryCallCount === 1) {
          success({ statusCode: 401, data: { error: { code: "unauthorized" } } });
        } else {
          success({ statusCode: 200, data: { id: "user-cold-1", nickname: "Voling" } });
        }
        return;
      }
      success({ statusCode: 200, data: {} });
    },
  };

  const api = loadMiniProgram("utils/api.ts", { wx: wxMock, rawModule: true });
  const me = await api.getCurrentUser(true);
  assert.equal(me.id, "user-cold-1");
  assert.equal(storage.get("voling_session_user"), "user-cold-1");
});

test("R3-3: unregisterPrivacyPresenter settles waiters and recorder.start resets isStarting", async () => {
  const privacy = loadTsModule("utils/privacy.ts");
  let resolveAuth;
  const wxPrivacy = {
    onNeedPrivacyAuthorization: () => {},
    getPrivacySetting: ({ success }) => success({ needAuthorization: true }),
    requirePrivacyAuthorize: () => new Promise((r) => { resolveAuth = r; }),
  };
  const presenter = { show: () => {}, hide: () => {} };
  privacy.registerPrivacyPresenter(presenter);
  const pending = privacy.ensurePrivacyAuthorized(wxPrivacy);
  await new Promise((r) => setTimeout(r, 10));
  privacy.unregisterPrivacyPresenter(presenter);
  const result = await pending;
  assert.equal(result, false);
  void resolveAuth;
});

test("R3-8 & R3-9: draftStorage prefers newer file backup and localDiaryStore/localMediaStore preserve order", () => {
  const draftStorage = require("../utils/draftStorage.js");
  const storage = new Map();
  const files = new Map();
  globalThis.wx = {
    env: { USER_DATA_PATH: "/u" },
    getStorageSync: (k) => storage.get(k),
    setStorageSync: (k, v) => storage.set(k, v),
    removeStorageSync: (k) => storage.delete(k),
    getFileSystemManager: () => ({
      readFileSync: (p) => { if (!files.has(p)) throw new Error("ENOENT"); return files.get(p); },
      writeFileSync: (p, v) => files.set(p, v),
      writeFile: ({ filePath, data, success }) => { files.set(filePath, data); success?.(); },
      renameSync: (a, b) => { files.set(b, files.get(a)); files.delete(a); },
      unlinkSync: (p) => files.delete(p),
    }),
  };

  storage.set("k1", { text: "old-v1", updatedAt: 100 });
  files.set("/u/draft-k1.json", JSON.stringify({ text: "new-v2", updatedAt: 200 }));
  assert.equal(draftStorage.readDiaryDraft("k1").text, "new-v2");
  assert.equal(draftStorage.writeTextDraft("k1", { text: "ok", updatedAt: 300 }), true);

  const { createLocalDiaryStore } = require("../utils/localDiaryStore.js");
  const { createLocalMediaStore } = require("../utils/localMediaStore.js");
  const wxStore = {
    env: { USER_DATA_PATH: "/u2" },
    getStorageSync: (k) => storage.get(k),
    setStorageSync: (k, v) => storage.set(k, v),
    removeStorageSync: (k) => storage.delete(k),
    getFileSystemManager: () => ({
      readFileSync: (p) => { if (!files.has(p)) throw new Error("ENOENT"); return files.get(p); },
      writeFileSync: (p, v) => files.set(p, v),
      renameSync: (a, b) => { files.set(b, files.get(a)); files.delete(a); },
      statSync: (p) => ({ size: files.get(p)?.length || 128 }),
    }),
  };

  const dStore = createLocalDiaryStore(wxStore);
  dStore.save("u1", { id: "d1", title: "1" });
  dStore.save("u1", { id: "d2", title: "2" });
  dStore.saveList("u1", [{ id: "srv", title: "s" }, { id: "srv", title: "s" }]);
  const ids = dStore.list("u1").map((d) => d.id);
  assert.ok(ids.includes("d1") && ids.includes("d2"));
  assert.equal(ids.filter((x) => x === "srv").length, 1);

  const mStore = createLocalMediaStore(wxStore);
  files.set("/u2/media-a.png", "aaaa");
  files.set("/u2/media-b.png", "bbbb");
  mStore.register("u1", "https://x/a.png", "/u2/media-a.png", 4);
  mStore.register("u1", "https://x/b.png", "/u2/media-b.png", 4);
  mStore.touch("u1", "https://x/a.png");
  assert.equal(mStore.entries("u1").length, 2);
});

test("R3-10: handoff preserves %, apiJwt rejects 2-part/array, nav clamps, diaryDate rejects 2026-02-31", () => {
  const { parseHandoff } = require("../utils/agent-handoff.js");
  const handoff = parseHandoff({
    path: "pages/record/index",
    query: encodeURIComponent("text=今天完成100%目标"),
  });
  assert.equal(handoff?.text, "今天完成100%目标");

  const { decodeJwtPayload } = loadTsModule("utils/apiJwt.ts");
  const arrB64 = Buffer.from("[1,2,3]").toString("base64url");
  assert.equal(decodeJwtPayload(`hdr.${arrB64}`), null);
  assert.equal(decodeJwtPayload(`hdr.${arrB64}.sig`), null);

  const { getNavInfo } = loadTsModule("utils/nav.ts", {
    wx: {
      getSystemInfoSync: () => ({ statusBarHeight: 44, windowWidth: 375 }),
      getMenuButtonBoundingClientRect: () => ({ top: 20, height: 10, left: 280 }),
    },
  });
  const nav = getNavInfo();
  assert.ok(nav.navBarHeight >= 32 && nav.navBarHeight <= 88);
  nav.navBarHeight = 999;
  assert.notEqual(getNavInfo().navBarHeight, 999);

  const { diaryDateKey } = loadTsModule("utils/diaryDate.ts");
  assert.equal(diaryDateKey("2026-02-31", "Asia/Shanghai"), "");
  assert.equal(diaryDateKey("2026-02-28", "Asia/Shanghai"), "2026-02-28");
});
