function backupPath(key) {
  const safeKey = encodeURIComponent(key).replace(/%/g, "_");
  return `${wx.env.USER_DATA_PATH}/draft-${safeKey}.json`;
}

function parseDraft(raw) {
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function readDiaryDraft(key) {
  let primary = null;
  try {
    const rawPrimary = wx.getStorageSync(key);
    if (rawPrimary && typeof rawPrimary === "object" && !Array.isArray(rawPrimary)) primary = rawPrimary;
  } catch (error) {
    console.warn("Read diary draft from Storage failed", error);
  }

  let backup = null;
  try {
    const raw = wx.getFileSystemManager().readFileSync(backupPath(key), "utf8");
    backup = parseDraft(raw);
  } catch {
    /* No valid backup exists. */
  }

  if (backup && (!primary || Number(backup.updatedAt || 0) > Number(primary.updatedAt || 0))) {
    try { wx.setStorageSync(key, backup); } catch { /* backup remains authoritative */ }
    return backup;
  }
  if (primary) return primary;
  return {};
}

// Publish only the latest completed backup. A late write must never recreate
// a submitted draft or overwrite a newer synchronous lifecycle save.
const backups = new Map();
let sequence = 0;
function writeTextDraft(key, draft, isCurrent) {
  const checkCurrent = typeof isCurrent === "function" ? isCurrent : () => true;
  const fs = wx.getFileSystemManager();
  if (!fs.writeFile || !fs.renameSync) return writeDiaryDraft(key, draft);
  try { wx.setStorageSync(key, draft); }
  catch { return writeDiaryDraft(key, draft); }
  const path = backupPath(key);
  const temp = path + "." + (++sequence) + ".tmp";
  backups.set(key, temp);
  const cleanup = () => {
    if (backups.get(key) === temp) backups.delete(key);
    try { fs.unlinkSync(temp); } catch { /* no partial file */ }
  };
  try {
    fs.writeFile({
      filePath: temp, data: JSON.stringify(draft), encoding: "utf8",
      success() {
        if (backups.get(key) !== temp || !checkCurrent()) return cleanup();
        backups.delete(key);
        try { fs.renameSync(temp, path); } catch { cleanup(); }
      },
      fail: cleanup,
    });
  } catch { cleanup(); }
  return true;
}

function writeDiaryDraft(key, draft) {
  backups.delete(key);
  let fileSaved = false;
  let storageSaved = false;
  try {
    wx.getFileSystemManager().writeFileSync(backupPath(key), JSON.stringify(draft), "utf8");
    fileSaved = true;
  } catch (error) {
    console.warn("Write diary draft backup failed", error);
  }
  try {
    wx.setStorageSync(key, draft);
    storageSaved = true;
  } catch (error) {
    console.warn("Write diary draft to Storage failed", error);
  }
  return fileSaved || storageSaved;
}

function removeDiaryDraft(key) {
  backups.delete(key);
  try { wx.removeStorageSync(key); } catch { /* best effort */ }
  try { wx.getFileSystemManager().unlinkSync(backupPath(key)); } catch { /* best effort */ }
}

module.exports = { writeTextDraft, readDiaryDraft, writeDiaryDraft, removeDiaryDraft };
