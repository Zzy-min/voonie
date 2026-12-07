import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { normalizeChatInput, submittedChatText } = require("../utils/chatInput.js");

// Verified against TencentCloud/chat-uikit-wechat emojiMap.js and the archived
// WeChat newemoji-config.xml; provenance and pinned revisions are in outputs.
const sourcedFaces = {
  龇牙: "😁", 打哈欠: "🥱", 睡觉: "😴", 心碎了: "💔", 鄙视: "😒", 么么哒: "😘", 吓: "😱", 怒: "😠",
  下雨: "🌧️", 信封: "✉️", 右车头: "🚂", 左车头: "🚂", 车厢: "🚃", 多云: "☁️",
  奶瓶: "🍼", 彩带: "🎊", 彩球: "🎈", 手枪: "🔫", 棒棒糖: "🍭", 汽车: "🚗", 沙发: "🛋️",
  灯泡: "💡", 熊猫: "🐼", 爆筋: "💢", 猫咪: "🐱", 皮球: "⚽", 礼品袋: "🛍️", 米饭: "🍚",
  红双喜: "💒", 红灯笼: "🏮", 纸巾: "🧻", 药: "💊", 蜡烛: "🕯️", 象棋: "♟️", 钞票: "💵",
  钻戒: "💍", 闹钟: "⏰", 雨伞: "☂️", 青蛙: "🐸", 面条: "🍜", 风车: "🌬️", 飞机: "✈️",
  香蕉: "🍌", 麦克风: "🎤", 麻将: "🀄",
  奸笑: "😏", 茶: "🍵", 鸡: "🐤", 小狗: "🐶", 囧: "😳", 發: "🀅", 恐惧: "😱",
  吼嘿: "😄", 掩面: "🤦", 機智: "💡", 蠟燭: "🕯️", 歐耶: "✌️", 皺眉: "😟", 小雞: "🐤",
  再見: "👋", 吃西瓜: "🍉", 一言難盡: "🤔", 失敬失敬: "😎🤝", 打臉: "👋😖", "加油！": "💪",
  讓我看看: "🧐", 嘆息: "😮‍💨", 難受: "🥲", 崩潰: "🫠", 臉紅: "😳", 笑臉: "😄",
  破涕為笑: "😂", 煙花: "🎆", 禮物: "🎁", 慶祝: "🎉", 恐懼: "😱", 無語: "😑",
};

for (const [label, emoji] of Object.entries(sourcedFaces)) {
  test(`normalizes source-verified keyboard variant [${label}]`, () => {
    for (const brackets of [["[", "]"], ["［", "］"]]) {
      const value = `👋${brackets[0]}${label}${brackets[1]}[代码]`;
      assert.deepEqual(normalizeChatInput(value), { inputValue: `👋${emoji}[代码]`, inputCursor: `👋${emoji}[代码]`.length });
    }
  });
}

test("resource aliases use the corresponding face rather than an English guess", () => {
  const labels = "[sMiRk][Tea][Candle][Yeah!][Chick][Pup][Sweats][NoProb][MyBad][KeepFighting][Boring][Happy][Lol][Terror][Duh][LetDown][Let Down]";
  assert.equal(normalizeChatInput(labels).inputValue, "😏🍵🕯️✌️🐤🐶😓👌👋😖💪🙄😄😂😱😑😞😞");
  assert.equal(normalizeChatInput("[sLy][TRICK]").inputValue, "😈😏");
});

test("all 141 message faces in Tencent's classic palette are supported", () => {
  // Complete upstream emojiMap keys, excluding the 删除 panel control.
  const labels = "NO|OK|下雨|么么哒|乒乓|便便|信封|偷笑|傲慢|再见|冷汗|凋谢|刀|勾引|发呆|发抖|可怜|可爱|右哼哼|右太极|右车头|吐|吓|咒骂|咖啡|啤酒|嘘|回头|困|坏笑|多云|大兵|大哭|太阳|奋斗|奶瓶|委屈|害羞|尴尬|左哼哼|左太极|左车头|差劲|弱|强|彩带|彩球|得意|微笑|心碎了|快哭了|怄火|怒|惊恐|惊讶|憨笑|手枪|打哈欠|抓狂|折磨|抠鼻|抱抱|抱拳|拳头|挥手|握手|撇嘴|擦汗|敲打|晕|月亮|棒棒糖|汽车|沙发|流汗|流泪|激动|灯泡|炸弹|熊猫|爆筋|爱你|爱心|爱情|猪头|猫咪|献吻|玫瑰|瓢虫|疑问|白眼|皮球|睡觉|磕头|示爱|礼品袋|礼物|篮球|米饭|糗大了|红双喜|红灯笼|纸巾|胜利|色|药|菜刀|蛋糕|蜡烛|街舞|衰|西瓜|调皮|象棋|跳绳|跳跳|车厢|转圈|鄙视|酷|钞票|钻戒|闪电|闭嘴|闹钟|阴险|难过|雨伞|青蛙|面条|鞭炮|风车|飞吻|飞机|饥饿|香蕉|骷髅|麦克风|麻将|鼓掌|龇牙".split("|");
  assert.equal(new Set(labels).size, 141);
  for (const label of labels) {
    const normalized = normalizeChatInput(`[${label}]`).inputValue;
    assert.notEqual(normalized, `[${label}]`, label);
    assert.equal(normalizeChatInput(normalized).inputValue, normalized);
  }
});

test("panel controls and prose brackets are not interpreted as keyboard faces", () => {
  const value = "[删除]【微笑】【龇牙】[TUIEmoji_unknown]［自定义图片］[加油！！][SmirkCustom]";
  assert.deepEqual(normalizeChatInput(value), { inputValue: value, inputCursor: value.length });
});

test("expanded labels preserve every native UTF-16 caret boundary", () => {
  const prefix = "👍🏽";
  const first = "[Let Down]";
  const gap = "👨‍👩‍👧‍👦";
  const second = "［破涕為笑］";
  const suffix = "[代码]❤️";
  const source = prefix + first + gap + second + suffix;
  const normalized = prefix + "😞" + gap + "😂" + suffix;
  for (let cursor = 0; cursor <= source.length; cursor++) {
    let expected = cursor;
    for (const [offset, token] of [[prefix.length, first], [prefix.length + first.length + gap.length, second]]) {
      if (offset < cursor) expected += 2 - Math.min(token.length, cursor - offset);
    }
    assert.deepEqual(normalizeChatInput(source, cursor), { inputValue: normalized, inputCursor: expected });
  }
  assert.equal(submittedChatText({ detail: { value: { message: `  ${source}  ` } } }, "stale"), normalized);
});

// Independent expectations for classic QQ faces and later WeChat keyboard labels.
const omittedFaces = {
  调皮: "😜", 奋斗: "💪", 骷髅: "💀", 嘿哈: "😄", 打脸: "👋😖", 机智: "💡",
  敲打: "🔨", 旺柴: "🐶", Emm: "🤔", 社会社会: "😎🤝", "666": "6️⃣6️⃣6️⃣",
  烟花: "🎆", 福: "🧧", 抱拳: "🙏", 勾引: "🫴", 耶: "✌️", 裂开: "🫠", 翻白眼: "🙄",
  饥饿: "😋", 咒骂: "🤬", 疑问: "❓", 嘴唇: "💋", 嘚瑟: "😎", 发抖: "🫨",
  衰: "😞", 哈欠: "🥱", 阴险: "😈", 左哼哼: "😤", 右哼哼: "😤", 快哭了: "🥺",
  糗大了: "😳", 篮球: "🏀", 乒乓: "🏓", 饭: "🍚", 啤酒: "🍺",
  瓢虫: "🐞", 西瓜: "🍉", 凋谢: "🥀", 示爱: "💌", 爱情: "💑", 飞吻: "😘",
  跳跳: "🦘", 猪头: "🐷", 炸弹: "💣", 闪电: "⚡", 刀: "🔪", 足球: "⚽",
  便便: "💩", 弱: "👎", 差劲: "👎", 拳头: "✊", NO: "🙅", 撇嘴: "😒",
  爱你: "🥰", 爱意: "🥰", 转圈: "💃", 磕头: "🙇", 回头: "↩️", 跳绳: "🏃",
  挥手: "👋", 激动: "🤩", 街舞: "🕺", 献吻: "😘", 左太极: "☯️", 右太极: "☯️",
  红包: "🧧", 发: "🀅", 吃瓜: "🍉", 加油加油: "💪", 天啊: "😱",
  打招呼: "👋", 菜刀: "🔪", 汗: "😓", 大兵: "🪖", 扣鼻: "👃", 卖萌: "🥺",
  无聊: "🥱", 托腮: "🤔", 可爱: "🥰", 斜眼笑: "😏", 喷血: "🩸", 笑哭: "😂",
  狗头: "🐶", 摸头: "🤗", 流口水: "🤤", 不开心: "🙁", 无奈: "😮‍💨", 摊手: "🤷",
  闭嘴: "🤐", 酷: "😎", 折磨: "😣", 悠闲: "😊", 怄火: "😤", 跳舞: "💃",
};

for (const [label, emoji] of Object.entries(omittedFaces)) {
  test(`normalizes common keyboard label [${label}]`, () => {
    assert.equal(normalizeChatInput(`[${label}]`).inputValue, emoji);
    assert.equal(normalizeChatInput(`［${label}］`).inputValue, emoji);
  });
}

test("known English aliases are case insensitive and may exceed eight characters", () => {
  assert.equal(normalizeChatInput("[Smile][sMiLe][Facepalm][Chuckle][BrokenHeart][LetMeSee][Frown][ThumbsUp]").inputValue,
    "🙂🙂🤦🤭💔🧐😔👍");
  assert.equal(normalizeChatInput("［sOCIAL］[emm][oK][NO][GoForIt][Onlooker][Worship]").inputValue,
    "😎🤝🤔👌🙅💪🍉🙏");
});

test("unrelated, custom, malformed and incomplete tags stay byte-for-byte unchanged", () => {
  const value = "[代码]［代码］[MyCustomSticker][FACEPALM123][social custom][unknown][ 自定义 ][微笑］［微笑][微笑\n][未完成";
  assert.deepEqual(normalizeChatInput(value), { inputValue: value, inputCursor: value.length });
});

test("Unicode sequences and UTF-16 caret offsets survive mixed normalization", () => {
  const prefix = "👨‍👩‍👧‍👦👍🏽❤️";
  const value = `${prefix}[BrokenHeart]中［调皮］[代码]`;
  const normalized = `${prefix}💔中😜[代码]`;
  for (const cursor of [0, prefix.length, prefix.length + 1, prefix.length + 8, prefix.length + 13, value.length]) {
    const expected = cursor <= prefix.length ? cursor
      : cursor <= prefix.length + 13 ? prefix.length + 2
      : normalized.length;
    assert.deepEqual(normalizeChatInput(value, cursor), { inputValue: normalized, inputCursor: expected });
  }
  assert.deepEqual(normalizeChatInput(value, -1), { inputValue: normalized, inputCursor: 0 });
  assert.equal(normalizeChatInput(value, Infinity).inputCursor, normalized.length);
  assert.equal(normalizeChatInput(normalized).inputValue, normalized);
});

test("submission normalizes native string, form value and draft consistently", () => {
  const raw = "  [奋斗]［Facepalm］[代码]  ";
  for (const event of [{ detail: { value: raw } }, { detail: { value: { message: raw } } }, undefined]) {
    assert.equal(submittedChatText(event, raw), "💪🤦[代码]");
  }
  assert.equal(submittedChatText({ detail: { value: "" } }, raw), "");
});
