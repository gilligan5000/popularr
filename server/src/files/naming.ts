/**
 * Pure naming helpers (no file system access): clean up messy song names and render the
 * user's folder / file name formats into a safe relative path.
 */
import path from 'node:path';
import { cleanTitle } from '../util/normalize.js';

export interface TrackMeta {
  /** Full artist credit, e.g. "Kendrick Lamar Featuring SZA". */
  artist: string;
  title: string;
  album?: string | null;
  /** Original file name without extension. */
  originalFilename?: string;
}

export interface NamingOptions {
  replaceIllegal: boolean;
  colonReplacement: 'dash' | 'spaceDash' | 'delete';
}

export const TOKENS: Array<{ token: string; description: string; example: string }> = [
  { token: '{Artist Name}', description: 'Main artist (featured artists left out)', example: 'Kendrick Lamar' },
  { token: '{Artist NameThe}', description: 'Main artist, leading "The" moved to the end', example: 'Weeknd, The' },
  { token: '{Artist Credit}', description: 'Full credit including featured artists', example: 'Kendrick Lamar feat. SZA' },
  { token: '{Featured Artists}', description: 'Only the featured artists (may be empty)', example: 'SZA' },
  { token: '{Track Title}', description: 'Song title with bloat removed', example: 'luther' },
  { token: '{Album Title}', description: 'Album tag of the file (may be empty)', example: 'GNX' },
  { token: '{Original Filename}', description: 'The current file name, unchanged', example: '03-kendrick_lamar-luther-320kbps' },
];

const TOKEN_NAMES = new Map(TOKENS.map((t) => [t.token.slice(1, -1).toLowerCase(), t.token]));

/** Separators that introduce featured artists. "&", "and" and "," are kept: they are often part of a name. */
const FEATURE_SPLIT = /\s+(?:featuring|feat\.?|ft\.?|with|x|vs\.?)\s+/i;

/** Split a credit into main artist and featured artists without changing case. */
export function splitCredit(credit: string): { main: string; featured: string[] } {
  const parts = credit.split(FEATURE_SPLIT).map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return { main: credit.trim(), featured: [] };
  return { main: parts[0], featured: parts.slice(1) };
}

/** Bloat commonly found in downloaded file names / tags. Meaningful version words (Live, Remix, Acoustic, ...) are kept. */
const BLOAT_BRACKET =
  /^(?:official(?:\s+(?:music|lyric|hd|hq|audio))?(?:\s+video|\s+audio)?|music video|lyric video|lyrics?|audio|hq|hd|4k|visuali[sz]er|explicit|clean|dirty|remaster(?:ed)?(?:\s+\d{4})?(?:\s+version)?|\d{4}\s+remaster(?:ed)?|digitally remastered|\d{2,4}\s*kbps|\d{3}k|flac|mp3|m4a|aac|web|cdq|vbr|cbr|free download|out now|premiere|copyright free|[\w-]+\.(?:com|net|org|to|ru|info|me|cc|io))$/i;

export function cleanBloat(input: string): string {
  let t = input.normalize('NFC').replace(/_/g, ' ');
  // Website / release group junk anywhere
  t = t.replace(/\b(?:www\.)?[\w-]+\.(?:com|net|org|to|ru|info|cc)\b/gi, ' ');
  // Bracketed bloat: (Official Video), [320kbps], {HQ}
  for (let i = 0; i < 3; i++) {
    t = t.replace(/\s*[([{]\s*([^)\]}]*?)\s*[)\]}]/g, (whole, inner: string) => (BLOAT_BRACKET.test(inner) || inner === '' ? ' ' : whole));
  }
  // Trailing " - Official Video", " - Remastered 2011"
  t = t.replace(/\s+-\s+([^-]+)$/, (whole, rest: string) => (BLOAT_BRACKET.test(rest.trim()) ? '' : whole));
  // Loose bitrate / format words
  t = t.replace(/\b\d{2,4}\s*kbps\b|\b(?:FLAC|MP3|WEB|CDQ|VBR)\b(?=\s*$)/gi, ' ');
  // Leading track numbers: "01 - ", "1. ", "01 " (but not titles like "7 rings" or "1999")
  t = t.replace(/^\s*(?:\d{1,2}[-.])?(?:\d{1,3}\s*[-.)]\s+|0\d\s+)/, '');
  t = cleanTitle(t);
  return t.replace(/\s+/g, ' ').replace(/^[\s\-–.]+|[\s\-–]+$/g, '').trim();
}

const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i;
const MAX_SEGMENT_BYTES = 180;

/** Make one path segment safe on Linux, Windows/SMB shares and Plex. */
export function sanitizeSegment(input: string, opts: NamingOptions): string {
  let s = input.normalize('NFC').replace(/[\u0000-\u001f\u007f]/g, '');
  const colon = opts.colonReplacement === 'dash' ? '-' : opts.colonReplacement === 'spaceDash' ? ' -' : '';
  s = s.replace(/\s*:\s*/g, (m) => (colon === ' -' ? ' - ' : colon === '-' ? '-' : ' '));
  if (opts.replaceIllegal) {
    s = s.replace(/[/\\|]/g, '-').replace(/"/g, "'").replace(/[<>?*]/g, '');
  } else {
    s = s.replace(/[/\\|"<>?*]/g, '');
  }
  s = s.replace(/\s+/g, ' ').trim().replace(/^\.+/, '').replace(/[.\s]+$/, '').trim();
  if (RESERVED.test(s)) s = `${s}_`;
  if (!s) s = 'Unknown';
  if (Buffer.byteLength(s) > MAX_SEGMENT_BYTES) {
    const chars = Array.from(s);
    while (Buffer.byteLength(chars.join('')) > MAX_SEGMENT_BYTES) chars.pop();
    s = chars.join('').replace(/[.\s]+$/, '');
  }
  return s;
}

export function validateFormat(format: string, kind: 'file' | 'folder'): string[] {
  const errors: string[] = [];
  const f = format.trim();
  if (!f) return kind === 'folder' ? [] : ['must not be empty'];
  if (/[{}]/.test(f.replace(/\{[^{}]+\}/g, ''))) errors.push('has unbalanced { }');
  for (const m of f.matchAll(/\{([^{}]+)\}/g)) {
    if (!TOKEN_NAMES.has(m[1].trim().toLowerCase())) errors.push(`unknown token {${m[1]}}`);
  }
  if (f.includes('\\')) errors.push('use / to separate folders, not \\');
  if (kind === 'file') {
    if (f.includes('/')) errors.push('must not contain /; put folders in the folder format');
    if (!/\{(track title|original filename)\}/i.test(f)) errors.push('must contain {Track Title} or {Original Filename}');
  } else {
    if (f.startsWith('/')) errors.push('must be relative to the root folder (no leading /)');
    const segs = f.split('/');
    if (segs.some((s) => s.trim() === '..' || s.trim() === '.')) errors.push('must not contain . or .. folders');
    if (segs.some((s) => !s.trim())) errors.push('has an empty folder name (//)');
  }
  return errors;
}

function tokenValues(meta: TrackMeta): Record<string, string> {
  const { main, featured } = splitCredit(meta.artist);
  const the = /^the\s+(.+)$/i.exec(main);
  return {
    'artist name': main,
    'artist namethe': the ? `${the[1]}, The` : main,
    'artist credit': featured.length ? `${main} feat. ${featured.join(', ')}` : main,
    'featured artists': featured.join(', '),
    'track title': cleanBloat(meta.title) || meta.title.trim(),
    'album title': meta.album ? cleanBloat(meta.album) : '',
    'original filename': meta.originalFilename ?? '',
  };
}

function render(format: string, values: Record<string, string>): string {
  const out = format.replace(/\{([^{}]+)\}/g, (_, name: string) => values[name.trim().toLowerCase()] ?? '');
  // Tidy separators left behind by empty tokens: "Artist -  - Title", "()", trailing " -"
  return out
    .replace(/\(\s*\)|\[\s*\]/g, '')
    .replace(/(\s-\s*){2,}/g, ' - ')
    .replace(/^\s*-\s+|\s+-\s*$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Relative destination (folder segments + file name incl. extension) for a track. */
export function renderRelativePath(
  meta: TrackMeta,
  ext: string,
  cfg: NamingOptions & { renameFiles: boolean; fileFormat: string; folderFormat: string },
): string {
  const values = tokenValues(meta);
  const folders = cfg.folderFormat
    .split('/')
    .map((seg) => render(seg, values))
    .filter((seg) => seg.length > 0)
    .map((seg) => sanitizeSegment(seg, cfg));
  const stem = cfg.renameFiles ? render(cfg.fileFormat, values) : (meta.originalFilename ?? render(cfg.fileFormat, values));
  const e = ext.startsWith('.') ? ext.toLowerCase() : `.${ext.toLowerCase()}`;
  const fileName = sanitizeSegment(stem, cfg);
  return path.posix.join(...folders, `${fileName}${e}`);
}
