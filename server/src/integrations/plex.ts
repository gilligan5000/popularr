import type { Provider } from './providers.js';
import { httpFetch, httpJson, joinUrl } from '../util/http.js';

/** Plex integration: lists music libraries and their tracks; can ask Plex to rescan after imports. */
interface Settings {
  baseUrl: string;
  token: string;
  sections?: string;
}

export interface PlexTrack {
  ratingKey: string;
  section: string;
  title: string;
  artist: string;
  albumArtist: string;
  album: string;
}

function headers(p: Provider, extra: Record<string, string> = {}): Record<string, string> {
  const s = p.settings as unknown as Settings;
  return {
    Accept: 'application/json',
    'X-Plex-Token': s.token,
    'X-Plex-Product': 'Popularr',
    'X-Plex-Client-Identifier': 'popularr',
    ...extra,
  };
}

interface Section { key: string; title: string; type: string }

export async function plexMusicSections(p: Provider): Promise<Section[]> {
  const s = p.settings as unknown as Settings;
  const res = await httpJson<{ MediaContainer?: { Directory?: Section[] } }>(joinUrl(s.baseUrl, '/library/sections'), {
    headers: headers(p),
    timeoutMs: 15000,
  });
  const all = (res.MediaContainer?.Directory ?? []).filter((d) => d.type === 'artist');
  const wanted = (s.sections ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  return wanted.length ? all.filter((d) => wanted.includes(String(d.key))) : all;
}

export async function testPlex(p: Provider): Promise<string> {
  const sections = await plexMusicSections(p);
  if (!sections.length) return 'Connected, but no music libraries found';
  return `Connected. Music libraries: ${sections.map((x) => `${x.title} (#${x.key})`).join(', ')}`;
}

export async function fetchPlexTracks(p: Provider): Promise<PlexTrack[]> {
  const s = p.settings as unknown as Settings;
  const tracks: PlexTrack[] = [];
  const pageSize = 2000;
  for (const section of await plexMusicSections(p)) {
    for (let start = 0; ; start += pageSize) {
      const res = await httpJson<{
        MediaContainer?: {
          totalSize?: number;
          Metadata?: Array<{ ratingKey: string; title: string; originalTitle?: string; grandparentTitle?: string; parentTitle?: string }>;
        };
      }>(joinUrl(s.baseUrl, `/library/sections/${section.key}/all?type=10`), {
        headers: headers(p, { 'X-Plex-Container-Start': String(start), 'X-Plex-Container-Size': String(pageSize) }),
        timeoutMs: 60000,
      });
      const items = res.MediaContainer?.Metadata ?? [];
      for (const m of items) {
        tracks.push({
          ratingKey: String(m.ratingKey),
          section: String(section.key),
          title: m.title,
          artist: m.originalTitle || m.grandparentTitle || '',
          albumArtist: m.grandparentTitle || '',
          album: m.parentTitle || '',
        });
      }
      const total = res.MediaContainer?.totalSize ?? 0;
      if (items.length < pageSize || (total > 0 && start + pageSize >= total)) break;
    }
  }
  return tracks;
}

/** Ask Plex to scan its music libraries for changes (after Popularr imported or moved files). */
export async function refreshPlexSections(p: Provider): Promise<void> {
  const s = p.settings as unknown as Settings;
  for (const section of await plexMusicSections(p)) {
    const res = await httpFetch(joinUrl(s.baseUrl, `/library/sections/${section.key}/refresh`), { headers: headers(p), timeoutMs: 15000 });
    if (!res.ok) throw new Error(`Plex refresh returned HTTP ${res.status}`);
  }
}
