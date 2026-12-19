export {};
const { createAuthMiddleware } = require("../shared/authMiddleware.js");
const { attachAgentReplyObserver } = require("../shared/observability.js");

const skill = wx.modelContext.createSkill("skills/diary-generation");

if (typeof skill.use === "function") {
  skill.use(createAuthMiddleware({ requireRegistered: true }));
}
attachAgentReplyObserver(skill, "diary-generation");

skill.registerAPI("triggerDiaryGeneration", require("./apis/triggerDiaryGeneration.js"));
skill.registerAPI("checkGenerationJob", require("./apis/checkGenerationJob.js"));
