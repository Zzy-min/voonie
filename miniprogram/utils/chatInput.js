// Keyboards may insert QQ/WeChat face names rather than Unicode. Keep a finite,
// explicit vocabulary: never infer an emoji from arbitrary bracketed prose.
// Rows are [Unicode, Chinese labels, English aliases]; aliases match ignoring case.
// Unicode approximates proprietary artwork, not its animation. In particular,
// 抱拳 uses clasped hands, 勾引 a beckoning hand, 敲打 a hammer, 打脸 a hand +
// pained face, 社会社会 a cool greeting, and dance/action faces use gesture icons.
// Verified additions and resource alias corrections: see
// outputs/chat-emoji-polish-20261025/emoji-sources.md (pinned upstream sources).
const faceGroups = [
  // Expressions: classic QQ palette plus later WeChat additions.
  ["🙂", "微笑", "Smile"], ["😒", "撇嘴", "Grimace"],
  ["😍", "色", "Drool"], ["😶", "发呆", "Scowl"],
  ["😎", "得意|嘚瑟|酷", "CoolGuy|Cool"], ["😢", "流泪", "Sob"],
  ["☺️", "害羞", "Shy"], ["🤫", "嘘", "Shhh"], ["🤐", "闭嘴", "ShutUp"],
  ["😴", "睡|睡觉", "Sleep"], ["😭", "大哭", "Cry"],
  ["😅", "尴尬|擦汗", "Awkward|Sweat"], ["😠", "发怒|愤怒|怒", "Angry|Pout"],
  ["😜", "调皮", "Tongue|Wink"], ["😁", "呲牙|龇牙", "Grin"],
  ["😮", "惊讶", "Surprised"], ["😔", "难过", "Frown"],
  ["😏", "傲慢|坏笑|斜眼笑|奸笑", "Smug|Smirk|Trick"], ["😓", "流汗|汗|冷汗", "ColdSweat|Sweats"],
  ["😫", "抓狂", "Scream"], ["🤮", "吐", "Puke"], ["😣", "折磨", "Tormented"],
  ["🤭", "偷笑", "Chuckle"], ["😊", "愉快|悠闲", "Joyful"],
  ["🙄", "白眼|翻白眼", "Slight|RolledEyes|Boring"], ["😋", "饥饿", "Hungry"],
  ["😪", "困", "Drowsy"], ["😱", "惊恐|天啊|吓|恐惧|恐懼", "Panic|OMG|Terror"],
  ["💪", "奋斗|加油|加油加油|加油！", "Determined|GoForIt|Flex|KeepFighting"],
  ["🤬", "咒骂", "Scold"], ["❓", "疑问", "Doubt"],
  ["🤒", "生病", "Sick"], ["😵", "晕", "Dizzy"],
  ["😞", "衰|失望", "Faded|Disappointed|LetDown|Let Down"], ["💀", "骷髅", "Skull"],
  ["😄", "憨笑|笑脸|嘿哈|吼嘿|笑臉", "Laugh|Hey|Happy"], ["👃", "抠鼻|扣鼻", "PickNose|NosePick"],
  ["😆", "大笑", ""], ["😈", "阴险", "Sly"],
  ["🥺", "委屈|可怜|快哭了|卖萌", "Wronged|Whimper|PuppyEyes"],
  ["🫨", "发抖", "Shudder"], ["🥱", "哈欠|无聊|打哈欠", "Yawn"],
  ["😤", "左哼哼|右哼哼|怄火", "Hmph|Bah!|Bah"], ["😳", "糗大了|脸红|囧|臉紅", "Blush|Flushed"],
  ["🤩", "哇|激动", "Wow"], ["😟", "皱眉|皺眉", "Concerned"],
  ["🥲", "苦涩|難受", "Hurt"], ["😑", "无语|無語", "Speechless|Duh"],
  ["😮‍💨", "叹气|无奈|嘆息", "Sigh"], ["😂", "破涕为笑|笑哭|破涕為笑", "FaceWithTearsOfJoy|TearsOfJoy|Lol"],
  ["🤦", "捂脸|掩面", "Facepalm"], ["👋😖", "打脸|打臉", "Slap|MyBad"],
  ["💡", "机智|機智|灯泡", "Smart"], ["🤔", "Emm|托腮|一言難盡", "Hmm|Thinking"],
  ["🐶", "旺柴|狗头|小狗", "Doge|Pup"], ["🧐", "让我看看|讓我看看", "LetMeSee"],
  ["😎🤝", "社会社会|失敬失敬", "Social|Respect"], ["🫠", "裂开|崩潰", "Broken"],
  ["🤤", "流口水", "Drooling"], ["🙁", "不开心", "Unhappy"],
  ["🤷", "摊手", "Shrug"], ["🩸", "喷血", "Blood"],
  ["😒", "鄙视", "PoohPooh"],
  // Affection, gestures and action faces.
  ["🫂", "拥抱|抱抱", "Hug"], ["🤗", "摸头", "PatPat"],
  ["🥰", "爱你|爱意|可爱", "Love|Adorable"], ["😘", "亲亲|亲吻|飞吻|献吻|么么哒", "Kiss|BlowKiss"],
  ["💋", "嘴唇", "Lips"], ["🤝", "握手", "Handshake"],
  ["👍", "强|大拇指|赞", "Strong|ThumbsUp"], ["👎", "弱|差劲", "Weak|ThumbsDown"],
  ["✌️", "胜利|耶|歐耶", "Victory|Peace|Yeah!"], ["✊", "拳头", "Fist"],
  ["🫴", "勾引", "Beckon"], ["👌", "OK|好的", "Okay|NoProb"],
  ["🙅", "NO", "Nope"], ["🙏", "合十|抱拳", "Worship|Salute|Thanks"],
  ["👏", "鼓掌", "Clap"], ["👋", "再见|挥手|打招呼|再見", "Bye|Wave"],
  ["🔨", "敲打", "Hammer"], ["🦘", "跳跳", "Jump"],
  ["💃", "转圈|跳舞", "Twirl|Dance"], ["🙇", "磕头", "Kotow|Kowtow"],
  ["↩️", "回头", "LookBack"], ["🏃", "跳绳", "Skip"],
  ["🕺", "街舞", "HipHop"], ["☯️", "左太极|右太极", "TaiChi"],
  ["6️⃣6️⃣6️⃣", "666", "Awesome"], ["🪖", "大兵", "Soldier"],
  // Objects, food, sports and festival symbols.
  ["❤️", "爱心|心", "Heart"], ["💔", "心碎|心碎了", "BrokenHeart"],
  ["💌", "示爱", "LoveLetter"], ["💑", "爱情", "Couple"],
  ["🎉", "庆祝|慶祝", "Party|Celebrate"], ["🌹", "玫瑰", "Rose"],
  ["🥀", "凋谢", "Wilt|WiltedRose"], ["☀️", "太阳", "Sun"],
  ["🌙", "月亮", "Moon"], ["☕", "咖啡", "Coffee"],
  ["🎂", "蛋糕", "Cake"], ["🎁", "礼物|禮物", "Gift"],
  ["🏀", "篮球", "Basketball"], ["🏓", "乒乓", "PingPong"],
  ["⚽", "足球|皮球", "Soccer|Football"], ["🍚", "饭|米饭", "Rice"],
  ["🍺", "啤酒", "Beer"], ["🍉", "西瓜|吃瓜|吃西瓜", "Watermelon|Onlooker"],
  ["🐞", "瓢虫", "Ladybug"], ["🐷", "猪头", "Pig"],
  ["💣", "炸弹", "Bomb"], ["⚡", "闪电", "Lightning"],
  ["🔪", "刀|菜刀", "Cleaver|Knife"], ["💩", "便便", "Poop"],
  ["🧧", "红包|福", "Packet|RedPacket|Blessing"], ["🀅", "发|發", "Rich"],
  ["🎆", "烟花|煙花", "Fireworks"], ["🧨", "爆竹|鞭炮", "Firecracker"],
  // Tencent's classic keyboard objects. Unicode lacks directional train fronts,
  // Chinese chess, windmills and double-happiness artwork: use a train, chess
  // pawn, wind and wedding symbol respectively as explicit approximations.
  ["🌧️", "下雨", ""], ["✉️", "信封", ""], ["🚂", "左车头|右车头", ""],
  ["🚃", "车厢", ""], ["☁️", "多云", ""], ["🍼", "奶瓶", ""],
  ["🎊", "彩带", ""], ["🎈", "彩球", ""], ["🔫", "手枪", ""],
  ["🍭", "棒棒糖", ""], ["🚗", "汽车", ""], ["🛋️", "沙发", ""],
  ["🐼", "熊猫", ""], ["💢", "爆筋", ""], ["🐱", "猫咪", ""],
  ["🛍️", "礼品袋", ""], ["💒", "红双喜", ""], ["🏮", "红灯笼", ""],
  ["🧻", "纸巾", ""], ["💊", "药", ""], ["♟️", "象棋", ""],
  ["💵", "钞票", ""], ["💍", "钻戒", ""], ["⏰", "闹钟", ""],
  ["☂️", "雨伞", ""], ["🐸", "青蛙", ""], ["🍜", "面条", ""],
  ["🌬️", "风车", ""], ["✈️", "飞机", ""], ["🍌", "香蕉", ""],
  ["🎤", "麦克风", ""], ["🀄", "麻将", ""],
  ["🍵", "茶", "Tea"], ["🕯️", "蜡烛|蠟燭", "Candle"], ["🐤", "鸡|小雞", "Chick"],
];

const faces = new Map();
for (const [emoji, labels, aliases] of faceGroups) {
  for (const label of `${labels}|${aliases}`.split("|")) {
    if (label) faces.set(label.toLowerCase(), emoji);
  }
}

function normalizeChatInput(value, cursor = value.length) {
  const originalCursor = Number.isInteger(cursor) ? Math.max(0, Math.min(value.length, cursor)) : value.length;
  let inputCursor = originalCursor;
  const inputValue = value.replace(/\[([^\[\]［］\r\n]+)\]|［([^\[\]［］\r\n]+)］/g, (token, asciiLabel, fullwidthLabel, offset) => {
    // Some IMEs pad candidates with spaces or invisible formatting. Strip only
    // label-edge padding, then require an exact finite-vocabulary match. Never
    // alter raw Unicode emoji, unknown labels, or internal label whitespace.
    const label = (asciiLabel || fullwidthLabel).replace(/^[\s\u200B\u2060\uFEFF]+|[\s\u200B\u2060\uFEFF]+$/g, "");
    const emoji = faces.get(label.toLowerCase());
    if (!emoji) return token;
    if (offset < originalCursor) inputCursor += emoji.length - Math.min(token.length, originalCursor - offset);
    return emoji;
  });
  return { inputValue, inputCursor };
}

function submittedChatText(event, draft) {
  const value = event?.detail?.value;
  const nativeValue = typeof value === "string" ? value : typeof value?.message === "string" ? value.message : draft;
  return normalizeChatInput(nativeValue).inputValue.trim();
}

module.exports = { normalizeChatInput, submittedChatText };
