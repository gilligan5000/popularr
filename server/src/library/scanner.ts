import fs from 'node:fs/promises';
import path from 'node:path';
import { parseFile } from 'music-metadata';
import type { DB } from '../db.js';
import { log } from '../log.js';
import { parseFromPath } from '../util/normalize.js';

/**
 * READ-ONLY folder scanner. Only uses readdir/stat and read-only file opens (music-metadata).
 * It never writes, moves, renames, tags or deletes anything inside the library folders.
 */
export const AUDIO_EXTENSIONS = new Set([
  '.mp3', '.flac', '.m4a', '.aac', '.ogg', '.oga', '.opus', '.wav', '.aiff', '.aif', '.alac', '.wma', '.ape', '.wv', '.mka',
]);

export interface ScanResult {
  roots: Array<{ path: string; ok: boolean; error?: string; files: number }>;
  files: number;
  parsed: number;
  removed: number;
  durationMs: number;
}

export interface ScanProgress {
  running: boolean;
  phase: string;
  filesSeen: number;
  startedAt?: string;
}

async function* walk(dir: string): AsyncGenerator<string> {
  let handle;
  try {
    handle = await fs.opendir(dir);
  } catch (err) {
    log.warn(`Cannot read folder ${dir}: ${(err as Error).message}`);
    return;
  }
  for await (const entry of handle) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else if (entry.isFile() && AUDIO_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) yield full;
    // Symlinks are skipped on purpose (avoids loops and escaping the mounted folder).
  }
}

export async function readTags(file: string): Promise<{ artist?: string; albumArtist?: string; title?: string; album?: string }> {
  try {
    const meta = await parseFile(file, { duration: false, skipCovers: true, skipPostHeaders: true });
    const c = meta.common;
    return { artist: c.artist ?? c.artists?.join(', '), albumArtist: c.albumArtist, title: c.title, album: c.album };
  } catch (err) {
    log.debug(`Tag read failed for ${file}: ${(err as Error).message}`);
    return {};
  }
}

async function pool<T>(items: T[], size: number, fn: (item: T) => Promise<void>): Promise<void> {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (i < items.length) await fn(items[i++]);
  }));
}

export async function scanFolders(db: DB, roots: string[], progress?: ScanProgress): Promise<ScanResult> {
  const started = Date.now();
  const scanId = started;
  const result: ScanResult = { roots: [], files: 0, parsed: 0, removed: 0, durationMs: 0 };
  const existing = db.prepare('SELECT mtime_ms, size FROM library_files WHERE path = ?');
  const touch = db.prepare('UPDATE library_files SET seen_scan = ? WHERE path = ?');
  const upsert = db.prepare(`INSERT INTO library_files(path, mtime_ms, size, artist, album_artist, title, album, seen_scan)
    VALUES(@path, @mtime, @size, @artist, @albumArtist, @title, @album, @scan)
    ON CONFLICT(path) DO UPDATE SET mtime_ms=@mtime, size=@size, artist=@artist, album_artist=@albumArtist,
      title=@title, album=@album, seen_scan=@scan`);

  for (const rootRaw of roots) {
    const root = path.resolve(rootRaw);
    try {
      const st = await fs.stat(root);
      if (!st.isDirectory()) throw new Error('not a directory');
      await fs.access(root, fs.constants.R_OK);
    } catch (err) {
      result.roots.push({ path: root, ok: false, error: (err as Error).message, files: 0 });
      continue;
    }
    if (progress) progress.phase = `Scanning ${root}`;
    const toParse: Array<{ file: string; mtime: number; size: number }> = [];
    let count = 0;
    for await (const file of walk(root)) {
      count++;
      if (progress) progress.filesSeen++;
      let st;
      try {
        st = await fs.stat(file);
      } catch {
        continue;
      }
      const prev = existing.get(file) as { mtime_ms: number; size: number } | undefined;
      if (prev && prev.mtime_ms === Math.floor(st.mtimeMs) && prev.size === st.size) touch.run(scanId, file);
      else toParse.push({ file, mtime: Math.floor(st.mtimeMs), size: st.size });
    }
    if (progress) progress.phase = `Reading tags (${toParse.length} new/changed files)`;
    await pool(toParse, 8, async ({ file, mtime, size }) => {
      const tags = await readTags(file);
      const fromPath = parseFromPath(path.relative(root, file));
      upsert.run({
        path: file,
        mtime,
        size,
        artist: tags.artist || tags.albumArtist || fromPath.artist || null,
        albumArtist: tags.albumArtist || null,
        title: tags.title || fromPath.title || null,
        album: tags.album || fromPath.album || null,
        scan: scanId,
      });
      result.parsed++;
    });
    // Forget files under this (readable) root that were not seen this time.
    const prefix = root.endsWith(path.sep) ? root : root + path.sep;
    const del = db.prepare('DELETE FROM library_files WHERE substr(path, 1, ?) = ? AND seen_scan != ?').run(prefix.length, prefix, scanId);
    result.removed += del.changes;
    result.files += count;
    result.roots.push({ path: root, ok: true, files: count });
  }
  // Files from folders that are no longer configured at all.
  const configured = result.roots.map((r) => (r.path.endsWith(path.sep) ? r.path : r.path + path.sep));
  const all = db.prepare('SELECT path FROM library_files').all() as Array<{ path: string }>;
  const stale = all.filter((r) => !configured.some((c) => r.path.startsWith(c)));
  const delOne = db.prepare('DELETE FROM library_files WHERE path = ?');
  db.transaction(() => stale.forEach((r) => delOne.run(r.path)))();
  result.removed += stale.length;
  result.durationMs = Date.now() - started;
  return result;
}

/** Add / refresh specific files (e.g. right after an import or move) without a full scan. Read-only on disk. */
export async function indexFiles(db: DB, root: string, files: string[]): Promise<void> {
  const upsert = db.prepare(`INSERT INTO library_files(path, mtime_ms, size, artist, album_artist, title, album, seen_scan)
    VALUES(@path, @mtime, @size, @artist, @albumArtist, @title, @album, 0)
    ON CONFLICT(path) DO UPDATE SET mtime_ms=@mtime, size=@size, artist=@artist, album_artist=@albumArtist,
      title=@title, album=@album`);
  for (const file of files) {
    let st;
    try {
      st = await fs.stat(file);
    } catch {
      continue;
    }
    const tags = await readTags(file);
    const fromPath = parseFromPath(path.relative(root, file));
    upsert.run({
      path: file,
      mtime: Math.floor(st.mtimeMs),
      size: st.size,
      artist: tags.artist || tags.albumArtist || fromPath.artist || null,
      albumArtist: tags.albumArtist || null,
      title: tags.title || fromPath.title || null,
      album: tags.album || fromPath.album || null,
    });
  }
}
