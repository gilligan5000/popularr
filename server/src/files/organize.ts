/**
 * "Organize": preview and apply renames/moves for files that are ALREADY in the library.
 * Nothing here runs automatically; the user reviews the preview and applies selected items.
 * All writes go through fileops.ts.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Popularr } from '../core.js';
import { getMedia, type MediaSettings } from '../settings.js';
import { normalizeText } from '../util/normalize.js';
import { log } from '../log.js';
import { renderRelativePath } from './naming.js';
import { FileConflictError, isWritable, transferFile, transferSidecar, type TransferMethod } from './fileops.js';

export type PlanStatus = 'move' | 'album' | 'conflict';

export interface PlanItem {
  id: string;
  source: string;
  dest: string;
  artist: string;
  title: string;
  album: string | null;
  status: PlanStatus;
  selected: boolean;
  reason?: string;
  /** Name came from a chart entry (cleanest metadata) rather than tags / file name. */
  fromChart: boolean;
}

export interface OrganizePlan {
  items: PlanItem[];
  alreadyOrganized: number;
  writable: boolean;
  blockedReason?: string;
  format: { file: string; folder: string; rename: boolean };
}

interface FileRow { path: string; artist: string | null; album_artist: string | null; title: string | null; album: string | null }

export function itemId(source: string): string {
  return crypto.createHash('sha1').update(source).digest('hex').slice(0, 16);
}

/** Why can't Popularr write to the library right now? undefined = it can. */
export function writeBlockedReason(app: Popularr, root?: string): string | undefined {
  if (app.config.musicReadOnly) return 'The music folder is read-only (POPULARR_MUSIC_READONLY=true). Renaming, moving and importing are disabled.';
  const roots = root ? [root] : app.libraryRoots();
  if (!roots.length) return 'No library folder is configured.';
  const bad = roots.filter((r) => !fs.existsSync(r) || !isWritable(r));
  if (bad.length === roots.length) {
    return `Popularr cannot write to ${bad.join(', ')}. Make the mount writable and make sure PUID/PGID own the folder (or have write permission).`;
  }
  return undefined;
}

/** Reuse an existing folder's spelling when only the case differs ("the weeknd" vs "The Weeknd"). */
function adoptExistingCase(root: string, rel: string, cache: Map<string, string[]>): string {
  const segs = rel.split('/');
  let cur = root;
  const out: string[] = [];
  for (let i = 0; i < segs.length - 1; i++) {
    let entries = cache.get(cur);
    if (!entries) {
      try {
        entries = fs.readdirSync(cur);
      } catch {
        entries = [];
      }
      cache.set(cur, entries);
    }
    const seg = segs[i];
    const hit = entries.includes(seg) ? seg : entries.find((e) => e.toLowerCase() === seg.toLowerCase()) ?? seg;
    out.push(hit);
    cur = path.join(cur, hit);
  }
  out.push(segs[segs.length - 1]);
  return out.join('/');
}

function rootOf(roots: string[], file: string): string | undefined {
  return roots
    .map((r) => path.resolve(r))
    .filter((r) => file.startsWith(r.endsWith(path.sep) ? r : r + path.sep))
    .sort((a, b) => b.length - a.length)[0];
}

/** Map of library file path -> chart artist/title for songs that are matched to a chart entry. */
function chartMatches(app: Popularr, chartId?: number): Map<string, { artist: string; title: string }> {
  const rows = (chartId
    ? app.db.prepare('SELECT artist, title FROM chart_tracks WHERE chart_id = ?').all(chartId)
    : app.db.prepare('SELECT artist, title FROM chart_tracks').all()) as Array<{ artist: string; title: string }>;
  const out = new Map<string, { artist: string; title: string }>();
  for (const r of rows) {
    const item = app.library.find(r.artist, r.title);
    if (item?.source === 'folder' && !out.has(item.ref)) out.set(item.ref, { artist: r.artist, title: r.title });
  }
  return out;
}

const SINGLES_LIKE = /^(singles?|misc|unknown( album)?|various|downloads?)$/i;

export function planOrganize(app: Popularr, opts: { chartId?: number; media?: MediaSettings } = {}): OrganizePlan {
  const media = opts.media ?? getMedia(app.db);
  const roots = app.libraryRoots();
  const matches = chartMatches(app, opts.chartId);
  let files = app.db.prepare('SELECT path, artist, album_artist, title, album FROM library_files').all() as FileRow[];
  if (opts.chartId) files = files.filter((f) => matches.has(f.path));

  // Album detection: several files in one folder sharing the same album.
  const albumCount = new Map<string, number>();
  const all = opts.chartId ? (app.db.prepare('SELECT path, album FROM library_files').all() as FileRow[]) : files;
  for (const f of all) {
    if (!f.album) continue;
    const k = `${path.dirname(f.path)}\u0000${normalizeText(f.album)}`;
    albumCount.set(k, (albumCount.get(k) ?? 0) + 1);
  }

  const cache = new Map<string, string[]>();
  const taken = new Set<string>();
  const items: PlanItem[] = [];
  let alreadyOrganized = 0;
  for (const f of files.sort((a, b) => a.path.localeCompare(b.path))) {
    const root = rootOf(roots, f.path);
    if (!root) continue;
    const chart = matches.get(f.path);
    const artist = chart?.artist ?? f.artist ?? f.album_artist ?? '';
    const title = chart?.title ?? f.title ?? '';
    if (!artist || !title) continue;
    const ext = path.extname(f.path);
    const originalFilename = path.basename(f.path, ext);
    const rel = adoptExistingCase(root, renderRelativePath({ artist, title, album: f.album, originalFilename }, ext, media), cache);
    const dest = path.join(root, rel);
    if (dest === f.path) {
      alreadyOrganized++;
      continue;
    }
    const item: PlanItem = { id: itemId(f.path), source: f.path, dest, artist, title, album: f.album, status: 'move', selected: true, fromChart: !!chart };
    const dir = path.dirname(f.path);
    const albumNorm = f.album ? normalizeText(f.album) : '';
    const inAlbumFolder =
      !!albumNorm &&
      !SINGLES_LIKE.test(f.album!.trim()) &&
      albumNorm !== normalizeText(title) &&
      ((albumCount.get(`${dir}\u0000${albumNorm}`) ?? 0) >= 2 || normalizeText(path.basename(dir)).includes(albumNorm));
    const destKey = dest.toLowerCase();
    let exists = false;
    try {
      const d = fs.lstatSync(dest);
      const s = fs.lstatSync(f.path);
      exists = !(d.ino === s.ino && d.dev === s.dev); // same inode = case-only rename on a case-insensitive share
    } catch {
      /* dest does not exist */
    }
    if (exists || taken.has(destKey)) {
      item.status = 'conflict';
      item.selected = false;
      item.reason = exists ? 'A different file already exists at the new location; it will not be overwritten.' : 'Another file in this list would get the same name.';
    } else if (inAlbumFolder) {
      item.status = 'album';
      item.selected = false;
      item.reason = `Looks like part of the album "${f.album}" (album tag / other tracks of it in the same folder). Not selected so albums stay together; tick it to move anyway.`;
    }
    if (item.status !== 'conflict') taken.add(destKey);
    items.push(item);
  }
  const blockedReason = writeBlockedReason(app);
  return {
    items,
    alreadyOrganized,
    writable: !blockedReason,
    blockedReason,
    format: { file: media.fileFormat, folder: media.folderFormat, rename: media.renameFiles },
  };
}

export interface ApplyResult {
  batchId: string;
  moved: Array<{ source: string; dest: string }>;
  failed: Array<{ source: string; error: string }>;
}

export function recordMove(app: Popularr, batchId: string, kind: 'import' | 'organize' | 'undo', method: TransferMethod, source: string, dest: string): void {
  app.db.prepare('INSERT INTO file_moves(batch_id, kind, method, source, dest) VALUES(?,?,?,?,?)').run(batchId, kind, method, source, dest);
}

/** Move a library file and keep the index row (tags are unchanged, only the path moves). */
function moveLibraryRow(app: Popularr, from: string, to: string): void {
  app.db.prepare('DELETE FROM library_files WHERE path = ?').run(to);
  app.db.prepare('UPDATE library_files SET path = ? WHERE path = ?').run(to, from);
}

/** Apply the selected items. The plan is recomputed here; client-supplied paths are never used as destinations. */
export function applyOrganize(app: Popularr, ids: string[], chartId?: number): ApplyResult {
  const blocked = writeBlockedReason(app);
  if (blocked) throw new Error(blocked);
  const plan = planOrganize(app, { chartId });
  const wanted = new Set(ids);
  const roots = app.libraryRoots();
  const batchId = `org-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const result: ApplyResult = { batchId, moved: [], failed: [] };
  for (const item of plan.items.filter((i) => wanted.has(i.id))) {
    if (item.status === 'conflict') {
      result.failed.push({ source: item.source, error: item.reason ?? 'Conflict' });
      continue;
    }
    try {
      const method = transferFile(item.source, item.dest, 'move', { sourceRoots: roots, destRoots: roots });
      recordMove(app, batchId, 'organize', method, item.source, item.dest);
      moveLibraryRow(app, item.source, item.dest);
      const lrc = transferSidecar(item.source, item.dest, 'move', { sourceRoots: roots, destRoots: roots });
      if (lrc) recordMove(app, batchId, 'organize', 'move', item.source.replace(/\.[^.]+$/, '.lrc'), lrc);
      result.moved.push({ source: item.source, dest: item.dest });
    } catch (err) {
      result.failed.push({ source: item.source, error: err instanceof FileConflictError ? 'Destination already exists (not overwritten)' : (err as Error).message });
    }
  }
  if (result.moved.length) {
    app.invalidateLibrary();
    app.afterFilesChanged();
    log.info(`Organize: moved ${result.moved.length} file(s), ${result.failed.length} failed (batch ${batchId})`);
  }
  return result;
}

export function moveHistory(app: Popularr, limit = 50) {
  const rows = app.db
    .prepare(`SELECT batch_id, kind, MIN(created_at) AS created_at, COUNT(*) AS files, MAX(undone_at) AS undone_at,
        SUM(CASE WHEN method = 'move' THEN 1 ELSE 0 END) AS moves
      FROM file_moves WHERE kind != 'undo' GROUP BY batch_id ORDER BY MIN(id) DESC LIMIT ?`)
    .all(limit) as Array<{ batch_id: string; kind: string; created_at: string; files: number; undone_at: string | null; moves: number }>;
  const detail = app.db.prepare('SELECT source, dest, method FROM file_moves WHERE batch_id = ? ORDER BY id LIMIT 200');
  return rows.map((r) => ({
    batchId: r.batch_id,
    kind: r.kind,
    createdAt: r.created_at,
    files: r.files,
    undoneAt: r.undone_at,
    canUndo: r.kind === 'organize' && !r.undone_at,
    moves: detail.all(r.batch_id) as Array<{ source: string; dest: string; method: string }>,
  }));
}

/** Move the files of an organize batch back where they were (only when the old spot is still free). */
export function undoBatch(app: Popularr, batchId: string): ApplyResult {
  const blocked = writeBlockedReason(app);
  if (blocked) throw new Error(blocked);
  const rows = app.db
    .prepare("SELECT * FROM file_moves WHERE batch_id = ? AND kind = 'organize' AND undone_at IS NULL ORDER BY id DESC")
    .all(batchId) as Array<{ id: number; source: string; dest: string }>;
  if (!rows.length) throw new Error('Nothing to undo for this batch');
  const roots = app.libraryRoots();
  const undoId = `undo-${batchId}`;
  const result: ApplyResult = { batchId: undoId, moved: [], failed: [] };
  for (const r of rows) {
    try {
      const method = transferFile(r.dest, r.source, 'move', { sourceRoots: roots, destRoots: roots });
      recordMove(app, undoId, 'undo', method, r.dest, r.source);
      moveLibraryRow(app, r.dest, r.source);
      app.db.prepare("UPDATE file_moves SET undone_at = datetime('now') WHERE id = ?").run(r.id);
      result.moved.push({ source: r.dest, dest: r.source });
    } catch (err) {
      result.failed.push({ source: r.dest, error: err instanceof FileConflictError ? 'Original location is taken again (not overwritten)' : (err as Error).message });
    }
  }
  if (result.moved.length) {
    app.invalidateLibrary();
    app.afterFilesChanged();
  }
  return result;
}
