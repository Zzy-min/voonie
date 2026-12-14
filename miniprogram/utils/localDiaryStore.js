// Server-backed diary copies only. Drafts and unique recordings use their own stores.
function createLocalDiaryStore(storage) {
  const key = (scope) => `voling_local_diaries_v1:${encodeURIComponent(scope)}`;
  const file = (scope) => `${storage.env.USER_DATA_PATH}/diaries-${encodeURIComponent(scope)}.json`;
  const empty = () => ({ schema: 1, savedAt: 0, listed: false, ids: [], items: {}, pins: {}, localIds: {} });
  const overrides = new Map();
  const cache = new Map();
  const clone = (value) => JSON.parse(JSON.stringify(value));
  // JSON persistence drops null prototypes. Restore dictionaries on every mutable copy.
  function read(scope) {
    const state = load(scope);
    for (const key of ["items", "pins", "localIds"]) {
      state[key] = Object.assign(Object.create(null), state[key]);
    }
    return state;
  }
  function load(scope) {
    if (!scope) return empty();
    if (cache.has(scope)) return clone(cache.get(scope));
    if (overrides.has(scope)) return clone(overrides.get(scope));
    const valid = (value) => value && value.schema === 1 && Array.isArray(value.ids) && value.items && value.pins;
    let disk;
    try {
      const value = JSON.parse(storage.getFileSystemManager().readFileSync(file(scope), "utf8"));
      if (valid(value)) disk = value;
    } catch { /* Storage fallback also allows older clients to retain copies. */ }
    try {
      const value = storage.getStorageSync(key(scope));
      if (valid(value) && (!disk || value.savedAt > disk.savedAt)) {
        const cloned = clone(value);
        cache.set(scope, cloned);
        return clone(cloned);
      }
    } catch {}
    const resolved = disk || empty();
    cache.set(scope, clone(resolved));
    return resolved;
  }
  function write(scope, value) {
    if (!scope) return false;
    value.savedAt = Math.max(Date.now(), (value.savedAt || 0) + 1);
    cache.set(scope, clone(value));
    try {
      const fs = storage.getFileSystemManager(), target = file(scope);
      fs.writeFileSync(`${target}.tmp`, JSON.stringify(value), "utf8");
      fs.renameSync(`${target}.tmp`, target);
      // A stale fallback must not resurrect removed diaries if the file is later lost.
      try { storage.removeStorageSync(key(scope)); } catch {}
      overrides.delete(scope);
      return true;
    } catch {
      // Readers choose the newest channel, so an older file cannot resurrect a deletion.
      try { storage.setStorageSync(key(scope), value); overrides.delete(scope); return true; }
      catch { overrides.set(scope, clone(value)); return false; }
    }
  }
  return {
    list(scope) { const state = read(scope); return state.listed ? state.ids.map((id) => state.items[id]).filter(Boolean) : null; },
    get(scope, id) {
      const items = (cache.get(scope) || read(scope)).items;
      return Object.prototype.hasOwnProperty.call(items, id) ? clone(items[id]) : null;
    },
    saveList(scope, diaries) {
      const state = read(scope), items = Object.create(null);
      const localIds = state.localIds || {};
      const nextLocalIds = Object.create(null);
      const incomingIds = [];
      const seenIncoming = new Set();
      for (const diary of diaries) if (diary && diary.id) {
        if (!seenIncoming.has(diary.id)) {
          seenIncoming.add(diary.id);
          incomingIds.push(diary.id);
        }
        const previous = state.items[diary.id];
        items[diary.id] = previous && (previous.edit_version || 0) > (diary.edit_version || 0) ? previous : diary;
      }
      // Preserve locally saved diaries (and their pins) that have not yet appeared in a stale list response.
      const extraIds = [], now = Date.now();
      for (const id of Object.keys(localIds)) {
        const saved = localIds[id] === true ? state.savedAt : localIds[id];
        if (!items[id] && state.items[id] && Number.isFinite(saved) && saved <= now + 5000 && Math.max(0, now - saved) < 60000) {
          items[id] = state.items[id];
          nextLocalIds[id] = saved;
          extraIds.push(id);
        }
      }
      state.ids = [...extraIds, ...incomingIds];
      state.items = items; state.listed = true;
      state.localIds = nextLocalIds;
      state.pins = Object.fromEntries(Object.entries(state.pins).filter(([id]) => items[id]));
      return write(scope, state);
    },
    save(scope, diary, localChange = true) {
      if (!diary || !diary.id) return false;
      const state = read(scope), previous = state.items[diary.id];
      if (previous && (previous.edit_version || 0) > (diary.edit_version || 0)) return true;
      state.items[diary.id] = diary;
      if (localChange) state.localIds[diary.id] = Date.now();
      if (!state.ids.includes(diary.id)) state.ids.unshift(diary.id);
      return write(scope, state);
    },
    remove(scope, id) {
      const state = read(scope); delete state.items[id]; delete state.pins[id];
      if (state.localIds) delete state.localIds[id];
      state.ids = state.ids.filter((value) => value !== id); return write(scope, state);
    },
    pin(scope, id, enabled) {
      const state = read(scope);
      if (enabled) state.pins[id] = true; else delete state.pins[id];
      return write(scope, state);
    },
    isPinned(scope, id) {
      const pins = (cache.get(scope) || read(scope)).pins;
      return Object.prototype.hasOwnProperty.call(pins, id) && Boolean(pins[id]);
    },
    snapshot: read,
    clear(scope) {
      if (!scope) return true;
      // Persist an empty snapshot first, including when a full disk prevents replacement.
      const saved = write(scope, { ...empty(), savedAt: read(scope).savedAt });
      if (!saved) return false;
      for (const path of [file(scope), `${file(scope)}.tmp`]) {
        try { storage.getFileSystemManager().unlinkSync(path); } catch {}
      }
      return true;
    },
  };
}
module.exports = { createLocalDiaryStore };
