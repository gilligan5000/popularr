import { log, redact } from '../log.js';

export const BROWSER_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
export const APP_UA = 'Popularr/0.1 (+https://github.com/gilligan5000/popularr)';

export class HttpError extends Error {
  constructor(
    message: string,
    public status?: number,
  ) {
    super(message);
  }
}

export interface RequestOptions extends RequestInit {
  timeoutMs?: number;
}

/** fetch() with timeout, a sane User-Agent and secret-safe error messages. */
export async function httpFetch(url: string, opts: RequestOptions = {}): Promise<Response> {
  const { timeoutMs = 20000, ...init } = opts;
  const headers = new Headers(init.headers);
  if (!headers.has('User-Agent')) headers.set('User-Agent', APP_UA);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    log.debug(`HTTP ${init.method ?? 'GET'} ${url}`);
    return await fetch(url, { ...init, headers, signal: controller.signal });
  } catch (err) {
    const reason = (err as Error).name === 'AbortError' ? `timed out after ${timeoutMs}ms` : (err as Error).message;
    const cause = (err as { cause?: { code?: string } }).cause?.code;
    throw new HttpError(redact(`Request to ${safeOrigin(url)} failed: ${reason}${cause ? ` (${cause})` : ''}`));
  } finally {
    clearTimeout(timer);
  }
}

export async function httpText(url: string, opts: RequestOptions = {}): Promise<string> {
  const res = await httpFetch(url, opts);
  const body = await res.text();
  if (!res.ok) throw new HttpError(`${safeOrigin(url)} returned HTTP ${res.status}`, res.status);
  return body;
}

export async function httpJson<T = unknown>(url: string, opts: RequestOptions = {}): Promise<T> {
  const text = await httpText(url, { ...opts, headers: { Accept: 'application/json', ...(opts.headers as object) } });
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new HttpError(`${safeOrigin(url)} did not return JSON`);
  }
}

/** Origin + path only (no query string), for error messages. */
export function safeOrigin(url: string): string {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname}`;
  } catch {
    return '<invalid url>';
  }
}

export function joinUrl(base: string, path: string): string {
  return `${base.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
