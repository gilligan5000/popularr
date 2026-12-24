import type { ChartData, ChartDefinition, ChartEntry, ChartProvider } from './types.js';
import { REFRESH, decodeText, defaultFetchHtml, layoutChanged, type FetchHtml } from './common.js';
import { sleep } from '../util/http.js';
import { log } from '../log.js';

/**
 * Rolling Stone song lists. Rolling Stone no longer publishes weekly charts, but its ranked
 * song lists are plain server-rendered pages that embed the list data as JSON
 * (`var pmcGalleryExports = {...}`), 50 items per page.
 */
const BASE = 'https://www.rollingstone.com/music/music-lists/';

const LISTS: Record<string, ChartDefinition & { path: string }> = {
  'best-songs-of-all-time': {
    key: 'best-songs-of-all-time', path: 'best-songs-of-all-time-1224767/',
    name: 'The 500 Greatest Songs of All Time', category: 'All-time lists', kind: 'fixed',
    description: 'Ranked list, last revised in 2024. Ten pages, fetched one after another.',
  },
  'best-songs-21st-century': {
    key: 'best-songs-21st-century', path: 'best-songs-of-the-21st-century-1235410452/',
    name: 'The 250 Greatest Songs of the 21st Century So Far', category: 'All-time lists', kind: 'fixed',
    description: 'Ranked list published in 2025.',
  },
  'best-songs-2026': {
    key: 'best-songs-2026', path: 'best-songs-of-2026-1235657548/',
    name: 'The 100 Best Songs of 2026', category: 'Best of the year', kind: 'yearly',
  },
  'best-songs-2025': {
    key: 'best-songs-2025', path: 'best-songs-of-2025-1235468614/',
    name: 'The 100 Best Songs of 2025', category: 'Best of the year', kind: 'yearly',
  },
};

interface GalleryItem { positionDisplay?: number | string; position?: number; title?: string }
interface GalleryPage {
  gallery: GalleryItem[];
  galleryCount?: string | number;
  galleryTitle?: string;
  nextPageLink?: string;
  timestamp?: { datetime?: string };
}

const MARKER = 'var pmcGalleryExports = ';

/** Reads the embedded list JSON from one Rolling Stone list page. */
export function parseRollingStonePage(html: string): GalleryPage | null {
  const i = html.indexOf(MARKER);
  if (i < 0) return null;
  const start = i + MARKER.length;
  // The object ends at the first "};" that closes the statement; JSON.parse validates the guess.
  let end = html.indexOf('};', start);
  while (end > 0) {
    try {
      const obj = JSON.parse(html.slice(start, end + 1)) as GalleryPage;
      return Array.isArray(obj.gallery) ? obj : null;
    } catch {
      end = html.indexOf('};', end + 2);
    }
  }
  return null;
}

/** Splits an item title like "Harry Styles, ‘As It Was’" into artist and song. */
export function splitRollingStoneTitle(raw: string): { artist: string; title: string } | null {
  const t = decodeText(raw);
  // Usually "Artist, ‘Title’"; a few items miss the comma or use other quote marks.
  const m = /^(.+?),\s*([‘’'"“].*)$/.exec(t) ?? /^(.+?)\s+([‘“].*)$/.exec(t);
  if (!m) return null;
  const title = m[2]!
    .replace(/^[‘’'"“]/, '')
    .replace(/[\s‘]+$/, '') // stray opening quote at the end
    .replace(/[’'"”]$/, '')
    .trim();
  return title ? { artist: m[1]!.trim(), title } : null;
}

export function rollingStoneEntries(items: GalleryItem[]): ChartEntry[] {
  const out: ChartEntry[] = [];
  for (const it of items) {
    const split = it.title ? splitRollingStoneTitle(it.title) : null;
    const rank = Number(it.positionDisplay ?? (it.position ?? 0) + 1);
    if (split && Number.isFinite(rank) && rank > 0) out.push({ rank, ...split });
    else log.warn(`Rolling Stone: skipped list item #${rank} that is not in "Artist, 'Title'" form: ${decodeText(it.title ?? '')}`);
  }
  return out.sort((a, b) => a.rank - b.rank);
}

export class RollingStoneProvider implements ChartProvider {
  id = 'rollingstone';
  name = 'Rolling Stone';
  description = 'Ranked song lists from Rolling Stone (all-time and best-of-the-year). These lists do not change weekly.';
  allowCustomKey = false;

  constructor(
    private fetchHtml: FetchHtml = defaultFetchHtml,
    private pageDelayMs = 1500,
  ) {}

  async listCharts(): Promise<ChartDefinition[]> {
    return Object.values(LISTS).map(({ path: _path, ...d }) => ({
      ...d,
      ranked: true,
      defaultRefreshHours: d.kind === 'fixed' ? REFRESH.fixed : REFRESH.yearly,
    }));
  }

  chartMeta(key: string) {
    const list = LISTS[key];
    return list ? { kind: list.kind, ranked: true } : undefined;
  }

  async fetchChart(key: string): Promise<ChartData> {
    const list = LISTS[key];
    if (!list) throw new Error(`Unknown Rolling Stone list "${key}"`);
    let url: string | undefined = BASE + list.path;
    const items: GalleryItem[] = [];
    let first: GalleryPage | null = null;
    // Large lists are split over pages of 50; follow the "next page" link with a pause between pages.
    for (let page = 0; url && page < 12; page++) {
      if (page > 0) await sleep(this.pageDelayMs);
      const data = parseRollingStonePage(await this.fetchHtml(url));
      if (!data) {
        if (page === 0) throw layoutChanged('Rolling Stone', list.name);
        break;
      }
      first ??= data;
      items.push(...data.gallery);
      const total = Number(first.galleryCount ?? 0);
      if (total && items.length >= total) break;
      url = data.nextPageLink?.startsWith(BASE) ? data.nextPageLink : undefined;
    }
    const entries = rollingStoneEntries(items);
    if (!entries.length) throw layoutChanged('Rolling Stone', list.name);
    const total = Number(first?.galleryCount ?? 0);
    if (total && entries.length < total * 0.9) {
      throw new Error(`Rolling Stone returned ${entries.length} of ${total} songs for "${list.name}"; the page layout may have changed`);
    }
    const published = first?.timestamp?.datetime?.slice(0, 10);
    return {
      name: `Rolling Stone: ${list.name}`,
      chartDate: published && /^\d{4}-\d{2}-\d{2}$/.test(published) ? published : `${new Date().getFullYear()}-01-01`,
      entries,
    };
  }
}
