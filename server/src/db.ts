import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

export type DB = Database.Database;

const migrations: string[] = [
  `
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

  CREATE TABLE users (
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );

  CREATE TABLE charts (
    id INTEGER PRIMARY KEY,
    provider TEXT NOT NULL,
    chart_key TEXT NOT NULL,
    name TEXT NOT NULL,
    category TEXT,
    monitored INTEGER NOT NULL DEFAULT 1,
    auto_search INTEGER NOT NULL DEFAULT 0,
    refresh_hours INTEGER NOT NULL DEFAULT 12,
    last_refreshed_at TEXT,
    last_chart_date TEXT,
    last_error TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(provider, chart_key)
  );

  CREATE TABLE chart_tracks (
    id INTEGER PRIMARY KEY,
    chart_id INTEGER NOT NULL REFERENCES charts(id) ON DELETE CASCADE,
    track_key TEXT NOT NULL,
    artist TEXT NOT NULL,
    title TEXT NOT NULL,
    image_url TEXT,
    rank INTEGER,
    last_week INTEGER,
    peak INTEGER,
    weeks_on_chart INTEGER,
    on_chart INTEGER NOT NULL DEFAULT 1,
    monitored INTEGER NOT NULL DEFAULT 1,
    first_seen TEXT NOT NULL,
    last_seen TEXT NOT NULL,
    dropped_at TEXT,
    UNIQUE(chart_id, track_key)
  );
  CREATE INDEX idx_chart_tracks_key ON chart_tracks(track_key);

  CREATE TABLE chart_snapshots (
    id INTEGER PRIMARY KEY,
    chart_id INTEGER NOT NULL REFERENCES charts(id) ON DELETE CASCADE,
    chart_date TEXT NOT NULL,
    fetched_at TEXT NOT NULL,
    UNIQUE(chart_id, chart_date)
  );
  CREATE TABLE snapshot_entries (
    snapshot_id INTEGER NOT NULL REFERENCES chart_snapshots(id) ON DELETE CASCADE,
    rank INTEGER NOT NULL,
    track_key TEXT NOT NULL,
    artist TEXT NOT NULL,
    title TEXT NOT NULL,
    PRIMARY KEY(snapshot_id, rank)
  );

  CREATE TABLE library_files (
    path TEXT PRIMARY KEY,
    mtime_ms INTEGER NOT NULL,
    size INTEGER NOT NULL,
    artist TEXT,
    album_artist TEXT,
    title TEXT,
    album TEXT,
    seen_scan INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE plex_tracks (
    rating_key TEXT PRIMARY KEY,
    section TEXT,
    artist TEXT,
    album_artist TEXT,
    title TEXT,
    album TEXT
  );

  CREATE TABLE providers (
    id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL,            -- indexer | downloadClient | mediaServer
    implementation TEXT NOT NULL,  -- newznab | torznab | sabnzbd | qbittorrent | plex
    name TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    priority INTEGER NOT NULL DEFAULT 25,
    settings TEXT NOT NULL DEFAULT '{}'
  );

  CREATE TABLE grabs (
    id INTEGER PRIMARY KEY,
    track_key TEXT NOT NULL,
    artist TEXT NOT NULL,
    title TEXT NOT NULL,
    release_title TEXT NOT NULL,
    protocol TEXT NOT NULL,
    indexer_id INTEGER,
    indexer_name TEXT,
    client_id INTEGER,
    client_name TEXT,
    download_id TEXT,
    size INTEGER,
    status TEXT NOT NULL,          -- grabbed | downloading | completed | failed
    progress REAL,
    message TEXT,
    grabbed_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_grabs_key ON grabs(track_key);
  `,
  // 2: per-chart schedules, download import status, file move history (additive only).
  `
  ALTER TABLE charts ADD COLUMN schedule TEXT;
  ALTER TABLE charts ADD COLUMN search_after_refresh INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE charts ADD COLUMN last_run_at TEXT;
  ALTER TABLE grabs ADD COLUMN import_status TEXT;
  ALTER TABLE grabs ADD COLUMN import_message TEXT;
  ALTER TABLE grabs ADD COLUMN imported_path TEXT;
  ALTER TABLE grabs ADD COLUMN client_path TEXT;
  CREATE TABLE file_moves (
    id INTEGER PRIMARY KEY,
    batch_id TEXT NOT NULL,
    kind TEXT NOT NULL,            -- import | organize | undo
    method TEXT NOT NULL,          -- move | hardlink | copy
    source TEXT NOT NULL,
    dest TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    undone_at TEXT
  );
  CREATE INDEX idx_file_moves_batch ON file_moves(batch_id);
  `,
];

/** Exposed for the upgrade test (build a database exactly as an older version would have). */
export const MIGRATIONS = migrations;

export function openDb(file: string): DB {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  const version = db.pragma('user_version', { simple: true }) as number;
  for (let i = version; i < migrations.length; i++) {
    db.transaction(() => {
      db.exec(migrations[i]);
      db.pragma(`user_version = ${i + 1}`);
    })();
  }
  return db;
}
