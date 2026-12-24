import * as cheerio from 'cheerio';
import type { ChartData, ChartDefinition, ChartEntry, ChartProvider } from './types.js';
import { PageCache, REFRESH, decodeText, defaultFetchHtml, layoutChanged, type FetchHtml } from './common.js';

/**
 * GRAMMY nominees and winners for song categories, read from grammy.com's yearly awards page.
 * That page has one table with every category: before the ceremony it lists all nominees (column
 * "Nominee"), afterwards only the winners (column "Winner"). All Grammy charts share the same two
 * pages (the awards index and the yearly page), cached for a few hours, so refreshing many
 * categories costs two requests.
 */
const BASE = 'https://www.grammy.com';

/** Song (not album) categories, by grammy.com slug. */
const SONG_CATEGORIES: Array<[slug: string, name: string, group: string]> = [
  ['record-of-the-year', 'Record Of The Year', 'General field'],
  ['song-of-the-year', 'Song Of The Year', 'General field'],
  ['best-pop-solo-performance', 'Best Pop Solo Performance', 'Pop & dance'],
  ['best-pop-duo-group-performance', 'Best Pop Duo/Group Performance', 'Pop & dance'],
  ['best-asian-pop-music-performance', 'Best Asian Pop Music Performance', 'Pop & dance'],
  ['best-traditional-pop-vocal-performance', 'Best Traditional Pop Vocal Performance', 'Pop & dance'],
  ['best-dance-electronic-recording', 'Best Dance/Electronic Recording', 'Pop & dance'],
  ['best-dance-pop-recording', 'Best Dance Pop Recording', 'Pop & dance'],
  ['best-rock-performance', 'Best Rock Performance', 'Rock & alternative'],
  ['best-metal-performance', 'Best Metal Performance', 'Rock & alternative'],
  ['best-rock-song', 'Best Rock Song', 'Rock & alternative'],
  ['best-alternative-music-performance', 'Best Alternative Music Performance', 'Rock & alternative'],
  ['best-rb-solo-performance', 'Best R&B Solo Performance', 'R&B & rap'],
  ['best-rb-collaboration-or-duo-group-performance', 'Best R&B Collaboration or Duo/Group Performance', 'R&B & rap'],
  ['best-traditional-rb-performance', 'Best Traditional R&B Performance', 'R&B & rap'],
  ['best-rb-song', 'Best R&B Song', 'R&B & rap'],
  ['best-rap-performance', 'Best Rap Performance', 'R&B & rap'],
  ['best-melodic-rap-performance', 'Best Melodic Rap Performance', 'R&B & rap'],
  ['best-rap-song', 'Best Rap Song', 'R&B & rap'],
  ['best-jazz-performance', 'Best Jazz Performance', 'Jazz, country & roots'],
  ['best-country-solo-performance', 'Best Country Solo Performance', 'Jazz, country & roots'],
  ['best-country-duo-group-performance', 'Best Country Duo/Group Performance', 'Jazz, country & roots'],
  ['best-country-song', 'Best Country Song', 'Jazz, country & roots'],
  ['best-american-roots-performance', 'Best American Roots Performance', 'Jazz, country & roots'],
  ['best-americana-performance', 'Best Americana Performance', 'Jazz, country & roots'],
  ['best-american-roots-song', 'Best American Roots Song', 'Jazz, country & roots'],
  ['best-gospel-performance-song', 'Best Gospel Performance/Song', 'Gospel, Latin & global'],
  ['best-contemporary-christian-music-performance-song', 'Best Contemporary Christian Music Performance/Song', 'Gospel, Latin & global'],
  ['best-latin-song', 'Best Latin Song', 'Gospel, Latin & global'],
  ['best-global-music-performance', 'Best Global Music Performance', 'Gospel, Latin & global'],
  ['best-african-music-performance', 'Best African Music Performance', 'Gospel, Latin & global'],
  ['best-song-written-for-visual-media', 'Best Song Written For Visual Media', 'Gospel, Latin & global'],
];
const SONG_SLUGS = new Set(SONG_CATEGORIES.map(([s]) => s));
const ALL_NOMINEES = 'all-song-nominees';
const LATEST_WINNERS = 'latest-song-winners';

export interface GrammyRow { slug: string; category: string; artist: string; title: string }
export interface GrammyTable { mode: 'nominees' | 'winners'; rows: GrammyRow[] }

/**
 * Turns the nominee cell into a performer credit. Song categories credit songwriters, with the
 * performer in brackets at the end: "A, B & C, songwriters (Performer)".
 */
export function grammyArtist(raw: string): string {
  let s = decodeText(raw);
  if (/\bsongwriters?\b/i.test(s)) {
    const m = /\(([^()]+)\)\s*$/.exec(s);
    s = m ? m[1]! : s.split(';')[0]!;
  } else if (s.includes(';')) {
    s = s.split(';')[0]!;
  }
  // "Busta Rhymes (& J Dilla Featuring D'Angelo)" -> "Busta Rhymes & J Dilla Featuring D'Angelo"
  s = s.replace(/\s*\(\s*(&|and |with |featuring )([^()]*)\)/gi, (_m, j: string, rest: string) => ` ${j.trim()} ${rest.trim()}`);
  s = s.replace(/,\s*\(([^()]+)\)\s*$/, ' & $1'); // "Fred again.., (Jamie T)"
  return s.replace(/\s+/g, ' ').replace(/[,;\s]+$/, '').trim();
}

export function grammyTitle(raw: string): string {
  return decodeText(raw).replace(/\s*\[From [^\]]*\]\s*$/i, '').trim();
}

/** Parses the nominations/winners table of a yearly awards page. */
export function parseGrammyTable(html: string): GrammyTable | null {
  const $ = cheerio.load(html);
  const table = $('#nominations-table');
  if (!table.length) return null;
  const heads = table.find('thead th').map((_, th) => $(th).text().trim().toLowerCase()).get();
  const catIdx = heads.indexOf('category');
  const whoIdx = heads.findIndex((h) => h === 'nominee' || h === 'winner');
  const titleIdx = heads.indexOf('title');
  if (catIdx < 0 || whoIdx < 0 || titleIdx < 0) return null;
  const rows: GrammyRow[] = [];
  table.find('tbody tr').each((_, tr) => {
    const tds = $(tr).children('td');
    const catCell = tds.eq(catIdx);
    const href = catCell.find('a').attr('href') ?? '';
    const slug = /\/awards\/categories\/([a-z0-9-]+)\//.exec(href)?.[1] ?? '';
    const who = tds.eq(whoIdx);
    const span = who.find('span').first();
    const firstLine = (span.length ? span.html() ?? '' : who.html() ?? '').split(/<br\s*\/?>/i)[0] ?? '';
    const artist = grammyArtist(firstLine.replace(/<[^>]+>/g, ''));
    const title = grammyTitle(tds.eq(titleIdx).text());
    if (slug && artist && title) rows.push({ slug, category: decodeText(catCell.text()), artist, title });
  });
  return { mode: heads[whoIdx] === 'winner' ? 'winners' : 'nominees', rows };
}

/** Finds the yearly awards pages linked from the awards index, newest (highest number) first. */
export function findGrammyYearPages(html: string): Array<{ edition: number; year: number; url: string }> {
  const seen = new Map<number, string>();
  for (const m of html.matchAll(/(?:https:\/\/www\.grammy\.com)?\/awards\/((\d+)(?:st|nd|rd|th)-annual-grammy-awards(?:-\d{4})?)\/?["']/g)) {
    const n = Number(m[2]);
    if (!seen.has(n)) seen.set(n, `${BASE}/awards/${m[1]}/`);
  }
  // The 1st awards were held in 1959, so edition N is the ceremony of year 1958 + N.
  return [...seen.entries()].sort((a, b) => b[0] - a[0]).map(([edition, url]) => ({ edition, year: 1958 + edition, url }));
}

export class GrammyProvider implements ChartProvider {
  id = 'grammy';
  name = 'GRAMMY Awards';
  description = 'Nominees and winners in GRAMMY song categories from grammy.com. Updated once a year; nominees are listed in page order, not ranked.';
  allowCustomKey = false;
  private cache: PageCache;

  constructor(fetchHtml: FetchHtml = defaultFetchHtml) {
    this.cache = new PageCache(fetchHtml, 6 * 3600_000);
  }

  async listCharts(): Promise<ChartDefinition[]> {
    const common = { kind: 'yearly' as const, ranked: false, defaultRefreshHours: REFRESH.yearly };
    return [
      { key: ALL_NOMINEES, name: 'Current nominees: all song categories', category: 'Combined lists', ...common,
        description: 'Every nominated song in the categories below for the upcoming (or latest) GRAMMY Awards. After the ceremony grammy.com lists only the winners.' },
      { key: LATEST_WINNERS, name: 'Latest winners: song categories', category: 'Combined lists', ...common,
        description: 'The winning song in each song category at the most recent ceremony.' },
      ...SONG_CATEGORIES.map(([slug, name, group]) => ({ key: slug, name: `Nominees: ${name}`, category: group, ...common })),
    ];
  }

  chartMeta() {
    return { kind: 'yearly' as const, ranked: false };
  }

  private async yearPage(which: 'current' | 'winners'): Promise<{ year: number; table: GrammyTable }> {
    const pages = findGrammyYearPages(await this.cache.get(`${BASE}/awards/`));
    if (!pages.length) throw new Error('Could not find the yearly awards page on grammy.com; the site layout may have changed');
    const current = pages[0]!;
    const table = parseGrammyTable(await this.cache.get(current.url));
    if (!table) throw layoutChanged('GRAMMY', `${current.year} awards`);
    if (which === 'current' || table.mode === 'winners') return { year: current.year, table };
    const prev = pages.find((p) => p.edition === current.edition - 1);
    if (!prev) throw new Error('Could not find the previous GRAMMY awards page on grammy.com');
    const prevTable = parseGrammyTable(await this.cache.get(prev.url));
    if (!prevTable) throw layoutChanged('GRAMMY', `${prev.year} awards`);
    return { year: prev.year, table: prevTable };
  }

  async fetchChart(key: string): Promise<ChartData> {
    if (key !== ALL_NOMINEES && key !== LATEST_WINNERS && !SONG_SLUGS.has(key)) throw new Error(`Unknown GRAMMY list "${key}"`);
    const { year, table } = await this.yearPage(key === LATEST_WINNERS ? 'winners' : 'current');
    const rows = table.rows.filter((r) => (SONG_SLUGS.has(key) ? r.slug === key : SONG_SLUGS.has(r.slug)));
    if (!rows.length) throw layoutChanged('GRAMMY', key);
    const label = key === ALL_NOMINEES ? 'all song categories' : key === LATEST_WINNERS ? 'song category winners' : rows[0]!.category;
    const entries: ChartEntry[] = rows.map((r, i) => ({ rank: i + 1, artist: r.artist, title: r.title }));
    const what = table.mode === 'winners' ? 'Winners' : 'Nominees';
    return {
      name: key === LATEST_WINNERS ? `${year} GRAMMY winners: song categories` : `${year} GRAMMY ${what}: ${label}`,
      chartDate: `${year}-${table.mode === 'winners' ? '02' : '01'}-01`,
      entries,
    };
  }
}
