import * as cheerio from 'cheerio';
import type { ChartData, ChartDefinition, ChartEntry, ChartProvider } from './types.js';
import { BROWSER_UA, httpText } from '../util/http.js';
import { log } from '../log.js';

const BASE = 'https://www.billboard.com';

/** Song charts offered when the live category list cannot be fetched. */
export const BILLBOARD_FALLBACK_CATALOG: ChartDefinition[] = [
  { key: 'hot-100', name: 'Billboard Hot 100', category: 'Top Charts' },
  { key: 'billboard-global-200', name: 'Billboard Global 200', category: 'Top Charts' },
  { key: 'billboard-global-excl-us', name: 'Billboard Global Excl. US', category: 'Top Charts' },
  { key: 'streaming-songs', name: 'Streaming Songs', category: 'Top Charts' },
  { key: 'radio-songs', name: 'Radio Songs', category: 'Top Charts' },
  { key: 'digital-song-sales', name: 'Digital Song Sales', category: 'Top Charts' },
  { key: 'bubbling-under-hot-100-singles', name: 'Bubbling Under Hot 100', category: 'Top Charts' },
  { key: 'pop-songs', name: 'Pop Airplay', category: 'Pop' },
  { key: 'adult-pop-songs', name: 'Adult Pop Airplay', category: 'Pop' },
  { key: 'adult-contemporary', name: 'Adult Contemporary', category: 'Pop' },
  { key: 'country-songs', name: 'Hot Country Songs', category: 'Country' },
  { key: 'country-airplay', name: 'Country Airplay', category: 'Country' },
  { key: 'country-streaming-songs', name: 'Country Streaming Songs', category: 'Country' },
  { key: 'hot-rock-songs', name: 'Hot Rock Songs', category: 'Rock & Alternative' },
  { key: 'hot-alternative-songs', name: 'Hot Alternative Songs', category: 'Rock & Alternative' },
  { key: 'rock-songs', name: 'Hot Rock & Alternative Songs', category: 'Rock & Alternative' },
  { key: 'alternative-airplay', name: 'Alternative Airplay', category: 'Rock & Alternative' },
  { key: 'r-b-hip-hop-songs', name: 'Hot R&B/Hip-Hop Songs', category: 'R&B/Hip-Hop' },
  { key: 'hot-rap-tracks', name: 'Hot Rap Songs', category: 'R&B/Hip-Hop' },
  { key: 'latin-songs', name: 'Hot Latin Songs', category: 'Latin' },
  { key: 'dance-electronic-songs', name: 'Hot Dance/Electronic Songs', category: 'Dance/Electronic' },
  { key: 'christian-songs', name: 'Hot Christian Songs', category: 'Christian' },
  { key: 'hot-holiday-songs', name: 'Holiday 100', category: 'Holiday' },
];

/** Names that indicate a chart of albums, artists or credits rather than songs. */
const NON_SONG = /\b(albums?|artists?|producers?|songwriters?|imprints?|labels?|greatest|year-end|decade|vinyl|lyricfind|catalog|cast|soundtracks?|social|emerging)\b/i;

const NON_SONG_KEYS = new Set(['billboard-200', 'artist-100', 'emerging-artists', 'year-end', 'decade-end']);

function int(text: string | undefined): number | null {
  const n = Number.parseInt((text ?? '').trim(), 10);
  return Number.isFinite(n) ? n : null;
}

function clean(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

export function parseChartDate(html: string): string | null {
  const m = html.match(/Week of ([A-Za-z]+) (\d{1,2}), (\d{4})/);
  if (m) {
    const month = MONTHS.indexOf(m[1].toLowerCase());
    if (month >= 0) return `${m[3]}-${String(month + 1).padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  }
  const iso = html.match(/data-date="(\d{4}-\d{2}-\d{2})"/);
  return iso ? iso[1] : null;
}

/** Parse a billboard.com chart page (e.g. /charts/hot-100/). */
export function parseBillboardChart(html: string, fallbackName = 'Billboard chart'): ChartData {
  const $ = cheerio.load(html);
  const entries: ChartEntry[] = [];
  $('.o-chart-results-list-row-container').each((_, el) => {
    const row = $(el).find('ul.o-chart-results-list-row').first();
    const rank = int(row.find('li.o-chart-results-list__item span.c-label').first().text());
    const titleEl = row.find('h3#title-of-a-story').first();
    const title = clean(titleEl.text());
    const artist = clean(titleEl.nextAll('span.c-label').first().text());
    if (!rank || !title) return;
    const img = row.find('img.c-lazy-image__img').first();
    const src = img.attr('data-lazy-src') || img.attr('src') || '';
    const imageUrl = /lazyload-fallback|^data:/.test(src) || !src ? undefined : src;
    // Stats appear as "LW" / "PEAK" / "WEEKS ON CHART" labels followed by a value list.
    const stats: Record<string, number | null> = {};
    row.find('span').each((__, s) => {
      const label = clean($(s).text()).toUpperCase();
      if (label === 'LW' || label === 'PEAK' || label === 'WEEKS ON CHART' || label === 'WEEKS') {
        if (label in stats) return;
        stats[label] = int($(s).next('ul').find('span').first().text());
      }
    });
    entries.push({
      rank,
      title,
      artist: artist || 'Unknown Artist',
      imageUrl,
      lastWeek: stats.LW ?? null,
      peak: stats.PEAK ?? null,
      weeksOnChart: stats['WEEKS ON CHART'] ?? stats.WEEKS ?? null,
    });
  });
  const ogTitle = $('meta[property="og:title"]').attr('content');
  const name = clean((ogTitle ?? fallbackName).replace(/[™®]/g, ''));
  return {
    name,
    chartDate: parseChartDate(html) ?? new Date().toISOString().slice(0, 10),
    entries: entries.sort((a, b) => a.rank - b.rank),
  };
}

/** Parse the chart navigation on /charts/genre/top-charts/ into song charts grouped by genre. */
export function parseBillboardCatalog(html: string): ChartDefinition[] {
  const $ = cheerio.load(html);
  const seen = new Set<string>();
  const result: ChartDefinition[] = [];
  $('h3[id^="charts-menu-item-"]').each((_, h) => {
    const category = clean($(h).children('a').first().text() || $(h).text().split('\n')[0]);
    const panel = $(h).nextAll('ul').first();
    panel.find('a[href*="/charts/"]').each((__, a) => {
      const href = $(a).attr('href') ?? '';
      const m = href.match(/\/charts\/([a-z0-9-]+)\/?$/);
      const name = clean($(a).text());
      if (!m || m[1] === 'genre' || !name || NON_SONG.test(name) || NON_SONG_KEYS.has(m[1])) return;
      if (seen.has(m[1])) return;
      seen.add(m[1]);
      result.push({ key: m[1], name, category: category || 'Other' });
    });
  });
  return result;
}

let catalogCache: { at: number; charts: ChartDefinition[] } | null = null;

export class BillboardProvider implements ChartProvider {
  id = 'billboard';
  name = 'Billboard';
  description = 'Weekly charts from billboard.com (Hot 100, Global 200 and the genre categories).';
  allowCustomKey = true;
  customKeyHint = 'Chart slug from the billboard.com URL, e.g. "hot-100" or "country-songs"';

  constructor(private fetchHtml: (url: string) => Promise<string> = (url) =>
    httpText(url, { headers: { 'User-Agent': BROWSER_UA, Accept: 'text/html' }, timeoutMs: 30000 })) {}

  async listCharts(): Promise<ChartDefinition[]> {
    if (catalogCache && Date.now() - catalogCache.at < 12 * 3600_000) return catalogCache.charts;
    try {
      const html = await this.fetchHtml(`${BASE}/charts/genre/top-charts/`);
      const live = parseBillboardCatalog(html);
      if (live.length < 5) throw new Error(`only ${live.length} charts found`);
      // Keep the curated "Top Charts" first, then everything discovered live.
      const merged = [...BILLBOARD_FALLBACK_CATALOG.filter((c) => c.category === 'Top Charts')];
      for (const c of live) if (!merged.some((m) => m.key === c.key)) merged.push(c);
      catalogCache = { at: Date.now(), charts: merged };
      return merged;
    } catch (err) {
      log.warn(`Billboard category list unavailable, using built-in list: ${(err as Error).message}`);
      return BILLBOARD_FALLBACK_CATALOG;
    }
  }

  async fetchChart(key: string): Promise<ChartData> {
    if (!/^[a-z0-9-]+$/.test(key)) throw new Error('Invalid Billboard chart key');
    const html = await this.fetchHtml(`${BASE}/charts/${key}/`);
    const data = parseBillboardChart(html, key);
    if (data.entries.length === 0) throw new Error(`No chart entries found on billboard.com/charts/${key} (layout changed or not a song chart?)`);
    return data;
  }
}
