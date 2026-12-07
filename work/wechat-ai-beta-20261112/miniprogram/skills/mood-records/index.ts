const skill = wx.modelContext.createSkill('skills/mood-records');
skill.registerAPI('openMoodRecords', require('./apis/open.js'));
