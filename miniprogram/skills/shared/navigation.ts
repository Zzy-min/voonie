// Atomic APIs only return safe page entries; they never call backend models.
export {};
module.exports = function navigation(path: string, options: { draft?: boolean; date?: boolean } = {}) {
  return async function(args: Record<string, any> = {}) {
    const allowed = options.draft ? ['text', 'date'] : options.date ? ['date'] : [];
    if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).some(k=>!allowed.includes(k))) return invalid();
    const date = args.date;
    if (date !== undefined) {
      if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return invalid();
      const [y,m,d]=date.split('-').map(Number), check=new Date(Date.UTC(y,m-1,d));
      if (y<1900 || y>2100 || check.getUTCFullYear()!==y || check.getUTCMonth()!==m-1 || check.getUTCDate()!==d) return invalid();
    }
    const text=args.text;
    if (options.draft && (typeof text!=='string' || !text.trim() || text.length>2000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text))) return invalid();
    const query='fromAgent=1'+(date?'&date='+date:'')+(text!==undefined?'&text='+encodeURIComponent(text):'');
    return {isError:false,content:[{type:'text',text: options.draft
      ? '草稿编辑入口已准备好，请点击小程序卡片核对文字。尚未生成或提交日记，不得声称保存日记成功；请由用户在页面中确认下一步。'
      : '页面入口已准备好，请点击小程序卡片查看。尚未完成页面路由，未查询或返回私人内容，不得声称已打开、已找到或已完成操作。'}],structuredContent:{status:'navigation_pending'},handoff:{query}};
  };
};
function invalid(){return {isError:true,content:[{type:'text',text:'参数无效；只接受用户明确提供的文字和真实日期，不接受任意链接或其他用户身份。'}]};}
