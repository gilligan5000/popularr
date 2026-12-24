export type TrackStatus = 'available' | 'grabbed' | 'downloading' | 'downloaded' | 'failed' | 'missing';

export interface Track {
  id: number;
  key: string;
  artist: string;
  title: string;
  imageUrl: string | null;
  rank: number | null;
  lastWeek: number | null;
  peak: number | null;
  weeksOnChart: number | null;
  onChart: boolean;
  monitored: boolean;
  firstSeen: string;
  droppedAt: string | null;
  status: TrackStatus;
  library?: { source: 'folder' | 'plex'; artist: string; title: string; album?: string | null; path?: string; format?: string };
  grab?: {
    id: number; status: string; releaseTitle: string; progress: number | null; message: string | null; grabbedAt: string;
    importStatus?: 'imported' | 'blocked' | 'skipped' | null; importMessage?: string | null;
  };
  charts?: string[];
}

export interface ChartSummary {
  id: number;
  provider: string;
  providerName?: string;
  /** null = regular chart (weekly/daily). */
  listKind?: 'daily' | 'weekly' | 'rolling' | 'yearly' | 'fixed' | null;
  /** False when the source does not rank the list (songs keep page order). */
  ranked?: boolean;
  key: string;
  name: string;
  category: string | null;
  monitored: boolean;
  autoSearch: boolean;
  refreshHours: number;
  lastRefreshedAt: string | null;
  chartDate: string | null;
  lastError: string | null;
  coverUrl: string | null;
  refreshing?: boolean;
  schedule: Schedule | null;
  scheduleText: string;
  searchAfterRefresh: boolean;
  timezone: string;
  nextRunAt: string | null;
  nextRunText: string;
  lastRunAt: string | null;
  lastRunText: string;
  stats: { total: number; available: number; wanted: number; missing: number; dropped: number };
}

export type Schedule =
  | { type: 'interval'; every: number; unit: 'hours' | 'days' | 'weeks' }
  | { type: 'weekly'; weekday: number; time: string; everyWeeks: number; anchor?: string };

export interface ChartDetail extends ChartSummary {
  tracks: Track[];
}

export interface Release {
  id: string;
  title: string;
  size: number;
  protocol: 'usenet' | 'torrent';
  indexer: string;
  seeders?: number;
  peers?: number;
  publishDate?: string;
  score: number;
  rejection: string | null;
  reasons: string[];
  format: string;
  infoUrl?: string;
}

export interface SearchAllState {
  running: boolean;
  scope: string;
  chartId: number | null;
  total: number;
  done: number;
  grabbed: number;
  notFound: number;
  skipped: number;
  errors: number;
  current: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  cancelRequested: boolean;
  events: Array<{ time: string; track: string; result: string; ok: boolean }>;
}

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
  kind: 'indexer' | 'downloadClient' | 'mediaServer';
  implementation: string;
  name: string;
  protocol?: 'usenet' | 'torrent';
  fields: FieldDef[];
}

export interface Integration {
  id: number;
  kind: ImplementationDef['kind'];
  implementation: string;
  name: string;
  enabled: boolean;
  priority: number;
  settings: Record<string, unknown>;
}

export interface Grab {
  id: number;
  track_key: string;
  artist: string;
  title: string;
  release_title: string;
  protocol: 'usenet' | 'torrent';
  indexer_name: string | null;
  client_name: string | null;
  size: number | null;
  status: 'grabbed' | 'downloading' | 'completed' | 'failed';
  progress: number | null;
  message: string | null;
  grabbed_at: string;
  updated_at: string;
  import_status?: 'imported' | 'blocked' | 'skipped' | null;
  import_message?: string | null;
  imported_path?: string | null;
}

export interface PlanItem {
  id: string;
  source: string;
  dest: string;
  artist: string;
  title: string;
  album: string | null;
  status: 'move' | 'album' | 'conflict';
  selected: boolean;
  reason?: string;
  fromChart: boolean;
}

export interface OrganizePlan {
  items: PlanItem[];
  alreadyOrganized: number;
  writable: boolean;
  blockedReason?: string;
  format: { file: string; folder: string; rename: boolean };
}

export interface ApplyResult {
  batchId: string;
  moved: Array<{ source: string; dest: string }>;
  failed: Array<{ source: string; error: string }>;
}

export interface MoveBatch {
  batchId: string;
  kind: string;
  createdAt: string;
  files: number;
  undoneAt: string | null;
  canUndo: boolean;
  moves: Array<{ source: string; dest: string; method: string }>;
}

export interface MediaSettings {
  renameFiles: boolean;
  fileFormat: string;
  folderFormat: string;
  rootFolder: string;
  replaceIllegal: boolean;
  colonReplacement: 'dash' | 'spaceDash' | 'delete';
  importCompleted: boolean;
  torrentImportMode: 'hardlink' | 'copy';
  remotePathMappings: Array<{ remote: string; local: string }>;
  plexRefresh: boolean;
}

export interface MediaSettingsResponse extends MediaSettings {
  defaults: MediaSettings;
  tokens: Array<{ token: string; description: string; example: string }>;
  roots: string[];
  musicReadOnly: boolean;
  downloadsPath: string | null;
  writeBlockedReason: string | null;
}

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

let onUnauthorized: (() => void) | null = null;
export function setUnauthorizedHandler(fn: () => void) {
  onUnauthorized = fn;
}

export async function api<T = unknown>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method: opts.method ?? 'GET',
    credentials: 'same-origin',
    headers: {
      Accept: 'application/json',
      'X-Requested-With': 'popularr',
      ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : undefined;
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/auth/')) onUnauthorized?.();
    throw new ApiError(res.status, (data as { error?: string })?.error ?? `HTTP ${res.status}`);
  }
  return data as T;
}

export const post = <T = unknown>(path: string, body: unknown = {}) => api<T>(path, { method: 'POST', body });
export const put = <T = unknown>(path: string, body: unknown = {}) => api<T>(path, { method: 'PUT', body });
export const del = <T = unknown>(path: string) => api<T>(path, { method: 'DELETE' });
