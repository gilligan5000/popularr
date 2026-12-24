import type { Provider } from './providers.js';
import { httpFetch, httpJson, joinUrl } from '../util/http.js';

/** SABnzbd JSON API. Popularr adds NZBs and reads queue/history (incl. the final storage path for importing). */
interface Settings {
  baseUrl: string;
  apiKey: string;
  category?: string;
  priority?: string;
}

function url(p: Provider, params: Record<string, string>): string {
  const s = p.settings as unknown as Settings;
  const u = new URL(joinUrl(s.baseUrl, '/api'));
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  u.searchParams.set('output', 'json');
  u.searchParams.set('apikey', s.apiKey);
  return u.toString();
}

export async function testSabnzbd(p: Provider): Promise<string> {
  const v = await httpJson<{ version?: string }>(url(p, { mode: 'version' }), { timeoutMs: 10000 });
  // "version" does not require a valid key; "queue" does.
  const q = await httpJson<{ status?: boolean; error?: string; queue?: unknown }>(url(p, { mode: 'queue', limit: '1' }));
  if (q.error || q.status === false || !q.queue) throw new Error(`SABnzbd rejected the request: ${q.error ?? 'invalid API key'}`);
  return `Connected to SABnzbd ${v.version ?? ''}`.trim();
}

/** Upload NZB content (fetched by Popularr from the indexer) to SABnzbd. Returns nzo_id. */
export async function addNzb(p: Provider, nzb: Buffer, name: string): Promise<string> {
  const s = p.settings as unknown as Settings;
  const form = new FormData();
  form.append('name', new Blob([new Uint8Array(nzb)], { type: 'application/x-nzb' }), `${name}.nzb`);
  const params: Record<string, string> = { mode: 'addfile', nzbname: name };
  if (s.category) params.cat = s.category;
  if (s.priority && s.priority !== '-100') params.priority = s.priority;
  const res = await httpFetch(url(p, params), { method: 'POST', body: form, timeoutMs: 30000 });
  const body = (await res.json().catch(() => ({}))) as { status?: boolean; nzo_ids?: string[]; error?: string };
  if (!res.ok || !body.status || !body.nzo_ids?.length) {
    throw new Error(`SABnzbd did not accept the NZB: ${body.error ?? `HTTP ${res.status}`}`);
  }
  return body.nzo_ids[0];
}

export interface ClientItemStatus {
  status: 'downloading' | 'completed' | 'failed' | 'unknown';
  progress?: number;
  message?: string;
  /** Final location of the completed download, as the client sees it. */
  path?: string;
}

export async function sabStatus(p: Provider, ids: string[]): Promise<Map<string, ClientItemStatus>> {
  const out = new Map<string, ClientItemStatus>();
  if (!ids.length) return out;
  const q = await httpJson<{ queue?: { slots?: Array<{ nzo_id: string; percentage: string; status: string }> } }>(
    url(p, { mode: 'queue', nzo_ids: ids.join(',') }),
  );
  for (const s of q.queue?.slots ?? []) {
    out.set(s.nzo_id, { status: 'downloading', progress: Number(s.percentage) || 0, message: s.status });
  }
  const h = await httpJson<{ history?: { slots?: Array<{ nzo_id: string; status: string; fail_message?: string; storage?: string }> } }>(
    url(p, { mode: 'history', nzo_ids: ids.join(','), limit: String(Math.max(ids.length, 50)) }),
  );
  for (const s of h.history?.slots ?? []) {
    const st = s.status.toLowerCase();
    out.set(s.nzo_id, st === 'completed'
      ? { status: 'completed', progress: 100, path: s.storage || undefined }
      : st === 'failed'
        ? { status: 'failed', message: s.fail_message || 'Download failed' }
        : { status: 'downloading', message: s.status });
  }
  return out;
}
