import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MIGRATIONS, openDb } from '../src/db.js';
import { getGeneral, getMedia } from '../src/settings.js';

describe('database upgrade', () => {
  it('upgrades a database created by the previous version without losing data', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'popularr-mig-'));
    const file = path.join(dir, 'popularr.db');
    // Exactly what v1 created
    const old = new Database(file);
    old.exec(MIGRATIONS[0]);
    old.pragma('user_version = 1');
    old.prepare("INSERT INTO settings(key, value) VALUES('general', ?)").run(JSON.stringify({ libraryScanHours: 3, preferredFormat: 'flac' }));
    old.prepare("INSERT INTO settings(key, value) VALUES('apiKey', '\"abc123\"')").run();
    old.prepare("INSERT INTO users(username, password_hash) VALUES('randy', 'scrypt$x')").run();
    old.prepare("INSERT INTO charts(provider, chart_key, name, auto_search, refresh_hours) VALUES('billboard', 'hot-100', 'Hot 100', 1, 24)").run();
    old.prepare("INSERT INTO chart_tracks(chart_id, track_key, artist, title, rank, first_seen, last_seen) VALUES(1, 'k', 'A', 'T', 1, 'x', 'x')").run();
    old.prepare("INSERT INTO providers(kind, implementation, name, settings) VALUES('downloadClient', 'sabnzbd', 'SAB', ?)").run(JSON.stringify({ apiKey: 'secret' }));
    old.prepare("INSERT INTO grabs(track_key, artist, title, release_title, protocol, status) VALUES('k', 'A', 'T', 'R', 'usenet', 'completed')").run();
    old.close();

    const db = openDb(file);
    expect(db.pragma('user_version', { simple: true })).toBe(MIGRATIONS.length);
    const chart = db.prepare('SELECT * FROM charts').get() as Record<string, unknown>;
    expect(chart).toMatchObject({ name: 'Hot 100', auto_search: 1, refresh_hours: 24, schedule: null, search_after_refresh: 0, last_run_at: null });
    expect(db.prepare('SELECT COUNT(*) AS n FROM chart_tracks').get()).toEqual({ n: 1 });
    expect(db.prepare('SELECT username FROM users').get()).toEqual({ username: 'randy' });
    expect(JSON.parse((db.prepare('SELECT settings FROM providers').get() as { settings: string }).settings)).toEqual({ apiKey: 'secret' });
    expect(db.prepare('SELECT status, import_status FROM grabs').get()).toEqual({ status: 'completed', import_status: null });
    expect(getGeneral(db)).toMatchObject({ libraryScanHours: 3, preferredFormat: 'flac', libraryScanSchedule: null });
    expect(getMedia(db)).toMatchObject({ renameFiles: true, fileFormat: '{Artist Name} - {Track Title}', folderFormat: '{Artist Name}/Singles' });
    expect(db.prepare('SELECT COUNT(*) AS n FROM file_moves').get()).toEqual({ n: 0 });
    db.close();
    // Re-opening is a no-op
    openDb(file).close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
