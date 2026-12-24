import { describe, expect, it } from 'vitest';
import {
  RollingStoneProvider, parseRollingStonePage, splitRollingStoneTitle,
} from '../src/charts/rollingstone.js';
import { PitchforkProvider, parsePitchforkArticle, parsePitchforkTracks, splitPitchforkHeading } from '../src/charts/pitchfork.js';
import { GrammyProvider, findGrammyYearPages, grammyArtist, parseGrammyTable } from '../src/charts/grammy.js';

// Small synthetic pages that mimic the structure of each site (not copies of real pages).

const rsPage = (items: Array<[number, string]>, next = '', count = items.length) => `<html><script>
var pmcGalleryExports = ${JSON.stringify({
  gallery: items.map(([positionDisplay, title]) => ({ positionDisplay, title })),
  galleryCount: String(count),
  nextPageLink: next,
  timestamp: { datetime: '2026-12-03T09:00:04-05:00' },
})};
var other = {"a":1};</script></html>`;

describe('Rolling Stone lists', () => {
  it('splits "Artist, ‘Title’" and decodes entities', () => {
    expect(splitRollingStoneTitle('Harry Styles,\u00a0&#8216;As It Was&#8217;')).toEqual({ artist: 'Harry Styles', title: 'As It Was' });
    expect(splitRollingStoneTitle('Migos feat. Lil Uzi Vert, ‘Bad and Boujee’')).toEqual({ artist: 'Migos feat. Lil Uzi Vert', title: 'Bad and Boujee' });
    expect(splitRollingStoneTitle('Simon &amp; Garfunkel, &#8216;America&#8217;')).toEqual({ artist: 'Simon & Garfunkel', title: 'America' });
    expect(splitRollingStoneTitle('No quotes here')).toBeNull();
  });

  it('reads the embedded list JSON', () => {
    const d = parseRollingStonePage(rsPage([[2, 'B, ‘Two’'], [1, 'A, ‘One’']]));
    expect(d?.gallery).toHaveLength(2);
    expect(parseRollingStonePage('<html>no data</html>')).toBeNull();
  });

  it('follows pages, sorts by rank and uses the publish date', async () => {
    const base = 'https://www.rollingstone.com/music/music-lists/';
    const pages: Record<string, string> = {
      [`${base}best-songs-of-2026-1235657548/`]: rsPage([[4, 'D, ‘Four’'], [3, 'C, ‘Three’']], `${base}best-songs-of-2026-1235657548/c-2`, 4),
      [`${base}best-songs-of-2026-1235657548/c-2`]: rsPage([[2, 'B, ‘Two’'], [1, 'A, ‘One’']], '', 4),
    };
    const fetched: string[] = [];
    const p = new RollingStoneProvider(async (u) => { fetched.push(u); return pages[u]!; }, 0);
    const c = await p.fetchChart('best-songs-2026');
    expect(fetched).toHaveLength(2);
    expect(c.chartDate).toBe('2026-12-03');
    expect(c.entries.map((e) => [e.rank, e.artist, e.title])).toEqual([[1, 'A', 'One'], [2, 'B', 'Two'], [3, 'C', 'Three'], [4, 'D', 'Four']]);
  });

  it('reports a layout change instead of returning an empty list', async () => {
    const p = new RollingStoneProvider(async () => '<html>redesigned</html>', 0);
    await expect(p.fetchChart('best-songs-2025')).rejects.toThrow(/layout may have changed/);
    await expect(p.fetchChart('not-a-list')).rejects.toThrow(/Unknown/);
  });

  it('marks presets as fixed or yearly with long refresh intervals', async () => {
    const defs = await new RollingStoneProvider().listCharts();
    expect(defs.find((d) => d.key === 'best-songs-of-all-time')).toMatchObject({ kind: 'fixed', ranked: true, defaultRefreshHours: 720 });
    expect(defs.find((d) => d.key === 'best-songs-2026')).toMatchObject({ kind: 'yearly', defaultRefreshHours: 168 });
  });
});

describe('Pitchfork lists', () => {
  it('parses list headings with featured artists, versions and years', () => {
    expect(splitPitchforkHeading('Tinashe: “Melatonin”')).toEqual({ artist: 'Tinashe', title: 'Melatonin' });
    expect(splitPitchforkHeading('Belly Gang Kushington: "WTF GOIN" [ft. 21 Savage]')).toEqual({ artist: 'Belly Gang Kushington feat. 21 Savage', title: 'WTF GOIN' });
    expect(splitPitchforkHeading('Eliana Glass: “On the Way Down” (E at Home Version)')).toEqual({ artist: 'Eliana Glass', title: 'On the Way Down (E at Home Version)' });
    expect(splitPitchforkHeading('Lana Del Rey: “A&amp;W” (2023)')).toEqual({ artist: 'Lana Del Rey', title: 'A&W' });
    expect(splitPitchforkHeading('300SkullsAndCounting / Jenny Sparks: "The Ballad"')).toEqual({ artist: '300SkullsAndCounting & Jenny Sparks', title: 'The Ballad' });
  });

  it('reads ranked entries from the embedded article body', () => {
    const body = [
      ['div', { class: 'heading-h3' }, '2.'], ['h2', 'Cameron Winter: “Emperor”'], ['p', 'Text about the song.'],
      ['div', { class: 'heading-h3' }, '1.'], ['h2', 'Eliana Glass: “On the Way Down” (', ['em', 'E at Home'], ' Version)'],
    ];
    const html = `<script>window.__PRELOADED_STATE__ = ${JSON.stringify({ transformed: { article: { body } } })};</script>`;
    expect(parsePitchforkArticle(html)).toEqual([
      { rank: 1, artist: 'Eliana Glass', title: 'On the Way Down (E at Home Version)' },
      { rank: 2, artist: 'Cameron Winter', title: 'Emperor' },
    ]);
    expect(parsePitchforkArticle('<html></html>')).toEqual([]);
  });

  it('reads Best New Tracks in page order', () => {
    const item = (t: string, a: string) => `<div class="summary-item"><h3 class="summary-item__hed">“${t}”</h3><div class="summary-item__sub-hed">${a}</div></div>`;
    const entries = parsePitchforkTracks(`<main>${item('Kamikazi', 'D&#x27;Angelo')}${item('expectations', 'Olivia Rodrigo / Chappell Roan')}</main>`);
    expect(entries).toEqual([
      { rank: 1, artist: "D'Angelo", title: 'Kamikazi' },
      { rank: 2, artist: 'Olivia Rodrigo & Chappell Roan', title: 'expectations' },
    ]);
  });

  it('marks Best New Tracks as an unranked, frequently updated list', async () => {
    const p = new PitchforkProvider(async () => '<html></html>');
    expect((await p.listCharts()).find((d) => d.key === 'best-new-tracks')).toMatchObject({ kind: 'rolling', ranked: false, defaultRefreshHours: 24 });
    expect(p.chartMeta('best-new-tracks')).toEqual({ kind: 'rolling', ranked: false });
    await expect(p.fetchChart('best-new-tracks')).rejects.toThrow(/layout may have changed/);
  });
});

const grammyRow = (slug: string, cat: string, who: string, title: string) => `<tr>
  <td>1</td><td><a href="https://www.grammy.com/awards/categories/${slug}/2027/">${cat}</a></td>
  <td><span>${who}<br />Producer Name, producer</span></td><td>${title}</td><td></td></tr>`;
const grammyPage = (whoHeader: string, rows: string) =>
  `<table id="nominations-table"><thead><tr><th>#</th><th>Category</th><th>${whoHeader}</th><th>Title</th><th></th></tr></thead><tbody>${rows}</tbody></table>`;

describe('GRAMMY song categories', () => {
  it('credits performers rather than songwriters', () => {
    expect(grammyArtist('Mick Jagger &amp; Keith Richards, songwriters (The Rolling Stones)')).toBe('The Rolling Stones');
    expect(grammyArtist('Kirk Franklin, Karen Clark Sheard; Kirk Franklin, songwriter')).toBe('Kirk Franklin, Karen Clark Sheard');
    expect(grammyArtist("Busta Rhymes (&amp; J Dilla Featuring D'Angelo)")).toBe("Busta Rhymes & J Dilla Featuring D'Angelo");
    expect(grammyArtist('Fred again.., (Jamie T)')).toBe('Fred again.. & Jamie T');
    expect(grammyArtist('Chris Brown Featuring Leon Thomas')).toBe('Chris Brown Featuring Leon Thomas');
  });

  it('parses the nominations table using its column headers', () => {
    const t = parseGrammyTable(grammyPage('Nominee',
      grammyRow('record-of-the-year', 'Record Of The Year', 'Olivia Dean', 'Man I Need')
      + grammyRow('song-of-the-year', 'Song Of The Year', 'A Writer, songwriters (Taylor Swift)', 'I Knew It, I Knew You (from Toy Story 5)')
      + grammyRow('best-song-written-for-visual-media', 'Best Song Written For Visual Media', 'X, songwriters (Charli xcx)', 'House [From &quot;Wuthering Heights&quot;]')));
    expect(t?.mode).toBe('nominees');
    expect(t?.rows.map((r) => [r.slug, r.artist, r.title])).toEqual([
      ['record-of-the-year', 'Olivia Dean', 'Man I Need'],
      ['song-of-the-year', 'Taylor Swift', 'I Knew It, I Knew You (from Toy Story 5)'],
      ['best-song-written-for-visual-media', 'Charli xcx', 'House'],
    ]);
    expect(parseGrammyTable('<table></table>')).toBeNull();
  });

  it('finds the newest awards page from the index', () => {
    const pages = findGrammyYearPages(`<a href="https://www.grammy.com/awards/68th-annual-grammy-awards-2025/">x</a>
      <a href="/awards/69th-annual-grammy-awards-2027/">y</a><a href="/awards/1st-annual-grammy-awards/">z</a>`);
    expect(pages[0]).toEqual({ edition: 69, year: 2027, url: 'https://www.grammy.com/awards/69th-annual-grammy-awards-2027/' });
    expect(pages.at(-1)?.year).toBe(1959);
  });

  it('shares cached pages across categories and reads winners from the previous ceremony', async () => {
    const pages: Record<string, string> = {
      'https://www.grammy.com/awards/': '<a href="/awards/68th-annual-grammy-awards-2025/"></a><a href="/awards/69th-annual-grammy-awards-2027/"></a>',
      'https://www.grammy.com/awards/69th-annual-grammy-awards-2027/': grammyPage('Nominee',
        grammyRow('record-of-the-year', 'Record Of The Year', 'Olivia Dean', 'Man I Need')
        + grammyRow('record-of-the-year', 'Record Of The Year', 'Bruno Mars', 'I Just Might')
        + grammyRow('album-of-the-year', 'Album Of The Year', 'Someone', 'An Album')),
      'https://www.grammy.com/awards/68th-annual-grammy-awards-2025/': grammyPage('Winner',
        grammyRow('record-of-the-year', 'Record Of The Year', 'Kendrick Lamar With SZA', 'luther')),
    };
    const fetched: string[] = [];
    const p = new GrammyProvider(async (u) => { fetched.push(u); return pages[u]!; });
    const roty = await p.fetchChart('record-of-the-year');
    expect(roty.name).toBe('2027 GRAMMY Nominees: Record Of The Year');
    expect(roty.entries.map((e) => e.title)).toEqual(['Man I Need', 'I Just Might']);
    const all = await p.fetchChart('all-song-nominees');
    expect(all.entries).toHaveLength(2); // album categories are left out
    const winners = await p.fetchChart('latest-song-winners');
    expect(winners.name).toBe('2026 GRAMMY winners: song categories');
    expect(winners.entries).toEqual([{ rank: 1, artist: 'Kendrick Lamar With SZA', title: 'luther' }]);
    expect(fetched).toHaveLength(3); // index + two yearly pages, each fetched once
    expect(p.chartMeta()).toEqual({ kind: 'yearly', ranked: false });
    await expect(p.fetchChart('album-of-the-year')).rejects.toThrow(/Unknown/);
  });
});

describe('Rolling Stone title quirks seen on the live site', () => {
  it('handles a missing comma, straight quotes and a stray quote', () => {
    expect(splitRollingStoneTitle('Blink-182 ‘I Miss You&#8217;')).toEqual({ artist: 'Blink-182', title: 'I Miss You' });
    expect(splitRollingStoneTitle("Jay-Z, &#8217;99 Problems'")).toEqual({ artist: 'Jay-Z', title: '99 Problems' });
    expect(splitRollingStoneTitle("Journey, ‘Don’t Stop Believin’’")).toEqual({ artist: 'Journey', title: 'Don’t Stop Believin’' });
    expect(splitRollingStoneTitle("The Mamas and the Papas, ‘California Dreamin' ‘")?.artist).toBe('The Mamas and the Papas');
  });
});
