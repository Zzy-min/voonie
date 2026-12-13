import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import fc from "fast-check";

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ts = require("typescript");

function loadTsModule(relPath) {
  const code = fs.readFileSync(path.join(root, relPath), "utf8");
  const js = ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const mod = { exports: {} };
  vm.runInContext(
    js,
    vm.createContext({
      module: mod,
      exports: mod.exports,
      Intl,
      Date,
      TextDecoder,
      Buffer,
      Uint8Array,
    }),
  );
  return mod.exports;
}

const { diaryDateKey } = loadTsModule("utils/diaryDate.ts");
const { decodeJwtPayload } = loadTsModule("utils/apiJwt.ts");
const { createLocalDiaryStore } = require("../utils/localDiaryStore.js");
const { createLocalMediaStore } = require("../utils/localMediaStore.js");
const { parseHandoff } = require("../utils/agent-handoff.js");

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

test("Property 1: diaryDateKey matches Intl calendar date across extreme IANA timezones", () => {
  const zones = ["Asia/Shanghai", "UTC", "Pacific/Kiritimati", "Pacific/Niue"];
  fc.assert(
    fc.property(
      fc.integer({ min: 1577836800000, max: 1924905600000 }),
      fc.constantFrom(...zones),
      (ms, tz) => {
        const iso = new Date(ms).toISOString();
        const expected = new Intl.DateTimeFormat("en-CA", {
          timeZone: tz,
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
        }).format(new Date(ms));
        assert.equal(diaryDateKey(iso, tz), expected);
      },
    ),
    { numRuns: 200 },
  );
});

test("Property 2: localDiaryStore tombstone non-resurrection and save/pin survival across stale saveList", () => {
  fc.assert(
    fc.property(
      fc.string({ minLength: 1, maxLength: 12 }).filter((s) => /^[a-zA-Z0-9_-]+$/.test(s) && !["constructor", "__proto__", "toString", "valueOf"].includes(s)),
      fc.boolean(),
      (id, pinned) => {
        const wx = createMockWx();
        const store = createLocalDiaryStore(wx);
        store.save("u1", { id, title: "local", edit_version: 0 });
        if (pinned) store.pin("u1", id, true);
        store.saveList("u1", [{ id: "server-other", title: "old", edit_version: 0 }]);
        assert.equal(store.get("u1", id)?.id, id);
        assert.equal(store.isPinned("u1", id), pinned);

        store.remove("u1", id);
        assert.equal(store.get("u1", id), null);
        assert.equal(store.isPinned("u1", id), false);
      },
    ),
    { numRuns: 200 },
  );
});

test("Property 3: localMediaStore safePath rejects all traversal/backslash/null-byte paths", () => {
  fc.assert(
    fc.property(
      fc.string({ maxLength: 40 }),
      fc.constantFrom("/..", "/../", "\\..\\", "\0", "/."),
      (prefix, badSeg) => {
        const wx = createMockWx();
        const media = createLocalMediaStore(wx);
        assert.equal(media.register("u1", "https://a/x", `/usr/media-${prefix}${badSeg}`, 64), false);
      },
    ),
    { numRuns: 200 },
  );
});

test("Property 4: parseHandoff never throws and only returns allowlisted routes", () => {
  const allowlisted = new Set([
    "/pages/calendar/index",
    "/pages/auth/index",
    "/pages/record/index",
    "/pages/bookshelf/index",
    "/pages/pet/index",
    "/pages/profile/index",
    "/pages/characters/index",
  ]);
  fc.assert(
    fc.property(fc.string({ maxLength: 80 }), fc.string({ maxLength: 120 }), (p, q) => {
      const res = parseHandoff({ path: p, query: q });
      if (res !== null) {
        const route = res.url.split("?")[0];
        assert.ok(allowlisted.has(route));
      }
    }),
    { numRuns: 200 },
  );
  assert.equal(parseHandoff({ path: "pages/calendar/index", query: { date: "2026-02-29" } }), null);
});

test("Property 5: decodeJwtPayload round-trips UTF-8 JSON regardless of Base64URL padding", () => {
  fc.assert(
    fc.property(
      fc.record({
        sub: fc.string({ minLength: 1, maxLength: 24 }),
        nick: fc.string({ maxLength: 20 }),
        exp: fc.integer({ min: 1700000000, max: 2000000000 }),
      }),
      (payload) => {
        const b64url = Buffer.from(JSON.stringify(payload), "utf8")
          .toString("base64")
          .replace(/\+/g, "-")
          .replace(/\//g, "_")
          .replace(/=+$/, "");
        const decoded = decodeJwtPayload(`hdr.${b64url}.sig`);
        assert.ok(decoded !== null);
        assert.equal(decoded.sub, payload.sub);
        assert.equal(decoded.nick, payload.nick);
        assert.equal(decoded.exp, payload.exp);
      },
    ),
    { numRuns: 200 },
  );
});
