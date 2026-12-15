export {};
const { createAuthMiddleware } = require("../shared/authMiddleware.js");
const { attachAgentReplyObserver } = require("../shared/observability.js");

const skill = wx.modelContext.createSkill("skills/character-style");

if (typeof skill.use === "function") {
  skill.use(createAuthMiddleware({ skipApis: ["listDiaryCharacters"] }));
}
attachAgentReplyObserver(skill, "character-style");

skill.registerAPI("listDiaryCharacters", require("./apis/listDiaryCharacters.js"));
skill.registerAPI("setDefaultCharacter", require("./apis/setDefaultCharacter.js"));
skill.registerAPI("setDefaultStyle", require("./apis/setDefaultStyle.js"));
