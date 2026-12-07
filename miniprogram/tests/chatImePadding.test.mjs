import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const { normalizeChatInput, submittedChatText } = createRequire(import.meta.url)('../utils/chatInput.js');

test('IME label padding and invisible formatting normalize only known faces', () => {
  assert.equal(normalizeChatInput('文字[ 微笑 ][\u200b害羞\ufeff]［  Let Down  ］').inputValue, '文字🙂☺️😞');
  const unknown = '[ 未知标签 ][SmirkCustom][删 除]【微笑】[微 笑][微笑\n]';
  assert.equal(normalizeChatInput(unknown).inputValue, unknown);
});

test('padded face candidates keep every UTF-16 caret and native form submission', () => {
  const prefix='👍🏽今天', token='[\u200b 害羞 \u2060]', suffix='👨‍👩‍👧‍👦[代码]';
  const text=prefix+token+suffix, output=prefix+'☺️'+suffix;
  for(let cursor=0;cursor<=text.length;cursor++) {
    const expected=cursor>prefix.length?cursor+2-Math.min(token.length,cursor-prefix.length):cursor;
    assert.deepEqual(normalizeChatInput(text,cursor),{inputValue:output,inputCursor:expected});
  }
  assert.equal(submittedChatText({detail:{value:{message:text}}},'旧草稿'),output);
  assert.equal(normalizeChatInput(output).inputValue,output);
});

test('association never changes ordinary words or unselected candidates', () => {
  const text='今天开心，想到微笑，但还没有选表情 [害羞';
  assert.equal(normalizeChatInput(text).inputValue,text);
});
