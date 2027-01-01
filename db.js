/**
 * SQLite DB (main process) - sql.js (WASM). Persists to userData/vault3d.db.
 * Stores library metadata: folders, model meta (favorites/links/notes/tags), settings, import history.
 */
const path = require('path');
const fs = require('fs');

let SQL = null;
let db = null;
let dbPath = null;
let saveTimer = null;
let dirty = false;
let corruptBackupPath = '';

const SCHEMA_SQL = `
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT
);
CREATE TABLE IF NOT EXISTS folders (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  disk_path TEXT,
  count INTEGER DEFAULT 0,
  dirs_json TEXT DEFAULT '[]',
  saved_at INTEGER
);
CREATE TABLE IF NOT EXISTS models (
  key TEXT PRIMARY KEY,
  folder_name TEXT,
  rel_path TEXT,
  name TEXT,
  ext TEXT,
  size INTEGER,
  last_modified INTEGER,
  is_favorite INTEGER DEFAULT 0,
  custom_link TEXT,
  notes TEXT DEFAULT '',
  tags_json TEXT DEFAULT '[]',
  updated_at INTEGER
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);
CREATE TABLE IF NOT EXISTS import_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT,
  url TEXT,
  model_name TEXT,
  folder_path TEXT,
  status TEXT,
  message TEXT,
  created_at INTEGER
);
`;

function migrate(database) {
  database.run(SCHEMA_SQL);
  const res = database.exec("SELECT value FROM meta WHERE key = 'schema_version'");
  const v = res[0] && res[0].values && res[0].values[0] ? Number(res[0].values[0][0]) : 0;
  if (v < 1) {
    database.run("INSERT OR REPLACE INTO meta(key,value) VALUES ('schema_version','1')");
  }
  // future migrations: if (v < 2) { ... update schema_version ... }
  return 1;
}

async function initDb(userDataDir) {
  if (db) return getInfo();
  const initSqlJs = require('sql.js');
  const wasmPath = require.resolve('sql.js/dist/sql-wasm.wasm');
  // Read wasm bytes directly (works inside Electron asar too)
  const wasmBinary = fs.readFileSync(wasmPath);
  SQL = await initSqlJs({ wasmBinary });
  dbPath = path.join(userDataDir, 'vault3d.db');
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  if (fs.existsSync(dbPath)) {
    const buf = fs.readFileSync(dbPath);
    try {
      db = new SQL.Database(new Uint8Array(buf));
      migrate(db);
    } catch (e) {
      // Arquivo corrompido: guarda uma cópia e começa um banco novo. Antes o app seguia
      // funcionando sem gravar nada e sem avisar.
      try { if (db) db.close(); } catch (_) {}
      db = null;
      const backupPath = dbPath.replace(/\.db$/i, '') + '.corrupt-' + new Date().toISOString().replace(/[:.]/g, '-') + '.db';
      corruptBackupPath = '';
      try {
        fs.renameSync(dbPath, backupPath);
        corruptBackupPath = backupPath;
      } catch (_) {}
      console.warn('[db] vault3d.db estava corrompido; banco recriado. Cópia do arquivo antigo:', backupPath);
      db = new SQL.Database();
      migrate(db);
    }
  } else {
    db = new SQL.Database();
    migrate(db);
  }
  persistNow();
  return getInfo();
}

function markDirty() {
  dirty = true;
  if (saveTimer) return;
  saveTimer = setTimeout(() => { saveTimer = null; persistNow(); }, 250);
}

function persistNow() {
  if (!db || !dbPath) return;
  try {
    const data = db.export();
    const tmp = dbPath + '.tmp';
    fs.writeFileSync(tmp, Buffer.from(data));
    fs.renameSync(tmp, dbPath);
    dirty = false;
  } catch (e) {
    console.warn('[db] persist failed:', e);
  }
}

function closeDb() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  if (dirty) persistNow();
  try { if (db) db.close(); } catch (_) {}
  db = null; SQL = null;
}

function getInfo() {
  if (!db) return { ok: false, reason: 'not initialized' };
  const tables = db.exec("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name");
  const names = tables[0] ? tables[0].values.map(r => r[0]) : [];
  const verRes = db.exec("SELECT value FROM meta WHERE key='schema_version'");
  const schemaVersion = verRes[0] && verRes[0].values && verRes[0].values[0] ? verRes[0].values[0][0] : null;
  const folderCount = scalar("SELECT COUNT(*) FROM folders") || 0;
  const modelCount = scalar("SELECT COUNT(*) FROM models") || 0;
  return {
    ok: true, path: dbPath, schemaVersion, tables: names, folderCount, modelCount,
    recovered: !!corruptBackupPath, corruptBackupPath
  };
}

function scalar(sql, params) {
  if (!db) return null;
  const stmt = db.prepare(sql);
  if (params && params.length) stmt.bind(params);
  let val = null;
  if (stmt.step()) { val = stmt.get()[0]; }
  stmt.free();
  return val;
}

function all(sql, params) {
  if (!db) return [];
  const stmt = db.prepare(sql);
  if (params && params.length) stmt.bind(params);
  const rows = [];
  const cols = stmt.getColumnNames();
  while (stmt.step()) {
    const row = stmt.get();
    const obj = {};
    cols.forEach((c, i) => { obj[c] = row[i]; });
    rows.push(obj);
  }
  stmt.free();
  return rows;
}

function run(sql, params) {
  if (!db) return;
  db.run(sql, params || []);
  markDirty();
}

function getAllSettings() {
  const rows = all('SELECT key,value FROM settings');
  const out = {};
  for (const r of rows) out[r.key] = r.value;
  return out;
}

/**
 * Configurações que podem sair do banco (janela, export em JSON): o token da Bambu Lab
 * fica no SQLite e só é usado aqui no processo principal; a janela recebe a indicação
 * de que existe um token salvo.
 */
function getPublicSettings() {
  const out = getAllSettings();
  out.makerworld_token_set = !!String(out.makerworld_token || '').trim();
  delete out.makerworld_token;
  return out;
}
function getSetting(key) {
  const rows = all('SELECT value FROM settings WHERE key = ?', [key]);
  return rows[0] ? rows[0].value : null;
}
function setSetting(key, value) {
  run('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)', [key, String(value)]);
}

function safeJson(v, fallback) {
  try { return JSON.parse(v); } catch { return fallback; }
}

function listFolders() {
  return all('SELECT * FROM folders ORDER BY name COLLATE NOCASE').map(r => ({
    id: r.id,
    name: r.name,
    diskPath: r.disk_path || null,
    count: r.count || 0,
    dirs: safeJson(r.dirs_json, []),
    savedAt: r.saved_at || 0
  }));
}
function upsertFolder(folder) {
  run(`INSERT INTO folders(id,name,disk_path,count,dirs_json,saved_at)
    VALUES(?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET name=excluded.name, disk_path=excluded.disk_path, count=excluded.count, dirs_json=excluded.dirs_json, saved_at=excluded.saved_at`,
    [folder.id, folder.name || '', folder.diskPath || null, folder.count || 0, JSON.stringify(Array.isArray(folder.dirs) ? folder.dirs : []), Date.now()]);
}
function deleteFolder(id) {
  run('DELETE FROM folders WHERE id = ?', [id]);
}
function renameFolderMeta(oldName, newName) {
  const rows = all('SELECT key, rel_path FROM models WHERE folder_name = ?', [oldName]);
  db.run('BEGIN');
  try {
    db.run('UPDATE folders SET name = ? WHERE name = ?', [newName, oldName]);
    const upd = db.prepare('UPDATE models SET key = ?, folder_name = ?, rel_path = ? WHERE key = ?');
    for (const r of rows) {
      const newKey = String(r.key).replace(oldName + ':', newName + ':');
      const rel = r.rel_path || '';
      const newRel = rel.startsWith(oldName + '/') ? newName + rel.slice(oldName.length) : rel;
      upd.run([newKey, newName, newRel, r.key]);
    }
    upd.free();
    db.run('COMMIT');
    markDirty();
  } catch (e) {
    try { db.run('ROLLBACK'); } catch (_) {}
    throw e;
  }
}

function upsertModel(model) {
  if (!model || !model.key) return;
  run(`INSERT INTO models(key,folder_name,rel_path,name,ext,size,last_modified,is_favorite,custom_link,notes,tags_json,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(key) DO UPDATE SET
      folder_name=excluded.folder_name, rel_path=excluded.rel_path, name=excluded.name, ext=excluded.ext,
      size=excluded.size, last_modified=excluded.last_modified,
      is_favorite=CASE WHEN ? IS NULL THEN models.is_favorite ELSE excluded.is_favorite END,
      custom_link=CASE WHEN ? IS NULL THEN models.custom_link ELSE excluded.custom_link END,
      notes=CASE WHEN ? IS NULL THEN models.notes ELSE excluded.notes END,
      tags_json=CASE WHEN ? IS NULL THEN models.tags_json ELSE excluded.tags_json END,
      updated_at=excluded.updated_at`,
    [model.key, model.folderName || '', model.relPath || model.path || '', model.name || '', model.ext || '',
     model.size || 0, model.lastModified || 0,
     model.isFavorite == null ? 0 : (model.isFavorite ? 1 : 0),
     model.customLink === undefined ? '' : (model.customLink || ''),
     model.notes === undefined ? '' : (model.notes || ''),
     model.tags === undefined ? '[]' : JSON.stringify(Array.isArray(model.tags) ? model.tags : []),
     Date.now(),
     model.isFavorite == null ? null : 1,
     model.customLink === undefined ? null : 1,
     model.notes === undefined ? null : 1,
     model.tags === undefined ? null : 1]);
}

function getAllModelMeta() {
  return all('SELECT key,is_favorite,custom_link,notes,tags_json,folder_name,rel_path,name,ext,size,last_modified FROM models').map(r => ({
    key: r.key,
    isFavorite: !!r.is_favorite,
    customLink: r.custom_link || '',
    notes: r.notes || '',
    tags: safeJson(r.tags_json, []),
    folderName: r.folder_name || '',
    relPath: r.rel_path || '',
    name: r.name || '',
    ext: r.ext || '',
    size: r.size || 0,
    lastModified: r.last_modified || 0
  }));
}

function setFavorite(key, isFavorite) {
  run(`INSERT INTO models(key,is_favorite,updated_at) VALUES(?,?,?)
    ON CONFLICT(key) DO UPDATE SET is_favorite=excluded.is_favorite, updated_at=excluded.updated_at`,
    [key, isFavorite ? 1 : 0, Date.now()]);
}
function bulkSetFavorite(keys, isFavorite) {
  if (!db || !keys || !keys.length) return { updated: 0 };
  db.run('BEGIN');
  try {
    const stmt = db.prepare(`INSERT INTO models(key,is_favorite,updated_at) VALUES(?,?,?)
      ON CONFLICT(key) DO UPDATE SET is_favorite=excluded.is_favorite, updated_at=excluded.updated_at`);
    const now = Date.now();
    for (const k of keys) stmt.run([k, isFavorite ? 1 : 0, now]);
    stmt.free();
    db.run('COMMIT');
    markDirty();
    return { updated: keys.length };
  } catch (e) { try { db.run('ROLLBACK'); } catch (_) {} throw e; }
}
function setCustomLink(key, url) {
  run(`INSERT INTO models(key,custom_link,updated_at) VALUES(?,?,?)
    ON CONFLICT(key) DO UPDATE SET custom_link=excluded.custom_link, updated_at=excluded.updated_at`,
    [key, url || '', Date.now()]);
}
function setNotes(key, notes) {
  run(`INSERT INTO models(key,notes,updated_at) VALUES(?,?,?)
    ON CONFLICT(key) DO UPDATE SET notes=excluded.notes, updated_at=excluded.updated_at`,
    [key, notes || '', Date.now()]);
}
function deleteModelMeta(key) {
  run('DELETE FROM models WHERE key = ?', [key]);
}

function addImportHistory(entry) {
  run(`INSERT INTO import_history(source,url,model_name,folder_path,status,message,created_at)
    VALUES(?,?,?,?,?,?,?)`,
    [entry.source || '', entry.url || '', entry.modelName || '', entry.folderPath || '', entry.status || '', entry.message || '', Date.now()]);
}
function listImportHistory(limit) {
  const lim = Number(limit) > 0 ? Number(limit) : 50;
  return all('SELECT * FROM import_history ORDER BY id DESC LIMIT ?', [lim]);
}

function exportSnapshot() {
  return {
    exportedAt: new Date().toISOString(),
    info: getInfo(),
    settings: getPublicSettings(),
    folders: listFolders(),
    models: getAllModelMeta(),
    importHistory: listImportHistory(200)
  };
}

function hasLegacyImport() {
  const r = all("SELECT value FROM meta WHERE key='legacy_imported_at'");
  return !!(r[0] && r[0].value);
}

function importLegacy(payload) {
  if (!db || !payload || typeof payload !== 'object') return { imported: false, reason: 'invalid' };
  if (hasLegacyImport()) return { imported: false, reason: 'already_imported' };
  const stats = { favorites: 0, links: 0, folders: 0, settings: 0 };
  db.run('BEGIN');
  try {
    if (payload.settings && typeof payload.settings === 'object') {
      for (const [k, v] of Object.entries(payload.settings)) {
        db.run('INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)', [k, String(v)]);
        stats.settings++;
      }
    }
    if (Array.isArray(payload.folders)) {
      for (const f of payload.folders) {
        if (!f || !f.id) continue;
        db.run(`INSERT OR IGNORE INTO folders(id,name,disk_path,count,dirs_json,saved_at) VALUES(?,?,?,?,?,?)`,
          [f.id, f.name || '', f.diskPath || null, f.count || 0, JSON.stringify(f.dirs || []), f.savedAt || Date.now()]);
        stats.folders++;
      }
    }
    if (Array.isArray(payload.favorites)) {
      for (const key of payload.favorites) {
        if (!key) continue;
        db.run(`INSERT INTO models(key,is_favorite,updated_at) VALUES(?,?,?)
          ON CONFLICT(key) DO UPDATE SET is_favorite=1, updated_at=excluded.updated_at`, [key, 1, Date.now()]);
        stats.favorites++;
      }
    }
    if (payload.links && typeof payload.links === 'object') {
      for (const [key, url] of Object.entries(payload.links)) {
        if (!key || !url) continue;
        db.run(`INSERT INTO models(key,custom_link,updated_at) VALUES(?,?,?)
          ON CONFLICT(key) DO UPDATE SET custom_link=excluded.custom_link, updated_at=excluded.updated_at`, [key, String(url), Date.now()]);
        stats.links++;
      }
    }
    db.run("INSERT OR REPLACE INTO meta(key,value) VALUES('legacy_imported_at', ?)", [String(Date.now())]);
    db.run('COMMIT');
    markDirty();
    persistNow();
    return { imported: true, stats };
  } catch (e) {
    try { db.run('ROLLBACK'); } catch (_) {}
    throw e;
  }
}

module.exports = {
  initDb, closeDb, getInfo, getDbPath: () => dbPath,
  getSetting, setSetting, getAllSettings, getPublicSettings,
  listFolders, upsertFolder, deleteFolder, renameFolderMeta,
  upsertModel, getAllModelMeta, setFavorite, bulkSetFavorite, setCustomLink, setNotes, deleteModelMeta,
  addImportHistory, listImportHistory,
  exportSnapshot, importLegacy, hasLegacyImport,
};
