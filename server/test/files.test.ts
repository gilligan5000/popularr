/**
 * End-to-end file management on temp folders: import from mock SABnzbd (move) and qBittorrent (hardlink),
 * blocked reasons, remote path mappings, organize preview/apply/undo, conflicts, read-only mode, scheduled runs.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { openDb, type DB } from '../src/db.js';
import { loadConfig } from '../src/config.js';
import { Popularr } from '../src/core.js';
import { createApp } from '../src/app.js';
import { applyChartData, createChart, getChart } from '../src/charts/service.js';
import { buildProvider, saveProvider } from '../src/integrations/providers.js';
import { saveGeneral, saveMedia } from '../src/settings.js';
import { importDownload } from '../src/files/importer.js';
import { chartDue, runChart } from '../src/scheduler.js';
import { trackKey } from '../src/util/normalize.js';
import { KEYS, startMocks, type MockState } from './mocks.js';

let mocks: MockState;
let base: string;
let music: string;
let downloads: string;
let db: DB;
let core: Popularr;
let agent: ReturnType<typeof request.agent>;
let chartId: number;
const xhr = { 'X-Requested-With': 'popularr' };

const write = (p: string, data = 'not really audio') => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, data);
  return p;
};
const release = (id: string, title: string, protocol: 'usenet' | 'torrent') => ({
  guid: id, title, size: 1000, protocol, indexerId: 1, indexerName: 'mock', categories: [3000],
  downloadUrl: `${mocks.url}/dl/${id}?apikey=${protocol === 'usenet' ? KEYS.newznab : KEYS.torznab}`,
});

beforeAll(async () => {
  mocks = await startMocks();
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'popularr-files-'));
  music = path.join(base, 'music');
  downloads = path.join(base, 'downloads');
  fs.mkdirSync(music);
  fs.mkdirSync(downloads);
  write(path.join(music, 'Singles', 'Mariah Carey - All I Want For Christmas Is You (Official Audio).mp3'));
  write(path.join(music, 'Wham!', 'Last Christmas (Album)', '01 - Wham! - Last Christmas.mp3'));
  write(path.join(music, 'Wham!', 'Last Christmas (Album)', '02 - Wham! - Everything She Wants.mp3'));
  db = openDb(':memory:');
  core = new Popularr(db, { ...loadConfig({}), libraryPaths: [music], downloadsPath: downloads, webDir: '/nonexistent', authDisabled: true });
  saveGeneral(db, { preferredFormat: 'flac' });
  saveProvider(db, buildProvider({ implementation: 'sabnzbd', name: 'SAB', settings: { baseUrl: `${mocks.url}/sab`, apiKey: KEYS.sab } }));
  saveProvider(db, buildProvider({ implementation: 'qbittorrent', name: 'qBit', settings: { baseUrl: `${mocks.url}/qbit`, username: KEYS.qbitUser, password: KEYS.qbitPass } }));
  agent = request.agent(createApp(core));
  chartId = createChart(db, { provider: 'billboard', key: 'hot-100', name: 'Hot 100' }).id;
  applyChartData(db, chartId, { name: 'Hot 100', chartDate: '2026-12-26', entries: [
    { rank: 1, artist: 'Mariah Carey', title: 'All I Want For Christmas Is You' },
    { rank: 2, artist: 'Bobby Helms', title: 'Jingle Bell Rock' },
    { rank: 3, artist: 'Wham!', title: 'Last Christmas' },
    { rank: 4, artist: 'Brenda Lee', title: "Rockin' Around The Christmas Tree" },
  ] });
  await core.scanLibrary();
});

afterAll(async () => {
  await mocks.close();
  fs.rmSync(base, { recursive: true, force: true });
});

describe('importing completed downloads', () => {
  it('SABnzbd: blocked until the path is mapped, then moves only the wanted song (+ lyrics)', async () => {
    const job = path.join(downloads, 'sab', 'Bobby_Helms-Jingle_Bell_Rock-WEB');
    const wanted = write(path.join(job, '01 - Bobby Helms - Jingle Bell Rock (Official Video) [320kbps].mp3'), 'JBR');
    write(path.join(job, '01 - Bobby Helms - Jingle Bell Rock (Official Video) [320kbps].lrc'), '[00:01]jingle');
    const other = write(path.join(job, '02 - Bobby Helms - Captain Santa Claus.mp3'));
    const nfo = write(path.join(job, 'release.nfo'), 'nfo');
    mocks.paths.sabStorage = '/data/complete/Bobby_Helms-Jingle_Bell_Rock-WEB';

    const g = await core.grab(release('u1', 'Bobby_Helms-Jingle_Bell_Rock-WEB', 'usenet'), trackKey('Bobby Helms', 'Jingle Bell Rock'), 'Bobby Helms', 'Jingle Bell Rock');
    await core.pollDownloads();
    let row = (await agent.get('/api/activity')).body.find((x: { id: number }) => x.id === g.id);
    expect(row).toMatchObject({ status: 'completed', import_status: 'blocked', client_path: '/data/complete/Bobby_Helms-Jingle_Bell_Rock-WEB' });
    expect(row.import_message).toMatch(/not visible inside Popularr/);

    const saved = await agent.put('/api/settings/media').set(xhr).send({ remotePathMappings: [{ remote: '/data/complete/', local: path.join(downloads, 'sab') }] });
    expect(saved.status).toBe(200);
    const retry = await agent.post(`/api/activity/${g.id}/import`).set(xhr);
    expect(retry.body).toMatchObject({ status: 'imported', message: 'Imported (moved)' });
    const dest = path.join(music, 'Bobby Helms', 'Singles', 'Bobby Helms - Jingle Bell Rock.mp3');
    expect(retry.body.path).toBe(dest);
    expect(fs.readFileSync(dest, 'utf8')).toBe('JBR');
    expect(fs.existsSync(dest.replace(/\.mp3$/, '.lrc'))).toBe(true);
    expect(fs.existsSync(wanted)).toBe(false);
    expect(fs.existsSync(other) && fs.existsSync(nfo)).toBe(true); // everything else left alone
    row = (await agent.get('/api/activity')).body.find((x: { id: number }) => x.id === g.id);
    expect(row).toMatchObject({ import_status: 'imported', imported_path: dest });
    const chart = (await agent.get(`/api/charts/${chartId}`)).body;
    expect(chart.tracks.find((t: { title: string }) => t.title === 'Jingle Bell Rock')).toMatchObject({ status: 'available', library: { path: dest, format: 'MP3' } });
  });

  it('qBittorrent: hardlinks so the torrent keeps seeding', async () => {
    // The mock keeps the first torrent at 50%; the second one completes.
    await core.grab(release('t3', 'Placeholder', 'torrent'), 'pending|song', 'Pending', 'Song');
    const g = await core.grab(release('t1', 'Brenda Lee - Rockin Around The Christmas Tree (Single) [FLAC]', 'torrent'),
      trackKey('Brenda Lee', "Rockin' Around The Christmas Tree"), 'Brenda Lee', "Rockin' Around The Christmas Tree");
    const folder = path.join(downloads, 'torrents', 'Brenda Lee - Rockin Around The Christmas Tree (Single) [FLAC]');
    const src = write(path.join(folder, "Brenda Lee - Rockin' Around The Christmas Tree.flac"), 'FLACDATA');
    write(path.join(folder, 'Brenda Lee - Rockin Around The Christmas Tree (Karaoke).flac'), 'karaoke');
    mocks.paths.qbitContent[g.download_id!] = folder;
    await core.pollDownloads();
    const row = core.grabs().find((x) => x.id === g.id)!;
    expect(row.import_status).toBe('imported');
    const dest = path.join(music, 'Brenda Lee', 'Singles', "Brenda Lee - Rockin' Around The Christmas Tree.flac");
    expect(row.imported_path).toBe(dest);
    expect(fs.existsSync(src)).toBe(true);
    expect(fs.statSync(dest).ino).toBe(fs.statSync(src).ino);
  });

  it('reports a clear reason when nothing matches or the target exists', async () => {
    const dir = path.join(downloads, 'misc', 'wrong');
    write(path.join(dir, 'Someone Else - Other Song.mp3'));
    const res = await importDownload(core, { id: 999, artist: 'Wham!', title: 'Last Christmas', protocol: 'usenet' }, dir);
    expect(res).toMatchObject({ status: 'blocked' });
    expect(res.message).toMatch(/matched "Wham! - Last Christmas"/);
    const dup = path.join(downloads, 'misc', 'dup');
    write(path.join(dup, 'Bobby Helms - Jingle Bell Rock.mp3'), 'other copy');
    const res2 = await importDownload(core, { id: 998, artist: 'Bobby Helms', title: 'Jingle Bell Rock', protocol: 'usenet' }, dup);
    expect(res2.message).toMatch(/already exists/);
    expect(fs.existsSync(path.join(dup, 'Bobby Helms - Jingle Bell Rock.mp3'))).toBe(true);
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'popularr-elsewhere-'));
    write(path.join(outside, 'Wham! - Last Christmas.mp3'));
    const res3 = await importDownload(core, { id: 997, artist: 'Wham!', title: 'Last Christmas', protocol: 'usenet' }, outside);
    expect(res3.message).toMatch(/outside the allowed folders/);
    expect(fs.existsSync(path.join(outside, 'Wham! - Last Christmas.mp3'))).toBe(true);
    fs.rmSync(outside, { recursive: true, force: true });
  });
});

describe('organize existing files', () => {
  let batchId: string;
  const mariahOld = () => path.join(music, 'Singles', 'Mariah Carey - All I Want For Christmas Is You (Official Audio).mp3');
  const mariahNew = () => path.join(music, 'Mariah Carey', 'Singles', 'Mariah Carey - All I Want For Christmas Is You.mp3');

  it('previews current -> new paths; album tracks unselected, conflicts flagged', async () => {
    write(path.join(music, 'misc', 'Bobby Helms - Jingle Bell Rock (Remastered).mp3'), 'dupe');
    await core.scanLibrary();
    const plan = (await agent.get('/api/organize/preview')).body;
    expect(plan.writable).toBe(true);
    const by = (s: string) => plan.items.find((i: { source: string }) => i.source.includes(s));
    expect(by('Official Audio')).toMatchObject({ dest: mariahNew(), status: 'move', selected: true, fromChart: true });
    expect(by('01 - Wham!')).toMatchObject({ status: 'album', selected: false });
    expect(by('01 - Wham!').reason).toMatch(/album/);
    expect(by('misc')).toMatchObject({ status: 'conflict', selected: false });
    expect(plan.alreadyOrganized).toBeGreaterThanOrEqual(2); // the imported files
    const chartPlan = (await agent.get(`/api/organize/preview?chartId=${chartId}`)).body;
    expect(chartPlan.items.every((i: { source: string }) => !i.source.includes('Everything She Wants'))).toBe(true);
  });

  it('applies only selected items, recomputing paths server-side', async () => {
    const plan = (await agent.get('/api/organize/preview')).body;
    const ids = plan.items.filter((i: { selected: boolean }) => i.selected).map((i: { id: string }) => i.id);
    const conflictId = plan.items.find((i: { status: string }) => i.status === 'conflict').id;
    const res = await agent.post('/api/organize/apply').set(xhr).send({ ids: [...ids, conflictId, 'bogus'], dest: '/etc/passwd' });
    expect(res.status).toBe(200);
    batchId = res.body.batchId;
    expect(res.body.moved).toEqual([{ source: mariahOld(), dest: mariahNew() }]);
    expect(res.body.failed).toHaveLength(1);
    expect(fs.existsSync(mariahNew()) && !fs.existsSync(mariahOld())).toBe(true);
    expect(fs.existsSync(path.join(music, 'misc', 'Bobby Helms - Jingle Bell Rock (Remastered).mp3'))).toBe(true);
    expect(fs.existsSync(path.join(music, 'Wham!', 'Last Christmas (Album)', '01 - Wham! - Last Christmas.mp3'))).toBe(true);
    // Library index follows the move
    const chart = (await agent.get(`/api/charts/${chartId}`)).body;
    expect(chart.tracks[0]).toMatchObject({ status: 'available', library: { path: mariahNew() } });
  });

  it('undo moves files back', async () => {
    const hist = (await agent.get('/api/organize/history')).body;
    expect(hist[0]).toMatchObject({ batchId, kind: 'organize', canUndo: true, files: 1 });
    const res = await agent.post(`/api/organize/undo/${batchId}`).set(xhr);
    expect(res.body.moved).toHaveLength(1);
    expect(fs.existsSync(mariahOld()) && !fs.existsSync(mariahNew())).toBe(true);
    expect((await agent.get('/api/organize/history')).body[0].canUndo).toBe(false);
    expect((await agent.post(`/api/organize/undo/${batchId}`).set(xhr)).status).toBe(400);
  });

  it('read-only mode (POPULARR_MUSIC_READONLY) degrades gracefully', async () => {
    const ro = new Popularr(db, { ...core.config, musicReadOnly: true });
    const roAgent = request.agent(createApp(ro));
    const plan = (await roAgent.get('/api/organize/preview')).body;
    expect(plan.writable).toBe(false);
    expect(plan.blockedReason).toMatch(/read-only/);
    const res = await roAgent.post('/api/organize/apply').set(xhr).send({ ids: plan.items.map((i: { id: string }) => i.id) });
    expect(res.status).toBe(400);
    expect(fs.existsSync(mariahOld())).toBe(true);
    const imp = await importDownload(ro, { id: 1, artist: 'Wham!', title: 'Last Christmas', protocol: 'usenet' }, downloads);
    expect(imp).toMatchObject({ status: 'blocked' });
    expect((await roAgent.get('/api/system/status')).body).toMatchObject({ musicReadOnly: true });
  });

  it('validates formats server-side and previews examples', async () => {
    const bad = await agent.put('/api/settings/media').set(xhr).send({ folderFormat: '../{Artist Name}' });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatch(/Folder format/);
    const pv = (await agent.post('/api/settings/media/preview').set(xhr).send({ fileFormat: '{Artist Name} - {Track Title}' })).body;
    expect(pv.examples[0].output).toBe(`${music}/Kendrick Lamar/Singles/Kendrick Lamar - luther.mp3`);
    expect(pv.examples[1].output).toMatch(/Mariah Carey - All I Want For Christmas Is You\.mp3$/);
    expect(pv.examples[2].output).toMatch(/Sabrina Carpenter - Espresso \(Live\)\.mp3$/);
  });
});

describe('per-chart schedule', () => {
  it('saves a schedule, shows next run in words and runs refresh once when due', async () => {
    const put = await agent.put(`/api/charts/${chartId}`).set(xhr).send({ schedule: { type: 'weekly', weekday: 0, time: '02:00', everyWeeks: 2 }, searchAfterRefresh: false });
    expect(put.status).toBe(200);
    expect(put.body).toMatchObject({ scheduleText: 'Every 2 weeks (14 days) on Sunday at 02:00', searchAfterRefresh: false });
    expect(put.body.nextRunText).toMatch(/Sun/);
    expect(put.body.timezone).toBeTruthy();
    // Name-only edits keep the same anchor
    const again = await agent.put(`/api/charts/${chartId}`).set(xhr).send({ name: 'Hot 100!', schedule: put.body.schedule });
    expect(again.body.schedule.anchor).toBe(put.body.schedule.anchor);
    const c = getChart(db, chartId)!;
    const sched = JSON.parse(c.schedule!);
    const firstSlot = Date.parse(put.body.nextRunAt);
    expect(chartDue(c, firstSlot - 60_000)).toBe(false);
    expect(chartDue(c, firstSlot + 60_000)).toBe(true);
    expect(sched.everyWeeks).toBe(2);
    // A scheduled run records last_run_at even when the (network) refresh fails, so it is not retried every minute.
    vi.stubGlobal('fetch', () => Promise.reject(new Error('offline in tests')));
    await runChart(core, chartId, firstSlot + 60_000);
    vi.unstubAllGlobals();
    expect(getChart(db, chartId)!.last_error).toMatch(/offline in tests/);
    const after = getChart(db, chartId)!;
    expect(after.last_run_at).toBe(new Date(firstSlot + 60_000).toISOString());
    expect(chartDue(after, firstSlot + 120_000)).toBe(false);
    expect(chartDue(after, firstSlot + 14 * 86400_000 + 3 * 3600_000)).toBe(true);
    // Back to the old behaviour
    const legacy = await agent.put(`/api/charts/${chartId}`).set(xhr).send({ schedule: null });
    expect(legacy.body).toMatchObject({ schedule: null, scheduleText: 'Every 12 hours (default)' });
  });
});
