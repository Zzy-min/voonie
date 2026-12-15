const { attachAgentReplyObserver } = require("../shared/observability.js");

const skill = wx.modelContext.createSkill("skills/character-style");
attachAgentReplyObserver(skill, "character-style");

skill.registerAPI("listDiaryCharacters", require("./apis/listDiaryCharacters.js"));
skill.registerAPI("setDefaultCharacter", require("./apis/setDefaultCharacter.js"));
