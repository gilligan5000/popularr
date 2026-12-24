import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FileConflictError, PathNotAllowedError, transferFile, transferSidecar } from '../src/files/fileops.js';

let base: string;
let root: string;
let dl: string;
const opts = () => ({ sourceRoots: [root, dl], destRoots: [root] });

beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'popularr-ops-'));
  root = path.join(base, 'music');
  dl = path.join(base, 'downloads');
  fs.mkdirSync(root);
  fs.mkdirSync(dl);
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

const write = (p: string, data = 'audio') => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, data);
  return p;
};

describe('fileops', () => {
  it('moves into new folders and never overwrites', () => {
    const a = write(path.join(root, 'a.mp3'), 'A');
    const b = write(path.join(root, 'b.mp3'), 'B');
    const dest = path.join(root, 'Artist', 'Singles', 'Artist - Song.mp3');
    expect(transferFile(a, dest, 'move', opts())).toBe('move');
    expect(fs.existsSync(a)).toBe(false);
    expect(fs.readFileSync(dest, 'utf8')).toBe('A');
    expect(() => transferFile(b, dest, 'move', opts())).toThrow(FileConflictError);
    expect(fs.readFileSync(dest, 'utf8')).toBe('A');
    expect(fs.readFileSync(b, 'utf8')).toBe('B');
  });

  it('hardlinks torrents (source keeps seeding) and falls back to copy across file systems', () => {
    const src = write(path.join(dl, 't', 'song.flac'), 'FLAC');
    const dest = path.join(root, 'X', 'song.flac');
    expect(transferFile(src, dest, 'hardlink', opts())).toBe('hardlink');
    expect(fs.statSync(dest).ino).toBe(fs.statSync(src).ino);
    const exdev = () => { throw Object.assign(new Error('cross-device link'), { code: 'EXDEV' }); };
    const src2 = write(path.join(dl, 't', 'song2.flac'), 'FLAC2');
    expect(transferFile(src2, path.join(root, 'X', 'song2.flac'), 'hardlink', { ...opts(), ops: { link: exdev } })).toBe('copy');
    expect(fs.existsSync(src2)).toBe(true);
    expect(fs.statSync(path.join(root, 'X', 'song2.flac')).ino).not.toBe(fs.statSync(src2).ino);
  });

  it('cross-filesystem move = copy, verify, then remove source; no temp files left', () => {
    const src = write(path.join(dl, 'nzb', 'song.mp3'), 'x'.repeat(100_000));
    const dest = path.join(root, 'A', 'song.mp3');
    const exdev = () => { throw Object.assign(new Error('EXDEV'), { code: 'EXDEV' }); };
    expect(transferFile(src, dest, 'move', { ...opts(), ops: { link: exdev } })).toBe('move');
    expect(fs.existsSync(src)).toBe(false);
    expect(fs.readFileSync(dest, 'utf8')).toHaveLength(100_000);
    expect(fs.readdirSync(path.join(root, 'A'))).toEqual(['song.mp3']);
  });

  it('rejects traversal, symlinks and paths outside the roots', () => {
    const src = write(path.join(root, 's.mp3'));
    expect(() => transferFile(src, path.join(root, '..', 'escape.mp3'), 'move', opts())).toThrow(PathNotAllowedError);
    expect(() => transferFile(src, 'relative.mp3', 'move', opts())).toThrow(PathNotAllowedError);
    expect(() => transferFile(path.join(base, 'outside.mp3'), path.join(root, 'o.mp3'), 'move', opts())).toThrow(PathNotAllowedError);
    // Folder inside the root that is a symlink to somewhere else
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'popularr-outside-'));
    fs.symlinkSync(outside, path.join(root, 'link'));
    expect(() => transferFile(src, path.join(root, 'link', 'x.mp3'), 'move', opts())).toThrow(PathNotAllowedError);
    expect(fs.readdirSync(outside)).toEqual([]);
    // Symlinked source file
    fs.symlinkSync(src, path.join(root, 'sym.mp3'));
    expect(() => transferFile(path.join(root, 'sym.mp3'), path.join(root, 'y.mp3'), 'move', opts())).toThrow(/regular file/);
    expect(fs.existsSync(src)).toBe(true);
    fs.rmSync(outside, { recursive: true, force: true });
  });

  it('handles case-only renames, unicode and sidecar lyrics', () => {
    const src = write(path.join(root, 'artist - song.mp3'), 'S');
    write(path.join(root, 'artist - song.lrc'), '[00:01]la');
    const dest = path.join(root, 'Beyoncé', 'Artist - Song.mp3');
    transferFile(src, dest, 'move', opts());
    expect(transferSidecar(src, dest, 'move', opts())).toBe(path.join(root, 'Beyoncé', 'Artist - Song.lrc'));
    const caseDest = path.join(root, 'Beyoncé', 'ARTIST - SONG.mp3');
    transferFile(dest, caseDest, 'move', opts());
    expect(fs.readdirSync(path.join(root, 'Beyoncé')).sort()).toEqual(['ARTIST - SONG.mp3', 'Artist - Song.lrc']);
  });
});
