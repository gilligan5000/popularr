import type { Release } from '../integrations/newznab.js';
import { cleanTitle, normalizeText, primaryArtist, splitArtists, titleKeys, VARIANT_WORDS } from '../util/normalize.js';

export interface ScorePrefs {
  preferredFormat: 'flac' | 'mp3' | 'any';
  maxReleaseSizeMb: number;
  minSeeders: number;
  /** Reject video releases (music videos etc.). */
  audioOnly?: boolean;
}

export interface ScoredRelease extends Release {
  score: number;
  rejection: string | null;
  reasons: string[];
  format: 'flac' | 'mp3' | 'aac' | 'unknown';
}

const BAD_PACKS = /\b(discography|discografia|collection|anthology|complete works|box set|boxset|\d{2,4} hits|top \d{2,4}|hot 100|greatest hits|best of|mega pack|singles pack|compilation|va|various artists)\b/;

function words(s: string): string[] {
  return normalizeText(s).split(' ').filter(Boolean);
}

function containsAll(haystack: string[], needle: string[]): boolean {
  const set = new Set(haystack);
  return needle.length > 0 && needle.every((w) => set.has(w));
}

/** Contiguous phrase check ("all i want for christmas is you" in release words). */
function containsPhrase(haystack: string[], needle: string[]): boolean {
  if (!needle.length) return false;
  outer: for (let i = 0; i <= haystack.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) if (haystack[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
}

export function detectFormat(title: string): ScoredRelease['format'] {
  const t = ` ${normalizeText(title)} `;
  if (/ (flac|lossless|alac|24bit|24 bit|16bit|hi res|hires|wav) /.test(t)) return 'flac';
  if (/ (mp3|320|320kbps|v0|v2|256kbps|192kbps|128kbps) /.test(t)) return 'mp3';
  if (/ (aac|m4a) /.test(t)) return 'aac';
  return 'unknown';
}

/** Newznab/Torznab categories that mean video: 3020 (Audio/Video), 2xxx (Movies), 5xxx (TV). */
function isVideoCategory(c: number): boolean {
  return c === 3020 || (c >= 2000 && c <= 2999) || (c >= 5000 && c <= 5999);
}

// Matched against normalised words, so "h.264" is "h 264" and "WEB-DL" is "web dl".
const STRONG_VIDEO =
  / (mkv|mp4|avi|m2ts|webm|x264|x265|h264|h 264|h265|h 265|hevc|xvid|480p|720p|1080i|1080p|2160p|web dl|webdl|webrip|web rip|bluray|blu ray|bdrip|hdtv|dvdrip|mvid|music video|music videos) /;
// Only counts when the release name doesn't also state an audio format.
const WEAK_VIDEO = / (official video|official music video|video clip|videoclip|official clip|lyric video|lyrics video|vevo) /;

function removePhrase(tokens: string[], phrase: string[]): string[] {
  if (!phrase.length) return tokens;
  const out: string[] = [];
  for (let i = 0; i < tokens.length; ) {
    if (phrase.every((w, j) => tokens[i + j] === w)) i += phrase.length;
    else out.push(tokens[i++]);
  }
  return out;
}

/**
 * Why a release looks like a video, or null. Words that belong to the wanted
 * artist/title ("Video Games", "Video Killed the Radio Star") are ignored.
 */
export function detectVideo(release: Pick<Release, 'title' | 'categories'>, wanted: { artist: string; title: string }): string | null {
  const cat = (release.categories ?? []).find(isVideoCategory);
  if (cat !== undefined) return `category ${cat}`;
  const tk = titleKeys(wanted.title);
  let rest = words(release.title);
  const phrases = [tk.full, tk.base, normalizeText(wanted.artist), ...splitArtists(wanted.artist)]
    .map((p) => p.split(' ').filter(Boolean))
    .sort((a, b) => b.length - a.length);
  for (const p of phrases) rest = removePhrase(rest, p);
  const text = ` ${rest.join(' ')} `;
  const strong = STRONG_VIDEO.exec(text);
  if (strong) return `"${strong[1]}" in name`;
  const weak = WEAK_VIDEO.exec(text);
  if (weak && detectFormat(text) === 'unknown') return `"${weak[1]}" in name and no audio format`;
  return null;
}

export function scoreRelease(release: Release, wanted: { artist: string; title: string }, prefs: ScorePrefs): ScoredRelease {
  const reasons: string[] = [];
  let rejection: string | null = null;
  const rel = words(release.title);
  const relNorm = ` ${rel.join(' ')} `;

  const tk = titleKeys(wanted.title);
  const fullWords = tk.full.split(' ').filter(Boolean);
  const baseWords = tk.base.split(' ').filter(Boolean);
  const titleOk = containsPhrase(rel, fullWords) || containsPhrase(rel, baseWords);
  if (!titleOk) rejection = 'Title not found in release name';

  const artists = splitArtists(wanted.artist);
  const primaryWords = primaryArtist(wanted.artist).split(' ');
  const primaryOk = containsAll(rel, primaryWords);
  const anyArtistOk = primaryOk || artists.some((a) => containsAll(rel, a.split(' ')));
  if (!rejection && !anyArtistOk) rejection = 'Artist not found in release name';

  if (!rejection && prefs.audioOnly) {
    const video = detectVideo(release, wanted);
    if (video) rejection = `Video release (${video}), audio only is on`;
  }

  if (!rejection) {
    const wantedVariants = new Set(tk.variants);
    const extra = VARIANT_WORDS.filter((v) => !wantedVariants.has(v) && relNorm.includes(` ${normalizeText(v)} `));
    // Words that are part of the artist/title themselves don't count ("Live" by Live).
    const ownWords = ` ${normalizeText(wanted.artist)} ${tk.full} `;
    const realExtra = extra.filter((v) => !ownWords.includes(` ${normalizeText(v)} `));
    if (realExtra.length) rejection = `Different version (${realExtra.join(', ')})`;
  }
  if (!rejection && BAD_PACKS.test(relNorm) && !BAD_PACKS.test(` ${normalizeText(wanted.title)} `)) {
    rejection = 'Looks like a compilation / pack';
  }
  const sizeMb = release.size / 1024 / 1024;
  if (!rejection && release.size > 0 && sizeMb > prefs.maxReleaseSizeMb) rejection = `Too large (${Math.round(sizeMb)} MB)`;
  if (!rejection && release.size > 0 && sizeMb < 1) rejection = 'Too small (< 1 MB)';
  if (!rejection && release.protocol === 'torrent' && (release.seeders ?? 0) < prefs.minSeeders) {
    rejection = `Not enough seeders (${release.seeders ?? 0})`;
  }

  let score = 100;
  const format = detectFormat(release.title);
  if (prefs.preferredFormat !== 'any') {
    if (format === prefs.preferredFormat) {
      score += 40;
      reasons.push(`Preferred format (${format})`);
    } else if (format !== 'unknown') {
      score -= 15;
      reasons.push(`Not preferred format (${format})`);
    }
  } else if (format === 'flac') {
    score += 10;
    reasons.push('Lossless');
  }
  if (/ (320|320kbps|v0) /.test(relNorm)) {
    score += 10;
    reasons.push('High bitrate MP3');
  }
  if (/ (128|128kbps|96kbps) /.test(relNorm)) {
    score -= 20;
    reasons.push('Low bitrate');
  }
  if (/ (web|webflac|itunes|amazon|deezer|qobuz|tidal) /.test(relNorm)) {
    score += 5;
    reasons.push('Web source');
  }
  if (primaryOk) score += 10;
  if (artists.length > 1 && artists.every((a) => containsAll(rel, a.split(' ')))) score += 5;

  // Prefer releases that are just "Artist - Title" (a single) over albums or packs containing it.
  const known = new Set([...words(wanted.artist), ...fullWords, ...baseWords]);
  const noise = new Set(['feat', 'ft', 'featuring', 'single', 'web', 'flac', 'mp3', '320', 'v0', 'cd', 'cdm', 'cds', 'and', 'x', 'with', 'explicit', 'clean', 'retail', '16bit', '24bit', '44', '1khz', '48khz', 'kbps', 'promo', 'ep']);
  const extraWords = rel.filter((w) => !known.has(w) && !noise.has(w) && !/^(19|20)\d{2}$/.test(w) && w.length > 1);
  if (/ single /.test(relNorm)) {
    score += 25;
    reasons.push('Single release');
  }
  const extraPenalty = Math.min(40, Math.max(0, extraWords.length - 2) * 4);
  if (extraPenalty) {
    score -= extraPenalty;
    reasons.push(`${extraWords.length} extra words in name`);
  }
  if (release.size > 0 && sizeMb >= 3 && sizeMb <= 200) score += 10;
  if (release.protocol === 'torrent' && release.seeders) {
    const bonus = Math.min(20, Math.round(Math.log2(release.seeders + 1) * 4));
    score += bonus;
  }
  if (rejection) reasons.unshift(rejection);
  return { ...release, score: Math.round(score), rejection, reasons, format };
}

/** Score, de-duplicate and sort: accepted first by score, rejected after. */
export function rankReleases(
  releases: Release[],
  wanted: { artist: string; title: string },
  prefs: ScorePrefs | ((r: Release) => ScorePrefs),
): ScoredRelease[] {
  const prefsFor = typeof prefs === 'function' ? prefs : () => prefs;
  const seen = new Set<string>();
  const unique: Release[] = [];
  for (const r of releases) {
    const key = `${r.protocol}|${normalizeText(r.title)}|${Math.round(r.size / 100_000)}`;
    if (seen.has(r.guid) || seen.has(key)) continue;
    seen.add(r.guid);
    seen.add(key);
    unique.push(r);
  }
  return unique
    .map((r) => scoreRelease(r, wanted, prefsFor(r)))
    .sort((a, b) => (a.rejection ? 1 : 0) - (b.rejection ? 1 : 0) || b.score - a.score);
}

/** Query strings sent to indexers for a song. */
export function buildQueries(artist: string, title: string): string[] {
  const t = normalizeText(cleanTitle(title));
  const base = titleKeys(title).base;
  const a = primaryArtist(artist);
  const queries = [`${a} ${t}`];
  if (base && base !== t) queries.push(`${a} ${base}`);
  return queries;
}
