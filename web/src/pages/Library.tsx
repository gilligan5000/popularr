import { Fragment, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { FolderSearch, FolderSync, Lock, LockOpen, Undo2 } from 'lucide-react';
import { api, post, type ApplyResult, type MoveBatch } from '../api';
import { ToolbarButton, usePoll, useToast } from '../components/common';
import { OrganizeModal } from '../components/organize';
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
  const { data: status } = usePoll(() => api<{ libraryRoots: RootStatus[]; musicReadOnly: boolean; writeBlockedReason: string | null;
    libraryScanSchedule: { text: string; nextRunText: string; lastRunText: string }; timezone: string }>('/system/status'), 0);
  const { data: moves, reload: reloadMoves } = usePoll(() => api<MoveBatch[]>('/organize/history'), 30000);
  const [organizing, setOrganizing] = useState(false);
  const [openBatch, setOpenBatch] = useState<string | null>(null);
  const undo = async (b: MoveBatch) => {
    try {
      const r = await post<ApplyResult>(`/organize/undo/${encodeURIComponent(b.batchId)}`);
      toast(`Moved ${r.moved.length} file(s) back${r.failed.length ? `, ${r.failed.length} could not be moved: ${r.failed[0].error}` : ''}`, r.failed.length ? 'error' : 'success');
    } catch (err) {
      toast((err as Error).message, 'error');
    }
    void reloadMoves();
    void reload();
  };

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
        <ToolbarButton icon={<FolderSync size={20} />} label="Organize Library" onClick={() => setOrganizing(true)} />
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
          {status && <div className="muted" style={{ marginTop: 6 }}>Scan schedule: {status.libraryScanSchedule.text} · next {status.libraryScanSchedule.nextRunText} ({status.timezone})</div>}
          {last?.plexError && <div className="alert warning" style={{ marginTop: 10 }}>Plex: {last.plexError}</div>}
        </div>

        <div className="panel">
          <h3>Library folders</h3>
          {status?.musicReadOnly && <div className="alert info">Read-only mode (POPULARR_MUSIC_READONLY=true): Popularr only scans; imports and Organize are disabled.</div>}
          {status && !status.musicReadOnly && status.writeBlockedReason && <div className="alert warning">{status.writeBlockedReason}</div>}
          {status && status.libraryRoots.length === 0 && <div className="muted">No folders configured. Mount your music and set POPULARR_LIBRARY_PATHS, or add folders under Settings → General.</div>}
          {status?.libraryRoots.map((r) => (
            <div key={r.path} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '6px 0' }}>
              <code style={{ color: '#eee' }}>{r.path}</code>
              {r.readable ? <span className="label available">readable</span> : <span className="label missing">not readable</span>}
              {r.writable
                ? <span className="label available" title="Popularr can import and organize songs here. It never deletes or overwrites files."><LockOpen size={11} />writable</span>
                : <span className={`label ${status?.musicReadOnly ? 'outline' : 'failed'}`} title="Imports and Organize need write access for PUID/PGID"><Lock size={11} />read-only</span>}
            </div>
          ))}
        </div>

        <div className="panel">
          <h3>File history</h3>
          <div className="help" style={{ marginBottom: 8 }}>Every import and Organize run. Organize runs can be undone (files are moved back if their old spot is still free).</div>
          {!moves || moves.length === 0 ? <div className="muted">No files moved yet</div> : (
            <table className="table">
              <thead><tr><th>When</th><th>Type</th><th>Files</th><th></th></tr></thead>
              <tbody>
                {moves.map((b) => (
                  <Fragment key={b.batchId}>
                    <tr style={{ cursor: 'pointer' }} onClick={() => setOpenBatch(openBatch === b.batchId ? null : b.batchId)}>
                      <td>{timeAgo(b.createdAt)}</td>
                      <td>{b.kind === 'import' ? 'Import' : 'Organize'}{b.undoneAt && <span className="label outline" style={{ marginLeft: 6 }}>undone</span>}</td>
                      <td>{b.files}</td>
                      <td style={{ textAlign: 'right' }}>
                        {b.canUndo && <button className="btn small" onClick={(e) => { e.stopPropagation(); void undo(b); }}><Undo2 size={13} />Undo</button>}
                      </td>
                    </tr>
                    {openBatch === b.batchId && (
                      <tr><td colSpan={4} style={{ fontSize: 12, wordBreak: 'break-all' }}>
                        {b.moves.map((mv, i) => <div key={i}><span className="muted">{mv.source}</span> → {mv.dest} <span className="muted">({mv.method})</span></div>)}
                      </td></tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          )}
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
      {organizing && <OrganizeModal title="Organize library" onClose={() => setOrganizing(false)} onDone={() => { void reload(); void reloadMoves(); }} />}
    </>
  );
}
