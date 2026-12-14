// Run from any directory with Node 20+. Only Git-tracked app files ship in CI.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = new URL("../miniprogram/", import.meta.url);
const cwd = fileURLToPath(root);
const read = path => readFileSync(new URL(path, root), "utf8");
const files = execFileSync("git", ["ls-files", "-z", "--", "."], { cwd, encoding: "utf8" })
  .split("\0").filter(file => file && existsSync(new URL(file, root)));
const assets = new Set(files.filter(file => file.startsWith("assets/")));
const { ignore } = JSON.parse(read("project.config.json")).packOptions;

function ignored(file) {
  return ignore.some(({ type, value }) => {
    if (type === "folder") return file === value || file.startsWith(value + "/");
    if (type === "file") return file === value;
    if (type !== "glob") return false;
    const pattern = value.split("**/").map(part =>
      part.replace(/[.+^$\{\}()|[\]\\]/g, "\\$&").replaceAll("*", "[^/]*")
    ).join("(?:.*/)?");
    return new RegExp("^" + pattern + "$").test(file);
  });
}

const used = new Set();
const issues = [];
for (const file of files) {
  if (file.startsWith("tests/") || file === "project.config.json" ||
      !/\.(?:js|ts|json|wxml|wxss|wxs)$/.test(file) || ignored(file)) continue;
  // Match each quoted alternative in WXML expressions and unquoted WXSS url(...).
  for (const match of read(file).matchAll(/(?:["'\x60(]\s*)(?:\.\.?\/)*\/?(assets\/[^"'\x60)\s?#]*)/g)) {
    const asset = match[1];
    if (!assets.has(asset)) issues.push(`${file}: missing, dynamic or untracked path ${asset}`);
    else if (ignored(asset)) issues.push(`${file}: excluded from package ${asset}`);
    else used.add(asset);
  }
}
for (const asset of assets) {
  if (!used.has(asset) && !ignored(asset)) issues.push(`Unused packaged asset: ${asset}`);
}
const excluded = [...assets].filter(ignored).length;
console.log(`Miniprogram assets: ${used.size} referenced, ${excluded} excluded, ${assets.size} tracked`);
if (issues.length) {
  console.error(issues.join("\n"));
  process.exitCode = 1;
}
