/**
 * Audio only, end to end: automatic search skips video releases, and a download that turns out to hold
 * only video is not imported and not picked again.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openDb, type DB } from '../src/db.js';
import { loadConfig } from '../src/config.js';
import { Popularr } from '../src/core.js';
import { buildProvider, saveProvider } from '../src/integrations/providers.js';
import { getGeneral, saveGeneral } from '../src/settings.js';
import { trackKey } from '../src/util/normalize.js';
import { EXTRA_USENET, KEYS, startMocks, type MockState } from './mocks.js';

let mocks: MockState;
let base: string;
let downloads: string;
let db: DB;
let core: Popularr;
const ARTIST = 'Lana Del Rey';
const TITLE = 'Video Games';
const KEY = trackKey(ARTIST, TITLE);

beforeAll(async () => {
  EXTRA_USENET.push(
    // Would win on format preference if it weren't a video.
    { id: 'uv1', title: 'Lana_Del_Rey-Video_Games-1080p-x264-FLAC-MVID', size: 200_000_000 },
    { id: 'uv2', title: 'Lana Del Rey - Video Games', size: 150_000_000, categories: [3000, 3020] },
    { id: 'ua1', title: 'Lana Del Rey - Video Games (2011) FLAC', size: 30_000_000 },
    { id: 'ua2', title: 'Lana Del Rey - Video Games MP3 320', size: 9_000_000 },
  );
  mocks = await startMocks();
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'popularr-audio-only-'));
  downloads = path.join(base, 'downloads');
  fs.mkdirSync(path.join(base, 'music'), { recursive: true });
  fs.mkdirSync(downloads);
  db = openDb(':memory:');
  core = new Popularr(db, { ...loadConfig({}), libraryPaths: [path.join(base, 'music')], downloadsPath: downloads, webDir: '/nonexistent', authDisabled: true });
  saveGeneral(db, { preferredFormat: 'flac', minAutoGrabScore: 0 });
  saveProvider(db, buildProvider({ implementation: 'newznab', name: 'NZB', settings: { baseUrl: `${mocks.url}/newznab`, apiKey: KEYS.newznab } }));
  saveProvider(db, buildProvider({ implementation: 'sabnzbd', name: 'SAB', settings: { baseUrl: `${mocks.url}/sab`, apiKey: KEYS.sab } }));
  await core.scanLibrary();
});

afterAll(async () => {
  EXTRA_USENET.length = 0;
  await mocks.close();
  fs.rmSync(base, { recursive: true, force: true });
});

describe('audio only', () => {
  it('is on by default when nothing is stored', () => {
    expect(getGeneral(openDb(':memory:')).audioOnly).toBe(true);
    expect(getGeneral(db).audioOnly).toBe(true);
  });

  it('interactive search lists video releases as rejected with the reason', async () => {
    const { results } = await core.searchReleases(ARTIST, TITLE);
    const byTitle = (t: string) => results.find((r) => r.title === t)!;
    expect(byTitle('Lana_Del_Rey-Video_Games-1080p-x264-FLAC-MVID').rejection).toMatch(/Video release .*audio only is on/);
    expect(byTitle('Lana Del Rey - Video Games').categories).toEqual([3000, 3020]);
    expect(byTitle('Lana Del Rey - Video Games').rejection).toMatch(/category 3020/);
    expect(byTitle('Lana Del Rey - Video Games (2011) FLAC').rejection).toBeNull();
  });

  it('allows video when the setting is off', async () => {
    saveGeneral(db, { audioOnly: false });
    const { results } = await core.searchReleases(ARTIST, TITLE);
    expect(results.find((r) => r.title === 'Lana_Del_Rey-Video_Games-1080p-x264-FLAC-MVID')!.rejection).toBeNull();
    saveGeneral(db, { audioOnly: true });
    expect(getGeneral(db).audioOnly).toBe(true);
  });

  it('automatic search skips video and grabs the audio release', async () => {
    const res = await core.autoSearch(ARTIST, TITLE);
    expect(res.grabbed?.release_title).toBe('Lana Del Rey - Video Games (2011) FLAC');
  });

  it('a video-only download is blocked with a clear reason and that release is not grabbed again', async () => {
    const job = path.join(downloads, 'sab', 'Lana Del Rey - Video Games (2011) FLAC');
    fs.mkdirSync(job, { recursive: true });
    fs.writeFileSync(path.join(job, 'Lana Del Rey - Video Games.mkv'), 'not audio');
    mocks.paths.sabStorage = job;
    await core.pollDownloads();
    const first = core.grabs().find((g) => g.release_title === 'Lana Del Rey - Video Games (2011) FLAC')!;
    expect(first).toMatchObject({ status: 'completed', import_status: 'blocked' });
    expect(first.import_message).toMatch(/^Video only: the download contained only video files \(1\) and no audio/);
    expect(fs.existsSync(path.join(job, 'Lana Del Rey - Video Games.mkv'))).toBe(true); // never deleted

    // The song is still wanted, so it can be searched again, but not with the same release.
    expect(core.stateFor(KEY, ARTIST, TITLE).status).toBe('missing');
    const again = await core.autoSearch(ARTIST, TITLE);
    expect(again.grabbed?.release_title).toBe('Lana Del Rey - Video Games MP3 320');
  });
});
