import crypto from 'node:crypto';
import type { DB } from './db.js';
import { registerSecret } from './log.js';
import { parseSchedule } from './schedule.js';
import { validateFormat } from './files/naming.js';

export interface GeneralSettings {
  /** Extra library folders (in addition to POPULARR_LIBRARY_PATHS). */
  libraryPaths: string[];
  libraryScanHours: number;
  /** Delay between tracks when running "Search all missing". */
  searchDelaySeconds: number;
  preferredFormat: 'flac' | 'mp3' | 'any';
  /** Reject music videos and other video releases when choosing what to download. */
  audioOnly: boolean;
  /** Results scoring below this are never auto-grabbed. */
  minAutoGrabScore: number;
  maxReleaseSizeMb: number;
  /** Days after which a grab that never showed up in the library may be searched again. */
  regrabAfterDays: number;
  /** Optional fixed schedule for the library scan; when set it replaces libraryScanHours. */
  libraryScanSchedule: import('./schedule.js').Schedule | null;
}

export const DEFAULT_SETTINGS: GeneralSettings = {
  libraryPaths: [],
  libraryScanHours: 6,
  searchDelaySeconds: 5,
  preferredFormat: 'any',
  audioOnly: true,
  minAutoGrabScore: 50,
  maxReleaseSizeMb: 1500,
  regrabAfterDays: 14,
  libraryScanSchedule: null,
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
    audioOnly: typeof input.audioOnly === 'boolean' ? input.audioOnly : cur.audioOnly,
    minAutoGrabScore: num(input.minAutoGrabScore ?? cur.minAutoGrabScore, cur.minAutoGrabScore, 0, 1000),
    maxReleaseSizeMb: num(input.maxReleaseSizeMb ?? cur.maxReleaseSizeMb, cur.maxReleaseSizeMb, 10, 100000),
    regrabAfterDays: num(input.regrabAfterDays ?? cur.regrabAfterDays, cur.regrabAfterDays, 1, 365),
    libraryScanSchedule:
      input.libraryScanSchedule === undefined ? cur.libraryScanSchedule : parseSchedule(input.libraryScanSchedule),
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

export interface RemotePathMapping {
  /** Path as reported by the download client (e.g. /data/complete). */
  remote: string;
  /** The same folder as seen inside Popularr's container (e.g. /downloads/complete). */
  local: string;
}

export interface MediaSettings {
  /** Rename/move imported files using the formats below. Off = keep the original file name. */
  renameFiles: boolean;
  fileFormat: string;
  folderFormat: string;
  /** Root folder new files go to (one of the library folders). Empty = first library folder. */
  rootFolder: string;
  /** Replace characters that are illegal in file names (otherwise they are removed). */
  replaceIllegal: boolean;
  colonReplacement: 'dash' | 'spaceDash' | 'delete';
  /** Automatically import completed downloads grabbed by Popularr. */
  importCompleted: boolean;
  /** How torrent downloads are imported: hardlink (falls back to copy) keeps seeding working. */
  torrentImportMode: 'hardlink' | 'copy';
  remotePathMappings: RemotePathMapping[];
  /** Ask Plex to rescan after files were imported/moved. */
  plexRefresh: boolean;
}

export const DEFAULT_MEDIA: MediaSettings = {
  renameFiles: true,
  fileFormat: '{Artist Name} - {Track Title}',
  folderFormat: '{Artist Name}/Singles',
  rootFolder: '',
  replaceIllegal: true,
  colonReplacement: 'spaceDash',
  importCompleted: true,
  torrentImportMode: 'hardlink',
  remotePathMappings: [],
  plexRefresh: true,
};

export function getMedia(db: DB): MediaSettings {
  return { ...DEFAULT_MEDIA, ...(getSetting<Partial<MediaSettings>>(db, 'media') ?? {}) };
}

export class SettingsValidationError extends Error {}

export function saveMedia(db: DB, input: Partial<MediaSettings>): MediaSettings {
  const cur = getMedia(db);
  const str = (v: unknown, d: string) => (typeof v === 'string' ? v.trim() : d);
  const next: MediaSettings = {
    renameFiles: typeof input.renameFiles === 'boolean' ? input.renameFiles : cur.renameFiles,
    fileFormat: str(input.fileFormat, cur.fileFormat),
    folderFormat: str(input.folderFormat, cur.folderFormat),
    rootFolder: str(input.rootFolder, cur.rootFolder),
    replaceIllegal: typeof input.replaceIllegal === 'boolean' ? input.replaceIllegal : cur.replaceIllegal,
    colonReplacement: ['dash', 'spaceDash', 'delete'].includes(String(input.colonReplacement))
      ? (input.colonReplacement as MediaSettings['colonReplacement'])
      : cur.colonReplacement,
    importCompleted: typeof input.importCompleted === 'boolean' ? input.importCompleted : cur.importCompleted,
    torrentImportMode: ['hardlink', 'copy'].includes(String(input.torrentImportMode))
      ? (input.torrentImportMode as MediaSettings['torrentImportMode'])
      : cur.torrentImportMode,
    remotePathMappings: Array.isArray(input.remotePathMappings)
      ? input.remotePathMappings
          .map((m) => ({ remote: String(m?.remote ?? '').trim(), local: String(m?.local ?? '').trim() }))
          .filter((m) => m.remote || m.local)
      : cur.remotePathMappings,
    plexRefresh: typeof input.plexRefresh === 'boolean' ? input.plexRefresh : cur.plexRefresh,
  };
  const errors = [
    ...validateFormat(next.fileFormat, 'file').map((e) => `File name format: ${e}`),
    ...validateFormat(next.folderFormat, 'folder').map((e) => `Folder format: ${e}`),
  ];
  for (const m of next.remotePathMappings) {
    if (!m.remote || !m.local) errors.push('Remote path mappings need both a remote and a local path');
    else if (!m.local.startsWith('/')) errors.push(`Local path "${m.local}" must be absolute`);
  }
  if (next.rootFolder && !next.rootFolder.startsWith('/')) errors.push('Root folder must be an absolute path');
  if (errors.length) throw new SettingsValidationError(errors.join('; '));
  setSetting(db, 'media', next);
  return next;
}
