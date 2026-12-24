import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { redact, registerSecret } from '../src/log.js';
import { hashPassword, verifyPassword } from '../src/auth.js';
import { buildProvider, maskProvider, SECRET_PLACEHOLDER } from '../src/integrations/providers.js';

describe('read-only guarantee', () => {
  it('library code never uses file-mutating fs APIs', () => {
    const dir = new URL('../src/library/', import.meta.url).pathname;
    const forbidden = /\b(writeFile|appendFile|rename|unlink|rm|rmdir|mkdir|copyFile|chmod|chown|utimes|truncate|symlink|createWriteStream|writeSync|ftruncate)\w*\s*\(/;
    for (const f of fs.readdirSync(dir)) {
      const src = fs.readFileSync(path.join(dir, f), 'utf8');
      expect(forbidden.test(src), `${f} must not modify files`).toBe(false);
    }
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
