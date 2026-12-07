// Explicit user intent only. No login or consent is performed by this API.
const openEntry = require('./open.js');
module.exports = async function openLogin(args = {}) {
  const result = await openEntry(args);
  if (!result.isError) result.content = [{type:'text', text:'登录入口已准备好，请点击小程序卡片。用户须亲自阅读协议并选择是否登录；目前尚未登录、授权或查询记录。用户拒绝后停止，不再调用查看或登录接口。'}];
  return result;
};
