import type { DB } from '../db.js';
import { getProvider } from './registry.js';
import type { ChartData } from './types.js';
import { trackKey } from '../util/normalize.js';
import { log } from '../log.js';

export interface ChartRow {
  id: number;
  provider: string;
  chart_key: string;
  name: string;
  category: string | null;
  monitored: number;
  auto_search: number;
  refresh_hours: number;
  last_refreshed_at: string | null;
  last_chart_date: string | null;
  last_error: string | null;
  created_at: string;
  /** JSON Schedule; null = legacy behaviour (refresh every refresh_hours). */
  schedule: string | null;
  search_after_refresh: number;
  last_run_at: string | null;
}

export interface ChartTrackRow {
  id: number;
  chart_id: number;
  track_key: string;
  artist: string;
  title: string;
  image_url: string | null;
  rank: number | null;
  last_week: number | null;
  peak: number | null;
  weeks_on_chart: number | null;
  on_chart: number;
  monitored: number;
  first_seen: string;
  last_seen: string;
  dropped_at: string | null;
}

export function getChart(db: DB, id: number): ChartRow | undefined {
  return db.prepare('SELECT * FROM charts WHERE id = ?').get(id) as ChartRow | undefined;
}

export function listChartRows(db: DB): ChartRow[] {
  return db.prepare('SELECT * FROM charts ORDER BY id').all() as ChartRow[];
}

export function chartTracks(db: DB, chartId: number): ChartTrackRow[] {
  return db
    .prepare('SELECT * FROM chart_tracks WHERE chart_id = ? ORDER BY on_chart DESC, CASE WHEN on_chart = 1 THEN rank END, dropped_at DESC, rank')
    .all(chartId) as ChartTrackRow[];
}

export function createChart(
  db: DB,
  input: { provider: string; key: string; name?: string; category?: string; refreshHours?: number; autoSearch?: boolean },
): ChartRow {
  getProvider(input.provider); // validates provider
  const key = input.key.trim();
  if (!key) throw new Error('Chart key is required');
  const dup = db.prepare('SELECT id FROM charts WHERE provider = ? AND chart_key = ?').get(input.provider, key);
  if (dup) throw new Error('This chart is already added');
  const info = db
    .prepare('INSERT INTO charts(provider, chart_key, name, category, refresh_hours, auto_search) VALUES(?,?,?,?,?,?)')
    .run(input.provider, key, input.name?.trim() || key, input.category ?? null, input.refreshHours ?? 12, input.autoSearch ? 1 : 0);
  return getChart(db, Number(info.lastInsertRowid))!;
}

/**
 * Apply fetched chart data: records a snapshot (history), upserts current entries and marks
 * songs that are no longer listed as "fallen off". Returns keys of songs that are new on the chart.
 */
export function applyChartData(db: DB, chartId: number, data: ChartData, now = new Date().toISOString()): { added: string[]; dropped: number } {
  const added: string[] = [];
  let dropped = 0;
  db.transaction(() => {
    const existingSnap = db.prepare('SELECT id FROM chart_snapshots WHERE chart_id = ? AND chart_date = ?').get(chartId, data.chartDate) as { id: number } | undefined;
    let snapId: number;
    if (existingSnap) {
      snapId = existingSnap.id;
      db.prepare('DELETE FROM snapshot_entries WHERE snapshot_id = ?').run(snapId);
      db.prepare('UPDATE chart_snapshots SET fetched_at = ? WHERE id = ?').run(now, snapId);
    } else {
      snapId = Number(db.prepare('INSERT INTO chart_snapshots(chart_id, chart_date, fetched_at) VALUES(?,?,?)').run(chartId, data.chartDate, now).lastInsertRowid);
    }
    const insEntry = db.prepare('INSERT OR REPLACE INTO snapshot_entries(snapshot_id, rank, track_key, artist, title) VALUES(?,?,?,?,?)');
    const find = db.prepare('SELECT id, on_chart FROM chart_tracks WHERE chart_id = ? AND track_key = ?');
    const upd = db.prepare(`UPDATE chart_tracks SET artist=?, title=?, image_url=COALESCE(?, image_url), rank=?, last_week=?, peak=?,
      weeks_on_chart=?, on_chart=1, dropped_at=NULL, last_seen=? WHERE id=?`);
    const ins = db.prepare(`INSERT INTO chart_tracks(chart_id, track_key, artist, title, image_url, rank, last_week, peak, weeks_on_chart,
      on_chart, first_seen, last_seen) VALUES(?,?,?,?,?,?,?,?,?,1,?,?)`);
    const present = new Set<string>();
    for (const e of data.entries) {
      const key = trackKey(e.artist, e.title);
      if (present.has(key)) continue; // same song twice on one chart: keep the higher rank
      present.add(key);
      insEntry.run(snapId, e.rank, key, e.artist, e.title);
      const row = find.get(chartId, key) as { id: number; on_chart: number } | undefined;
      if (row) {
        upd.run(e.artist, e.title, e.imageUrl ?? null, e.rank, e.lastWeek ?? null, e.peak ?? null, e.weeksOnChart ?? null, now, row.id);
        if (!row.on_chart) added.push(key);
      } else {
        ins.run(chartId, key, e.artist, e.title, e.imageUrl ?? null, e.rank, e.lastWeek ?? null, e.peak ?? null, e.weeksOnChart ?? null, now, now);
        added.push(key);
      }
    }
    const current = db.prepare('SELECT id, track_key FROM chart_tracks WHERE chart_id = ? AND on_chart = 1').all(chartId) as Array<{ id: number; track_key: string }>;
    const drop = db.prepare('UPDATE chart_tracks SET on_chart = 0, dropped_at = ? WHERE id = ?');
    for (const r of current) {
      if (!present.has(r.track_key)) {
        drop.run(now, r.id);
        dropped++;
      }
    }
    db.prepare('UPDATE charts SET last_refreshed_at=?, last_chart_date=?, last_error=NULL, name=CASE WHEN name = chart_key THEN ? ELSE name END WHERE id=?')
      .run(now, data.chartDate, data.name, chartId);
  })();
  return { added, dropped };
}

const refreshing = new Set<number>();

export function isRefreshing(chartId: number): boolean {
  return refreshing.has(chartId);
}

export async function refreshChart(db: DB, chartId: number): Promise<{ added: string[]; dropped: number; entries: number }> {
  const chart = getChart(db, chartId);
  if (!chart) throw new Error('Chart not found');
  if (refreshing.has(chartId)) throw new Error('Refresh already running');
  refreshing.add(chartId);
  try {
    const data = await getProvider(chart.provider).fetchChart(chart.chart_key);
    const current = (db.prepare('SELECT COUNT(*) AS n FROM chart_tracks WHERE chart_id = ? AND on_chart = 1').get(chartId) as { n: number }).n;
    if (current >= 20 && data.entries.length < current * 0.5) {
      // A half-empty page is more likely a scraping problem than half the chart falling off.
      throw new Error(`Only ${data.entries.length} entries returned (previously ${current}); not applying to protect history`);
    }
    const res = applyChartData(db, chartId, data);
    log.info(`Refreshed chart "${chart.name}" (${data.chartDate}): ${data.entries.length} entries, ${res.added.length} new, ${res.dropped} fell off`);
    return { ...res, entries: data.entries.length };
  } catch (err) {
    const msg = (err as Error).message;
    db.prepare('UPDATE charts SET last_error = ?, last_refreshed_at = ? WHERE id = ?').run(msg, new Date().toISOString(), chartId);
    log.error(`Refreshing chart "${chart.name}" failed: ${msg}`);
    throw err;
  } finally {
    refreshing.delete(chartId);
  }
}

export function chartHistory(db: DB, chartId: number, limit = 20) {
  return db
    .prepare('SELECT s.chart_date, s.fetched_at, COUNT(e.rank) AS entries FROM chart_snapshots s LEFT JOIN snapshot_entries e ON e.snapshot_id = s.id WHERE s.chart_id = ? GROUP BY s.id ORDER BY s.chart_date DESC LIMIT ?')
    .all(chartId, limit);
}
