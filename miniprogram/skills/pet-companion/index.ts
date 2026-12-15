export {};
const { createAuthMiddleware } = require("../shared/authMiddleware.js");
const { attachAgentReplyObserver } = require("../shared/observability.js");

const skill = wx.modelContext.createSkill("skills/pet-companion");

if (typeof skill.use === "function") {
  skill.use(createAuthMiddleware());
}
attachAgentReplyObserver(skill, "pet-companion");

skill.registerAPI("chatWithVonnie", require("./apis/chatWithVonnie.js"));
skill.registerAPI("getWeeklyLetterOverview", require("./apis/getWeeklyLetterOverview.js"));
