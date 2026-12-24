import { XMLParser } from 'fast-xml-parser';
import type { Provider } from './providers.js';
import { httpText, joinUrl } from '../util/http.js';

/** Newznab (Usenet) and Torznab (torrent) share the same API; Prowlarr and Jackett expose both. */
export interface Release {
  guid: string;
  title: string;
  downloadUrl: string;
  infoUrl?: string;
  size: number;
  publishDate?: string;
  protocol: 'usenet' | 'torrent';
  indexerId: number;
  indexerName: string;
  seeders?: number;
  peers?: number;
  categories: number[];
}

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', parseTagValue: false });

function asArray<T>(v: T | T[] | undefined): T[] {
  return v === undefined ? [] : Array.isArray(v) ? v : [v];
}

function text(v: unknown): string {
  if (v === undefined || v === null) return '';
  if (typeof v === 'object') return String((v as Record<string, unknown>)['#text'] ?? '');
  return String(v);
}

export class IndexerError extends Error {}

export function parseNewznabXml(xml: string, indexer: Pick<Provider, 'id' | 'name' | 'implementation'>): Release[] {
  const doc = parser.parse(xml) as Record<string, any>;
  if (doc.error) {
    const e = doc.error;
    throw new IndexerError(`Indexer error ${e['@_code'] ?? ''}: ${e['@_description'] ?? 'unknown'}`.trim());
  }
  const channel = doc.rss?.channel;
  if (!channel) throw new IndexerError('Response is not a Newznab/Torznab RSS feed');
  const protocol = indexer.implementation === 'torznab' ? 'torrent' : 'usenet';
  return asArray(channel.item).map((item: Record<string, any>) => {
    const attrs: Record<string, string[]> = {};
    for (const a of [...asArray(item['newznab:attr']), ...asArray(item['torznab:attr'])]) {
      const name = String(a['@_name'] ?? '').toLowerCase();
      (attrs[name] ??= []).push(String(a['@_value'] ?? ''));
    }
    const enclosure = asArray(item.enclosure)[0] as Record<string, string> | undefined;
    const link = text(item.link);
    const downloadUrl = enclosure?.['@_url'] || (attrs.magneturl?.[0] ?? '') || link;
    const size = Number(attrs.size?.[0] ?? enclosure?.['@_length'] ?? item.size ?? 0) || 0;
    const seeders = attrs.seeders ? Number(attrs.seeders[0]) : undefined;
    const peers = attrs.peers ? Number(attrs.peers[0]) : undefined;
    return {
      guid: text(item.guid) || downloadUrl,
      title: text(item.title).trim(),
      downloadUrl,
      infoUrl: text(item.comments) || (link && link !== downloadUrl ? link : undefined),
      size,
      publishDate: text(item.pubDate) || undefined,
      protocol,
      indexerId: indexer.id,
      indexerName: indexer.name,
      seeders,
      peers,
      // All category attributes, plus plain <category>3020</category> elements some feeds use instead.
      categories: [...new Set([...(attrs.category ?? []), ...asArray(item.category).map((c) => text(c))]
        .filter((c) => /^\d+$/.test(c.trim())).map(Number))],
    } satisfies Release;
  }).filter((r: Release) => r.title && r.downloadUrl);
}

function apiUrl(p: Provider, params: Record<string, string>): string {
  const s = p.settings as { baseUrl: string; apiPath?: string; apiKey: string };
  const url = new URL(joinUrl(s.baseUrl, s.apiPath || '/api'));
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  url.searchParams.set('apikey', s.apiKey);
  return url.toString();
}

export async function testIndexer(p: Provider): Promise<string> {
  const xml = await httpText(apiUrl(p, { t: 'caps' }), { timeoutMs: 15000 });
  const doc = parser.parse(xml) as Record<string, any>;
  if (doc.error) throw new IndexerError(`Indexer error ${doc.error['@_code']}: ${doc.error['@_description']}`);
  if (!doc.caps) throw new IndexerError('Unexpected response (no <caps>); check URL and API path');
  // caps does not always validate the key, so also run a tiny search.
  await searchIndexer(p, 'test', 1);
  const title = doc.caps.server?.['@_title'];
  return `Connected${title ? ` to ${title}` : ''}`;
}

export async function searchIndexer(p: Provider, query: string, limit = 100): Promise<Release[]> {
  const s = p.settings as { categories?: string };
  // The categories are sent exactly as configured. The default (3000,3010,3040) includes the parent
  // Audio category 3000, which also covers 3020 Audio/Video. It is kept on purpose: many indexers tag
  // music only with 3000, so narrowing it would lose real audio results. Video results are rejected
  // during scoring instead (see detectVideo in search/scoring.ts).
  const xml = await httpText(
    apiUrl(p, { t: 'search', q: query, cat: s.categories || '3000', limit: String(limit), extended: '1' }),
    { timeoutMs: 30000 },
  );
  return parseNewznabXml(xml, p);
}
