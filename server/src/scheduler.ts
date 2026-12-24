import type { Popularr } from './core.js';
import { listChartRows, refreshChart } from './charts/service.js';
import { getGeneral, getSetting, setSetting } from './settings.js';
import { log } from './log.js';

/**
 * Background tasks (checked every minute):
 *  - refresh monitored charts whose refresh interval has elapsed (optionally auto-search new missing songs)
 *  - rescan the library on the configured interval
 *  - poll download clients for grab progress
 */
export function startScheduler(app: Popularr, intervalMs = 60_000): () => void {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      const now = Date.now();
      for (const c of listChartRows(app.db).filter((x) => x.monitored)) {
        const last = c.last_refreshed_at ? Date.parse(c.last_refreshed_at) : 0;
        if (now - last < c.refresh_hours * 3600_000) continue;
        try {
          const res = await refreshChart(app.db, c.id);
          if (c.auto_search && res.added.length && !app.searchAll.running) {
            log.info(`Auto search for chart "${c.name}" after refresh`);
            app.startSearchAll(c.id);
          }
        } catch {
          /* logged in refreshChart */
        }
      }
      const scanHours = getGeneral(app.db).libraryScanHours;
      const lastScan = getSetting<number>(app.db, 'lastLibraryScan') ?? 0;
      if (scanHours > 0 && now - lastScan > scanHours * 3600_000 && !app.scan.running) {
        setSetting(app.db, 'lastLibraryScan', now);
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
