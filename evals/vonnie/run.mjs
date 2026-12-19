import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const args = process.argv.slice(2);
const allowed = new Set(["--real", "--first", "--max-messages", "--run-id"]);
let real = false, first = 64, cap = 0, runId = "";
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (!allowed.has(arg)) throw Error(`Unsupported argument: ${arg}`);
  if (arg === "--real") { real = true; continue; }
  const value = args[++i];
  if (!value || value.startsWith("--")) throw Error(`Missing value for ${arg}`);
  if (arg === "--first") first = Number(value);
  if (arg === "--max-messages") cap = Number(value);
  if (arg === "--run-id") runId = value;
}
if (!Number.isInteger(first) || first < 1 || first > 64) throw Error("--first must be1..64");
if (real && (process.env.VONNIE_EVAL_ALLOW_REAL !== "1" || !Number.isInteger(cap) || cap < 1 || cap > 128 || cap < first * 2 || !/^[A-Za-z0-9_-]{1,80}$/.test(runId))) {
  throw Error("Real eval blocked. Explicit opt-in, approved cap >= two variants × cases, and immutable run-id required.");
}
if (!real && (cap || runId)) throw Error("Budgets are only valid with --real");
const output = path.join(root, "outputs/vonnie-evals");
fs.mkdirSync(output, { recursive: true });
const pkgPath = path.join(here, "node_modules/promptfoo/package.json");
if (!fs.existsSync(pkgPath)) throw Error("Install pinned local dev dependencies with npm ci --ignore-scripts --no-audit --no-fund");
const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
if (pkg.version !== "0.125.0") throw Error("Unexpected Promptfoo version");
const bin = path.join(here, "node_modules/promptfoo", pkg.bin.promptfoo);
const env = { ...process.env, PROMPTFOO_DISABLE_TELEMETRY: "1", PROMPTFOO_DISABLE_UPDATE: "1",
  PROMPTFOO_CONFIG_DIR: path.join(output, "promptfoo-state"),
  VONNIE_EVAL_ALLOW_REAL: real ? "1" : "0", VONNIE_EVAL_MAX_MESSAGES: String(cap),
  VONNIE_EVAL_RUN_ID: real ? runId : "offline", VONNIE_EVAL_BUDGET_FILE: path.join(output, "budget.sqlite") };
const report = path.join(output, real ? `real-${runId}.json` : "offline-contracts.json");
const config = path.join(here, real ? "promptfooconfig.real.yaml" : "promptfooconfig.yaml");
process.stdout.write(real ? "Approved synthetic real run; human review remains required.\n" : "OFFLINE FIXTURE CONTRACTS ONLY. Passing does not establish model quality.\n");
const result = spawnSync(process.execPath, [bin, "eval", "--config", config, "--output", report,
  "--filter-first-n", String(first), "--max-concurrency", "2", "--no-cache", "--no-share", "--no-write", "--no-table", "--no-progress-bar"],
  { cwd: here, env, stdio: "inherit", shell: false });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
