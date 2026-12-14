import test from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { loadMiniProgram } from "./helpers/loadMiniProgram.mjs";
import { createLocalDiaryStore } from "../utils/localDiaryStore.js";
import { createLocalMediaStore } from "../utils/localMediaStore.js";

const flush = () => new Promise(resolve => setImmediate(resolve));
function setup(globals = {}) {
  const data = new Map([["voonie_access_token", "old"], ["voonie_refresh_token", "r"], ["voling_session_user", "a"]]);
  const calls = [], uploads = [], files = new Map(), reads = new Map();
  const fs = {
    access: ({ fail }) => fail(Error("ENOENT")),
    writeFile({ filePath, data, success }) { files.set(filePath, data.byteLength); success(); },
    statSync(path) {
      if (!files.has(path)) throw Error("ENOENT");
      return { size: files.get(path) };
    },
    unlinkSync(path) { if (!files.delete(path)) throw Error("ENOENT"); },
  };
  const wx = {
    env: { USER_DATA_PATH: "/user" },
    getStorageSync(key) { reads.set(key, (reads.get(key) || 0) + 1); return structuredClone(data.get(key)); },
    setStorageSync(key, value) { data.set(key, JSON.parse(JSON.stringify(value))); },
    removeStorageSync: key => data.delete(key),
    getFileSystemManager: () => fs,
    request: call => calls.push(call),
    uploadFile(call) { uploads.push(call); return {}; },
  };
  return { calls, uploads, data, reads, files, fs, wx, load: () => loadMiniProgram("utils/api.ts", { wx, globals }) };
}

test("three images, two uploads and a late API 401 use one token rotation", async () => {
  const { load, calls, uploads, data, reads } = setup(), api = load();
  const pending = Promise.all([
    api.getPreferences(), ...[1,2,3].map(i => api.authenticatedMediaUrl("/" + i)),
    api.uploadDiaryReference("entry", "file", { type: "scene", includeInContent: true }),
    api.uploadCharacterReference("character", "file"),
  ]);
  await flush();
  const late = calls.shift();
  assert.equal(calls.length, 3);
  for (const call of [...calls.splice(0), ...uploads.splice(0)]) call.success({ statusCode: 401, data: "{}" });
  await flush();
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /auth\/refresh$/);
  calls.shift().success({ statusCode: 200, data: { access_token: "new", refresh_token: "next" } });
  await flush();
  late.success({ statusCode: 401, data: {} });
  await flush();
  assert.equal(calls.length + uploads.length, 6);
  for (const call of [...calls, ...uploads]) {
    assert.equal(call.header.Authorization, "Bearer new");
    call.success({ statusCode: 200, data: call.responseType ? new ArrayBuffer(8) : "{}" });
  }
  await pending;
  assert.equal(data.get("voonie_refresh_token"), "next");
  assert.equal(reads.get("voonie_access_token"), 1);
});

test("a superseded refresh cannot overwrite or clear newer credentials", async () => {
  for (const statusCode of [200, 401]) {
    const { load, calls, data } = setup(), api = load();
    const pending = api.refreshSession();
    api.setTokens("replacement", "replacement-refresh");
    const newer = api.refreshSession();
    calls[0].success({ statusCode, data: { access_token: "stale" } });
    assert.equal(await pending, false);
    assert.equal(data.get("voonie_access_token"), "replacement");
    assert.equal(api.refreshSession(), newer);
    calls[1].success({ statusCode: 200, data: { access_token: "current" } });
    assert.equal(await newer, true);
  }
});

test("special diary keys survive JSON persistence and network details never renew local protection", () => {
  fc.assert(fc.property(fc.array(fc.constantFrom("__proto__", "constructor", "toString", "valueOf", "normal"), { minLength: 1 }), ids => {
    const { wx } = setup();
    let store = createLocalDiaryStore(wx);
    for (const id of new Set(ids)) {
      assert.equal(store.get("a", id), null);
      assert.equal(store.isPinned("a", id), false);
      store.save("a", { id }, false);
      store.pin("a", id, true);
      store = createLocalDiaryStore(wx);
      assert.equal(store.get("a", id).id, id);
      assert.equal(store.isPinned("a", id), true);
    }
    store.saveList("a", []);
    assert.deepEqual(store.list("a"), []);
    for (const id of ids) assert.equal(store.get("a", id), null);
  }));
});

test("trim counts pinned bytes and purges missing files without counting them as released", () => {
  const { wx, files } = setup(), store = createLocalMediaStore(wx);
  for (const [name, size] of [["fixed", 55], ["cache", 55], ["gone", 9]]) {
    const path = "/user/media-" + name;
    files.set(path, size);
    store.register("a", name, path, size, name === "fixed");
  }
  files.delete("/user/media-gone");
  assert.deepEqual(store.trim("a", 60), { remaining: 55, removed: 55 });
  assert.deepEqual(store.entries("a").map(item => item.url), ["fixed"]);
  files.clear();
  assert.equal(store.has("a", "fixed"), false);
  assert.deepEqual(store.entries("a"), []);
});

test("quick notes use version zero and asynchronous image reads cannot cross accounts", async () => {
  const { load, files, fs, calls } = setup(), api = load();
  assert.equal(api.saveQuickNoteDiary({ entryId: "1", text: "text" }).edit_version, 0);
  files.set("/reference", 32);
  let read;
  fs.readFile = options => { read = options; };
  const pending = api.createComicJob("entry", "key", "", { filePath: "/reference", type: "scene" });
  assert.equal(read.encoding, "base64");
  api.clearTokens();
  read.success({ data: "abc" });
  await assert.rejects(pending, error => error.code === "stale_session");
  assert.equal(calls.length, 0);
});

test("job polling backs off to 4s and suppresses duplicate progress", async () => {
  const delays = [], seen = [];
  const { load, wx } = setup({ setTimeout(fn, ms) { delays.push(ms); queueMicrotask(fn); } });
  let count = 0;
  wx.request = call => call.success({ statusCode: 200, data: { status: ++count === 8 ? "done" : "running", stage: "draw", progress: 50 } });
  await load().waitForJob("job", job => seen.push(job.status));
  assert.deepEqual(delays, [1500, 2000, 2500, 3000, 3500, 4000, 4000]);
  assert.deepEqual(seen, ["running", "done"]);
});
