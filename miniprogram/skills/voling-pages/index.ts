export {};
const { attachAgentReplyObserver } = require("../shared/observability.js");

const skill = wx.modelContext.createSkill("skills/voling-pages");
attachAgentReplyObserver(skill, "voling-pages");

skill.registerAPI("openDiaryLibrary", require("./apis/openDiaryLibrary.js"));
skill.registerAPI("openPetCompanion", require("./apis/openPetCompanion.js"));
skill.registerAPI("openPersonalProfile", require("./apis/openPersonalProfile.js"));
skill.registerAPI("openDiaryCharacters", require("./apis/openDiaryCharacters.js"));
