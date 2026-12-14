// Beta only: accept allowlisted page entries and explicit user draft text, never history payloads or arbitrary URLs.
const CALENDAR = 'pages/calendar/index';
const AUTH = 'pages/auth/index';
const RECORD = 'pages/record/index';
const BOOKSHELF = 'pages/bookshelf/index';
const ROUTES = [CALENDAR, AUTH, RECORD, BOOKSHELF, 'pages/pet/index', 'pages/profile/index', 'pages/characters/index'];

// The platform delivers event.query exactly as the skill built it, i.e. a raw
// encodeURIComponent string (see the base library's own warning:
// "wx.onAgentHandoff 的 event.query 为开发者自行 encodeURIComponent 拼接的原始字符串，
//  请自行 decodeURIComponent 后使用"). Decode once, then parse as a query string.
function decodeQueryString(raw) {
  if (raw === '') return {};
  let decoded = raw;
  const outerDecoded = !raw.includes('=');
  try {
    // Decode an encoded outer envelope only; field values are decoded below.
    if (outerDecoded) decoded = decodeURIComponent(raw);
  } catch (e) { return null; }
  if (decoded === '') return {};
  const out = Object.create(null);
  for (const part of decoded.split('&')) {
    if (part === '') continue;
    const eq = part.indexOf('=');
    if (eq < 0) return null; // bare keys are not part of our contract
    let key, value;
    const rawKey = part.slice(0, eq);
    const rawVal = part.slice(eq + 1);
    try {
      key = decodeURIComponent(rawKey);
    } catch (_) {
      return null;
    }
    try {
      value = decodeURIComponent(rawVal);
    } catch (_) {
      if (!outerDecoded) return null;
      // Single-encoded outer envelopes leave literal '%' unescaped after the outer decode.
      value = rawVal;
    }
    if (Object.prototype.hasOwnProperty.call(out, key)) return null; // no duplicate keys
    out[key] = value;
  }
  return out;
}

function parseHandoff(event) {
  if (!event || typeof event.path !== 'string' || !ROUTES.includes(event.path.replace(/^\//, ''))) return null;
  let query = event.query;
  if (typeof query === 'string') {
    query = decodeQueryString(query);
    if (!query) return null;
  }
  if (query === undefined) query = {};
  const route = event.path.replace(/^\//, '');
  const keys = route === RECORD ? ['date', 'fromAgent', 'text'] : route === AUTH ? ['date', 'fromAgent', 'returnPage'] : route === CALENDAR ? ['date', 'fromAgent'] : ['fromAgent'];
  if (!query || typeof query !== 'object' || Array.isArray(query) || Object.keys(query).some(k => !keys.includes(k))) return null;
  query = Object.assign(Object.create(null), query);
  if (query.returnPage !== undefined && query.returnPage !== 'bookshelf') return null;
  if (query.text !== undefined && (typeof query.text !== 'string' || !query.text.trim() || query.text.length > 2000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u206f]/.test(query.text))) return null;
  if (query.fromAgent !== undefined && query.fromAgent !== '1') return null;
  const date = query.date;
  if (date !== undefined) {
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
    const [y, m, d] = date.split('-').map(Number);
    const check = new Date(Date.UTC(y, m - 1, d));
    if (y < 1900 || y > 2100 || check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) return null;
  }
  let encodedText;
  try { encodedText = query.text === undefined ? '' : encodeURIComponent(query.text); }
  catch { return null; }
  const suffix = [date ? 'date=' + date : '', query.fromAgent ? 'fromAgent=1' : '', query.returnPage ? 'returnPage=bookshelf' : '', query.text !== undefined ? 'text=' + encodedText : ''].filter(Boolean).join('&');
  return { date, ...(query.text !== undefined ? {text: query.text} : {}), ...(query.returnPage ? {returnPage: query.returnPage} : {}), ...(query.fromAgent ? { fromAgent: true } : {}), url: '/' + route + (suffix ? '?' + suffix : '') };
}

function registerAgentHandoff(api, pages) {
  // Retain only a validated date, keyed by the platform pageId of the target
  // calendar page (same convention as the official demo's takeAgentHandoff).
  // Never retain history payloads or credentials; a record draft lasts only until consumed.
  const pending = new Map();
  const state = {
    stage: 'unsupported',
    // Only consume the target instance (or an unkeyed event) for this route.
    take(pageId, route) {
      const key = pageId !== undefined && pending.has(pageId) ? pageId : '';
      const target = pending.get(key);
      if (!target || (route && target.url.split('?')[0] !== '/' + route)) return null;
      pending.delete(key);
      return target;
    },
  };
  if (typeof api.onAgentHandoff !== 'function') return state;
  state.stage = 'waiting_for_card_click';
  api.onAgentHandoff(event => {
    const target = parseHandoff(event);
    if (!target) { state.stage = 'rejected_handoff'; return; }
    // Key by pageId when the platform provides one; otherwise use a single slot.
    const key = event && ((typeof event.pageId === 'string' && event.pageId) || (typeof event.pageId === 'number' && Number.isFinite(event.pageId))) ? event.pageId : '';
    pending.set(key, target);
    state.stage = 'waiting_for_calendar';
    // Native routing belongs to WeChat. Never race it with navigateTo.
    api.nextTick(() => {
      const stack = pages();
      const current = key === '' ? stack[stack.length - 1] : stack.find(page => {
        try { return typeof page.getPageId === 'function' && page.getPageId() === key; } catch (_) { return false; }
      });
      if (current && ROUTES.includes(current.route) && typeof current.consumeAgentHandoff === 'function') {
        current.consumeAgentHandoff();
      }
    });
  });
  return state;
}

module.exports = { parseHandoff, registerAgentHandoff };
