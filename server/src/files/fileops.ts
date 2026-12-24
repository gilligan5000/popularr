/**
 * THE ONLY MODULE THAT WRITES TO THE MUSIC LIBRARY OR DOWNLOAD FOLDERS.
 * (enforced by test/readonly.test.ts)
 *
 * Rules:
 *  - never overwrite an existing file (conflicts throw FileConflictError)
 *  - never delete music: a source is only removed after the destination exists and was verified
 *  - source and destination must be regular files inside the allowed roots (no symlinks, no ../ escapes)
 *  - tags / audio content are never modified
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export class FileConflictError extends Error {}
export class PathNotAllowedError extends Error {}

export type TransferMethod = 'move' | 'hardlink' | 'copy';

/** Overridable for tests (e.g. simulate a cross-filesystem rename). */
export interface FsOps {
  link: (src: string, dest: string) => void;
  rename: (src: string, dest: string) => void;
}
const defaultOps: FsOps = { link: fs.linkSync, rename: fs.renameSync };

function isInside(root: string, p: string): boolean {
  const rel = path.relative(root, p);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function realRoot(root: string): string | undefined {
  try {
    return fs.realpathSync(root);
  } catch {
    return undefined;
  }
}

/** Nearest existing ancestor of p (p itself when it exists). */
function existingAncestor(p: string): string {
  let cur = p;
  while (!fs.existsSync(cur)) {
    const up = path.dirname(cur);
    if (up === cur) break;
    cur = up;
  }
  return cur;
}

/**
 * Throws unless `p` resolves (after following any existing symlinked folders) to a location inside one of `roots`.
 * Returns the root it belongs to.
 */
export function assertInside(roots: string[], p: string, what = 'Path'): string {
  if (!path.isAbsolute(p)) throw new PathNotAllowedError(`${what} must be absolute: ${p}`);
  const abs = path.resolve(p);
  for (const root of roots) {
    const r = realRoot(root);
    if (!r || !isInside(path.resolve(root), abs)) continue;
    const anc = existingAncestor(abs);
    const realAnc = fs.realpathSync(anc);
    if (isInside(r, realAnc)) return root;
  }
  throw new PathNotAllowedError(`${what} is outside the allowed folders: ${p}`);
}

/** Can Popularr create files in this folder? (Read-only check, no write is performed.) */
export function isWritable(dir: string): boolean {
  try {
    fs.accessSync(dir, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function sha256(file: string): string {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(1 << 20);
    let n: number;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n));
  } finally {
    fs.closeSync(fd);
  }
  return h.digest('hex');
}

function lstatOrNull(p: string): fs.Stats | null {
  try {
    return fs.lstatSync(p);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

function linkNoOverwrite(src: string, dest: string, ops: FsOps): void {
  try {
    ops.link(src, dest);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw new FileConflictError(`Destination already exists: ${dest}`);
    throw err;
  }
}

/** Copy to a temp file next to dest, verify, then publish it under dest without overwriting. */
function copyVerified(src: string, dest: string, ops: FsOps): void {
  const tmp = path.join(path.dirname(dest), `.popularr-partial-${crypto.randomBytes(4).toString('hex')}${path.extname(dest)}`);
  fs.copyFileSync(src, tmp, fs.constants.COPYFILE_EXCL);
  try {
    const a = fs.statSync(src);
    const b = fs.statSync(tmp);
    if (a.size !== b.size || sha256(src) !== sha256(tmp)) throw new Error(`Copy verification failed for ${src}`);
    try {
      linkNoOverwrite(tmp, dest, ops);
    } catch (err) {
      if (err instanceof FileConflictError) throw err;
      // File systems without hard links: fall back to rename after a final existence check.
      if (lstatOrNull(dest)) throw new FileConflictError(`Destination already exists: ${dest}`);
      ops.rename(tmp, dest);
    }
  } finally {
    if (lstatOrNull(tmp)) fs.unlinkSync(tmp);
  }
}

const FALLBACK_CODES = new Set(['EXDEV', 'EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'EMLINK', 'ENOSYS']);

export interface TransferOptions {
  sourceRoots: string[];
  destRoots: string[];
  ops?: Partial<FsOps>;
}

/**
 * Move / hardlink / copy one file. Returns the method that was actually used
 * (hardlink falls back to copy; move across file systems becomes copy + verify + remove source).
 */
export function transferFile(src: string, dest: string, method: TransferMethod, opts: TransferOptions): TransferMethod {
  const ops: FsOps = { ...defaultOps, ...opts.ops };
  assertInside(opts.sourceRoots, src, 'Source');
  assertInside(opts.destRoots, dest, 'Destination');
  const s = lstatOrNull(src);
  if (!s) throw new Error(`Source file no longer exists: ${src}`);
  if (s.isSymbolicLink() || !s.isFile()) throw new PathNotAllowedError(`Source is not a regular file: ${src}`);

  const existing = lstatOrNull(dest);
  const caseOnly = existing && existing.ino === s.ino && existing.dev === s.dev && src !== dest && src.toLowerCase() === dest.toLowerCase();
  if (existing && !caseOnly) throw new FileConflictError(`Destination already exists: ${dest}`);

  fs.mkdirSync(path.dirname(dest), { recursive: true });
  // Re-check after creating folders (a folder could be a symlink pointing elsewhere).
  assertInside(opts.destRoots, path.dirname(dest), 'Destination');

  if (caseOnly) {
    // Case-insensitive file systems: two-step rename via a temp name.
    const tmp = `${dest}.popularr-case-${crypto.randomBytes(3).toString('hex')}`;
    ops.rename(src, tmp);
    ops.rename(tmp, dest);
    return 'move';
  }

  if (method === 'copy') {
    copyVerified(src, dest, ops);
    return 'copy';
  }
  try {
    linkNoOverwrite(src, dest, ops);
  } catch (err) {
    if (err instanceof FileConflictError) throw err;
    if (!FALLBACK_CODES.has((err as NodeJS.ErrnoException).code ?? '')) throw err;
    copyVerified(src, dest, ops);
    if (method === 'move') fs.unlinkSync(src);
    return method === 'move' ? 'move' : 'copy';
  }
  if (method === 'move') fs.unlinkSync(src); // dest is a hard link to the same data, so nothing is lost
  return method;
}

/** Carry a matching "song.lrc" lyrics file along (best effort, never overwrites). */
export function transferSidecar(src: string, dest: string, method: TransferMethod, opts: TransferOptions): string | null {
  const strip = (p: string) => p.slice(0, p.length - path.extname(p).length);
  const lrc = `${strip(src)}.lrc`;
  const lrcDest = `${strip(dest)}.lrc`;
  if (!lstatOrNull(lrc)?.isFile() || lstatOrNull(lrcDest)) return null;
  try {
    transferFile(lrc, lrcDest, method, opts);
    return lrcDest;
  } catch {
    return null;
  }
}
