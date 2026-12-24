import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BillboardProvider, parseBillboardCatalog, parseBillboardChart, parseChartDate } from '../src/charts/billboard.js';
import { parseAppleFeed } from '../src/charts/apple.js';
import { openDb } from '../src/db.js';
import { applyChartData, chartTracks, createChart } from '../src/charts/service.js';

const hot100 = fs.readFileSync(new URL('./fixtures/billboard-hot-100.html', import.meta.url), 'utf8');
const nav = fs.readFileSync(new URL('./fixtures/billboard-top-charts-nav.html', import.meta.url), 'utf8');

describe('Billboard parser (fixture captured from the live site)', () => {
  it('parses rank, title, artist, artwork and stats', () => {
    const d = parseBillboardChart(hot100);
    expect(d.name).toBe('Billboard Hot 100');
    expect(d.chartDate).toBe('2026-12-26');
    expect(d.entries).toHaveLength(5);
    expect(d.entries[0]).toMatchObject({ rank: 1, title: 'All I Want For Christmas Is You', artist: 'Mariah Carey', lastWeek: 1, peak: 1 });
    expect(d.entries[0].imageUrl).toMatch(/^https:\/\/charts-static\.billboard\.com\/.+\.jpg$/);
    // Lazy-loaded images use data-lazy-src
    expect(d.entries[4].imageUrl).toMatch(/charts-static\.billboard\.com/);
    expect(d.entries.map((e) => e.rank)).toEqual([1, 2, 3, 4, 5]);
  });

  it('parses the chart date text', () => {
    expect(parseChartDate('<p>Week of January 3, 2026</p>')).toBe('2026-01-03');
  });

  it('extracts song charts per category from the top-charts navigation', () => {
    const cats = parseBillboardCatalog(nav);
    const keys = cats.map((c) => c.key);
    expect(keys).toContain('hot-100');
    expect(keys).toContain('country-songs');
    expect(keys).not.toContain('billboard-200');
    expect(cats.every((c) => !/albums?\b/i.test(c.name))).toBe(true);
    expect(new Set(cats.map((c) => c.category)).size).toBeGreaterThan(5);
  });

  it('provider rejects invalid keys and empty pages', async () => {
    const p = new BillboardProvider(async () => '<html></html>');
    await expect(p.fetchChart('../etc')).rejects.toThrow(/Invalid/);
    await expect(p.fetchChart('hot-100')).rejects.toThrow(/No chart entries/);
  });
});

describe('Apple Music feed parser', () => {
  it('maps the RSS JSON', () => {
    const d = parseAppleFeed({ feed: { title: 'Top Songs', updated: 'Wed, 23 Dec 2026 23:03:06 +0000', results: [{ artistName: 'A', name: 'B', artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/a/b/100x100bb.jpg' }] } }, 'us');
    expect(d.entries[0]).toMatchObject({ rank: 1, artist: 'A', title: 'B', imageUrl: 'https://is1-ssl.mzstatic.com/image/thumb/a/b/300x300bb.jpg' });
    expect(d.chartDate).toBe('2026-12-23');
  });
});

describe('chart history / fallen off', () => {
  it('marks songs that left the chart and brings them back when they re-enter', () => {
    const db = openDb(':memory:');
    const c = createChart(db, { provider: 'billboard', key: 'hot-100' });
    applyChartData(db, c.id, { name: 'Hot 100', chartDate: '2026-12-19', entries: [
      { rank: 1, artist: 'A', title: 'One' }, { rank: 2, artist: 'B', title: 'Two' }, { rank: 3, artist: 'C', title: 'Three' },
    ] });
    const r2 = applyChartData(db, c.id, { name: 'Hot 100', chartDate: '2026-12-26', entries: [
      { rank: 1, artist: 'B', title: 'Two' }, { rank: 2, artist: 'A', title: 'One' }, { rank: 3, artist: 'D', title: 'Four' },
    ] });
    expect(r2.dropped).toBe(1);
    expect(r2.added).toHaveLength(1);
    let tracks = chartTracks(db, c.id);
    expect(tracks.map((t) => [t.title, t.on_chart, t.rank])).toEqual([
      ['Two', 1, 1], ['One', 1, 2], ['Four', 1, 3], ['Three', 0, 3],
    ]);
    // Re-entry
    applyChartData(db, c.id, { name: 'Hot 100', chartDate: '2027-01-02', entries: [{ rank: 1, artist: 'C', title: 'Three' }] });
    tracks = chartTracks(db, c.id);
    expect(tracks.find((t) => t.title === 'Three')).toMatchObject({ on_chart: 1, rank: 1, dropped_at: null });
    const snaps = db.prepare('SELECT COUNT(*) AS n FROM chart_snapshots WHERE chart_id = ?').get(c.id) as { n: number };
    expect(snaps.n).toBe(3);
    // Refreshing the same issue again does not duplicate history
    applyChartData(db, c.id, { name: 'Hot 100', chartDate: '2027-01-02', entries: [{ rank: 1, artist: 'C', title: 'Three' }] });
    expect((db.prepare('SELECT COUNT(*) AS n FROM chart_snapshots').get() as { n: number }).n).toBe(3);
  });

  it('refuses duplicate charts', () => {
    const db = openDb(':memory:');
    createChart(db, { provider: 'billboard', key: 'hot-100' });
    expect(() => createChart(db, { provider: 'billboard', key: 'hot-100' })).toThrow(/already/);
    expect(() => createChart(db, { provider: 'nope', key: 'x' })).toThrow(/Unknown/);
  });
});
