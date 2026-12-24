import crypto from 'node:crypto';
import type { DB } from './db.js';
import type { AppConfig } from './config.js';
import { log } from './log.js';
import { getGeneral, getMedia } from './settings.js';
import { LibraryIndex, loadLibraryIndex, type LibraryItem } from './library/index.js';
import { scanFolders, type ScanProgress, type ScanResult } from './library/scanner.js';
import { fetchPlexTracks, refreshPlexSections } from './integrations/plex.js';
import { listProviders, type Provider } from './integrations/providers.js';
import { searchIndexer, type Release } from './integrations/newznab.js';
import { addNzb, sabStatus, type ClientItemStatus } from './integrations/sabnzbd.js';
import { addTorrent, qbitStatus } from './integrations/qbittorrent.js';
import { buildQueries, rankReleases, type ScoredRelease } from './search/scoring.js';
import { chartTracks, getChart, listChartRows, type ChartRow, type ChartTrackRow } from './charts/service.js';
import { getProvider as getChartProvider } from './charts/registry.js';
import type { ChartKind } from './charts/types.js';
import { httpFetch, sleep } from './util/http.js';
import { trackKey } from './util/normalize.js';
import { importDownload, VIDEO_ONLY_PREFIX, type ImportResult } from './files/importer.js';
import { containerTimeZone, describeSchedule, formatLocal, nextRun, type Schedule } from './schedule.js';

/** A completed grab whose download turned out to hold only video files. */
function isVideoOnlyGrab(g: GrabRow): boolean {
  return g.import_status === 'blocked' && (g.import_message ?? '').startsWith(VIDEO_ONLY_PREFIX);
}

export type TrackStatus = 'available' | 'grabbed' | 'downloading' | 'downloaded' | 'failed' | 'missing';

export interface GrabRow {
  id: number;
  track_key: string;
  artist: string;
  title: string;
  release_title: string;
  protocol: 'usenet' | 'torrent';
  indexer_id: number | null;
  indexer_name: string | null;
  client_id: number | null;
  client_name: string | null;
  download_id: string | null;
  size: number | null;
  status: 'grabbed' | 'downloading' | 'completed' | 'failed';
  progress: number | null;
  message: string | null;
  grabbed_at: string;
  updated_at: string;
  import_status: 'imported' | 'blocked' | 'skipped' | null;
  import_message: string | null;
  imported_path: string | null;
  client_path: string | null;
}

export interface TrackState {
  status: TrackStatus;
  library?: { source: LibraryItem['source']; artist: string; title: string; album?: string | null; path?: string; format?: string };
  grab?: {
    id: number; status: GrabRow['status']; releaseTitle: string; progress: number | null; message: string | null; grabbedAt: string;
    importStatus: GrabRow['import_status']; importMessage: string | null;
  };
}

export interface SearchAllState {
  running: boolean;
  scope: string;
  chartId: number | null;
  total: number;
  done: number;
  grabbed: number;
  notFound: number;
  skipped: number;
  errors: number;
  current: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  cancelRequested: boolean;
  events: Array<{ time: string; track: string; result: string; ok: boolean }>;
}

interface CachedResult {
  release: Release;
  trackKey: string;
  artist: string;
  title: string;
  expires: number;
}

/** UI-safe view of a release: no download URL (it usually embeds the indexer API key). */
export function publicRelease(id: string, r: ScoredRelease) {
  return {
    id,
    title: r.title,
    size: r.size,
    protocol: r.protocol,
    indexer: r.indexerName,
    categories: r.categories,
    seeders: r.seeders,
    peers: r.peers,
    publishDate: r.publishDate,
    score: r.score,
    rejection: r.rejection,
    reasons: r.reasons,
    format: r.format,
    infoUrl: r.infoUrl && !/apikey=/i.test(r.infoUrl) ? r.infoUrl : undefined,
  };
}

export class Popularr {
  private index: LibraryIndex | null = null;
  private results = new Map<string, CachedResult>();
  scan: ScanProgress & { last?: ScanResult & { finishedAt: string; plexTracks?: number; plexError?: string } } = {
    running: false,
    phase: 'idle',
    filesSeen: 0,
  };
  searchAll: SearchAllState = Popularr.emptyJob();

  constructor(public db: DB, public config: AppConfig) {}

  static emptyJob(): SearchAllState {
    return {
      running: false, scope: '', chartId: null, total: 0, done: 0, grabbed: 0, notFound: 0, skipped: 0, errors: 0,
      current: null, startedAt: null, finishedAt: null, cancelRequested: false, events: [],
    };
  }

  // ---------------------------------------------------------------- library

  get library(): LibraryIndex {
    if (!this.index) this.index = loadLibraryIndex(this.db);
    return this.index;
  }

  invalidateLibrary(): void {
    this.index = null;
  }

  libraryRoots(): string[] {
    return [...new Set([...this.config.libraryPaths, ...getGeneral(this.db).libraryPaths])];
  }

  async scanLibrary(): Promise<void> {
    if (this.scan.running) throw new Error('Library scan already running');
    this.scan = { ...this.scan, running: true, phase: 'Starting', filesSeen: 0, startedAt: new Date().toISOString() };
    try {
      const result = await scanFolders(this.db, this.libraryRoots(), this.scan);
      let plexTracks: number | undefined;
      let plexError: string | undefined;
      const plex = listProviders(this.db, 'mediaServer').filter((p) => p.enabled && p.implementation === 'plex');
      if (plex.length) {
        this.scan.phase = 'Reading Plex libraries';
        try {
          const all = (await Promise.all(plex.map((p) => fetchPlexTracks(p)))).flat();
          const ins = this.db.prepare('INSERT OR REPLACE INTO plex_tracks(rating_key, section, artist, album_artist, title, album) VALUES(?,?,?,?,?,?)');
          this.db.transaction(() => {
            this.db.prepare('DELETE FROM plex_tracks').run();
            for (const t of all) ins.run(t.ratingKey, t.section, t.artist, t.albumArtist, t.title, t.album);
          })();
          plexTracks = all.length;
        } catch (err) {
          plexError = (err as Error).message;
          log.error(`Plex sync failed: ${plexError}`);
        }
      } else {
        this.db.prepare('DELETE FROM plex_tracks').run();
      }
      this.invalidateLibrary();
      this.scan.last = { ...result, finishedAt: new Date().toISOString(), plexTracks, plexError };
      log.info(`Library scan finished: ${result.files} files (${result.parsed} read), ${plexTracks ?? 0} Plex tracks, ${result.durationMs} ms`);
    } finally {
      this.scan.running = false;
      this.scan.phase = 'idle';
    }
  }

  libraryStats() {
    const lib = this.library;
    return { total: lib.size, folder: lib.counts.folder, plex: lib.counts.plex, roots: this.libraryRoots(), scan: this.scan };
  }

  // ---------------------------------------------------------------- state

  private grabsByKey(): Map<string, GrabRow> {
    // Latest grab per track wins.
    const rows = this.db.prepare('SELECT * FROM grabs ORDER BY id').all() as GrabRow[];
    const map = new Map<string, GrabRow>();
    for (const r of rows) map.set(r.track_key, r);
    return map;
  }

  stateFor(key: string, artist: string, title: string, grabs = this.grabsByKey()): TrackState {
    const item = this.library.find(artist, title);
    if (item) {
      const format = item.source === 'folder' ? item.ref.split('.').pop()?.toUpperCase() : undefined;
      return {
        status: 'available',
        library: { source: item.source, artist: item.artist, title: item.title, album: item.album, path: item.source === 'folder' ? item.ref : undefined, format },
      };
    }
    const g = grabs.get(key);
    if (!g) return { status: 'missing' };
    const grab = {
      id: g.id, status: g.status, releaseTitle: g.release_title, progress: g.progress, message: g.message, grabbedAt: g.grabbed_at,
      importStatus: g.import_status, importMessage: g.import_message,
    };
    if (g.status === 'failed') return { status: 'failed', grab };
    if (g.status === 'completed') {
      // The download held only video: the song is still missing, search again (that release is skipped).
      if (isVideoOnlyGrab(g)) return { status: 'missing', grab };
      const ageDays = (Date.now() - Date.parse(g.updated_at + (g.updated_at.endsWith('Z') ? '' : 'Z'))) / 86400_000;
      return ageDays > getGeneral(this.db).regrabAfterDays ? { status: 'missing', grab } : { status: 'downloaded', grab };
    }
    return { status: g.status === 'downloading' ? 'downloading' : 'grabbed', grab };
  }

  static needsSearch(s: TrackState): boolean {
    return s.status === 'missing' || s.status === 'failed';
  }

  private decorate(rows: ChartTrackRow[]) {
    const grabs = this.grabsByKey();
    return rows.map((r) => ({
      id: r.id,
      key: r.track_key,
      artist: r.artist,
      title: r.title,
      imageUrl: r.image_url,
      rank: r.rank,
      lastWeek: r.last_week,
      peak: r.peak,
      weeksOnChart: r.weeks_on_chart,
      onChart: !!r.on_chart,
      monitored: !!r.monitored,
      firstSeen: r.first_seen,
      droppedAt: r.dropped_at,
      ...this.stateFor(r.track_key, r.artist, r.title, grabs),
    }));
  }

  /** Schedule info for a chart in plain words (container time zone). */
  chartSchedule(c: ChartRow) {
    const tz = containerTimeZone();
    const schedule = c.schedule ? (JSON.parse(c.schedule) as Schedule) : null;
    const lastRun = c.last_run_at ? Date.parse(c.last_run_at) : null;
    const lastRefresh = c.last_refreshed_at ? Date.parse(c.last_refreshed_at) : null;
    let next: number;
    if (schedule) next = nextRun(schedule, { lastRun: lastRun ?? lastRefresh, after: Date.now(), tz });
    else next = (lastRefresh ?? Date.now()) + c.refresh_hours * 3600_000;
    if (next < Date.now()) next = Date.now();
    return {
      schedule,
      scheduleText: describeSchedule(schedule, c.refresh_hours),
      searchAfterRefresh: !!c.search_after_refresh,
      timezone: tz,
      nextRunAt: c.monitored ? new Date(next).toISOString() : null,
      nextRunText: c.monitored ? formatLocal(next, tz) : 'Not monitored (no automatic refresh)',
      lastRunAt: c.last_run_at ?? c.last_refreshed_at,
      lastRunText: c.last_run_at || c.last_refreshed_at ? formatLocal(Date.parse((c.last_run_at ?? c.last_refreshed_at)!), tz) : 'Never',
    };
  }

  /** Source name, list type and whether the list is ranked (unknown providers: plain weekly chart). */
  chartMeta(c: ChartRow): { providerName: string; listKind: ChartKind | null; ranked: boolean } {
    try {
      const p = getChartProvider(c.provider);
      const meta = p.chartMeta?.(c.chart_key);
      return { providerName: p.name, listKind: meta?.kind ?? null, ranked: meta?.ranked ?? true };
    } catch {
      return { providerName: c.provider, listKind: null, ranked: true };
    }
  }

  chartSummary(c: ChartRow) {
    const tracks = this.decorate(chartTracks(this.db, c.id));
    const on = tracks.filter((t) => t.onChart);
    const count = (s: TrackStatus[]) => on.filter((t) => s.includes(t.status)).length;
    return {
      ...this.chartSchedule(c),
      id: c.id,
      provider: c.provider,
      ...this.chartMeta(c),
      key: c.chart_key,
      name: c.name,
      category: c.category,
      monitored: !!c.monitored,
      autoSearch: !!c.auto_search,
      refreshHours: c.refresh_hours,
      lastRefreshedAt: c.last_refreshed_at,
      chartDate: c.last_chart_date,
      lastError: c.last_error,
      coverUrl: on.find((t) => t.imageUrl)?.imageUrl ?? null,
      stats: {
        total: on.length,
        available: count(['available']),
        wanted: count(['grabbed', 'downloading', 'downloaded']),
        missing: count(['missing', 'failed']),
        dropped: tracks.length - on.length,
      },
    };
  }

  listCharts() {
    return listChartRows(this.db).map((c) => this.chartSummary(c));
  }

  chartDetail(id: number) {
    const c = getChart(this.db, id);
    if (!c) return undefined;
    return { ...this.chartSummary(c), tracks: this.decorate(chartTracks(this.db, id)) };
  }

  /** Missing songs across all monitored charts (deduplicated, best rank first). */
  wanted() {
    const rows = this.db
      .prepare(`SELECT t.*, c.name AS chart_name FROM chart_tracks t JOIN charts c ON c.id = t.chart_id
        WHERE t.on_chart = 1 AND t.monitored = 1 AND c.monitored = 1 ORDER BY t.rank`)
      .all() as Array<ChartTrackRow & { chart_name: string }>;
    const grabs = this.grabsByKey();
    const byKey = new Map<string, ReturnType<Popularr['decorate']>[number] & { charts: string[] }>();
    for (const r of rows) {
      const existing = byKey.get(r.track_key);
      if (existing) {
        existing.charts.push(`${r.chart_name} #${r.rank}`);
        continue;
      }
      const [d] = this.decorate([r]);
      const state = this.stateFor(r.track_key, r.artist, r.title, grabs);
      if (state.status === 'available') continue;
      byKey.set(r.track_key, { ...d, ...state, charts: [`${r.chart_name} #${r.rank}`] });
    }
    return [...byKey.values()];
  }

  // ---------------------------------------------------------------- search

  async searchReleases(artist: string, title: string): Promise<{ results: ReturnType<typeof publicRelease>[]; errors: string[] }> {
    const indexers = listProviders(this.db, 'indexer').filter((p) => p.enabled);
    if (!indexers.length) throw new Error('No indexers configured. Add one under Settings > Indexers.');
    const settings = getGeneral(this.db);
    const errors: string[] = [];
    let releases: Release[] = [];
    let ranked: ScoredRelease[] = [];
    const queries = buildQueries(artist, title);
    for (const q of queries) {
      const batches = await Promise.all(indexers.map(async (ix) => {
        try {
          return await searchIndexer(ix, q);
        } catch (err) {
          errors.push(`${ix.name}: ${(err as Error).message}`);
          return [] as Release[];
        }
      }));
      releases = releases.concat(batches.flat());
      ranked = this.rank(releases, artist, title, indexers, settings.preferredFormat, settings.maxReleaseSizeMb, settings.audioOnly);
      if (ranked.some((r) => !r.rejection)) break; // good results already; don't hammer indexers
    }
    const key = trackKey(artist, title);
    this.pruneResults();
    const results = ranked.slice(0, 100).map((r) => {
      const id = crypto.randomBytes(9).toString('base64url');
      this.results.set(id, { release: r, trackKey: key, artist, title, expires: Date.now() + 60 * 60_000 });
      return publicRelease(id, r);
    });
    return { results, errors: [...new Set(errors)] };
  }

  private rank(releases: Release[], artist: string, title: string, indexers: Provider[], preferredFormat: 'flac' | 'mp3' | 'any', maxReleaseSizeMb: number, audioOnly: boolean) {
    // Minimum seeders is configured per torrent indexer.
    return rankReleases(releases, { artist, title }, (r) => ({
      preferredFormat,
      maxReleaseSizeMb,
      audioOnly,
      minSeeders: Number(indexers.find((i) => i.id === r.indexerId)?.settings.minSeeders ?? 1) || 0,
    }));
  }

  private pruneResults(): void {
    const now = Date.now();
    for (const [k, v] of this.results) if (v.expires < now) this.results.delete(k);
    while (this.results.size > 5000) this.results.delete(this.results.keys().next().value as string);
  }

  activeGrab(key: string): GrabRow | undefined {
    const g = this.grabsByKey().get(key);
    if (!g) return undefined;
    const st = this.stateFor(key, g.artist, g.title);
    return ['grabbed', 'downloading', 'downloaded'].includes(st.status) ? g : undefined;
  }

  async grabResult(resultId: string): Promise<GrabRow> {
    const cached = this.results.get(resultId);
    if (!cached) throw new Error('Search result expired, please search again');
    return this.grab(cached.release, cached.trackKey, cached.artist, cached.title);
  }

  async grab(release: Release, key: string, artist: string, title: string): Promise<GrabRow> {
    if (this.library.find(artist, title)) throw new Error('Song is already in your library');
    const active = this.activeGrab(key);
    if (active) throw new Error(`Already grabbed: "${active.release_title}" (${active.status})`);
    const impl = release.protocol === 'usenet' ? 'sabnzbd' : 'qbittorrent';
    const client = listProviders(this.db, 'downloadClient').find((c) => c.enabled && c.implementation === impl);
    if (!client) throw new Error(`No enabled ${release.protocol === 'usenet' ? 'Usenet (SABnzbd)' : 'torrent (qBittorrent)'} download client`);

    const info = this.db.prepare(`INSERT INTO grabs(track_key, artist, title, release_title, protocol, indexer_id, indexer_name, client_id, client_name, size, status)
      VALUES(?,?,?,?,?,?,?,?,?,?, 'grabbed')`).run(key, artist, title, release.title, release.protocol, release.indexerId, release.indexerName, client.id, client.name, release.size);
    const grabId = Number(info.lastInsertRowid);
    try {
      let downloadId: string;
      if (release.protocol === 'usenet') {
        const nzb = await this.download(release.downloadUrl);
        if (!nzb.file || !/<nzb[\s>]/i.test(nzb.file.subarray(0, 4096).toString('utf8'))) throw new Error('Indexer did not return a valid NZB');
        downloadId = await addNzb(client, nzb.file, release.title);
      } else {
        const src = await this.download(release.downloadUrl);
        if (src.file && src.file[0] !== 0x64 /* 'd' bencode dict */) throw new Error('Indexer did not return a valid .torrent');
        downloadId = await addTorrent(client, src, `popularr-${grabId}`);
      }
      this.db.prepare("UPDATE grabs SET download_id = ?, updated_at = datetime('now') WHERE id = ?").run(downloadId, grabId);
      log.info(`Grabbed "${release.title}" for ${artist} - ${title} via ${release.indexerName} -> ${client.name}`);
    } catch (err) {
      this.db.prepare("UPDATE grabs SET status = 'failed', message = ?, updated_at = datetime('now') WHERE id = ?").run((err as Error).message, grabId);
      log.error(`Grab failed for ${artist} - ${title}: ${(err as Error).message}`);
      throw err;
    }
    return this.db.prepare('SELECT * FROM grabs WHERE id = ?').get(grabId) as GrabRow;
  }

  /** Fetch NZB/.torrent from the indexer; magnet redirects are passed through. */
  private async download(url: string): Promise<{ magnet?: string; file?: Buffer }> {
    if (url.startsWith('magnet:')) return { magnet: url };
    let current = url;
    for (let i = 0; i < 5; i++) {
      const res = await httpFetch(current, { redirect: 'manual', timeoutMs: 30000 });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        if (!loc) throw new Error('Indexer redirect without location');
        if (loc.startsWith('magnet:')) return { magnet: loc };
        current = new URL(loc, current).toString();
        continue;
      }
      if (!res.ok) throw new Error(`Indexer download returned HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > 20 * 1024 * 1024) throw new Error('Downloaded file unexpectedly large');
      return { file: buf };
    }
    throw new Error('Too many redirects');
  }

  /** Automatic search: best accepted result above the configured threshold gets grabbed. */
  async autoSearch(artist: string, title: string): Promise<{ grabbed?: GrabRow; reason?: string }> {
    const key = trackKey(artist, title);
    const state = this.stateFor(key, artist, title);
    if (!Popularr.needsSearch(state)) return { reason: `Skipped (${state.status})` };
    const { results, errors } = await this.searchReleases(artist, title);
    const min = getGeneral(this.db).minAutoGrabScore;
    // Never auto-pick a release that already turned out to contain only video for this song.
    const videoOnly = new Set(
      (this.db.prepare('SELECT * FROM grabs WHERE track_key = ?').all(key) as GrabRow[])
        .filter(isVideoOnlyGrab)
        .map((g) => g.release_title.toLowerCase()),
    );
    const best = results.find((r) => !r.rejection && r.score >= min && !videoOnly.has(r.title.toLowerCase()));
    if (!best) {
      if (errors.length && !results.length) throw new Error(errors.join('; '));
      const accepted = results.filter((r) => !r.rejection).length;
      return { reason: results.length ? `No suitable release (${results.length} found, ${accepted} acceptable, none scored >= ${min})` : 'No releases found' };
    }
    const grabbed = await this.grabResult(best.id);
    return { grabbed };
  }

  // ---------------------------------------------------------------- search all

  startSearchAll(chartId: number | null): SearchAllState {
    if (this.searchAll.running) throw new Error('A "search all" job is already running');
    if (!listProviders(this.db, 'indexer').some((p) => p.enabled)) throw new Error('No indexers configured. Add one under Settings > Indexers.');
    const rows = (chartId
      ? this.db.prepare('SELECT * FROM chart_tracks WHERE chart_id = ? AND on_chart = 1 AND monitored = 1 ORDER BY rank').all(chartId)
      : this.db.prepare(`SELECT t.* FROM chart_tracks t JOIN charts c ON c.id = t.chart_id
          WHERE t.on_chart = 1 AND t.monitored = 1 AND c.monitored = 1 ORDER BY t.rank`).all()) as ChartTrackRow[];
    const grabs = this.grabsByKey();
    const seen = new Set<string>();
    const todo = rows.filter((r) => {
      if (seen.has(r.track_key)) return false;
      seen.add(r.track_key);
      return Popularr.needsSearch(this.stateFor(r.track_key, r.artist, r.title, grabs));
    });
    const chart = chartId ? getChart(this.db, chartId) : undefined;
    this.searchAll = {
      ...Popularr.emptyJob(),
      running: true,
      scope: chart ? chart.name : 'All monitored charts',
      chartId,
      total: todo.length,
      skipped: seen.size - todo.length,
      startedAt: new Date().toISOString(),
    };
    void this.runSearchAll(todo);
    return this.searchAll;
  }

  cancelSearchAll(): void {
    if (this.searchAll.running) this.searchAll.cancelRequested = true;
  }

  private async runSearchAll(todo: ChartTrackRow[]): Promise<void> {
    const job = this.searchAll;
    const delayMs = getGeneral(this.db).searchDelaySeconds * 1000;
    const event = (track: string, result: string, ok: boolean) => {
      job.events.unshift({ time: new Date().toISOString(), track, result, ok });
      job.events.length = Math.min(job.events.length, 100);
    };
    try {
      for (let i = 0; i < todo.length; i++) {
        if (job.cancelRequested) {
          event('-', 'Cancelled by user', false);
          break;
        }
        const t = todo[i];
        const label = `${t.artist} - ${t.title}`;
        job.current = label;
        try {
          const res = await this.autoSearch(t.artist, t.title);
          if (res.grabbed) {
            job.grabbed++;
            event(label, `Grabbed ${res.grabbed.release_title}`, true);
          } else if (res.reason?.startsWith('Skipped')) {
            job.skipped++;
            event(label, res.reason, true);
          } else {
            job.notFound++;
            event(label, res.reason ?? 'Not found', false);
          }
        } catch (err) {
          job.errors++;
          event(label, (err as Error).message, false);
        }
        job.done++;
        if (i < todo.length - 1 && !job.cancelRequested) await sleep(delayMs);
      }
    } finally {
      job.running = false;
      job.current = null;
      job.finishedAt = new Date().toISOString();
      log.info(`Search all (${job.scope}) finished: ${job.grabbed} grabbed, ${job.notFound} not found, ${job.errors} errors`);
    }
  }

  // ---------------------------------------------------------------- downloads

  async pollDownloads(): Promise<void> {
    const active = this.db.prepare("SELECT * FROM grabs WHERE status IN ('grabbed','downloading') AND download_id IS NOT NULL").all() as GrabRow[];
    if (!active.length) return;
    const clients = listProviders(this.db, 'downloadClient');
    const upd = this.db.prepare("UPDATE grabs SET status = ?, progress = ?, message = ?, updated_at = datetime('now') WHERE id = ?");
    for (const client of clients.filter((c) => c.enabled)) {
      const mine = active.filter((g) => g.client_id === client.id);
      if (!mine.length) continue;
      try {
        const ids = mine.map((g) => g.download_id!);
        const states: Map<string, ClientItemStatus> = client.implementation === 'sabnzbd' ? await sabStatus(client, ids) : await qbitStatus(client, ids);
        for (const g of mine) {
          const s = states.get(g.download_id!);
          if (!s || s.status === 'unknown') continue;
          const status = s.status === 'completed' ? 'completed' : s.status === 'failed' ? 'failed' : 'downloading';
          upd.run(status, s.progress ?? null, s.message ?? null, g.id);
          if (status === 'completed') {
            this.db.prepare('UPDATE grabs SET client_path = ? WHERE id = ?').run(s.path ?? null, g.id);
            await this.importGrab(g.id);
          }
        }
      } catch (err) {
        log.warn(`Could not poll ${client.name}: ${(err as Error).message}`);
      }
    }
  }

  /** Import a completed grab into the library (also used for "Retry import"). */
  async importGrab(grabId: number): Promise<ImportResult> {
    const g = this.db.prepare('SELECT * FROM grabs WHERE id = ?').get(grabId) as GrabRow | undefined;
    if (!g) throw new Error('Grab not found');
    if (g.status !== 'completed') throw new Error('Download has not completed yet');
    if (g.import_status === 'imported') return { status: 'imported', message: g.import_message ?? 'Imported', path: g.imported_path ?? undefined };
    let res: ImportResult;
    try {
      res = await importDownload(this, g, g.client_path);
    } catch (err) {
      res = { status: 'blocked', message: `Import failed: ${(err as Error).message}` };
    }
    this.db.prepare("UPDATE grabs SET import_status = ?, import_message = ?, imported_path = ?, updated_at = datetime('now') WHERE id = ?")
      .run(res.status, res.message, res.path ?? null, g.id);
    if (res.status === 'blocked') log.warn(`Import blocked for ${g.artist} - ${g.title}: ${res.message}`);
    return res;
  }

  private plexTimer: NodeJS.Timeout | null = null;

  /** Called after files were imported/moved: ask Plex to rescan (debounced, best effort). */
  afterFilesChanged(): void {
    if (!getMedia(this.db).plexRefresh) return;
    const plex = listProviders(this.db, 'mediaServer').filter((p) => p.enabled && p.implementation === 'plex');
    if (!plex.length || this.plexTimer) return;
    this.plexTimer = setTimeout(() => {
      this.plexTimer = null;
      for (const p of plex) refreshPlexSections(p).catch((err) => log.warn(`Plex refresh failed: ${(err as Error).message}`));
    }, 5000);
    this.plexTimer.unref?.();
  }

  grabs(limit = 200) {
    return this.db.prepare('SELECT * FROM grabs ORDER BY id DESC LIMIT ?').all(limit) as GrabRow[];
  }
}
