import type { TrackStatus } from './api';

export function formatBytes(n: number | null | undefined): string {
  if (!n) return '-';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v >= 100 || i === 0 ? 0 : 1)} ${units[i]}`;
}

export function timeAgo(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return 'never';
  const t = Date.parse(iso.includes('T') || iso.endsWith('Z') ? iso : `${iso.replace(' ', 'T')}Z`);
  if (Number.isNaN(t)) return iso;
  const s = Math.round((now - t) / 1000);
  if (s < 0) return 'just now';
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '-';
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso}T12:00:00` : iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

export const STATUS_LABEL: Record<TrackStatus, string> = {
  available: 'On Disk',
  grabbed: 'Grabbed',
  downloading: 'Downloading',
  downloaded: 'Downloaded',
  failed: 'Failed',
  missing: 'Missing',
};

/** Movement vs last week: positive = climbed. */
export function movement(rank: number | null, lastWeek: number | null): { kind: 'up' | 'down' | 'same' | 'new'; delta: number } {
  if (!rank) return { kind: 'same', delta: 0 };
  if (!lastWeek) return { kind: 'new', delta: 0 };
  if (lastWeek > rank) return { kind: 'up', delta: lastWeek - rank };
  if (lastWeek < rank) return { kind: 'down', delta: rank - lastWeek };
  return { kind: 'same', delta: 0 };
}
