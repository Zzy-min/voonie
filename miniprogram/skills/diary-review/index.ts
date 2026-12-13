const skill = wx.modelContext.createSkill('skills/diary-review');
skill.registerAPI('openDiaryReview', require('./apis/open.js'));

skill.registerAPI('openDiaryLogin', require('./apis/login.js'));
