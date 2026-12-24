/**
 * Import completed downloads that Popularr grabbed: pick the one audio file that is the wanted song,
 * name it with the configured format and put it into the library.
 * Usenet: move. Torrent: hardlink (falls back to copy) so seeding keeps working.
 * Everything else in the download is left alone.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { GrabRow, Popularr } from '../core.js';
import { getGeneral, getMedia, type RemotePathMapping } from '../settings.js';
import { AUDIO_EXTENSIONS, indexFiles, readTags } from '../library/scanner.js';
import { artistMatches, parseFromPath, titleMatches } from '../util/normalize.js';
import { log } from '../log.js';
import { cleanBloat, renderRelativePath } from './naming.js';
import { FileConflictError, PathNotAllowedError, transferFile, transferSidecar, type TransferMethod } from './fileops.js';
import { recordMove, writeBlockedReason } from './organize.js';

export interface ImportResult {
  status: 'imported' | 'blocked' | 'skipped';
  message: string;
  path?: string;
}

const trimSlash = (p: string) => (p.length > 1 ? p.replace(/[\\/]+$/, '') : p);

/** Translate a path reported by the download client into the path inside this container. */
export function applyRemotePathMappings(clientPath: string, mappings: RemotePathMapping[]): string {
  const p = clientPath.replace(/\\/g, '/');
  const best = mappings
    .map((m) => ({ remote: trimSlash(m.remote.replace(/\\/g, '/')), local: trimSlash(m.local) }))
    .filter((m) => m.remote && (p === m.remote || p.startsWith(`${m.remote}/`)))
    .sort((a, b) => b.remote.length - a.remote.length)[0];
  return best ? best.local + p.slice(best.remote.length) : p;
}

export const VIDEO_EXTENSIONS = new Set(['.mkv', '.mp4', '.avi', '.m2ts', '.webm', '.mov', '.wmv', '.mpg', '.mpeg', '.ts', '.m4v', '.vob']);
/** Start of the import message for downloads that held only video; auto search skips those releases. */
export const VIDEO_ONLY_PREFIX = 'Video only:';

function listAudio(start: string, limit = 5000, exts: Set<string> = AUDIO_EXTENSIONS): string[] {
  const out: string[] = [];
  const st = fs.lstatSync(start);
  if (st.isFile()) return exts.has(path.extname(start).toLowerCase()) ? [start] : [];
  const walk = (dir: string, depth: number) => {
    if (depth > 6 || out.length >= limit) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith('.')) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full, depth + 1);
      else if (e.isFile() && exts.has(path.extname(e.name).toLowerCase())) out.push(full);
    }
  };
  if (st.isDirectory()) walk(start, 0);
  return out;
}

const FORMAT_RANK: Record<string, number> = { '.flac': 3, '.alac': 3, '.m4a': 2, '.mp3': 2, '.opus': 1, '.ogg': 1 };

/** Choose the file that is the wanted song. */
async function pickFile(files: string[], artist: string, title: string, preferred: 'flac' | 'mp3' | 'any') {
  const candidates: Array<{ file: string; album?: string; size: number }> = [];
  for (const file of files) {
    const tags = await readTags(file);
    const parsed = parseFromPath(file);
    const titles = [tags.title, parsed.title, parsed.title ? cleanBloat(parsed.title) : undefined].filter(Boolean) as string[];
    const artists = [tags.artist, tags.albumArtist, parsed.artist].filter(Boolean) as string[];
    const titleOk = titles.some((t) => titleMatches(title, t));
    const artistOk = !artists.length || artistMatches(artist, artists) || artistMatches(artist, [path.basename(path.dirname(file))]);
    // A lone audio file in the download is accepted when the title fits even if the artist tag is odd.
    if (titleOk && (artistOk || files.length === 1)) candidates.push({ file, album: tags.album, size: fs.statSync(file).size });
  }
  const pref = (f: string) => {
    const ext = path.extname(f).toLowerCase();
    if (preferred === 'flac') return ext === '.flac' ? 10 : FORMAT_RANK[ext] ?? 0;
    if (preferred === 'mp3') return ext === '.mp3' ? 10 : FORMAT_RANK[ext] ?? 0;
    return FORMAT_RANK[ext] ?? 0;
  };
  return candidates.sort((a, b) => pref(b.file) - pref(a.file) || b.size - a.size)[0];
}

export async function importDownload(app: Popularr, grab: Pick<GrabRow, 'id' | 'artist' | 'title' | 'protocol'>, clientPath: string | null | undefined): Promise<ImportResult> {
  const media = getMedia(app.db);
  if (!media.importCompleted) return { status: 'skipped', message: 'Automatic import is turned off (Settings > Media Management)' };
  const roots = app.libraryRoots();
  const root = media.rootFolder || roots[0];
  if (!root || !roots.includes(root)) return { status: 'blocked', message: `Root folder "${media.rootFolder}" is not one of the library folders` };
  const blocked = writeBlockedReason(app, root);
  if (blocked) return { status: 'blocked', message: blocked };
  if (!clientPath) return { status: 'blocked', message: 'The download client did not report where the download was saved' };

  const local = applyRemotePathMappings(clientPath, media.remotePathMappings);
  if (!fs.existsSync(local)) {
    return {
      status: 'blocked',
      message: `Download path "${local}"${local !== clientPath ? ` (client reports "${clientPath}")` : ''} is not visible inside Popularr. Mount the downloads folder (POPULARR_DOWNLOADS_PATH) and/or add a remote path mapping.`,
    };
  }
  const sourceRoots = [...roots, ...(app.config.downloadsPath ? [app.config.downloadsPath] : []), ...media.remotePathMappings.map((m) => m.local)];
  let files: string[];
  try {
    files = listAudio(local);
  } catch (err) {
    return { status: 'blocked', message: `Cannot read "${local}": ${(err as Error).message}` };
  }
  if (!files.length) {
    let videos = 0;
    try {
      videos = listAudio(local, 5000, VIDEO_EXTENSIONS).length;
    } catch {
      /* unreadable: report as no audio */
    }
    if (videos) {
      return {
        status: 'blocked',
        message: `${VIDEO_ONLY_PREFIX} the download contained only video files (${videos}) and no audio, so it was not imported. Automatic search will not pick this release again.`,
      };
    }
    return { status: 'blocked', message: `No audio files found in "${local}"` };
  }
  const pick = await pickFile(files, grab.artist, grab.title, getGeneral(app.db).preferredFormat);
  if (!pick) return { status: 'blocked', message: `None of the ${files.length} audio file(s) in the download matched "${grab.artist} - ${grab.title}"` };

  const ext = path.extname(pick.file);
  const dest = path.join(root, renderRelativePath({ artist: grab.artist, title: grab.title, album: pick.album, originalFilename: path.basename(pick.file, ext) }, ext, media));
  const method: TransferMethod = grab.protocol === 'usenet' ? 'move' : media.torrentImportMode;
  try {
    const used = transferFile(pick.file, dest, method, { sourceRoots, destRoots: roots });
    const batch = `imp-${grab.id}-${crypto.randomBytes(3).toString('hex')}`;
    recordMove(app, batch, 'import', used, pick.file, dest);
    const lrc = transferSidecar(pick.file, dest, method, { sourceRoots, destRoots: roots });
    if (lrc) recordMove(app, batch, 'import', method, pick.file.replace(/\.[^.]+$/, '.lrc'), lrc);
    await indexFiles(app.db, root, [dest]);
    app.invalidateLibrary();
    app.afterFilesChanged();
    const how = used === 'hardlink' ? 'hardlinked' : used === 'copy' ? 'copied' : 'moved';
    log.info(`Imported ${grab.artist} - ${grab.title}: ${how} ${pick.file} -> ${dest}`);
    return { status: 'imported', message: `Imported (${how})${method === 'hardlink' && used === 'copy' ? ' - hardlink not possible across file systems/mounts' : ''}`, path: dest };
  } catch (err) {
    if (err instanceof FileConflictError) return { status: 'blocked', message: `A file already exists at "${dest}" (not overwritten)` };
    if (err instanceof PathNotAllowedError) {
      return { status: 'blocked', message: `${err.message}. Set POPULARR_DOWNLOADS_PATH or add a remote path mapping whose local path covers it.` };
    }
    return { status: 'blocked', message: `Import failed: ${(err as Error).message}` };
  }
}
