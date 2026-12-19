// Beta only: accept allowlisted page entries and explicit user draft payloads, never history payloads or arbitrary URLs.
const CALENDAR = 'pages/calendar/index';
const AUTH = 'pages/auth/index';
const RECORD = 'pages/record/index';
const BOOKSHELF = 'pages/bookshelf/index';
const DIARY = 'pages/diary/index';
const GENERATION = 'pages/generation/index';
const PET = 'pages/pet/index';
const ROUTES = [CALENDAR, AUTH, RECORD, BOOKSHELF, DIARY, GENERATION, PET, 'pages/profile/index', 'pages/characters/index'];
const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const BIDI_CTRL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u206f]/;

function isSafeImagePath(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 500) return false;
  if (/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u206f]/.test(trimmed)) return false;
  if (trimmed.includes('..')) return false;
  return /^(wxfile:\/\/|https?:\/\/tmp\/|ttfile:\/\/)/i.test(trimmed);
}

// The platform delivers event.query exactly as the skill built it, i.e. a raw
// encodeURIComponent string. Decode once, then parse as a query string.
function decodeQueryString(raw) {
  if (raw === '') return {};
  let decoded = raw;
  const outerDecoded = !raw.includes('=');
  try {
    if (outerDecoded) decoded = decodeURIComponent(raw);
  } catch (e) { return null; }
  if (decoded === '') return {};
  const out = Object.create(null);
  for (const part of decoded.split('&')) {
    if (part === '') continue;
    const eq = part.indexOf('=');
    if (eq < 0) return null;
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
      value = rawVal;
    }
    if (Object.prototype.hasOwnProperty.call(out, key)) return null;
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
  const keys = route === RECORD
    ? ['date', 'time', 'fromAgent', 'text', 'imagePath', 'draftId', 'entryId']
    : route === AUTH
      ? ['date', 'fromAgent', 'returnPage']
      : route === CALENDAR
        ? ['date', 'days', 'fromAgent']
        : route === DIARY
          ? ['id', 'date', 'fromAgent']
          : route === GENERATION
            ? ['jobId', 'entryId', 'fromAgent', 'draftId']
            : route === PET
              ? ['fromAgent', 'showWeeklyLetter', 'days']
              : route === BOOKSHELF
                ? ['fromAgent', 'mood', 'keyword']
                : ['fromAgent'];
  if (!query || typeof query !== 'object' || Array.isArray(query) || Object.keys(query).some(k => !keys.includes(k))) return null;
  query = Object.assign(Object.create(null), query);
  if (query.returnPage !== undefined && query.returnPage !== 'bookshelf') return null;
  if (query.text !== undefined && (typeof query.text !== 'string' || !query.text.trim() || query.text.length > 2000 || BIDI_CTRL_RE.test(query.text))) return null;
  if (query.imagePath !== undefined && !isSafeImagePath(query.imagePath)) return null;
  if (query.id !== undefined && (typeof query.id !== 'string' || !SAFE_ID_RE.test(query.id))) return null;
  if (query.jobId !== undefined && (typeof query.jobId !== 'string' || !SAFE_ID_RE.test(query.jobId))) return null;
  if (query.entryId !== undefined && (typeof query.entryId !== 'string' || !SAFE_ID_RE.test(query.entryId))) return null;
  if (query.fromAgent !== undefined && query.fromAgent !== '1') return null;
  if (query.draftId !== undefined && (typeof query.draftId !== 'string' || !SAFE_ID_RE.test(query.draftId))) return null;
  if (query.showWeeklyLetter !== undefined && query.showWeeklyLetter !== '1') return null;
  if (query.days !== undefined) {
    if (typeof query.days !== 'string' || !/^[1-9]\d?$/.test(query.days)) return null;
    const daysNum = Number(query.days);
    if (daysNum < 1 || daysNum > (route === CALENDAR ? 90 : 30) || query.date !== undefined) return null;
  }
  if (query.mood !== undefined && (typeof query.mood !== 'string' || !query.mood.trim() || query.mood.length > 24 || BIDI_CTRL_RE.test(query.mood))) return null;
  if (query.keyword !== undefined && (typeof query.keyword !== 'string' || !query.keyword.trim() || query.keyword.length > 80 || BIDI_CTRL_RE.test(query.keyword))) return null;
  if (route === DIARY && (query.id === 'latest' || (query.id && query.date))) return null;
  const date = query.date;
  if (date !== undefined) {
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
    const [y, m, d] = date.split('-').map(Number);
    const check = new Date(Date.UTC(y, m - 1, d));
    if (y < 1900 || y > 2100 || check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) return null;
  }
  if (query.time !== undefined && (!date || typeof query.time !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(query.time))) return null;
  let encodedText;
  let encodedImagePath;
  try {
    encodedText = query.text === undefined ? '' : encodeURIComponent(query.text);
    encodedImagePath = query.imagePath === undefined ? '' : encodeURIComponent(query.imagePath.trim());
  } catch { return null; }
  const suffix = [
    date ? 'date=' + date : '',
    query.time ? 'time=' + encodeURIComponent(query.time) : '',
    query.id ? 'id=' + encodeURIComponent(query.id) : '',
    query.jobId ? 'jobId=' + encodeURIComponent(query.jobId) : '',
    query.entryId ? 'entryId=' + encodeURIComponent(query.entryId) : '',
    query.fromAgent ? 'fromAgent=1' : '',
    query.returnPage ? 'returnPage=bookshelf' : '',
    query.text !== undefined ? 'text=' + encodedText : '',
    query.imagePath !== undefined ? 'imagePath=' + encodedImagePath : '',
    query.draftId ? 'draftId=' + encodeURIComponent(query.draftId) : '',
    query.showWeeklyLetter ? 'showWeeklyLetter=1' : '',
    query.days ? 'days=' + encodeURIComponent(query.days) : '',
    query.mood !== undefined ? 'mood=' + encodeURIComponent(query.mood.trim()) : '',
    query.keyword !== undefined ? 'keyword=' + encodeURIComponent(query.keyword.trim()) : '',
  ].filter(Boolean).join('&');
  return {
    date,
    ...(query.time ? { time: query.time } : {}),
    ...(query.id !== undefined ? { id: query.id } : {}),
    ...(query.jobId !== undefined ? { jobId: query.jobId } : {}),
    ...(query.entryId !== undefined ? { entryId: query.entryId } : {}),
    ...(query.text !== undefined ? { text: query.text } : {}),
    ...(query.imagePath !== undefined ? { imagePath: query.imagePath.trim() } : {}),
    ...(query.returnPage ? { returnPage: query.returnPage } : {}),
    ...(query.fromAgent ? { fromAgent: true } : {}),
    ...(query.draftId !== undefined ? { draftId: query.draftId } : {}),
    ...(query.showWeeklyLetter ? { showWeeklyLetter: true } : {}),
    ...(query.days !== undefined ? { days: Number(query.days) } : {}),
    ...(query.mood !== undefined ? { mood: query.mood.trim() } : {}),
    ...(query.keyword !== undefined ? { keyword: query.keyword.trim() } : {}),
    url: '/' + route + (suffix ? '?' + suffix : ''),
  };
}

function registerAgentHandoff(api, pages) {
  const pending = new Map();
  const state = {
    stage: 'unsupported',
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
    const key = event && ((typeof event.pageId === 'string' && event.pageId) || (typeof event.pageId === 'number' && Number.isFinite(event.pageId))) ? event.pageId : '';
    pending.set(key, target);
    state.stage = 'waiting_for_calendar';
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
