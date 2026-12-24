import { describe, expect, it } from 'vitest';
import { buildQueries, rankReleases, scoreRelease } from '../src/search/scoring.js';
import type { Release } from '../src/integrations/newznab.js';

const rel = (title: string, extra: Partial<Release> = {}): Release => ({
  guid: title, title, downloadUrl: `http://x/${encodeURIComponent(title)}`, size: 40 * 1024 * 1024, protocol: 'usenet',
  indexerId: 1, indexerName: 'ix', categories: [3000], ...extra,
});
const prefs = { preferredFormat: 'flac' as const, maxReleaseSizeMb: 1500, minSeeders: 1 };
const wanted = { artist: 'Mariah Carey', title: 'All I Want For Christmas Is You' };

describe('scoreRelease', () => {
  it('accepts a clean single and prefers the configured format', () => {
    const flac = scoreRelease(rel('Mariah_Carey-All_I_Want_For_Christmas_Is_You-SINGLE-WEB-FLAC-2019'), wanted, prefs);
    const mp3 = scoreRelease(rel('Mariah Carey - All I Want For Christmas Is You (2019) MP3 320'), wanted, prefs);
    expect(flac.rejection).toBeNull();
    expect(mp3.rejection).toBeNull();
    expect(flac.score).toBeGreaterThan(mp3.score);
  });

  it('rejects wrong versions, other artists, packs and oversize', () => {
    expect(scoreRelease(rel('Mariah Carey - All I Want For Christmas Is You (Karaoke Version)'), wanted, prefs).rejection).toMatch(/version/);
    expect(scoreRelease(rel('Michael Buble - All I Want For Christmas Is You'), wanted, prefs).rejection).toMatch(/Artist/);
    expect(scoreRelease(rel('Mariah Carey - Merry Christmas'), wanted, prefs).rejection).toMatch(/Title/);
    expect(scoreRelease(rel('Mariah Carey - Discography FLAC All I Want For Christmas Is You'), wanted, prefs).rejection).toMatch(/compilation/);
    expect(scoreRelease(rel('Mariah Carey - All I Want For Christmas Is You', { size: 5e9 }), wanted, prefs).rejection).toMatch(/large/);
    expect(scoreRelease(rel('Mariah Carey - All I Want For Christmas Is You', { protocol: 'torrent', seeders: 0 }), wanted, prefs).rejection).toMatch(/seeders/);
  });

  it('allows a remix when the chart entry itself is a remix', () => {
    const w = { artist: 'Artist', title: 'Song (Remix)' };
    expect(scoreRelease(rel('Artist - Song (Remix) WEB'), w, prefs).rejection).toBeNull();
  });

  it('does not treat words from the real title as variants ("Live" songs)', () => {
    const w = { artist: 'Live', title: 'Lightning Crashes' };
    expect(scoreRelease(rel('Live - Lightning Crashes'), w, prefs).rejection).toBeNull();
  });

  it('matches featured-artist chart entries', () => {
    const w = { artist: 'Morgan Wallen Featuring Tate McRae', title: 'What I Want' };
    expect(scoreRelease(rel('Morgan Wallen feat. Tate McRae - What I Want (2025) [WEB FLAC]'), w, prefs).rejection).toBeNull();
  });
});

describe('rankReleases', () => {
  it('dedupes and sorts accepted results first', () => {
    const list = rankReleases([
      rel('Mariah Carey - All I Want For Christmas Is You (Live)'),
      rel('Mariah Carey - All I Want For Christmas Is You MP3 128kbps'),
      rel('Mariah Carey - All I Want For Christmas Is You SINGLE WEB FLAC'),
      rel('Mariah Carey - All I Want For Christmas Is You SINGLE WEB FLAC', { guid: 'dupe' }),
    ], wanted, prefs);
    expect(list).toHaveLength(3);
    expect(list[0].title).toContain('FLAC');
    expect(list[2].rejection).not.toBeNull();
  });
});

describe('buildQueries', () => {
  it('uses primary artist and cleaned title', () => {
    expect(buildQueries('Morgan Wallen Featuring Tate McRae', 'What I Want')).toEqual(['morgan wallen what i want']);
    expect(buildQueries('Shaboozey', 'A Bar Song (Tipsy)')).toEqual(['shaboozey a bar song tipsy', 'shaboozey a bar song']);
  });
});
