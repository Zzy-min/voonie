const test=require('node:test'), assert=require('node:assert/strict'), fs=require('node:fs'), vm=require('node:vm');
const ts=require('../../web-v2/node_modules/typescript');
const {parseHandoff}=require('./miniprogram/utils/agent-handoff');
const root=__dirname+'/miniprogram/skills/';
function api(file){const module={exports:{}};const js=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText;vm.runInNewContext(js,{module,exports:module.exports,require(name){if(name==='./open.js')return api(file.replace(/login.ts$/,'open.ts'));throw Error('unexpected dependency');}});return module.exports;}
for(const name of ['diary-review']) {
  const manifest=JSON.parse(fs.readFileSync(root+name+'/mcp.json','utf8'));
  for(const entry of manifest.apis) test(name+' '+entry.name+' validates date and returns only a safe page entry',async()=>{
    const fn=api(root+name+'/apis/'+(entry.name.endsWith('Login')?'login':'open')+'.ts');
    for(const date of [undefined,'2024-02-29','2026-10-31']) {
      const r=await fn(date?{date}:{});assert.equal(r.isError,false);assert.deepEqual(Object.keys(r.structuredContent),['status']);
      const target=parseHandoff({path:entry._meta.ui.pagePath,query:r.handoff.query});assert.equal(target.fromAgent,true);assert.equal(target.date,date);
    }
    for(const args of [{date:'2026-02-29'},{date:'2026-13-01'},{date:'2026-10-31',url:'https://evil'},null,[]]) assert.equal((await fn(args)).isError,true);
  });
  test(name+' registers every declared API',()=>{
    const registered=[];
    const js=ts.transpileModule(fs.readFileSync(root+name+'/index.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText;
    vm.runInNewContext(js,{wx:{modelContext:{createSkill(){return{registerAPI(name,fn){assert.equal(typeof fn,'function');registered.push(name);}};}}},require(rel){return api(root+name+'/'+rel.replace(/\.js$/,'.ts'));}});
    assert.deepEqual(registered.sort(),manifest.apis.map(a=>a.name).sort());
  });
}
