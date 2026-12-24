import { Router, type NextFunction, type Request, type Response } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { Popularr } from '../core.js';
import {
  authMiddleware, clearLoginFailures, hashPassword, createSession, createUser, destroySession, loginRateLimited, parseCookies,
  recordLoginFailure, SESSION_COOKIE, sessionCookie, sessionUser, userCount, validateCredentials, verifyPassword,
  type AuthedRequest,
} from '../auth.js';
import { getProvider, listProviders as listChartProviders } from '../charts/registry.js';
import { chartHistory, createChart, getChart, isRefreshing, refreshChart, type ChartTrackRow } from '../charts/service.js';
import {
  buildProvider, deleteProvider, getProviderById, IMPLEMENTATIONS, listProviders, maskProvider, saveProvider,
  type Provider, type ProviderInput, type ProviderKind,
} from '../integrations/providers.js';
import { testIndexer } from '../integrations/newznab.js';
import { testSabnzbd } from '../integrations/sabnzbd.js';
import { testQbittorrent } from '../integrations/qbittorrent.js';
import { testPlex } from '../integrations/plex.js';
import { DEFAULT_MEDIA, getApiKey, getGeneral, getMedia, regenerateApiKey, saveGeneral, saveMedia, type MediaSettings } from '../settings.js';
import { containerTimeZone, describeSchedule, formatLocal, nextRun, parseSchedule } from '../schedule.js';
import { renderRelativePath, TOKENS, validateFormat } from '../files/naming.js';
import { applyOrganize, moveHistory, planOrganize, undoBatch, writeBlockedReason } from '../files/organize.js';
import { getSetting } from '../settings.js';
import { log } from '../log.js';
import { VERSION } from '../version.js';

type Handler = (req: AuthedRequest, res: Response) => Promise<unknown> | unknown;

export class HttpStatusError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/** Wrap handlers: return value is sent as JSON; thrown errors become { error } responses. */
const h = (fn: Handler) => async (req: Request, res: Response, next: NextFunction) => {
  try {
    const out = await fn(req as AuthedRequest, res);
    if (!res.headersSent) res.json(out ?? { ok: true });
  } catch (err) {
    next(err);
  }
};

const id = (req: Request, name = 'id') => {
  const n = Number(req.params[name]);
  if (!Number.isInteger(n) || n <= 0) throw new HttpStatusError(400, 'Invalid id');
  return n;
};

async function testProvider(p: Provider): Promise<string> {
  switch (p.implementation) {
    case 'newznab':
    case 'torznab':
      return testIndexer(p);
    case 'sabnzbd':
      return testSabnzbd(p);
    case 'qbittorrent':
      return testQbittorrent(p);
    case 'plex':
      return testPlex(p);
    default:
      throw new Error('Unsupported implementation');
  }
}

/** Refresh interval bounds: 1 hour to 30 days (long intervals suit lists that rarely change). */
function clampRefreshHours(v: unknown): number {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.max(1, Math.min(720, n)) : 12;
}

export function apiRouter(app: Popularr): Router {
  const { db, config } = app;
  const r = Router();

  // ------------------------------------------------------------ auth (public)
  r.get('/auth/status', h((req) => {
    const user = config.authDisabled ? { username: 'admin' } : sessionUser(db, parseCookies(req.headers.cookie)[SESSION_COOKIE]);
    return { authDisabled: config.authDisabled, setupRequired: !config.authDisabled && userCount(db) === 0, user: user ? { username: user.username } : null };
  }));

  r.post('/auth/setup', h((req, res) => {
    if (config.authDisabled) throw new HttpStatusError(400, 'Authentication is disabled');
    if (userCount(db) > 0) throw new HttpStatusError(403, 'Setup already completed');
    const c = validateCredentials(req.body?.username, req.body?.password);
    createUser(db, c.username, c.password);
    const user = db.prepare('SELECT id FROM users WHERE username = ?').get(c.username) as { id: number };
    res.setHeader('Set-Cookie', sessionCookie(createSession(db, user.id), config));
    log.info(`Admin account "${c.username}" created`);
    return { ok: true };
  }));

  r.post('/auth/login', h((req, res) => {
    const ip = req.ip ?? 'unknown';
    if (loginRateLimited(ip)) throw new HttpStatusError(429, 'Too many failed attempts, try again in 15 minutes');
    const username = String(req.body?.username ?? '');
    const password = String(req.body?.password ?? '');
    const user = db.prepare('SELECT id, password_hash FROM users WHERE username = ?').get(username) as { id: number; password_hash: string } | undefined;
    if (!user || !verifyPassword(password, user.password_hash)) {
      recordLoginFailure(ip);
      log.warn(`Failed login for "${username.slice(0, 64)}" from ${ip}`);
      throw new HttpStatusError(401, 'Invalid username or password');
    }
    clearLoginFailures(ip);
    res.setHeader('Set-Cookie', sessionCookie(createSession(db, user.id), config));
    return { ok: true };
  }));

  r.post('/auth/logout', h((req, res) => {
    destroySession(db, parseCookies(req.headers.cookie)[SESSION_COOKIE]);
    res.setHeader('Set-Cookie', sessionCookie('', config, 0));
    return { ok: true };
  }));

  // ------------------------------------------------------------ everything below requires auth
  r.use(authMiddleware(db, config));

  r.post('/auth/password', h((req) => {
    if (!req.user || req.user.via !== 'session') throw new HttpStatusError(400, 'Only available for logged in users');
    const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id) as { password_hash: string };
    if (!verifyPassword(String(req.body?.currentPassword ?? ''), row.password_hash)) throw new HttpStatusError(400, 'Current password is wrong');
    const c = validateCredentials(req.user.username, req.body?.newPassword);
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(c.password), req.user.id);
    // Sign out every other session of this user.
    const current = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(req.user.id);
    if (current) db.prepare('INSERT INTO sessions(token_hash, user_id, expires_at) VALUES(?,?,?)').run(
      crypto.createHash('sha256').update(current).digest('hex'), req.user.id, Date.now() + 30 * 86400_000);
    return { ok: true };
  }));

  // ------------------------------------------------------------ system
  r.get('/system/status', h(() => {
    const roots = app.libraryRoots().map((p) => {
      let readable = false;
      let writable = false;
      try {
        fs.accessSync(p, fs.constants.R_OK);
        readable = true;
      } catch { /* not readable */ }
      try {
        fs.accessSync(p, fs.constants.W_OK);
        writable = true;
      } catch { /* expected for :ro mounts */ }
      return { path: p, readable, writable };
    });
    const g = getGeneral(db);
    const tz = containerTimeZone();
    const lastScan = getSetting<number>(db, 'lastLibraryScan') ?? null;
    let nextScan: number | null = null;
    if (g.libraryScanSchedule) nextScan = nextRun(g.libraryScanSchedule, { lastRun: lastScan, after: Date.now(), tz });
    else if (g.libraryScanHours > 0) nextScan = Math.max(Date.now(), (lastScan ?? 0) + g.libraryScanHours * 3600_000);
    return {
      version: VERSION,
      timezone: tz,
      musicReadOnly: config.musicReadOnly,
      downloadsPath: config.downloadsPath ?? null,
      writeBlockedReason: writeBlockedReason(app) ?? null,
      libraryScanSchedule: {
        text: describeSchedule(g.libraryScanSchedule, g.libraryScanSchedule ? undefined : g.libraryScanHours || undefined),
        nextRunText: nextScan ? formatLocal(nextScan, tz) : 'Off',
        lastRunText: lastScan ? formatLocal(lastScan, tz) : 'Never',
      },
      uptimeSec: Math.round(process.uptime()),
      node: process.version,
      authDisabled: config.authDisabled,
      dataDir: config.dataDir,
      libraryRoots: roots,
      library: app.libraryStats(),
      searchAll: app.searchAll,
    };
  }));
  r.get('/system/logs', h(() => log.recent(300)));

  // ------------------------------------------------------------ chart sources
  r.get('/sources', h(() => listChartProviders().map((p) => ({
    id: p.id, name: p.name, description: p.description, allowCustomKey: p.allowCustomKey, customKeyHint: p.customKeyHint,
  }))));
  r.get('/sources/:provider/charts', h(async (req) => getProvider(String(req.params.provider)).listCharts()));

  // ------------------------------------------------------------ charts
  r.get('/charts', h(() => app.listCharts().map((c) => ({ ...c, refreshing: isRefreshing(c.id) }))));

  r.post('/charts', h(async (req) => {
    const b = req.body ?? {};
    const providerId = String(b.provider ?? '');
    const key = String(b.key ?? '');
    // Presets that rarely change (yearly or one-off lists) come with a longer default interval.
    const preset = await getProvider(providerId).listCharts().then((defs) => defs.find((d) => d.key === key.trim())).catch(() => undefined);
    const chart = createChart(db, {
      provider: providerId,
      key,
      name: b.name ? String(b.name) : undefined,
      category: b.category ? String(b.category) : undefined,
      refreshHours: b.refreshHours ? clampRefreshHours(b.refreshHours) : preset?.defaultRefreshHours ?? 12,
      autoSearch: !!b.autoSearch,
    });
    let refreshError: string | undefined;
    try {
      await refreshChart(db, chart.id);
    } catch (err) {
      refreshError = (err as Error).message;
    }
    return { ...app.chartDetail(chart.id), refreshError };
  }));

  r.get('/charts/:id', h((req) => {
    const d = app.chartDetail(id(req));
    if (!d) throw new HttpStatusError(404, 'Chart not found');
    return { ...d, refreshing: isRefreshing(d.id) };
  }));

  r.put('/charts/:id', h((req) => {
    const c = getChart(db, id(req));
    if (!c) throw new HttpStatusError(404, 'Chart not found');
    const b = req.body ?? {};
    let schedule = c.schedule;
    if (b.schedule !== undefined) {
      const prev = c.schedule ? JSON.parse(c.schedule) : null;
      const parsed = parseSchedule(b.schedule);
      // Keep the original start (since/anchor) when nothing relevant changed, so editing the name doesn't shift runs.
      const same = parsed && prev && JSON.stringify({ ...parsed, since: 0, anchor: 0 }) === JSON.stringify({ ...prev, since: 0, anchor: 0 })
        && (!b.schedule.anchor || b.schedule.anchor === prev.anchor);
      schedule = parsed ? JSON.stringify(same ? { ...parsed, since: prev.since, anchor: prev.anchor ?? undefined } : parsed) : null;
    }
    db.prepare('UPDATE charts SET name = ?, monitored = ?, auto_search = ?, refresh_hours = ?, schedule = ?, search_after_refresh = ? WHERE id = ?').run(
      b.name ? String(b.name).trim() : c.name,
      b.monitored === undefined ? c.monitored : b.monitored ? 1 : 0,
      b.autoSearch === undefined ? c.auto_search : b.autoSearch ? 1 : 0,
      b.refreshHours ? clampRefreshHours(b.refreshHours) : c.refresh_hours,
      schedule,
      b.searchAfterRefresh === undefined ? c.search_after_refresh : b.searchAfterRefresh ? 1 : 0,
      c.id,
    );
    return app.chartDetail(c.id);
  }));

  r.delete('/charts/:id', h((req) => {
    db.prepare('DELETE FROM charts WHERE id = ?').run(id(req));
    return { ok: true };
  }));

  r.post('/charts/:id/refresh', h(async (req) => {
    const res = await refreshChart(db, id(req));
    return { ...res, added: res.added.length };
  }));

  /** Preview the next runs of a schedule before saving it. */
  r.post('/schedule/preview', h((req) => {
    const s = parseSchedule(req.body?.schedule);
    const tz = containerTimeZone();
    if (!s) return { text: 'Default interval', timezone: tz, next: [] };
    const next: string[] = [];
    let after = Date.now();
    let last: number | null = null;
    for (let i = 0; i < 3; i++) {
      const t = nextRun(s, { lastRun: last ?? after, after, tz });
      next.push(formatLocal(t, tz));
      after = t;
      last = t;
    }
    return { text: describeSchedule(s), timezone: tz, next, schedule: s };
  }));

  r.post('/charts/:id/clear-dropped', h((req) => {
    const n = db.prepare('DELETE FROM chart_tracks WHERE chart_id = ? AND on_chart = 0').run(id(req)).changes;
    return { removed: n };
  }));

  r.get('/charts/:id/history', h((req) => chartHistory(db, id(req))));

  // ------------------------------------------------------------ tracks & search
  const track = (req: Request) => {
    const t = db.prepare('SELECT * FROM chart_tracks WHERE id = ?').get(id(req)) as ChartTrackRow | undefined;
    if (!t) throw new HttpStatusError(404, 'Track not found');
    return t;
  };

  r.put('/tracks/:id', h((req) => {
    const t = track(req);
    db.prepare('UPDATE chart_tracks SET monitored = ? WHERE id = ?').run(req.body?.monitored ? 1 : 0, t.id);
    return { ok: true };
  }));

  r.post('/tracks/:id/search', h(async (req) => {
    const t = track(req);
    const res = await app.autoSearch(t.artist, t.title);
    return res.grabbed ? { grabbed: true, release: res.grabbed.release_title } : { grabbed: false, message: res.reason };
  }));

  r.get('/tracks/:id/releases', h(async (req) => {
    const t = track(req);
    return { track: { artist: t.artist, title: t.title }, ...(await app.searchReleases(t.artist, t.title)) };
  }));

  r.post('/releases/:resultId/grab', h(async (req) => {
    const g = await app.grabResult(String(req.params.resultId));
    return { ok: true, release: g.release_title, client: g.client_name };
  }));

  r.get('/search-all', h(() => app.searchAll));
  r.post('/search-all', h((req) => app.startSearchAll(req.body?.chartId ? Number(req.body.chartId) : null)));
  r.delete('/search-all', h(() => {
    app.cancelSearchAll();
    return app.searchAll;
  }));

  r.get('/wanted', h(() => app.wanted()));

  // ------------------------------------------------------------ activity
  r.get('/activity', h(() => app.grabs()));
  r.post('/activity/refresh', h(async () => {
    await app.pollDownloads();
    return app.grabs();
  }));
  r.post('/activity/:id/import', h(async (req) => {
    db.prepare("UPDATE grabs SET import_status = NULL WHERE id = ? AND import_status != 'imported'").run(id(req));
    return app.importGrab(id(req));
  }));
  r.delete('/activity/:id', h((req) => {
    db.prepare('DELETE FROM grabs WHERE id = ?').run(id(req));
    return { ok: true };
  }));

  // ------------------------------------------------------------ library
  r.get('/library', h(() => app.libraryStats()));
  r.post('/library/scan', h(() => {
    if (app.scan.running) throw new HttpStatusError(409, 'Scan already running');
    void app.scanLibrary().catch((err) => log.error(`Library scan failed: ${(err as Error).message}`));
    return { started: true };
  }));
  r.get('/library/tracks', h((req) => {
    const q = `%${String(req.query.q ?? '').trim()}%`;
    const files = db.prepare("SELECT 'folder' AS source, artist, title, album, path AS ref FROM library_files WHERE artist LIKE ? OR title LIKE ? ORDER BY artist, title LIMIT 200").all(q, q);
    const plex = db.prepare("SELECT 'plex' AS source, artist, title, album, rating_key AS ref FROM plex_tracks WHERE artist LIKE ? OR title LIKE ? ORDER BY artist, title LIMIT 200").all(q, q);
    return [...files, ...plex].slice(0, 300);
  }));

  // ------------------------------------------------------------ organize (rename / move existing files)
  const chartParam = (v: unknown) => (v === undefined || v === null || v === '' ? undefined : Number(v) || undefined);
  r.get('/organize/preview', h((req) => planOrganize(app, { chartId: chartParam(req.query.chartId) })));
  r.post('/organize/apply', h((req) => {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
    if (!ids.length) throw new HttpStatusError(400, 'Nothing selected');
    return applyOrganize(app, ids, chartParam(req.body?.chartId));
  }));
  r.get('/organize/history', h(() => moveHistory(app)));
  r.post('/organize/undo/:batchId', h((req) => undoBatch(app, String(req.params.batchId))));

  // ------------------------------------------------------------ settings
  r.get('/settings/general', h(() => ({ ...getGeneral(db), envLibraryPaths: config.libraryPaths })));
  r.put('/settings/general', h((req) => saveGeneral(db, req.body ?? {})));

  r.get('/settings/media', h(() => ({
    ...getMedia(db),
    defaults: DEFAULT_MEDIA,
    tokens: TOKENS,
    roots: app.libraryRoots(),
    musicReadOnly: config.musicReadOnly,
    downloadsPath: config.downloadsPath ?? null,
    writeBlockedReason: writeBlockedReason(app) ?? null,
  })));
  r.put('/settings/media', h((req) => saveMedia(db, req.body ?? {})));
  /** Live example for the formats being edited (not saved). */
  r.post('/settings/media/preview', h((req) => {
    const m: MediaSettings = { ...getMedia(db), ...(req.body ?? {}) };
    const errors = [
      ...validateFormat(String(m.fileFormat ?? ''), 'file').map((e) => `File name format: ${e}`),
      ...validateFormat(String(m.folderFormat ?? ''), 'folder').map((e) => `Folder format: ${e}`),
    ];
    if (errors.length) return { errors, examples: [] };
    const root = m.rootFolder || app.libraryRoots()[0] || '/music';
    const samples = [
      { artist: 'Kendrick Lamar Featuring SZA', title: 'luther', album: 'GNX', originalFilename: '03-kendrick_lamar-luther-(official video)-320kbps' },
      { artist: 'Mariah Carey', title: 'All I Want For Christmas Is You', album: 'Merry Christmas', originalFilename: 'Mariah Carey - All I Want For Christmas Is You (Remastered 2019) [www.site.com]' },
      { artist: 'Sabrina Carpenter', title: 'Espresso (Live)', album: null, originalFilename: 'Espresso (Live)' },
    ];
    return {
      errors: [],
      examples: samples.map((s) => ({ input: `${s.originalFilename}.mp3`, output: `${root.replace(/\/+$/, '')}/${renderRelativePath(s, '.mp3', m)}` })),
    };
  }));

  r.get('/settings/security', h(() => {
    const key = getApiKey(db);
    return { apiKeyHint: `${key.slice(0, 4)}…${key.slice(-4)}`, authDisabled: config.authDisabled };
  }));
  // The new key is shown exactly once, right after regeneration.
  r.post('/settings/security/api-key', h(() => ({ apiKey: regenerateApiKey(db) })));

  // ------------------------------------------------------------ integrations
  r.get('/implementations', h(() => IMPLEMENTATIONS));
  r.get('/integrations', h((req) => listProviders(db, req.query.kind as ProviderKind | undefined).map(maskProvider)));

  r.post('/integrations', h((req) => maskProvider(saveProvider(db, buildProvider(req.body as ProviderInput)))));

  r.put('/integrations/:id', h((req) => {
    const existing = getProviderById(db, id(req));
    if (!existing) throw new HttpStatusError(404, 'Not found');
    return maskProvider(saveProvider(db, buildProvider({ ...(req.body as ProviderInput), implementation: existing.implementation }, existing), existing.id));
  }));

  r.delete('/integrations/:id', h((req) => {
    deleteProvider(db, id(req));
    return { ok: true };
  }));

  r.post('/integrations/test', h(async (req) => {
    const body = req.body as ProviderInput & { id?: number };
    const existing = body.id ? getProviderById(db, Number(body.id)) : undefined;
    const p = { id: existing?.id ?? -1, ...buildProvider(body, existing) };
    try {
      return { ok: true, message: await testProvider(p) };
    } catch (err) {
      return { ok: false, message: (err as Error).message };
    }
  }));

  return r;
}
