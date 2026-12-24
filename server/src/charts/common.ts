import * as cheerio from 'cheerio';
import { BROWSER_UA, httpText } from '../util/http.js';

/** Fetches a page as text. Providers take one of these so tests can inject fixtures. */
export type FetchHtml = (url: string) => Promise<string>;

export const defaultFetchHtml: FetchHtml = (url) =>
  httpText(url, { headers: { 'User-Agent': BROWSER_UA, Accept: 'text/html' }, timeoutMs: 30000 });

/** Default refresh intervals (hours) by list type. */
export const REFRESH = { rolling: 24, yearly: 168, fixed: 720 } as const;

/** Decodes HTML entities (&amp;, &#8217;, ...) and collapses whitespace. */
export function decodeText(s: string): string {
  const text = s.includes('&') ? cheerio.load(`<p>${s.replace(/</g, '&lt;')}</p>`)('p').text() : s;
  return text.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

const QUOTES = `"'‘’“”`;

/** Strips one layer of matching-ish quote characters around a song title. */
export function stripQuotes(s: string): string {
  let t = s.trim();
  if (t.length >= 2 && QUOTES.includes(t[0]!) && QUOTES.includes(t[t.length - 1]!)) t = t.slice(1, -1).trim();
  return t;
}

/** Error message used when a page loads but no songs can be read from it. */
export function layoutChanged(site: string, what: string): Error {
  return new Error(`No songs found on the ${site} page for "${what}". The site layout may have changed; the last good list is kept.`);
}

/** Small in-memory page cache so several charts from the same page share one request. */
export class PageCache {
  private pages = new Map<string, { at: number; body: Promise<string> }>();
  constructor(
    private fetchHtml: FetchHtml,
    private ttlMs: number,
  ) {}

  get(url: string): Promise<string> {
    const hit = this.pages.get(url);
    if (hit && Date.now() - hit.at < this.ttlMs) return hit.body;
    const body = this.fetchHtml(url);
    this.pages.set(url, { at: Date.now(), body });
    body.catch(() => this.pages.delete(url)); // never cache failures
    return body;
  }
}

export const today = () => new Date().toISOString().slice(0, 10);
