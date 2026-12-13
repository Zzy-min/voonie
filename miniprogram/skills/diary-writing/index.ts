const skill = wx.modelContext.createSkill('skills/diary-writing');
skill.registerAPI('openDiaryEditor', require('./apis/openDiaryEditor.js'));
skill.registerAPI('prepareDiaryDraft', require('./apis/prepareDiaryDraft.js'));
