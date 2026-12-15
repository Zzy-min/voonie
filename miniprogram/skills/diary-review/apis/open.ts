// Navigation-only: no storage, credentials, network, diary content or writes.
export {};
module.exports = async function open(args: Record<string, any> = {}) {
  if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).some(k => k !== 'date')) {
    return {isError:true,content:[{type:'text',text:'参数无效；只接受用户明确给出的日期。'}]};
  }
  const date = args.date;
  if (date !== undefined) {
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return invalid();
    const [y,m,d] = date.split('-').map(Number), check = new Date(Date.UTC(y,m-1,d));
    if (y < 1900 || y > 2100 || check.getUTCFullYear() !== y || check.getUTCMonth() !== m-1 || check.getUTCDate() !== d) return invalid();
  }
  return {isError:false,content:[{type:'text',text:'入口已准备好，请点击下方小程序卡片查看。页面尚未打开，禁止说“已打开”或“正在打开”。本接口仅提供页面入口，尚未查询任何记录；不可声称找到记录、推断心情或编造摘要。'}],structuredContent:{status:'navigation_pending'},handoff:{query:'fromAgent=1'+(date ? '&date='+encodeURIComponent(date):'')}};
};
function invalid(){return {isError:true,content:[{type:'text',text:'日期无效，请使用1900至2100年范围内真实存在的YYYY-MM-DD日期。'}]};}
