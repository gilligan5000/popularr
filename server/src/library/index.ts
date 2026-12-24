import type { DB } from '../db.js';
import { artistMatches, titleKeys, titleMatches } from '../util/normalize.js';

export interface LibraryItem {
  source: 'folder' | 'plex';
  ref: string; // file path or Plex ratingKey
  artist: string;
  albumArtist?: string | null;
  title: string;
  album?: string | null;
}

/** In-memory lookup of local tracks by normalised title, verified with artist matching. */
export class LibraryIndex {
  private byTitle = new Map<string, LibraryItem[]>();
  readonly size: number;
  readonly counts: { folder: number; plex: number };

  constructor(items: LibraryItem[]) {
    this.size = items.length;
    this.counts = { folder: 0, plex: 0 };
    for (const item of items) {
      this.counts[item.source]++;
      const { full, base } = titleKeys(item.title);
      for (const k of new Set([full, base])) {
        if (!k) continue;
        const list = this.byTitle.get(k);
        if (list) list.push(item);
        else this.byTitle.set(k, [item]);
      }
    }
  }

  find(artist: string, title: string): LibraryItem | undefined {
    const { full, base } = titleKeys(title);
    const seen = new Set<LibraryItem>();
    for (const k of [full, base]) {
      for (const item of this.byTitle.get(k) ?? []) {
        if (seen.has(item)) continue;
        seen.add(item);
        if (titleMatches(title, item.title) && artistMatches(artist, [item.artist, item.albumArtist])) return item;
      }
    }
    return undefined;
  }
}

export function loadLibraryIndex(db: DB): LibraryIndex {
  const files = db
    .prepare("SELECT path, artist, album_artist, title, album FROM library_files WHERE title IS NOT NULL AND title != ''")
    .all() as Array<{ path: string; artist: string | null; album_artist: string | null; title: string; album: string | null }>;
  const plex = db
    .prepare("SELECT rating_key, artist, album_artist, title, album FROM plex_tracks WHERE title IS NOT NULL AND title != ''")
    .all() as Array<{ rating_key: string; artist: string | null; album_artist: string | null; title: string; album: string | null }>;
  return new LibraryIndex([
    ...files.map((f) => ({ source: 'folder' as const, ref: f.path, artist: f.artist ?? '', albumArtist: f.album_artist, title: f.title, album: f.album })),
    ...plex.map((p) => ({ source: 'plex' as const, ref: p.rating_key, artist: p.artist ?? '', albumArtist: p.album_artist, title: p.title, album: p.album })),
  ]);
}
