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

describe('audio only', () => {
  const on = { ...prefs, audioOnly: true };
  const lana = { artist: 'Lana Del Rey', title: 'Video Games' };
  const buggles = { artist: 'The Buggles', title: 'Video Killed the Radio Star' };

  it('rejects video containers, resolutions and codecs, even with an audio codec', () => {
    for (const t of [
      'Mariah Carey - All I Want For Christmas Is You.mkv',
      'Mariah.Carey-All.I.Want.For.Christmas.Is.You-1080p-x264-FLAC-MVID',
      'Mariah Carey - All I Want For Christmas Is You 720p WEB-DL H.264 AAC',
      'Mariah Carey - All I Want For Christmas Is You (Music Video) BluRay',
    ]) {
      expect(scoreRelease(rel(t), wanted, on).rejection, t).toMatch(/^Video release \(.+\), audio only is on$/);
    }
  });

  it('rejects video categories, including when several categories are given', () => {
    expect(scoreRelease(rel('Mariah Carey - All I Want For Christmas Is You', { categories: [3020] }), wanted, on).rejection).toMatch(/category 3020/);
    expect(scoreRelease(rel('Mariah Carey - All I Want For Christmas Is You', { categories: [3000, 5040] }), wanted, on).rejection).toMatch(/category 5040/);
    expect(scoreRelease(rel('Mariah Carey - All I Want For Christmas Is You FLAC', { categories: [3000, 3040] }), wanted, on).rejection).toBeNull();
  });

  it('accepts songs whose own name contains "video"', () => {
    expect(scoreRelease(rel('The Buggles - Video Killed The Radio Star (1979) FLAC'), buggles, on).rejection).toBeNull();
    expect(scoreRelease(rel('Buggles - Video Killed the Radio Star MP3 320'), buggles, on).rejection).toBeNull();
    expect(scoreRelease(rel('Lana Del Rey - Video Games [FLAC]'), lana, on).rejection).toBeNull();
    expect(scoreRelease(rel('Lana_Del_Rey-Video_Games-SINGLE-WEB-2011-MP3'), lana, on).rejection).toBeNull();
  });

  it('accepts WEB audio scene releases and plain years/DVD in names', () => {
    expect(scoreRelease(rel('Mariah_Carey-All_I_Want_For_Christmas_Is_You-WEB-2019-GRP'), wanted, on).rejection).toBeNull();
    expect(scoreRelease(rel('Mariah Carey - All I Want For Christmas Is You (DVD Edition Single) MP3'), wanted, on).rejection).toBeNull();
  });

  it('"Official Video" is only rejected when no audio format is stated', () => {
    expect(scoreRelease(rel('Lana Del Rey - Video Games (Official Video)'), lana, on).rejection).toMatch(/official video.*no audio format/);
    expect(scoreRelease(rel('Lana Del Rey - Video Games (Official Video) MP3 320'), lana, on).rejection).toBeNull();
    expect(scoreRelease(rel('Lana Del Rey - Video Games (Official Video) [FLAC]'), lana, on).rejection).toBeNull();
  });

  it('allows video when the setting is off', () => {
    const off = { ...prefs, audioOnly: false };
    expect(scoreRelease(rel('Mariah Carey - All I Want For Christmas Is You 1080p x264.mkv'), wanted, off).rejection).toBeNull();
    expect(scoreRelease(rel('Mariah Carey - All I Want For Christmas Is You', { categories: [3020] }), wanted, prefs).rejection).toBeNull();
  });
});
