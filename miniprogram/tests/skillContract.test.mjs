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

function compileSkillFile(filePath, customRequire) {
  const source = fs.readFileSync(filePath, "utf8");
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(js, {
    module,
    exports: module.exports,
    require: customRequire,
  });
  return module.exports;
}

function loadSkillApi(skillDir, relApiFile) {
  const full = path.resolve(skillDir, relApiFile);
  return compileSkillFile(full, (specifier) => {
    const resolved = path.resolve(path.dirname(full), specifier).replace(/\.js$/, ".ts");
    if (resolved.endsWith(path.join("shared", "navigation.ts"))) {
      return compileSkillFile(resolved, () => {
        throw new Error(`Unexpected dependency in shared/navigation: ${specifier}`);
      });
    }
    if (resolved.endsWith(path.join("apis", "open.ts"))) {
      return compileSkillFile(resolved, () => {
        throw new Error(`Unexpected dependency in apis/open: ${specifier}`);
      });
    }
    throw new Error(`Unexpected dependency: ${specifier}`);
  });
}

test("all 3 declared skills register every mcp.json API and validate arguments safely", async () => {
  const appJson = JSON.parse(fs.readFileSync(path.join(root, "app.json"), "utf8"));
  assert.deepEqual(
    appJson.agent.skills.map((s) => s.name),
    ["diary-review", "diary-writing", "voling-pages"],
  );

  for (const skill of appJson.agent.skills) {
    const skillDir = path.join(root, skill.path);
    const manifest = JSON.parse(fs.readFileSync(path.join(skillDir, "mcp.json"), "utf8"));
    const registered = [];

    const indexPath = path.join(skillDir, "index.ts");
    const indexJs = ts.transpileModule(fs.readFileSync(indexPath, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    }).outputText;

    vm.runInNewContext(indexJs, {
      wx: {
        modelContext: {
          createSkill(skillPath) {
            assert.equal(skillPath, skill.path);
            return {
              registerAPI(name, fn) {
                assert.equal(typeof fn, "function");
                registered.push(name);
              },
            };
          },
        },
      },
      require(rel) {
        return loadSkillApi(skillDir, rel.replace(/\.js$/, ".ts"));
      },
    });

    assert.deepEqual(
      registered.slice().sort(),
      manifest.apis.map((a) => a.name).sort(),
    );
  }

  const openReview = loadSkillApi(path.join(root, "skills/diary-review"), "apis/open.ts");
  const valid = await openReview({ date: "2024-02-29" });
  assert.equal(valid.isError, false);
  const parsed = handoff.parseHandoff({ path: "/pages/calendar/index", query: valid.handoff.query });
  assert.equal(parsed.fromAgent, true);
  assert.equal(parsed.date, "2024-02-29");
  assert.equal((await openReview({ date: "2026-02-29" })).isError, true);
  assert.equal((await openReview({ date: "2026-13-01" })).isError, true);
});
