import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { paragraphizeTranscript } = require("../utils/transcriptLayout.js");
const compact = value => value.replace(/\s/g, "");

test("multi-sentence diary gets real blank-line paragraphs without changing spoken content",()=>{
  const source="今天早上我去了公园，沿着湖边慢慢走了一圈，觉得整个人都放松了下来。下午我回到家里收拾房间，把很久没整理的书桌清理干净，然后做了一顿晚饭。";
  const text=paragraphizeTranscript(source);
  assert.ok(text.includes("\n\n"));assert.equal(compact(text),compact(source));
});
test("long comma-separated speech is broken at clauses and preserves numbers/negation",()=>{
  const source="今天没有去学校，"+"在家整理自己的学习笔记，".repeat(10)+"下午3:30买水果花了15.5元。";
  const text=paragraphizeTranscript(source);
  assert.ok(text.includes("\n\n"));assert.equal(compact(text),compact(source));
});
test("existing paragraphs and short diary remain intact, formatting is idempotent",()=>{
  for(const source of ["今天散步。","第一段。\n\n第二段。","今天花了15.5元。晚上7:30回家！"]){
    const once=paragraphizeTranscript(source);assert.equal(once,source);
    assert.equal(paragraphizeTranscript(once),once);
  }
});
