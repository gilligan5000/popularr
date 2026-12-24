import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openDb } from '../src/db.js';
import { loadConfig } from '../src/config.js';
import { Popularr } from '../src/core.js';
import { createApp } from '../src/app.js';
import { applyChartData, createChart } from '../src/charts/service.js';
import { saveGeneral } from '../src/settings.js';
import { KEYS, startMocks, type MockState } from './mocks.js';

let mocks: MockState;
let libDir: string;
let core: Popularr;
let agent: ReturnType<typeof request.agent>;
let chartId: number;
const allBodies: string[] = [];

function hashDir(dir: string): string {
  const h = crypto.createHash('sha256');
  for (const f of fs.readdirSync(dir, { recursive: true }) as string[]) {
    const full = path.join(dir, f);
    const st = fs.statSync(full);
    h.update(`${f}:${st.mtimeMs}:${st.size}`);
    if (st.isFile()) h.update(fs.readFileSync(full));
  }
  return h.digest('hex');
}

const xhr = { 'X-Requested-With': 'popularr' };

beforeAll(async () => {
  mocks = await startMocks();
  libDir = fs.mkdtempSync(path.join(os.tmpdir(), 'popularr-lib-'));
  fs.mkdirSync(path.join(libDir, 'Singles'));
  // Not real audio: tags can't be read, so the filename fallback is exercised.
  fs.writeFileSync(path.join(libDir, 'Singles', 'Mariah Carey - All I Want For Christmas Is You.mp3'), 'not really audio');
  fs.writeFileSync(path.join(libDir, 'Singles', 'cover.jpg'), 'img');
  const db = openDb(':memory:');
  core = new Popularr(db, { ...loadConfig({}), libraryPaths: [libDir], webDir: '/nonexistent' });
  saveGeneral(db, { searchDelaySeconds: 1, preferredFormat: 'flac' });
  const app = createApp(core);
  agent = request.agent(app);
  const chart = createChart(db, { provider: 'billboard', key: 'hot-100', name: 'Billboard Hot 100' });
  chartId = chart.id;
  applyChartData(db, chartId, { name: 'Billboard Hot 100', chartDate: '2026-12-19', entries: [
    { rank: 1, artist: 'Mariah Carey', title: 'All I Want For Christmas Is You' },
    { rank: 2, artist: 'Bobby Helms', title: 'Jingle Bell Rock' },
    { rank: 3, artist: 'Wham!', title: 'Last Christmas' },
    { rank: 4, artist: 'Brenda Lee', title: "Rockin' Around The Christmas Tree" },
    { rank: 5, artist: 'Nobody Known', title: 'Song That Does Not Exist' },
    { rank: 6, artist: 'Old Artist', title: 'Old Song' },
  ] });
  applyChartData(db, chartId, { name: 'Billboard Hot 100', chartDate: '2026-12-26', entries: [
    { rank: 1, artist: 'Mariah Carey', title: 'All I Want For Christmas Is You' },
    { rank: 2, artist: 'Bobby Helms', title: 'Jingle Bell Rock' },
    { rank: 3, artist: 'Wham!', title: 'Last Christmas' },
    { rank: 4, artist: 'Brenda Lee', title: "Rockin' Around The Christmas Tree" },
    { rank: 5, artist: 'Nobody Known', title: 'Song That Does Not Exist' },
  ] });
});

afterAll(async () => {
  await mocks.close();
  fs.rmSync(libDir, { recursive: true, force: true });
});

describe('end to end with mock services', () => {
  it('requires setup and authentication', async () => {
    const st = await agent.get('/api/auth/status');
    expect(st.body).toMatchObject({ setupRequired: true, user: null });
    expect((await agent.get('/api/charts')).status).toBe(401);
    const bad = await agent.post('/api/auth/setup').send({ username: 'randy', password: 'short' });
    expect(bad.status).toBe(400);
    const ok = await agent.post('/api/auth/setup').send({ username: 'randy', password: 'correct horse battery' });
    expect(ok.status).toBe(200);
    expect(ok.headers['set-cookie'][0]).toMatch(/HttpOnly; SameSite=Strict/);
    expect((await agent.post('/api/auth/setup').send({ username: 'evil', password: 'xxxxxxxxxx' })).status).toBe(403);
    expect((await agent.get('/api/charts')).status).toBe(200);
    // CSRF guard on mutating requests
    expect((await agent.post('/api/library/scan')).status).toBe(403);
  });

  it('API key header works and wrong keys are rejected', async () => {
    const anon = request(createApp(core));
    expect((await anon.get('/api/charts').set('X-Api-Key', 'nope')).status).toBe(401);
    const key = (await agent.post('/api/settings/security/api-key').set(xhr)).body.apiKey as string;
    expect((await anon.get('/api/charts').set('X-Api-Key', key)).status).toBe(200);
    const sec = await agent.get('/api/settings/security');
    expect(sec.body.apiKeyHint).not.toContain(key);
  });

  it('configures and tests integrations without leaking secrets', async () => {
    const defs = [
      { implementation: 'newznab', name: 'Mock Newznab', settings: { baseUrl: `${mocks.url}/newznab`, apiKey: KEYS.newznab } },
      { implementation: 'torznab', name: 'Mock Torznab', settings: { baseUrl: `${mocks.url}/torznab`, apiKey: KEYS.torznab, minSeeders: 1 } },
      { implementation: 'sabnzbd', name: 'Mock SAB', settings: { baseUrl: `${mocks.url}/sab`, apiKey: KEYS.sab, category: 'music' } },
      { implementation: 'qbittorrent', name: 'Mock qBit', settings: { baseUrl: `${mocks.url}/qbit`, username: KEYS.qbitUser, password: KEYS.qbitPass, category: 'music' } },
      { implementation: 'plex', name: 'Mock Plex', settings: { baseUrl: `${mocks.url}/plex`, token: KEYS.plex } },
    ];
    for (const d of defs) {
      const t = await agent.post('/api/integrations/test').set(xhr).send(d);
      expect(t.body, d.name).toMatchObject({ ok: true });
      const saved = await agent.post('/api/integrations').set(xhr).send(d);
      expect(saved.status).toBe(200);
      allBodies.push(JSON.stringify(saved.body), JSON.stringify(t.body));
    }
    const wrong = await agent.post('/api/integrations/test').set(xhr).send({ ...defs[2], settings: { ...defs[2].settings, apiKey: 'wrong' } });
    expect(wrong.body.ok).toBe(false);
    const wrongIdx = await agent.post('/api/integrations/test').set(xhr).send({ ...defs[0], settings: { ...defs[0].settings, apiKey: 'wrong' } });
    expect(wrongIdx.body).toMatchObject({ ok: false });
    expect(wrongIdx.body.message).toMatch(/Incorrect user credentials/);

    const list = await agent.get('/api/integrations');
    allBodies.push(JSON.stringify(list.body));
    expect(list.body).toHaveLength(5);
    const sab = list.body.find((p: { implementation: string }) => p.implementation === 'sabnzbd');
    expect(sab.settings.apiKey).toBe('********');
    // Saving with the placeholder keeps the stored secret; test still passes.
    const upd = await agent.put(`/api/integrations/${sab.id}`).set(xhr).send({ ...sab, name: 'SAB renamed' });
    expect(upd.body.name).toBe('SAB renamed');
    const t2 = await agent.post('/api/integrations/test').set(xhr).send({ ...sab, id: sab.id });
    expect(t2.body.ok).toBe(true);
  });

  it('scans the library read-only (folder + Plex) and shows availability', async () => {
    const before = hashDir(libDir);
    await core.scanLibrary();
    expect(hashDir(libDir)).toBe(before);
    const lib = await agent.get('/api/library');
    expect(lib.body).toMatchObject({ folder: 1, plex: 2 });
    const chart = await agent.get(`/api/charts/${chartId}`);
    const byTitle = Object.fromEntries(chart.body.tracks.map((t: { title: string }) => [t.title, t]));
    expect(byTitle['All I Want For Christmas Is You']).toMatchObject({ status: 'available', library: { source: 'folder' } });
    expect(byTitle['Last Christmas']).toMatchObject({ status: 'available', library: { source: 'plex' } });
    expect(byTitle['Jingle Bell Rock'].status).toBe('missing');
    expect(byTitle['Old Song']).toMatchObject({ onChart: false });
    // fallen-off songs are listed last
    expect(chart.body.tracks[chart.body.tracks.length - 1].title).toBe('Old Song');
    expect(chart.body.stats).toMatchObject({ total: 5, available: 2, missing: 3, dropped: 1 });
  });

  it('interactive search ranks results and grabs via SABnzbd', async () => {
    const chart = await agent.get(`/api/charts/${chartId}`);
    const jbr = chart.body.tracks.find((t: { title: string }) => t.title === 'Jingle Bell Rock');
    const res = await agent.get(`/api/tracks/${jbr.id}/releases`);
    allBodies.push(JSON.stringify(res.body));
    expect(res.status).toBe(200);
    expect(res.body.results[0].title).toBe('Bobby_Helms-Jingle_Bell_Rock-SINGLE-WEB-FLAC-2016');
    expect(res.body.results.find((r: { title: string }) => r.title.includes('Karaoke')).rejection).toMatch(/version/);
    expect(res.body.results.find((r: { title: string }) => r.title.includes('Collection')).rejection).toBeTruthy();
    expect(res.body.results.find((r: { title: string }) => r.title.includes('[MP3 320]')).rejection).toMatch(/seeders/);
    expect(JSON.stringify(res.body)).not.toMatch(/apikey|downloadUrl/i);

    const grab = await agent.post(`/api/releases/${res.body.results[0].id}/grab`).set(xhr);
    expect(grab.body).toMatchObject({ ok: true, client: 'SAB renamed' });
    expect(mocks.sabAdded).toHaveLength(1);
    expect(mocks.sabAdded[0]).toMatchObject({ name: 'Bobby_Helms-Jingle_Bell_Rock-SINGLE-WEB-FLAC-2016', cat: 'music' });
    expect(mocks.sabAdded[0].body).toContain('<nzb');
    // Duplicate grab is refused
    const again = await agent.post(`/api/releases/${res.body.results[1].id}/grab`).set(xhr);
    expect(again.status).toBe(400);
    expect(again.body.error).toMatch(/Already grabbed/);
  });

  it('search all skips available/grabbed songs, grabs torrents and reports not found', async () => {
    const start = await agent.post('/api/search-all').set(xhr).send({ chartId });
    expect(start.body).toMatchObject({ running: true, total: 2, skipped: 3 });
    expect((await agent.post('/api/search-all').set(xhr).send({ chartId })).status).toBe(400);
    for (let i = 0; i < 50 && core.searchAll.running; i++) await new Promise((r) => setTimeout(r, 200));
    const st = (await agent.get('/api/search-all')).body;
    expect(st).toMatchObject({ running: false, done: 2, grabbed: 1, notFound: 1, errors: 0 });
    expect(mocks.qbitAdded).toHaveLength(1);
    expect(mocks.qbitAdded[0].body).toContain('popularr,popularr-');
    expect(mocks.qbitAdded[0].body).toContain('d8:announce');

    await agent.post('/api/activity/refresh').set(xhr);
    const chart = await agent.get(`/api/charts/${chartId}`);
    const byTitle = Object.fromEntries(chart.body.tracks.map((t: { title: string }) => [t.title, t]));
    expect(byTitle['Jingle Bell Rock'].status).toBe('downloaded'); // SAB history: completed
    expect(byTitle["Rockin' Around The Christmas Tree"]).toMatchObject({ status: 'downloading', grab: { progress: 50 } });
    expect(byTitle['Song That Does Not Exist'].status).toBe('missing');
    const wanted = await agent.get('/api/wanted');
    expect(wanted.body.map((w: { title: string }) => w.title)).not.toContain('Last Christmas');
  });

  it('never exposes integration secrets in API responses', async () => {
    for (const path of ['/api/integrations', '/api/system/status', '/api/activity', '/api/system/logs', '/api/settings/general']) {
      allBodies.push(JSON.stringify((await agent.get(path)).body));
    }
    const all = allBodies.join('\n');
    for (const secret of [KEYS.newznab, KEYS.torznab, KEYS.sab, KEYS.plex, KEYS.qbitPass]) expect(all).not.toContain(secret);
  });

  it('logs out', async () => {
    await agent.post('/api/auth/logout').set(xhr);
    expect((await agent.get('/api/charts')).status).toBe(401);
  });
});
