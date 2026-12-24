import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { FolderSearch, Lock, LockOpen } from 'lucide-react';
import { api, post } from '../api';
import { ToolbarButton, usePoll, useToast } from '../components/common';
import { timeAgo } from '../format';

interface LibraryStats {
  total: number; folder: number; plex: number; roots: string[];
  scan: {
    running: boolean; phase: string; filesSeen: number; startedAt?: string;
    last?: { files: number; parsed: number; removed: number; durationMs: number; finishedAt: string; plexTracks?: number; plexError?: string;
      roots: Array<{ path: string; ok: boolean; error?: string; files: number }> };
  };
}
interface RootStatus { path: string; readable: boolean; writable: boolean }
interface LibTrack { source: 'folder' | 'plex'; artist: string; title: string; album: string | null; ref: string }

export function LibraryPage() {
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(params.get('q') ?? '');
  const [results, setResults] = useState<LibTrack[] | null>(null);
  const { data: stats, reload } = usePoll(() => api<LibraryStats>('/library'), 3000);
  const { data: status } = usePoll(() => api<{ libraryRoots: RootStatus[] }>('/system/status'), 0);

  useEffect(() => {
    const term = params.get('q') ?? '';
    setQ(term);
    const t = setTimeout(() => api<LibTrack[]>(`/library/tracks?q=${encodeURIComponent(term)}`).then(setResults).catch(() => setResults([])), 150);
    return () => clearTimeout(t);
  }, [params]);

  const scan = async () => {
    try {
      await post('/library/scan');
      toast('Library scan started');
      void reload();
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  };
  const last = stats?.scan.last;

  return (
    <>
      <div className="toolbar">
        <ToolbarButton icon={<FolderSearch size={20} />} label="Rescan Library" onClick={scan} disabled={stats?.scan.running} spinning={stats?.scan.running} />
      </div>
      <div className="content">
        <h1 className="page-title">Library</h1>
        <div className="panel">
          <h3>Overview</h3>
          <div style={{ display: 'flex', gap: 40, flexWrap: 'wrap' }}>
            <div><div style={{ fontSize: 28, color: '#fff' }}>{stats?.total ?? '–'}</div><div className="muted">unique songs</div></div>
            <div><div style={{ fontSize: 28, color: '#fff' }}>{stats?.folder ?? '–'}</div><div className="muted">from folder scan</div></div>
            <div><div style={{ fontSize: 28, color: '#fff' }}>{stats?.plex ?? '–'}</div><div className="muted">from Plex</div></div>
          </div>
          <div style={{ marginTop: 14 }} className="muted">
            {stats?.scan.running ? `Scanning (${stats.scan.phase}) – ${stats.scan.filesSeen} files seen…`
              : last ? `Last scan ${timeAgo(last.finishedAt)}: ${last.files} files, ${last.parsed} (re)read, ${last.removed} removed in ${(last.durationMs / 1000).toFixed(1)}s${last.plexTracks != null ? ` · ${last.plexTracks} Plex tracks` : ''}`
                : 'Not scanned yet'}
          </div>
          {last?.plexError && <div className="alert warning" style={{ marginTop: 10 }}>Plex: {last.plexError}</div>}
        </div>

        <div className="panel">
          <h3>Library folders (read-only)</h3>
          {status && status.libraryRoots.length === 0 && <div className="muted">No folders configured. Mount your music read-only and set POPULARR_LIBRARY_PATHS, or add folders under Settings → General.</div>}
          {status?.libraryRoots.map((r) => (
            <div key={r.path} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '6px 0' }}>
              <code style={{ color: '#eee' }}>{r.path}</code>
              {r.readable ? <span className="label available">readable</span> : <span className="label missing">not readable</span>}
              {r.writable
                ? <span className="label failed" title="Popularr never writes here, but the mount allows it. Mount with :ro for a hard guarantee."><LockOpen size={11} />writable mount</span>
                : <span className="label outline"><Lock size={11} />read-only</span>}
            </div>
          ))}
        </div>

        <div className="panel">
          <h3>Songs</h3>
          <input className="input" placeholder="Search artist or title…" value={q}
            onChange={(e) => { setQ(e.target.value); setParams(e.target.value ? { q: e.target.value } : {}, { replace: true }); }} />
          {results && (
            <table className="table" style={{ marginTop: 12 }}>
              <thead><tr><th>Artist</th><th>Title</th><th>Album</th><th>Source</th></tr></thead>
              <tbody>
                {results.map((t, i) => (
                  <tr key={`${t.source}-${t.ref}-${i}`}>
                    <td>{t.artist}</td><td style={{ color: '#eee' }}>{t.title}</td><td className="muted">{t.album ?? ''}</td>
                    <td><span className="label outline" title={t.source === 'folder' ? t.ref : undefined}>{t.source}</span></td>
                  </tr>
                ))}
                {results.length === 0 && <tr><td colSpan={4} className="muted">No songs found</td></tr>}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </>
  );
}
