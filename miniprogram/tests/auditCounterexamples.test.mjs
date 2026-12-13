import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { createLocalDiaryStore } = require("../utils/localDiaryStore.js");
const { createLocalMediaStore } = require("../utils/localMediaStore.js");

function createMockWx() {
  const files = new Map();
  const storage = new Map();
  return {
    env: { USER_DATA_PATH: "/usr" },
    getStorageSync: (k) => storage.get(k),
    setStorageSync: (k, v) => storage.set(k, v),
    removeStorageSync: (k) => storage.delete(k),
    getFileSystemManager: () => ({
      readFileSync: (p) => {
        if (!files.has(p)) throw new Error("ENOENT");
        return files.get(p);
      },
      writeFileSync: (p, v) => files.set(p, v),
      renameSync: (a, b) => {
        files.set(b, files.get(a));
        files.delete(a);
      },
      unlinkSync: (p) => files.delete(p),
      statSync: (p) => ({ size: (files.get(p) || "").length || 128 }),
      readdirSync: () => [],
    }),
  };
}

test("Counterexample #5: stale saveList does not erase newly saved diary or pin", () => {
  const wx = createMockWx();
  const store = createLocalDiaryStore(wx);

  store.save("u1", { id: "d_new", title: "new local", edit_version: 0 });
  store.pin("u1", "d_new", true);
  store.saveList("u1", [{ id: "d_old", title: "old server", edit_version: 0 }]);

  assert.equal(store.get("u1", "d_new")?.id, "d_new");
  assert.equal(store.isPinned("u1", "d_new"), true);
  assert.equal(store.list("u1")?.some((d) => d.id === "d_new"), true);
});

test("Counterexample #6: localMediaStore safePath blocks trailing .. and backslash traversal", () => {
  const wx = createMockWx();
  const media = createLocalMediaStore(wx);

  assert.equal(media.register("u1", "https://a/1", "/usr/media-x/..", 128), false);
  assert.equal(media.register("u1", "https://a/2", "/usr/media-x\\..\\secret", 128), false);
  assert.equal(media.register("u1", "https://a/3", "/usr/media-x/../secret", 128), false);
  assert.equal(media.register("u1", "https://a/4", "/usr/media-valid.png", 128), true);
});
