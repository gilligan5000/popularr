import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { redact, registerSecret } from '../src/log.js';
import { hashPassword, verifyPassword } from '../src/auth.js';
import { buildProvider, maskProvider, SECRET_PLACEHOLDER } from '../src/integrations/providers.js';

describe('write confinement', () => {
  const forbidden = /\b(writeFile|appendFile|rename|unlink|rm|rmdir|mkdir|copyFile|cp|chmod|chown|utimes|truncate|symlink|link|createWriteStream|writeSync|ftruncate)\w*\s*\(|\bopen(?:Sync)?\s*\([^)]*,\s*['"][wa+r]+['"]/g;
  const srcDir = new URL('../src/', import.meta.url).pathname;
  const files = (fs.readdirSync(srcDir, { recursive: true }) as string[]).filter((f) => f.endsWith('.ts')).map((f) => f.split(path.sep).join('/'));

  it('only src/files/fileops.ts modifies files (db.ts may create the data folder)', () => {
    expect(files).toContain('files/fileops.ts');
    for (const f of files) {
      if (f === 'files/fileops.ts') continue;
      const src = fs.readFileSync(path.join(srcDir, f), 'utf8');
      const hits = [...src.matchAll(forbidden)].map((m) => m[0].replace(/\s*\($/, ''));
      const allowed = f === 'db.ts' ? hits.filter((x) => x !== 'mkdirSync') : hits;
      expect(allowed, `${f} must not modify files`).toEqual([]);
    }
  });

  it('the library scanner stays strictly read-only', () => {
    const src = fs.readFileSync(path.join(srcDir, 'library/scanner.ts'), 'utf8');
    expect(src).not.toMatch(/fileops/);
    expect([...src.matchAll(forbidden)].map((m) => m[0])).toEqual([]);
  });
});

describe('secret handling', () => {
  it('redacts secrets in URLs, JSON and registered values', () => {
    expect(redact('GET http://x/api?t=search&apikey=abc123&q=x')).toBe('GET http://x/api?t=search&apikey=<redacted>&q=x');
    expect(redact('{"apiKey":"zzz"}')).toBe('{"apiKey":"<redacted>"}');
    registerSecret('super-secret-value');
    expect(redact('error with super-secret-value inside')).toBe('error with <redacted> inside');
  });

  it('masks secrets and keeps stored value when placeholder is sent back', () => {
    const stored = { id: 1, ...buildProvider({ implementation: 'sabnzbd', name: 'SAB', settings: { baseUrl: 'http://sab:8080/', apiKey: 'k3y' } }) };
    expect(stored.settings.baseUrl).toBe('http://sab:8080');
    expect(maskProvider(stored).settings.apiKey).toBe(SECRET_PLACEHOLDER);
    const updated = buildProvider({ implementation: 'sabnzbd', name: 'SAB', settings: { ...stored.settings, apiKey: SECRET_PLACEHOLDER } }, stored);
    expect(updated.settings.apiKey).toBe('k3y');
    expect(() => buildProvider({ implementation: 'sabnzbd', name: 'x', settings: { baseUrl: 'ftp://x', apiKey: 'a' } })).toThrow(/http/);
    expect(() => buildProvider({ implementation: 'sabnzbd', name: 'x', settings: { baseUrl: 'http://x' } })).toThrow(/required/);
  });

  it('hashes passwords with scrypt', () => {
    const h = hashPassword('hunter22hunter');
    expect(h).toMatch(/^scrypt\$/);
    expect(verifyPassword('hunter22hunter', h)).toBe(true);
    expect(verifyPassword('wrong', h)).toBe(false);
  });
});
