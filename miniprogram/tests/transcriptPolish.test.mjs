import assert from "node:assert/strict";
import test from "node:test";
import { loadMiniProgram } from "./helpers/loadMiniProgram.mjs";

function setup() {
  const storage = new Map(); let key = "draft:a", finish;
  const wx = { env: { USER_DATA_PATH: "/user" }, getRecorderManager: () => new Proxy({}, { get: () => () => {} }),
    getStorageSync: k => storage.get(k), setStorageSync: (k,v) => storage.set(k, structuredClone(v)),
    getFileSystemManager: () => ({ writeFileSync() {}, readFileSync() { throw Error("missing"); } }), showToast() {} };
  const api = { diaryDraftKey: () => key,
    polishTranscript: () => new Promise(resolve => finish = resolve),
    ensureIdempotencyKey: () => "new-job", getActiveCharacterId: () => "official:xia", findJobByKey: async () => null };
  const page = loadMiniProgram("pages/record/index.ts", { wx, api });
  page.pageActive = true;
  page.setData({ draftText: "今天去了公圆。", transcribedEntryId: "entry", draftLocalId: "local", rawTranscript: "今天去了公圆。" });
  storage.set(key, { text: page.data.draftText, rawTranscript: page.data.rawTranscript, entryId: "entry", localId: "local" });
  return { page, storage, api, wx, finish: value => finish(value), switchAccount: () => key = "draft:b" };
}
const result = (extra={}) => ({ original_text: "今天去了公圆。", text: "今天去了公园。", mode: "ai", requires_confirmation: true, changes: [{before:"圆",after:"园"}], warnings: [], ...extra });

test("cleanup fills the existing editor automatically while preserving original", async () => {
  const s=setup(), task=s.page.onPolishTranscript(); s.finish(result()); await task;
  assert.equal(s.page.data.draftText,"今天去了公园。");
  assert.equal(s.page.data.proposedText,"");
  s.page.onAcceptPolish(); assert.equal(s.page.data.draftText,"今天去了公园。");
  assert.equal(s.storage.get("draft:a").rawTranscript,"今天去了公圆。");
  s.page.onRestoreTranscript(); assert.equal(s.page.data.draftText,"今天去了公圆。");
});
test("late cleanup cannot overwrite typing, including edit-then-undo", async () => {
  const s=setup(), task=s.page.onPolishTranscript();
  s.page.onDraftTextInput({detail:{value:"我自己修改。"}});
  s.page.onDraftTextInput({detail:{value:"今天去了公圆。"}});
  s.finish(result({requires_confirmation:false,text:"错误覆盖"})); await task;
  assert.equal(s.page.data.draftText,"今天去了公圆。"); assert.equal(s.page.data.proposedText,"");
});
test("late cleanup cannot write into another account or unloaded page", async () => {
  for(const change of [s=>s.switchAccount(),s=>s.page.pageActive=false]) {
    const s=setup(), task=s.page.onPolishTranscript(); change(s); s.finish(result()); await task;
    assert.equal(s.storage.has("draft:b"),false); assert.equal(s.page.data.proposedText,"");
  }
});
test("failed cleanup keeps raw draft and exposes retry without reupload",async()=>{
  const s=setup(),task=s.page.onPolishTranscript(); s.finish(result({mode:"fallback",text:"今天去了公圆。",warnings:["稍后重试"]}));await task;
  assert.equal(s.page.data.polishStatus,"failed");assert.equal(s.page.data.draftText,"今天去了公圆。");
});

test("switching to an empty account clears private text before restore or input",()=>{
  const s=setup();s.page.draftOwnerKey="draft:a";s.switchAccount();s.page.restoreAudioDraft();
  assert.equal(s.page.data.rawTranscript,"");assert.equal(s.page.data.draftText,"");
  s.page.onRestoreTranscript();assert.equal(s.storage.has("draft:b"),false);
});

test("initial draft restore preserves the selected diary date",()=>{
  const s=setup();s.page.setData({targetEntryDate:"2026-10-15"});s.page.restoreAudioDraft();
  assert.equal(s.page.data.targetEntryDate,"2026-10-15");
  s.switchAccount();s.page.restoreAudioDraft();assert.equal(s.page.data.targetEntryDate,"");
});

test("accepted cleanup submits the existing voice entry, not a new text entry",async()=>{
  const s=setup(),task=s.page.onPolishTranscript();s.finish(result());await task;s.page.onAcceptPolish();
  const calls=[];s.api.confirmVoiceEntry=async(id,text)=>calls.push({id,text});
  s.api.createTextEntry=async()=>assert.fail("must retain the original voice entry");
  s.api.createComicJob=async(id)=>{assert.equal(id,"entry");return{job_id:"job"};};
  s.wx.navigateTo=()=>{};s.page.canGenerateDiary=async()=>true;
  await s.page.onSubmitText();assert.deepEqual(calls,[{id:"entry",text:"今天去了公园。"}]);
  assert.equal(s.storage.get("draft:a").entryId,"entry");assert.equal(s.storage.get("draft:a").rawTranscript,"今天去了公圆。");
});

test("upload reveals formatted text without waiting for semantic cleanup", async()=>{
  const s=setup();s.api.nowIsoDate=()=>"2026-10-18";s.api.localTimezone=()=>"Asia/Shanghai";
  s.api.uploadVoiceFile=async()=>({entry_id:"entry",transcript:"今天去了公圆。"});
  s.page.canGenerateDiary=async()=>assert.fail("must not block uploading on profile requests");
  const task=s.page.handleRecordFinished("/voice.aac","local");
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(s.page.data.isUploading,false);
  assert.equal(s.page.data.polishStatus,"running");
  await task;s.finish(result());await new Promise(resolve=>setImmediate(resolve));
  assert.equal(s.page.data.isUploading,false);
  assert.equal(s.page.data.draftText,"今天去了公园。");
  assert.equal(s.storage.get("draft:a").rawTranscript,"今天去了公圆。");
});

test("failed automatic application keeps original and reports failure",async()=>{
  const s=setup();let storageWrites=0,fileWrites=0;
  s.wx.setStorageSync=(key,value)=>{if(++storageWrites>1)throw Error("full");s.storage.set(key,structuredClone(value));};
  s.wx.getFileSystemManager=()=>({writeFileSync(){if(++fileWrites>1)throw Error("full");},readFileSync(){throw Error("missing");}});
  const task=s.page.onPolishTranscript();s.finish(result());await task;
  assert.equal(s.page.data.polishStatus,"failed");
  assert.equal(s.page.data.draftText,"今天去了公圆。");
});

test("previously saved suggestions migrate automatically only for unchanged text",()=>{
  const s=setup();const draft=s.storage.get("draft:a");
  s.storage.set("draft:a",{...draft,status:"transcribed",polishProposal:result()});
  s.page.restoreAudioDraft();assert.equal(s.page.data.draftText,"今天去了公园。");
  assert.equal(s.storage.get("draft:a").rawTranscript,"今天去了公圆。");
});
