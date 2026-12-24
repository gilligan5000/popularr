/**
 * Artist / title normalisation used for library matching, release scoring and track identity.
 */

/** Words that mark a different recording when present in a candidate but not in the wanted title. */
export const VARIANT_WORDS = [
  'remix', 'rmx', 'live', 'instrumental', 'karaoke', 'acoustic', 'acapella', 'a cappella',
  'cover', 'tribute', 'sped up', 'slowed', 'nightcore', 'reverb', '8d', 'demo', 'mix cut',
  'piano version', 'orchestral', 'lullaby',
];

/** Parenthetical / suffix fragments that never change which recording it is. */
const NOISE =
  /\b(remaster(?:ed)?(?:\s+\d{4})?|\d{4}\s+remaster(?:ed)?|explicit|clean|radio edit|single version|album version|original mix|original version|edit|mono|stereo|bonus track|deluxe(?: edition)?|from [^)\]]*|feat\.?[^)\]]*|ft\.?[^)\]]*|featuring[^)\]]*|with [^)\]]*|prod\.?[^)\]]*)\b/i;

const ARTIST_SPLIT =
  /\s*(?:\bfeaturing\b|\bfeat\.?|\bft\.?(?=\s)|\bwith\b|\bx\b|&|\band\b|,|\+|\bvs\.?|\/|;)\s*/i;

/** Lowercase, strip diacritics and punctuation, collapse whitespace. */
export function normalizeText(input: string): string {
  return input
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[\u2019'`\u00b4]/g, '')
    .replace(/\$/g, 's')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function stripLeadingThe(s: string): string {
  return s.startsWith('the ') && s.length > 6 ? s.slice(4) : s;
}

/** Removes noise like "(feat. X)", "- Remastered 2011", "[Explicit]" but keeps meaningful parentheticals. */
export function cleanTitle(title: string): string {
  let t = title.replace(/[\u2010-\u2015]/g, '-');
  // Bracketed parts that are noise are removed entirely.
  t = t.replace(/[([{]([^)\]}]*)[)\]}]/g, (whole, inner: string) => (NOISE.test(inner.trim()) ? ' ' : whole));
  // " - Remastered 2009", " - Radio Edit", " - From "Film""
  t = t.replace(/\s+-\s+(.*)$/, (whole, rest: string) => (NOISE.test(rest) ? '' : whole));
  // Trailing "feat. X" outside parentheses
  t = t.replace(/\s+(?:feat\.?|ft\.|featuring)\s+.*$/i, '');
  return t.replace(/\s+/g, ' ').trim();
}

/** Full title key (noise removed) and base key (all parentheticals removed). */
export function titleKeys(title: string): { full: string; base: string; variants: string[] } {
  const cleaned = cleanTitle(title);
  const full = normalizeText(cleaned);
  const base = normalizeText(cleaned.replace(/[([{][^)\]}]*[)\]}]/g, ' ').replace(/\s+-\s+.*$/, '')) || full;
  return { full, base, variants: variantWords(title) };
}

export function variantWords(text: string): string[] {
  const n = ` ${normalizeText(text)} `;
  return VARIANT_WORDS.filter((w) => n.includes(` ${normalizeText(w)} `));
}

/** Split "A Featuring B & C" -> ["a", "b", "c"] (normalised, leading "the" removed). */
export function splitArtists(artist: string): string[] {
  const parts = artist
    .split(ARTIST_SPLIT)
    .map((p) => stripLeadingThe(normalizeText(p)))
    .filter((p) => p.length > 0);
  return [...new Set(parts)];
}

export function primaryArtist(artist: string): string {
  return splitArtists(artist)[0] ?? stripLeadingThe(normalizeText(artist));
}

/** Stable identity of a song across charts and refreshes. */
export function trackKey(artist: string, title: string): string {
  return `${primaryArtist(artist)}|${titleKeys(title).full}`;
}

function containsWords(haystack: string, needle: string): boolean {
  return needle.length > 0 && ` ${haystack} `.includes(` ${needle} `);
}

/** Does any of the candidate artist strings refer to the wanted artist? */
export function artistMatches(wanted: string, candidates: Array<string | null | undefined>): boolean {
  const wantedFull = stripLeadingThe(normalizeText(wanted));
  const wantedParts = splitArtists(wanted);
  for (const cand of candidates) {
    if (!cand) continue;
    const candFull = stripLeadingThe(normalizeText(cand));
    if (!candFull) continue;
    if (candFull === wantedFull) return true;
    const candParts = splitArtists(cand);
    if (wantedParts.some((w) => candParts.includes(w))) return true;
    // "Simon and Garfunkel" style names that the splitter tears apart
    if (wantedFull.length >= 4 && containsWords(candFull, wantedFull)) return true;
    if (candFull.length >= 4 && containsWords(wantedFull, candFull)) return true;
  }
  return false;
}

/** Does a candidate title refer to the same recording as the wanted title? */
export function titleMatches(wanted: string, candidate: string): boolean {
  const w = titleKeys(wanted);
  const c = titleKeys(candidate);
  if (!w.full || !c.full) return false;
  // A remix/live/karaoke version is not the wanted song unless the chart asks for it.
  const extra = c.variants.filter((v) => !w.variants.includes(v));
  if (extra.length > 0) return false;
  if (w.full === c.full) return true;
  if (w.base === c.base && w.base.length >= 2) return true;
  if (w.full === c.base || w.base === c.full) return true;
  return false;
}

/** Parse "01 - Artist - Title.mp3" / "Artist - Title.flac" / folder structure into artist + title. */
export function parseFromPath(filePath: string): { artist?: string; title?: string; album?: string } {
  const segments = filePath.split(/[\\/]/).filter(Boolean);
  const file = segments[segments.length - 1] ?? '';
  const stem = file.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/_/g, ' ');
  const withoutTrackNo = stem.replace(/^\s*(?:\d{1,2}[-.]?)?\d{1,3}\s*[-.)]?\s+/, '');
  const parts = withoutTrackNo.split(/\s+-\s+/).map((s) => s.trim()).filter(Boolean);
  const parentArtist = segments.length >= 3 ? segments[segments.length - 3] : undefined;
  const parentAlbum = segments.length >= 2 ? segments[segments.length - 2] : undefined;
  if (parts.length >= 2) {
    return { artist: parts[0], title: parts.slice(1).join(' - '), album: parentAlbum };
  }
  return { artist: parentArtist, title: parts[0] ?? withoutTrackNo, album: parentAlbum };
}
