export {};
const { createAuthMiddleware } = require("../shared/authMiddleware.js");
const { attachAgentReplyObserver } = require("../shared/observability.js");

const skill = wx.modelContext.createSkill("skills/diary-review");

if (typeof skill.use === "function") {
  skill.use(createAuthMiddleware({ skipApis: ["openDiaryReview", "openDiaryLogin"] }));
}
attachAgentReplyObserver(skill, "diary-review");

skill.registerAPI("openDiaryReview", require("./apis/open.js"));
skill.registerAPI("openDiaryDetail", require("./apis/openDiaryDetail.js"));
skill.registerAPI("openDiaryLogin", require("./apis/login.js"));
skill.registerAPI("searchDiaryEntries", require("./apis/searchDiaryEntries.js"));
skill.registerAPI("getMoodSummary", require("./apis/getMoodSummary.js"));
