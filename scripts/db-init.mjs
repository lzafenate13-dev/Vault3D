import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const initSqlJs = require('sql.js');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'build');
const OUT_FILE = path.join(OUT_DIR, 'vault3d.template.db');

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

export function migrate(db) {
  db.run(SCHEMA_SQL);
  const res = db.exec("SELECT value FROM meta WHERE key = 'schema_version'");
  const v = res[0] && res[0].values && res[0].values[0] ? Number(res[0].values[0][0]) : 0;
  if (v < 1) {
    db.run("INSERT OR REPLACE INTO meta(key,value) VALUES ('schema_version','1')");
  }
  // future migrations: if (v < 2) { ...; update schema_version }
  return 1;
}

async function main() {
  const wasmPath = require.resolve('sql.js/dist/sql-wasm.wasm');
  const SQL = await initSqlJs({ locateFile: () => wasmPath });
  let db;
  if (fs.existsSync(OUT_FILE)) {
    const buf = fs.readFileSync(OUT_FILE);
    db = new SQL.Database(new Uint8Array(buf));
  } else {
    db = new SQL.Database();
  }
  const version = migrate(db);
  const data = db.export();
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(OUT_FILE, Buffer.from(data));
  db.close();
  console.log('[db:init] SQLite schema ok (v' + version + ') -> ' + path.relative(ROOT, OUT_FILE));
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((err) => {
    console.error('[db:init] failed:', err);
    process.exit(1);
  });
}
