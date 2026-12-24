import crypto from 'node:crypto';
import type { DB } from './db.js';
import { registerSecret } from './log.js';

export interface GeneralSettings {
  /** Extra read-only library folders (in addition to POPULARR_LIBRARY_PATHS). */
  libraryPaths: string[];
  libraryScanHours: number;
  /** Delay between tracks when running "Search all missing". */
  searchDelaySeconds: number;
  preferredFormat: 'flac' | 'mp3' | 'any';
  /** Results scoring below this are never auto-grabbed. */
  minAutoGrabScore: number;
  maxReleaseSizeMb: number;
  /** Days after which a grab that never showed up in the library may be searched again. */
  regrabAfterDays: number;
}

export const DEFAULT_SETTINGS: GeneralSettings = {
  libraryPaths: [],
  libraryScanHours: 6,
  searchDelaySeconds: 5,
  preferredFormat: 'any',
  minAutoGrabScore: 50,
  maxReleaseSizeMb: 1500,
  regrabAfterDays: 14,
};

export function getSetting<T>(db: DB, key: string): T | undefined {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
  return row ? (JSON.parse(row.value) as T) : undefined;
}

export function setSetting(db: DB, key: string, value: unknown): void {
  db.prepare('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
    key,
    JSON.stringify(value),
  );
}

export function getGeneral(db: DB): GeneralSettings {
  return { ...DEFAULT_SETTINGS, ...(getSetting<Partial<GeneralSettings>>(db, 'general') ?? {}) };
}

function num(v: unknown, def: number, min: number, max: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
}

export function saveGeneral(db: DB, input: Partial<GeneralSettings>): GeneralSettings {
  const cur = getGeneral(db);
  const next: GeneralSettings = {
    libraryPaths: Array.isArray(input.libraryPaths)
      ? input.libraryPaths.map((p) => String(p).trim()).filter(Boolean)
      : cur.libraryPaths,
    libraryScanHours: num(input.libraryScanHours ?? cur.libraryScanHours, cur.libraryScanHours, 0, 168),
    searchDelaySeconds: num(input.searchDelaySeconds ?? cur.searchDelaySeconds, cur.searchDelaySeconds, 1, 600),
    preferredFormat: ['flac', 'mp3', 'any'].includes(String(input.preferredFormat))
      ? (input.preferredFormat as GeneralSettings['preferredFormat'])
      : cur.preferredFormat,
    minAutoGrabScore: num(input.minAutoGrabScore ?? cur.minAutoGrabScore, cur.minAutoGrabScore, 0, 1000),
    maxReleaseSizeMb: num(input.maxReleaseSizeMb ?? cur.maxReleaseSizeMb, cur.maxReleaseSizeMb, 10, 100000),
    regrabAfterDays: num(input.regrabAfterDays ?? cur.regrabAfterDays, cur.regrabAfterDays, 1, 365),
  };
  setSetting(db, 'general', next);
  return next;
}

/** Popularr's own API key (for scripts / automation). Generated on first start. */
export function getApiKey(db: DB): string {
  let key = getSetting<string>(db, 'apiKey');
  if (!key) {
    key = crypto.randomBytes(16).toString('hex');
    setSetting(db, 'apiKey', key);
  }
  registerSecret(key);
  return key;
}

export function regenerateApiKey(db: DB): string {
  const key = crypto.randomBytes(16).toString('hex');
  setSetting(db, 'apiKey', key);
  registerSecret(key);
  return key;
}
