import { describe, expect, it } from 'vitest';
import { cleanBloat, renderRelativePath, sanitizeSegment, splitCredit, validateFormat } from '../src/files/naming.js';
import { DEFAULT_MEDIA } from '../src/settings.js';

const cfg = { ...DEFAULT_MEDIA };

describe('naming', () => {
  it('strips bloat but keeps meaningful version words', () => {
    expect(cleanBloat('Jingle Bell Rock (Official Video) [320kbps]')).toBe('Jingle Bell Rock');
    expect(cleanBloat('01 - Last Christmas (Remastered 2017)')).toBe('Last Christmas');
    expect(cleanBloat('Espresso (Live)')).toBe('Espresso (Live)');
    expect(cleanBloat('Espresso (Acoustic) [www.mp3site.com]')).toBe('Espresso (Acoustic)');
    expect(cleanBloat('Blinding Lights (Chromatics Remix) (Official Audio)')).toBe('Blinding Lights (Chromatics Remix)');
    expect(cleanBloat('luther (feat. SZA)')).toBe('luther');
    expect(cleanBloat('7 rings')).toBe('7 rings');
    expect(cleanBloat('1999')).toBe('1999');
  });

  it('splits featured artists but keeps names with & intact', () => {
    expect(splitCredit('Kendrick Lamar Featuring SZA')).toEqual({ main: 'Kendrick Lamar', featured: ['SZA'] });
    expect(splitCredit('Simon & Garfunkel')).toEqual({ main: 'Simon & Garfunkel', featured: [] });
  });

  it('renders the default Artist/Singles/Artist - Title layout', () => {
    expect(renderRelativePath({ artist: 'Kendrick Lamar Featuring SZA', title: 'luther' }, '.MP3', cfg)).toBe('Kendrick Lamar/Singles/Kendrick Lamar - luther.mp3');
    expect(renderRelativePath({ artist: 'AC/DC', title: 'Back In Black: Live?' }, '.flac', cfg)).toBe('AC-DC/Singles/AC-DC - Back In Black - Live.flac');
    expect(renderRelativePath({ artist: 'The Weeknd', title: 'Hurry Up' }, '.mp3', { ...cfg, folderFormat: '{Artist NameThe}/{Album Title}', fileFormat: '{Artist Credit} - {Track Title}' }))
      .toBe('Weeknd, The/The Weeknd - Hurry Up.mp3');
    // Rename off keeps the original file name but still uses the folder layout
    expect(renderRelativePath({ artist: 'X', title: 'Y', originalFilename: 'orig name' }, '.mp3', { ...cfg, renameFiles: false })).toBe('X/Singles/orig name.mp3');
  });

  it('sanitizes reserved names, dots and long names', () => {
    const o = { replaceIllegal: true, colonReplacement: 'spaceDash' as const };
    expect(sanitizeSegment('CON', o)).toBe('CON_');
    expect(sanitizeSegment('...hidden.', o)).toBe('hidden');
    expect(sanitizeSegment('', o)).toBe('Unknown');
    expect(Buffer.byteLength(sanitizeSegment('ä'.repeat(300), o))).toBeLessThanOrEqual(180);
    expect(sanitizeSegment('Beyoncé', o)).toBe('Beyoncé'.normalize('NFC'));
  });

  it('validates formats', () => {
    expect(validateFormat('{Artist Name} - {Track Title}', 'file')).toEqual([]);
    expect(validateFormat('{Artist Name}', 'file').join()).toMatch(/Track Title/);
    expect(validateFormat('{Bogus} - {Track Title}', 'file').join()).toMatch(/unknown token/);
    expect(validateFormat('a/{Track Title}', 'file').join()).toMatch(/must not contain \//);
    expect(validateFormat('../{Artist Name}', 'folder').join()).toMatch(/\.\./);
    expect(validateFormat('/abs/{Artist Name}', 'folder').join()).toMatch(/relative/);
    expect(validateFormat('{Artist Name', 'folder').join()).toMatch(/unbalanced/);
  });
});
