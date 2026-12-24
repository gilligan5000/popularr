import type { DB } from '../db.js';
import { registerSecret } from '../log.js';

/**
 * Generic "provider" store (indexers, download clients, media servers), similar in spirit to how
 * *arr apps keep a definition per configured integration: an implementation name + a settings bag.
 * Secret fields are never sent back to the browser; the UI receives a placeholder instead.
 */
export type ProviderKind = 'indexer' | 'downloadClient' | 'mediaServer';

export interface FieldDef {
  name: string;
  label: string;
  type: 'text' | 'url' | 'password' | 'number' | 'checkbox' | 'select';
  required?: boolean;
  secret?: boolean;
  default?: string | number | boolean;
  help?: string;
  options?: Array<{ value: string; label: string }>;
}

export interface ImplementationDef {
  kind: ProviderKind;
  implementation: string;
  name: string;
  protocol?: 'usenet' | 'torrent';
  fields: FieldDef[];
}

export const SECRET_PLACEHOLDER = '********';

export const IMPLEMENTATIONS: ImplementationDef[] = [
  {
    kind: 'indexer',
    implementation: 'newznab',
    name: 'Newznab (Usenet)',
    protocol: 'usenet',
    fields: [
      { name: 'baseUrl', label: 'URL', type: 'url', required: true, help: 'e.g. http://prowlarr:9696/1 or https://api.nzbgeek.info' },
      { name: 'apiPath', label: 'API Path', type: 'text', default: '/api' },
      { name: 'apiKey', label: 'API Key', type: 'password', secret: true, required: true },
      { name: 'categories', label: 'Categories', type: 'text', default: '3000,3010,3040', help: 'Comma separated Newznab audio categories' },
    ],
  },
  {
    kind: 'indexer',
    implementation: 'torznab',
    name: 'Torznab (Torrent)',
    protocol: 'torrent',
    fields: [
      { name: 'baseUrl', label: 'URL', type: 'url', required: true, help: 'e.g. http://prowlarr:9696/2 or http://jackett:9117/api/v2.0/indexers/all/results/torznab' },
      { name: 'apiPath', label: 'API Path', type: 'text', default: '/api' },
      { name: 'apiKey', label: 'API Key', type: 'password', secret: true, required: true },
      { name: 'categories', label: 'Categories', type: 'text', default: '3000,3010,3040' },
      { name: 'minSeeders', label: 'Minimum Seeders', type: 'number', default: 1 },
    ],
  },
  {
    kind: 'downloadClient',
    implementation: 'sabnzbd',
    name: 'SABnzbd',
    protocol: 'usenet',
    fields: [
      { name: 'baseUrl', label: 'URL', type: 'url', required: true, help: 'e.g. http://sabnzbd:8080' },
      { name: 'apiKey', label: 'API Key', type: 'password', secret: true, required: true },
      { name: 'category', label: 'Category', type: 'text', default: 'music', help: 'Your existing post-processing (e.g. Lidarr/beets) picks it up from here' },
      { name: 'priority', label: 'Priority', type: 'select', default: '-100', options: [
        { value: '-100', label: 'Default' }, { value: '-1', label: 'Low' }, { value: '0', label: 'Normal' },
        { value: '1', label: 'High' }, { value: '2', label: 'Force' },
      ] },
    ],
  },
  {
    kind: 'downloadClient',
    implementation: 'qbittorrent',
    name: 'qBittorrent',
    protocol: 'torrent',
    fields: [
      { name: 'baseUrl', label: 'URL', type: 'url', required: true, help: 'e.g. http://qbittorrent:8080' },
      { name: 'username', label: 'Username', type: 'text' },
      { name: 'password', label: 'Password', type: 'password', secret: true },
      { name: 'category', label: 'Category', type: 'text', default: 'music' },
      { name: 'paused', label: 'Add Paused', type: 'checkbox', default: false },
    ],
  },
  {
    kind: 'mediaServer',
    implementation: 'plex',
    name: 'Plex Media Server',
    fields: [
      { name: 'baseUrl', label: 'URL', type: 'url', required: true, help: 'e.g. http://plex:32400' },
      { name: 'token', label: 'X-Plex-Token', type: 'password', secret: true, required: true },
      { name: 'sections', label: 'Music Library IDs', type: 'text', help: 'Optional comma separated section ids; empty = all music libraries' },
    ],
  },
];

export interface ProviderRow {
  id: number;
  kind: ProviderKind;
  implementation: string;
  name: string;
  enabled: number;
  priority: number;
  settings: string;
}

export interface Provider {
  id: number;
  kind: ProviderKind;
  implementation: string;
  name: string;
  enabled: boolean;
  priority: number;
  settings: Record<string, unknown>;
}

export function getImplementation(implementation: string): ImplementationDef {
  const def = IMPLEMENTATIONS.find((i) => i.implementation === implementation);
  if (!def) throw new Error(`Unknown implementation "${implementation}"`);
  return def;
}

function fromRow(row: ProviderRow): Provider {
  const settings = JSON.parse(row.settings) as Record<string, unknown>;
  const def = getImplementation(row.implementation);
  for (const f of def.fields) if (f.secret) registerSecret(settings[f.name] as string);
  return { ...row, enabled: !!row.enabled, settings };
}

/** Browser-safe copy: secret values replaced with a placeholder (or empty when unset). */
export function maskProvider(p: Provider): Provider {
  const def = getImplementation(p.implementation);
  const settings = { ...p.settings };
  for (const f of def.fields) {
    if (f.secret) settings[f.name] = settings[f.name] ? SECRET_PLACEHOLDER : '';
  }
  return { ...p, settings };
}

export function listProviders(db: DB, kind?: ProviderKind): Provider[] {
  const rows = (kind
    ? db.prepare('SELECT * FROM providers WHERE kind = ? ORDER BY priority, id').all(kind)
    : db.prepare('SELECT * FROM providers ORDER BY priority, id').all()) as ProviderRow[];
  return rows.map(fromRow);
}

export function getProviderById(db: DB, id: number): Provider | undefined {
  const row = db.prepare('SELECT * FROM providers WHERE id = ?').get(id) as ProviderRow | undefined;
  return row ? fromRow(row) : undefined;
}

export interface ProviderInput {
  implementation: string;
  name: string;
  enabled?: boolean;
  priority?: number;
  settings?: Record<string, unknown>;
}

/** Validate input and merge secrets: a placeholder means "keep the stored value". */
export function buildProvider(input: ProviderInput, existing?: Provider): Omit<Provider, 'id'> {
  const def = getImplementation(input.implementation);
  if (existing && existing.implementation !== def.implementation) throw new Error('Implementation cannot be changed');
  const raw = input.settings ?? {};
  const settings: Record<string, unknown> = {};
  for (const f of def.fields) {
    let v = raw[f.name];
    if (f.secret && (v === SECRET_PLACEHOLDER || v === undefined)) v = existing?.settings[f.name] ?? '';
    if (v === undefined || v === null || v === '') v = f.default ?? '';
    if (f.type === 'number') v = Number(v) || 0;
    if (f.type === 'checkbox') v = v === true || v === 'true';
    if (f.type === 'url' && v) {
      const s = String(v).trim().replace(/\/+$/, '');
      if (!/^https?:\/\/[^\s]+$/i.test(s)) throw new Error(`${f.label} must be an http(s) URL`);
      v = s;
    }
    if (f.required && (v === '' || v === undefined)) throw new Error(`${f.label} is required`);
    settings[f.name] = typeof v === 'string' ? v.trim() : v;
  }
  const name = String(input.name ?? '').trim() || def.name;
  return {
    kind: def.kind,
    implementation: def.implementation,
    name,
    enabled: input.enabled ?? true,
    priority: Math.max(1, Math.min(50, Number(input.priority ?? existing?.priority ?? 25) || 25)),
    settings,
  };
}

export function saveProvider(db: DB, data: Omit<Provider, 'id'>, id?: number): Provider {
  const settings = JSON.stringify(data.settings);
  if (id) {
    db.prepare('UPDATE providers SET name=?, enabled=?, priority=?, settings=? WHERE id=?').run(
      data.name, data.enabled ? 1 : 0, data.priority, settings, id,
    );
    return getProviderById(db, id)!;
  }
  const info = db
    .prepare('INSERT INTO providers(kind, implementation, name, enabled, priority, settings) VALUES(?,?,?,?,?,?)')
    .run(data.kind, data.implementation, data.name, data.enabled ? 1 : 0, data.priority, settings);
  return getProviderById(db, Number(info.lastInsertRowid))!;
}

export function deleteProvider(db: DB, id: number): void {
  db.prepare('DELETE FROM providers WHERE id = ?').run(id);
}
