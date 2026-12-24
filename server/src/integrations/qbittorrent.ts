import type { Provider } from './providers.js';
import { httpFetch, joinUrl } from '../util/http.js';
import type { ClientItemStatus } from './sabnzbd.js';

/** qBittorrent WebUI API v2. Popularr only adds torrents and reads their state. */
interface Settings {
  baseUrl: string;
  username?: string;
  password?: string;
  category?: string;
  paused?: boolean;
}

const sessions = new Map<number, { cookie: string; at: number }>();

async function login(p: Provider, force = false): Promise<string> {
  const s = p.settings as unknown as Settings;
  const cached = sessions.get(p.id);
  if (!force && cached && Date.now() - cached.at < 30 * 60_000) return cached.cookie;
  const res = await httpFetch(joinUrl(s.baseUrl, '/api/v2/auth/login'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Referer: s.baseUrl, Origin: s.baseUrl },
    body: new URLSearchParams({ username: s.username ?? '', password: s.password ?? '' }).toString(),
    timeoutMs: 10000,
  });
  const body = await res.text();
  if (res.status === 403) throw new Error('qBittorrent: IP banned after too many failed logins');
  if (!res.ok || body.trim() !== 'Ok.') throw new Error('qBittorrent: login failed (check username/password)');
  const cookie = (res.headers.get('set-cookie') ?? '').split(';')[0];
  sessions.set(p.id, { cookie, at: Date.now() });
  return cookie;
}

async function api(p: Provider, path: string, init: RequestInit = {}): Promise<Response> {
  const s = p.settings as unknown as Settings;
  for (let attempt = 0; attempt < 2; attempt++) {
    const cookie = await login(p, attempt > 0);
    const headers = new Headers(init.headers);
    if (cookie) headers.set('Cookie', cookie);
    headers.set('Referer', s.baseUrl);
    const res = await httpFetch(joinUrl(s.baseUrl, path), { ...init, headers, timeoutMs: 20000 });
    if (res.status !== 403) return res;
    sessions.delete(p.id);
  }
  throw new Error('qBittorrent: not authorised');
}

export async function testQbittorrent(p: Provider): Promise<string> {
  sessions.delete(p.id);
  const res = await api(p, '/api/v2/app/version');
  if (!res.ok) throw new Error(`qBittorrent returned HTTP ${res.status}`);
  return `Connected to qBittorrent ${(await res.text()).trim()}`;
}

/** Add a torrent either from a magnet link or from .torrent file content. `tag` identifies it later. */
export async function addTorrent(p: Provider, source: { magnet?: string; file?: Buffer }, tag: string): Promise<string> {
  const s = p.settings as unknown as Settings;
  const form = new FormData();
  if (source.magnet) form.append('urls', source.magnet);
  else if (source.file) form.append('torrents', new Blob([new Uint8Array(source.file)], { type: 'application/x-bittorrent' }), `${tag}.torrent`);
  else throw new Error('No torrent source');
  if (s.category) form.append('category', s.category);
  form.append('tags', `popularr,${tag}`);
  if (s.paused) {
    form.append('paused', 'true');
    form.append('stopped', 'true');
  }
  const res = await api(p, '/api/v2/torrents/add', { method: 'POST', body: form });
  const body = (await res.text()).trim();
  if (!res.ok || body === 'Fails.') throw new Error(`qBittorrent did not accept the torrent (${body || res.status})`);
  return tag;
}

export async function qbitStatus(p: Provider, tags: string[]): Promise<Map<string, ClientItemStatus>> {
  const out = new Map<string, ClientItemStatus>();
  if (!tags.length) return out;
  const res = await api(p, '/api/v2/torrents/info?tag=popularr');
  if (!res.ok) throw new Error(`qBittorrent returned HTTP ${res.status}`);
  const list = (await res.json()) as Array<{ tags: string; progress: number; state: string; content_path?: string; save_path?: string; name?: string }>;
  for (const t of list) {
    const tag = t.tags.split(',').map((x) => x.trim()).find((x) => tags.includes(x));
    if (!tag) continue;
    const failed = ['error', 'missingFiles'].includes(t.state);
    out.set(tag, failed
      ? { status: 'failed', message: `Torrent state: ${t.state}` }
      : t.progress >= 1
        ? { status: 'completed', progress: 100, path: t.content_path || (t.save_path && t.name ? `${t.save_path.replace(/\/+$/, '')}/${t.name}` : undefined) }
        : { status: 'downloading', progress: Math.round(t.progress * 1000) / 10, message: t.state });
  }
  return out;
}
