import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY,
  nome TEXT NOT NULL,
  tipo TEXT NOT NULL CHECK (tipo IN ('corrida','casamento','outro')),
  data TEXT NOT NULL,
  local TEXT NOT NULL DEFAULT '',
  ativo INTEGER NOT NULL DEFAULT 1,
  slug TEXT NOT NULL UNIQUE,
  senha_hash TEXT,
  entrega_completa INTEGER NOT NULL DEFAULT 0,
  preset_id INTEGER,
  frame_id INTEGER,
  watermark TEXT NOT NULL DEFAULT '{}',
  amostra_max INTEGER NOT NULL DEFAULT 2048,
  preco_foto_centavos INTEGER,
  galeria TEXT NOT NULL DEFAULT 'nao_rejeitadas',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS devices (
  id INTEGER PRIMARY KEY,
  nome TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  token_fim TEXT NOT NULL,
  revogado INTEGER NOT NULL DEFAULT 0,
  last_seen TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS photos (
  id INTEGER PRIMARY KEY,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  camera_file TEXT,
  taken_at INTEGER,
  highlight INTEGER NOT NULL DEFAULT 0,
  sha256 TEXT NOT NULL,
  size INTEGER NOT NULL,
  width INTEGER, height INTEGER,
  path TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'api',
  status TEXT NOT NULL DEFAULT 'recebida',
  favorite INTEGER NOT NULL DEFAULT 0,
  rejected INTEGER NOT NULL DEFAULT 0,
  rating INTEGER NOT NULL DEFAULT 0,
  is_sample INTEGER NOT NULL DEFAULT 0,
  edit_version_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (event_id, name)
);
CREATE INDEX IF NOT EXISTS photos_event_sha ON photos(event_id, sha256);
CREATE TABLE IF NOT EXISTS versions (
  id INTEGER PRIMARY KEY,
  photo_id INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  params TEXT NOT NULL DEFAULT '{}',
  path TEXT,
  width INTEGER, height INTEGER,
  status TEXT NOT NULL DEFAULT 'pronta',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS versions_photo ON versions(photo_id, kind);
CREATE TABLE IF NOT EXISTS presets (
  id INTEGER PRIMARY KEY,
  nome TEXT NOT NULL,
  params TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS luts (
  id INTEGER PRIMARY KEY,
  nome TEXT NOT NULL,
  path TEXT NOT NULL,
  size INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS frames (
  id INTEGER PRIMARY KEY,
  event_id INTEGER REFERENCES events(id) ON DELETE CASCADE,
  nome TEXT NOT NULL,
  patrocinador TEXT NOT NULL DEFAULT '',
  path TEXT NOT NULL,
  modo TEXT NOT NULL DEFAULT 'cobrir',
  escala REAL NOT NULL DEFAULT 0.25,
  posicao TEXT NOT NULL DEFAULT 'southeast',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS jobs (
  id INTEGER PRIMARY KEY,
  type TEXT NOT NULL,
  payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'fila',
  attempts INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS jobs_status ON jobs(status, id);
CREATE TABLE IF NOT EXISTS tags (
  photo_id INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  value TEXT NOT NULL,
  origem TEXT NOT NULL DEFAULT 'manual',
  PRIMARY KEY (photo_id, kind, value)
);
CREATE INDEX IF NOT EXISTS tags_value ON tags(kind, value);
CREATE TABLE IF NOT EXISTS faces (
  id INTEGER PRIMARY KEY,
  photo_id INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  embedding TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS videos (
  id INTEGER PRIMARY KEY,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  size INTEGER NOT NULL,
  path TEXT NOT NULL,
  highlight INTEGER NOT NULL DEFAULT 0,
  taken_at INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (event_id, name)
);
CREATE TABLE IF NOT EXISTS video_versions (
  id INTEGER PRIMARY KEY,
  video_id INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  params TEXT NOT NULL,
  path TEXT,
  status TEXT NOT NULL DEFAULT 'fila',
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS bloqueados (
  id INTEGER PRIMARY KEY,
  event_id INTEGER REFERENCES events(id) ON DELETE CASCADE,
  nome TEXT NOT NULL DEFAULT '',
  embedding TEXT NOT NULL,
  path TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS numeros (
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  numero TEXT NOT NULL,
  nome TEXT NOT NULL DEFAULT '',
  bloqueado INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (event_id, numero)
);
CREATE TABLE IF NOT EXISTS ai_quotes (
  id INTEGER PRIMARY KEY,
  photo_ids TEXT NOT NULL,
  instrucao TEXT NOT NULL DEFAULT '',
  provider TEXT NOT NULL,
  por_foto_centavos INTEGER NOT NULL,
  total_centavos INTEGER NOT NULL,
  moeda TEXT NOT NULL,
  usado INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  photo_ids TEXT NOT NULL,
  total_centavos INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pendente',
  provider TEXT NOT NULL,
  provider_ref TEXT,
  token TEXT NOT NULL UNIQUE,
  contato TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  paid_at TEXT
);
`;

export function openDb(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, 'plataforma.db'));
  db.exec(SCHEMA);
  migrate(db);
  return db;
}

// Colunas acrescentadas depois da primeira versão (bancos antigos ganham as colunas sem perder nada).
const COLUNAS = [
  ['photos', 'orientacao', "TEXT"],
  ['videos', 'orientacao', "TEXT"],
  ['frames', 'orientacao', "TEXT NOT NULL DEFAULT 'qualquer'"],
  ['events', 'frame_vertical_id', 'INTEGER'],
  ['events', 'variacoes_auto', 'INTEGER NOT NULL DEFAULT 0'],
  // triagem automática
  ['photos', 'nitidez', 'REAL'],
  ['photos', 'motivo', 'TEXT'],             // por que a plataforma rejeitou sozinha: desfocada, olhos, limite, bloqueada
  ['photos', 'rej_manual', 'INTEGER NOT NULL DEFAULT 0'], // o fotógrafo decidiu: as regras automáticas não mexem mais
  ['photos', 'rostos_ok', 'INTEGER NOT NULL DEFAULT 0'],
  ['photos', 'espera', 'INTEGER NOT NULL DEFAULT 0'],     // aguardando a aprovação do lote
  ['events', 'nitidez_min', 'INTEGER NOT NULL DEFAULT 0'],
  ['events', 'olhos_fechados', 'INTEGER NOT NULL DEFAULT 0'],
  ['events', 'limite_pessoa', 'INTEGER NOT NULL DEFAULT 0'],
  // fluxo de chegada: manual | auto (aplica os ajustes do fluxo) | aprovar (trava o lote até aprovar a 1ª foto)
  ['events', 'fluxo', "TEXT NOT NULL DEFAULT 'manual'"],
  ['events', 'fluxo_params', "TEXT NOT NULL DEFAULT '{}'"],
  ['events', 'lote_liberado', 'INTEGER NOT NULL DEFAULT 0'],
  ['events', 'ultima_foto_ms', 'INTEGER'],
  ['events', 'pausa_lote_min', 'INTEGER NOT NULL DEFAULT 30'],
];
function migrate(db) {
  for (const [t, c, def] of COLUNAS) {
    const cols = db.prepare(`PRAGMA table_info(${t})`).all().map((x) => x.name);
    if (!cols.includes(c)) db.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${def}`);
  }
}

// Pequenos utilitários para não repetir prepare() em todo canto.
export function q(db) {
  const cache = new Map();
  const st = (sql) => { let s = cache.get(sql); if (!s) { s = db.prepare(sql); cache.set(sql, s); } return s; };
  return {
    get: (sql, ...a) => st(sql).get(...a),
    all: (sql, ...a) => st(sql).all(...a),
    run: (sql, ...a) => st(sql).run(...a),
    tx(fn) { db.exec('BEGIN'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } },
  };
}

export function getSetting(dbq, key, def = null) {
  const r = dbq.get('SELECT value FROM settings WHERE key = ?', key);
  return r ? JSON.parse(r.value) : def;
}
export function setSetting(dbq, key, value) {
  dbq.run('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', key, JSON.stringify(value));
}
