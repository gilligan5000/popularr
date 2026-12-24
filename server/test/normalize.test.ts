import { describe, expect, it } from 'vitest';
import {
  artistMatches, cleanTitle, normalizeText, parseFromPath, primaryArtist, splitArtists, titleMatches, trackKey,
} from '../src/util/normalize.js';

describe('normalizeText', () => {
  it('strips diacritics, punctuation and case', () => {
    expect(normalizeText('Beyoncé')).toBe('beyonce');
    expect(normalizeText("Choosin' Texas")).toBe('choosin texas');
    expect(normalizeText('Ke$ha')).toBe('kesha');
    expect(normalizeText('Simon & Garfunkel')).toBe('simon and garfunkel');
  });
});

describe('cleanTitle', () => {
  it('removes feat./remaster/edit noise but keeps meaningful parentheticals', () => {
    expect(cleanTitle('Song (feat. Someone)')).toBe('Song');
    expect(cleanTitle('Song [Explicit]')).toBe('Song');
    expect(cleanTitle('Bohemian Rhapsody - Remastered 2011')).toBe('Bohemian Rhapsody');
    expect(cleanTitle('Song - Radio Edit')).toBe('Song');
    expect(cleanTitle('Song ft. X')).toBe('Song');
    expect(cleanTitle('A Bar Song (Tipsy)')).toBe('A Bar Song (Tipsy)');
  });
});

describe('splitArtists', () => {
  it('splits featuring, &, x, with and commas', () => {
    expect(splitArtists('Morgan Wallen Featuring Tate McRae')).toEqual(['morgan wallen', 'tate mcrae']);
    expect(splitArtists('Kendrick Lamar & SZA')).toEqual(['kendrick lamar', 'sza']);
    expect(splitArtists('Bad Bunny X Drake')).toEqual(['bad bunny', 'drake']);
    expect(primaryArtist('The Weeknd')).toBe('weeknd');
  });
});

describe('artistMatches', () => {
  it('matches primary or featured artists in either direction', () => {
    expect(artistMatches('Morgan Wallen Featuring Tate McRae', ['Morgan Wallen'])).toBe(true);
    expect(artistMatches('Lady Gaga & Bruno Mars', ['Bruno Mars, Lady Gaga'])).toBe(true);
    expect(artistMatches('Simon & Garfunkel', ['Simon and Garfunkel'])).toBe(true);
    expect(artistMatches('Beyonce', ['Beyoncé'])).toBe(true);
    expect(artistMatches('The Weeknd', ['Weeknd'])).toBe(true);
    expect(artistMatches('Taylor Swift', ['Ed Sheeran'])).toBe(false);
    expect(artistMatches('Drake', [null, ''])).toBe(false);
  });
});

describe('titleMatches', () => {
  it('handles noise and parentheticals', () => {
    expect(titleMatches('A Bar Song (Tipsy)', 'A Bar Song')).toBe(true);
    expect(titleMatches('A Bar Song (Tipsy)', 'A Bar Song (Tipsy) [Explicit]')).toBe(true);
    expect(titleMatches('Die With A Smile', 'Die With a Smile (feat. Bruno Mars)')).toBe(true);
    expect(titleMatches('Last Christmas', 'Last Christmas - Remastered')).toBe(true);
  });
  it('rejects different versions and different songs', () => {
    expect(titleMatches('Espresso', 'Espresso (Remix)')).toBe(false);
    expect(titleMatches('Espresso', 'Espresso - Live')).toBe(false);
    expect(titleMatches('Espresso', 'Please Please Please')).toBe(false);
    expect(titleMatches('Espresso (Remix)', 'Espresso (Remix)')).toBe(true);
  });
});

describe('trackKey', () => {
  it('is stable across formatting differences', () => {
    expect(trackKey('Mariah Carey', 'All I Want For Christmas Is You')).toBe(trackKey('MARIAH CAREY', 'All I Want for Christmas Is You'));
    expect(trackKey('Morgan Wallen Featuring Tate McRae', 'What I Want')).toBe(trackKey('Morgan Wallen', 'What I Want (feat. Tate McRae)'));
  });
});

describe('parseFromPath', () => {
  it('parses common file naming schemes', () => {
    expect(parseFromPath('Wham!/Last Christmas/01 - Last Christmas.mp3')).toMatchObject({ artist: 'Wham!', title: 'Last Christmas' });
    expect(parseFromPath('Singles/Mariah Carey - All I Want For Christmas Is You.flac')).toMatchObject({ artist: 'Mariah Carey', title: 'All I Want For Christmas Is You' });
    expect(parseFromPath('03 Brenda Lee - Rockin Around.m4a')).toMatchObject({ artist: 'Brenda Lee', title: 'Rockin Around' });
  });
});
