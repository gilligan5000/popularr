import type { Popularr } from './core.js';
import { getChart, listChartRows, refreshChart, type ChartRow } from './charts/service.js';
import { getGeneral, getSetting, setSetting } from './settings.js';
import { containerTimeZone, isDue, type Schedule } from './schedule.js';
import { log } from './log.js';

/** Last refresh/run of a chart as epoch ms (null = never). */
function lastRunOf(c: ChartRow): number | null {
  const v = c.last_run_at ?? c.last_refreshed_at;
  return v ? Date.parse(v) : null;
}

/** Is this chart's refresh due? Charts without a schedule keep the old "every N hours" behaviour. */
export function chartDue(c: ChartRow, now: number, tz = containerTimeZone()): boolean {
  if (!c.monitored) return false;
  if (!c.schedule) {
    const last = c.last_refreshed_at ? Date.parse(c.last_refreshed_at) : 0;
    return now - last >= c.refresh_hours * 3600_000;
  }
  const s = JSON.parse(c.schedule) as Schedule;
  return isDue(s, s.type === 'weekly' ? (c.last_run_at ? Date.parse(c.last_run_at) : null) : lastRunOf(c), now, tz);
}

export function libraryScanDue(app: Popularr, now: number, tz = containerTimeZone()): boolean {
  const g = getGeneral(app.db);
  const lastScan = getSetting<number>(app.db, 'lastLibraryScan') ?? 0;
  if (g.libraryScanSchedule) return isDue(g.libraryScanSchedule, lastScan || null, now, tz);
  return g.libraryScanHours > 0 && now - lastScan > g.libraryScanHours * 3600_000;
}

/** One scheduled chart run: refresh, rescan the library for matches (scheduled charts), optionally search missing. */
export async function runChart(app: Popularr, chartId: number, now = Date.now()): Promise<void> {
  const c = getChart(app.db, chartId);
  if (!c) return;
  const scheduled = !!c.schedule;
  // Mark the run first: a failing refresh is not retried every minute (the error is shown on the chart).
  if (scheduled) app.db.prepare('UPDATE charts SET last_run_at = ? WHERE id = ?').run(new Date(now).toISOString(), c.id);
  let added: string[] = [];
  try {
    added = (await refreshChart(app.db, c.id)).added;
  } catch {
    return; /* logged + stored in last_error by refreshChart */
  }
  if (scheduled && !app.scan.running) {
    await app.scanLibrary().catch((err) => log.error(`Library scan after "${c.name}" refresh failed: ${(err as Error).message}`));
    setSetting(app.db, 'lastLibraryScan', Date.now());
  }
  const wantSearch = (scheduled && c.search_after_refresh) || (c.auto_search && added.length > 0);
  if (wantSearch && !app.searchAll.running) {
    log.info(`Searching missing songs of "${c.name}" after scheduled refresh`);
    try {
      app.startSearchAll(c.id);
    } catch (err) {
      log.warn(`Search after refresh skipped: ${(err as Error).message}`);
    }
  }
}

/**
 * Background tasks (checked every minute):
 *  - chart refreshes (per-chart schedule, or the legacy "every N hours")
 *  - library scan (schedule or interval)
 *  - poll download clients and import completed downloads
 * A single busy flag guarantees runs never overlap; missed runs (container was down) run once at startup.
 */
export function startScheduler(app: Popularr, intervalMs = 60_000): () => void {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      const tz = containerTimeZone();
      for (const c of listChartRows(app.db)) {
        if (chartDue(c, Date.now(), tz)) await runChart(app, c.id);
      }
      if (libraryScanDue(app, Date.now(), tz) && !app.scan.running) {
        setSetting(app.db, 'lastLibraryScan', Date.now());
        await app.scanLibrary().catch((err) => log.error(`Scheduled library scan failed: ${(err as Error).message}`));
      }
      await app.pollDownloads();
    } catch (err) {
      log.error(`Scheduler error: ${(err as Error).message}`);
    } finally {
      busy = false;
    }
  };
  const first = setTimeout(tick, 5_000);
  const timer = setInterval(tick, intervalMs);
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}
