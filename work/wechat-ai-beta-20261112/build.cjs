// Build an isolated JavaScript beta without overwriting any existing output.
const fs = require('node:fs');
const path = require('node:path');
const ts = require('../../web-v2/node_modules/typescript');
const source = path.join(__dirname, 'miniprogram');
const target = path.resolve(process.argv[2] || path.join(__dirname, 'built-miniprogram'));
if (fs.existsSync(target)) throw new Error('Output already exists; choose a fresh directory');
if (path.dirname(target) !== __dirname || fs.realpathSync(path.dirname(target)) !== fs.realpathSync(__dirname)) {
  throw new Error('Output must be a fresh direct child of the isolated beta workspace');
}
function copy(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    if (entry.name === 'project.private.config.json') continue;
    const input = path.join(from, entry.name), output = path.join(to, entry.name);
    if (entry.isSymbolicLink()) throw new Error('Symlinks are not supported');
    if (entry.isDirectory()) { copy(input, output); continue; }
    if (entry.name.endsWith('.d.ts')) continue;
    if (entry.name.endsWith('.ts')) {
      const result = ts.transpileModule(fs.readFileSync(input, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2018 }, reportDiagnostics: true });
      if (result.diagnostics.some(d => d.category === ts.DiagnosticCategory.Error)) throw new Error('TypeScript syntax error: ' + input);
      fs.writeFileSync(output.replace(/\.ts$/, '.js'), result.outputText);
    } else if (!(entry.name.endsWith('.js') && fs.existsSync(input.replace(/\.js$/, '.ts')))) fs.copyFileSync(input, output);
  }
}
copy(source, target);
// Match the runtime configuration verified against the official demo.
const config = JSON.parse(fs.readFileSync(path.join(source, 'project.config.json'), 'utf8'));
// wx.onAgentHandoff first ships in base library 3.17.2; 3.16.1 does NOT expose it
// (verified by scanning WeappVendor/*.wxvpkg). 3.17.6 is the current mainstream
// version, so pin it instead of a version that cannot register the handoff receiver.
config.libVersion = '3.17.6';
config.projectname = 'voling-ai-beta-js-not-for-review';
Object.assign(config.setting, { ignoreDevUnusedFiles: false, ignoreUploadUnusedFiles: false, disableSWC: true, swc: false, useCompilerPlugins: false, compileHotReLoad: true });
fs.writeFileSync(path.join(target, 'project.config.json'), JSON.stringify(config, null, 2));
const app = JSON.parse(fs.readFileSync(path.join(target, 'app.json'), 'utf8'));
app.lazyCodeLoading = 'requiredComponents';
app.subPackages.find(p => p.root === 'skills').pages = ['runtime/index'];
fs.writeFileSync(path.join(target, 'app.json'), JSON.stringify(app, null, 2));
const runtime = path.join(target, 'skills/runtime');
fs.mkdirSync(runtime, { recursive: true });
const registrations = app.agent.skills.map(skill => {
  if (!/^skills\/[a-z][a-z0-9-]*$/.test(skill.path)) throw new Error('Invalid skill path');
  return `require('../${skill.path.slice(7)}/index.js');`;
}).join(' ');
fs.writeFileSync(path.join(runtime, 'index.js'), `if (wx.modelContext) { ${registrations} }\nPage({});\n`);
fs.writeFileSync(path.join(runtime, 'index.json'), '{}');
fs.writeFileSync(path.join(runtime, 'index.wxml'), '<view></view>');
console.log('Built isolated beta: ' + target);
