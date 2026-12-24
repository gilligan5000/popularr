import * as cheerio from 'cheerio';
import type { ChartData, ChartDefinition, ChartEntry, ChartProvider } from './types.js';
import { REFRESH, decodeText, defaultFetchHtml, layoutChanged, stripQuotes, today, type FetchHtml } from './common.js';

/**
 * Pitchfork song lists.
 * - "Best New Tracks" is a server-rendered grid of the latest picks (newest first, not ranked).
 * - Year-end lists embed the article body as JSON (`window.__PRELOADED_STATE__`), where each entry is
 *   a "N." heading followed by an h2 like `Artist: "Title" [ft. Guest]`.
 */
const BASE = 'https://pitchfork.com';

type ListDef = ChartDefinition & { path: string; type: 'tracks' | 'article' };

const LISTS: Record<string, ListDef> = {
  'best-new-tracks': {
    key: 'best-new-tracks', path: '/reviews/best/tracks/', type: 'tracks', kind: 'rolling', ranked: false,
    name: 'Best New Tracks', category: 'Latest picks',
    description: 'The latest tracks Pitchfork picked as Best New Track, newest first (not a ranking).',
  },
  'best-songs-2026': {
    key: 'best-songs-2026', path: '/story/best-songs-2026/', type: 'article', kind: 'yearly',
    name: 'The 100 Best Songs of 2026', category: 'Best of the year',
  },
  'best-songs-2025': {
    key: 'best-songs-2025', path: '/features/lists-and-guides/best-songs-2025/', type: 'article', kind: 'yearly',
    name: 'The 100 Best Songs of 2025', category: 'Best of the year',
  },
  'best-songs-2020s-so-far': {
    key: 'best-songs-2020s-so-far', path: '/features/lists-and-guides/the-100-best-songs-of-the-2020s-so-far/', type: 'article', kind: 'fixed',
    name: 'The 100 Best Songs of the 2020s So Far', category: 'Decade lists',
    description: 'Ranked list published in 2024.',
  },
};

/** Parses `Artist: "Title" [ft. Guest] (2023)` into artist and title; the guest joins the artist credit. */
export function splitPitchforkHeading(raw: string): { artist: string; title: string } | null {
  const t = decodeText(raw);
  // Artist: "Title" (Version note) [ft. Guest] (Year) -- everything after the title is optional.
  const m = /^(.+?):\s*(["“].+?["”])\s*(\((?!\d{4}\))[^)]*\))?\s*(?:\[(?:ft\.|feat\.|featuring)\s*(.+?)\])?\s*(?:\(\d{4}\))?\s*$/i.exec(t);
  if (!m) return null;
  const title = [stripQuotes(m[2]!), m[3]].filter(Boolean).join(' ');
  if (!title) return null;
  const artist = m[1]!.trim().replace(/\s+\/\s+/g, ' & ');
  return { artist: m[4] ? `${artist} feat. ${m[4].trim()}` : artist, title };
}

/** "Best New Tracks" grid: title in the item headline, artist in the sub-headline. */
export function parsePitchforkTracks(html: string): ChartEntry[] {
  const $ = cheerio.load(html);
  const out: ChartEntry[] = [];
  $('.summary-item').each((_, el) => {
    const title = stripQuotes(decodeText($(el).find('.summary-item__hed').first().text()));
    const artist = decodeText($(el).find('.summary-item__sub-hed').first().text()).replace(/\s+\/\s+/g, ' & ');
    if (title && artist) out.push({ rank: out.length + 1, artist, title });
  });
  return out;
}

type JsonMl = string | [string, ...unknown[]];

function mlText(node: unknown): string {
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.slice(1).filter((x) => typeof x === 'string' || Array.isArray(x)).map(mlText).join('');
  return '';
}

const STATE_MARKER = 'window.__PRELOADED_STATE__';

/** Year-end list articles: reads ranked entries from the embedded article body. */
export function parsePitchforkArticle(html: string): ChartEntry[] {
  const i = html.indexOf(STATE_MARKER);
  if (i < 0) return [];
  const close = html.indexOf('</script>', i);
  const script = html.slice(i, close < 0 ? undefined : close);
  const start = script.indexOf('{');
  let state: unknown;
  try {
    state = JSON.parse(script.slice(start, script.lastIndexOf('}') + 1));
  } catch {
    return [];
  }
  const body = (state as { transformed?: { article?: { body?: JsonMl[] } } }).transformed?.article?.body;
  if (!Array.isArray(body)) return [];
  const out: ChartEntry[] = [];
  let rank: number | null = null;
  for (const node of body) {
    if (!Array.isArray(node)) continue;
    const attrs = node[1] as { class?: string } | undefined;
    if (node[0] === 'div' && attrs && typeof attrs === 'object' && String(attrs.class ?? '').includes('heading')) {
      const m = /^(\d+)\.$/.exec(mlText(node).trim());
      rank = m ? Number(m[1]) : rank;
    } else if (node[0] === 'h2' && rank !== null) {
      const split = splitPitchforkHeading(mlText(node));
      if (split) out.push({ rank, ...split });
      rank = null;
    }
  }
  return out.sort((a, b) => a.rank - b.rank);
}

export class PitchforkProvider implements ChartProvider {
  id = 'pitchfork';
  name = 'Pitchfork';
  description = 'Pitchfork Best New Tracks and ranked best-of lists. Only Best New Tracks changes regularly.';
  allowCustomKey = false;

  constructor(private fetchHtml: FetchHtml = defaultFetchHtml) {}

  async listCharts(): Promise<ChartDefinition[]> {
    return Object.values(LISTS).map(({ path: _p, type: _t, ...d }) => ({
      ...d,
      ranked: d.ranked ?? true,
      defaultRefreshHours: d.kind === 'rolling' ? REFRESH.rolling : d.kind === 'fixed' ? REFRESH.fixed : REFRESH.yearly,
    }));
  }

  chartMeta(key: string) {
    const list = LISTS[key];
    return list ? { kind: list.kind, ranked: list.ranked ?? true } : undefined;
  }

  async fetchChart(key: string): Promise<ChartData> {
    const list = LISTS[key];
    if (!list) throw new Error(`Unknown Pitchfork list "${key}"`);
    const html = await this.fetchHtml(BASE + list.path);
    const entries = list.type === 'tracks' ? parsePitchforkTracks(html) : parsePitchforkArticle(html);
    if (!entries.length) throw layoutChanged('Pitchfork', list.name);
    const expected = Number(/^The (\d+) /.exec(list.name)?.[1] ?? 0);
    if (expected && entries.length < expected * 0.9) {
      throw new Error(`Pitchfork returned ${entries.length} of ${expected} songs for "${list.name}"; the page layout may have changed`);
    }
    // Ranked lists keep a stable date so refreshes do not pile up identical history snapshots.
    const year = /\b(20\d\d)\b/.exec(list.name)?.[1];
    return {
      name: `Pitchfork: ${list.name}`,
      chartDate: list.type === 'tracks' ? today() : `${year ?? '2024'}-12-01`,
      entries,
    };
  }
}
