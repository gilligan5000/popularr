import { useEffect, useState } from 'react';
import {
  ArrowDown, ArrowUp, Bookmark, BookmarkX, Check, CircleAlert, Download, HardDrive, Loader, Minus, Music, Search, Sparkles, User, X,
} from 'lucide-react';
import { api, post, put, type Release, type Track } from '../api';
import { formatBytes, movement, STATUS_LABEL, timeAgo } from '../format';
import { Modal, useToast } from './common';

export function StatusIcon({ status }: { status: Track['status'] }) {
  const size = 16;
  switch (status) {
    case 'available': return <HardDrive size={size} />;
    case 'downloaded': return <Check size={size} />;
    case 'downloading': return <Loader size={size} />;
    case 'grabbed': return <Download size={size} />;
    case 'failed': return <CircleAlert size={size} />;
    default: return <X size={size} />;
  }
}

function Movement({ t }: { t: Track }) {
  if (!t.onChart) return null;
  const m = movement(t.rank, t.lastWeek);
  return (
    <span className={`move ${m.kind}`} title="Movement since last week">
      {m.kind === 'up' && <><ArrowUp size={11} />{m.delta}</>}
      {m.kind === 'down' && <><ArrowDown size={11} />{m.delta}</>}
      {m.kind === 'same' && <Minus size={11} />}
      {m.kind === 'new' && <><Sparkles size={11} />NEW</>}
    </span>
  );
}

function useTrackActions(t: Track, onChanged: () => void) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const autoSearch = async () => {
    setBusy(true);
    try {
      const r = await post<{ grabbed: boolean; release?: string; message?: string }>(`/tracks/${t.id}/search`);
      toast(r.grabbed ? `Grabbed: ${r.release}` : `${t.artist} – ${t.title}: ${r.message}`, r.grabbed ? 'success' : 'info');
      onChanged();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const toggleMonitor = async () => {
    await put(`/tracks/${t.id}`, { monitored: !t.monitored });
    onChanged();
  };
  return { busy, autoSearch, toggleMonitor };
}

function trackTip(t: Track): string {
  if (t.library) {
    return `On disk via ${t.library.source === 'plex' ? 'Plex' : 'folder scan'}: ${t.library.path ?? `${t.library.artist} – ${t.library.title}`}${t.library.album ? ` (${t.library.album})` : ''}`;
  }
  if (t.grab) {
    const imp = t.grab.importStatus === 'blocked' ? ` – Import blocked: ${t.grab.importMessage ?? ''}` : '';
    return `${t.grab.releaseTitle}${t.grab.message ? ` – ${t.grab.message}` : ''}${imp}`;
  }
  return 'Not found in your library';
}

function statusText(t: Track): string {
  if (t.grab?.importStatus === 'blocked' && t.status !== 'available') return 'Import blocked';
  return `${STATUS_LABEL[t.status]}${t.status === 'downloading' && t.grab?.progress != null ? ` ${Math.round(t.grab.progress)}%` : ''}`;
}

/** How a chart's position numbers should be read: unranked lists show page order, non-weekly lists have no movement. */
export interface ListMode { ranked?: boolean; movement?: boolean }

function RankText({ t, mode }: { t: Track; mode?: ListMode }) {
  if (!t.onChart) return <>–</>;
  if (mode?.ranked === false) return <span className="muted" title="Page order on the source (not a ranking)">{t.rank}</span>;
  return <>{t.rank}</>;
}

export function TrackCard({ t, onChanged, onInteractive, mode }: { t: Track; onChanged: () => void; onInteractive: (t: Track) => void; mode?: ListMode }) {
  const { busy, autoSearch, toggleMonitor } = useTrackActions(t, onChanged);
  const missing = t.status === 'missing' || t.status === 'failed';
  const cls = ['card', 'track-card', missing ? 'missing' : '', !t.onChart ? 'dropped' : '', !t.monitored ? 'unmonitored' : ''].filter(Boolean).join(' ');
  const tip = trackTip(t);

  return (
    <div className={cls}>
      <div className="art" style={t.imageUrl ? { backgroundImage: `url("${t.imageUrl}")` } : undefined}>
        {!t.imageUrl && <div className="noart"><Music size={48} /></div>}
        <div className="rank"><RankText t={t} mode={mode} /></div>
        {mode?.movement !== false && <Movement t={t} />}
        <div className={`status-icon bg-${t.status}`} title={`${STATUS_LABEL[t.status]} · ${tip}`}><StatusIcon status={t.status} /></div>
        <div className="actions">
          <button title="Automatic search" onClick={autoSearch} disabled={busy || t.status === 'available'}>
            {busy ? <Loader size={15} className="spin" /> : <Search size={15} />}
          </button>
          <button title="Interactive search" onClick={() => onInteractive(t)}><User size={15} /></button>
          <button title={t.monitored ? 'Unmonitor' : 'Monitor'} onClick={toggleMonitor}>
            {t.monitored ? <Bookmark size={15} /> : <BookmarkX size={15} />}
          </button>
        </div>
      </div>
      <div className={`statusbar bg-${t.status}`} />
      <div className="body">
        <div className="title" title={t.title}>{t.title}</div>
        <div className="artist" title={t.artist}>{t.artist}</div>
        <div className="foot">
          <span className={`label ${t.status}`} title={tip}>{statusText(t)}</span>
          <span className="stats">
            {t.onChart
              ? <>{t.peak ? `Peak ${t.peak}` : ''}{t.weeksOnChart ? ` · ${t.weeksOnChart}w` : ''}</>
              : <>Dropped {timeAgo(t.droppedAt)}</>}
          </span>
        </div>
      </div>
    </div>
  );
}

/** Compact list view of a chart: one row per song. */
export function TrackTable({ tracks, onChanged, onInteractive, mode }: { tracks: Track[]; onChanged: () => void; onInteractive: (t: Track) => void; mode?: ListMode }) {
  return (
    <div className="track-table-wrap">
      <table className="table track-table">
        <thead>
          <tr>
            <th className="num">#</th>
            <th className="col-move"></th>
            <th className="col-art"></th>
            <th>Title</th>
            <th className="col-artist">Artist</th>
            <th className="col-peak">Peak / Weeks</th>
            <th>Status</th>
            <th className="col-file">File</th>
            <th className="col-actions"></th>
          </tr>
        </thead>
        <tbody>{tracks.map((t) => <TrackRow key={t.id} t={t} onChanged={onChanged} onInteractive={onInteractive} mode={mode} />)}</tbody>
      </table>
    </div>
  );
}

function TrackRow({ t, onChanged, onInteractive, mode }: { t: Track; onChanged: () => void; onInteractive: (t: Track) => void; mode?: ListMode }) {
  const { busy, autoSearch, toggleMonitor } = useTrackActions(t, onChanged);
  const tip = trackTip(t);
  const cls = [!t.onChart ? 'dropped' : '', !t.monitored ? 'unmonitored' : ''].filter(Boolean).join(' ') || undefined;
  return (
    <tr className={cls}>
      <td className="num"><RankText t={t} mode={mode} /></td>
      <td className="col-move">{t.onChart ? mode?.movement !== false && <Movement t={t} /> : <span className="muted" style={{ fontSize: 11 }}>out</span>}</td>
      <td className="col-art">
        <div className="mini-art" style={t.imageUrl ? { backgroundImage: `url("${t.imageUrl}")` } : undefined}>{!t.imageUrl && <Music size={16} />}</div>
      </td>
      <td className="col-title">
        <div className="t" title={t.title}>{t.title}</div>
        <div className="a muted" title={t.artist}>{t.artist}</div>
      </td>
      <td className="col-artist" title={t.artist}>{t.artist}</td>
      <td className="col-peak">{t.onChart ? <>{t.peak ?? '–'} / {t.weeksOnChart ?? '–'}w</> : <span className="muted">Dropped {timeAgo(t.droppedAt)}</span>}</td>
      <td><span className={`label ${t.status}`} title={tip}><StatusIcon status={t.status} /> {statusText(t)}</span></td>
      <td className="col-file" title={t.library?.path ?? ''}>{t.library?.format ?? (t.library ? (t.library.source === 'plex' ? 'Plex' : '') : '')}</td>
      <td className="col-actions">
        <div className="row-actions">
          <button className="btn small" title="Automatic search" onClick={autoSearch} disabled={busy || t.status === 'available'}>
            {busy ? <Loader size={14} className="spin" /> : <Search size={14} />}
          </button>
          <button className="btn small" title="Interactive search" onClick={() => onInteractive(t)}><User size={14} /></button>
          <button className="btn small" title={t.monitored ? 'Unmonitor' : 'Monitor'} onClick={toggleMonitor}>
            {t.monitored ? <Bookmark size={14} /> : <BookmarkX size={14} />}
          </button>
        </div>
      </td>
    </tr>
  );
}

export function Legend() {
  return (
    <div className="legend">
      <span><i className="bg-available" />On Disk</span>
      <span><i className="bg-missing" />Missing</span>
      <span><i className="bg-grabbed" />Grabbed</span>
      <span><i className="bg-downloading" />Downloading</span>
      <span><i className="bg-downloaded" />Downloaded</span>
      <span><i style={{ background: '#666', opacity: 0.5 }} />Fell off chart</span>
    </div>
  );
}

/** Lidarr-style interactive search: every release with score, rejection reasons and a grab button. */
export function InteractiveSearch({ track, onClose, onGrabbed }: { track: Track; onClose: () => void; onGrabbed: () => void }) {
  const toast = useToast();
  const [data, setData] = useState<{ results: Release[]; errors: string[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [grabbing, setGrabbing] = useState<string | null>(null);
  const [grabbed, setGrabbed] = useState<Set<string>>(new Set());

  useEffect(() => {
    api<{ results: Release[]; errors: string[] }>(`/tracks/${track.id}/releases`).then(setData, (e: Error) => setError(e.message));
  }, [track.id]);

  const grab = async (r: Release) => {
    setGrabbing(r.id);
    try {
      const res = await post<{ release: string; client: string }>(`/releases/${r.id}/grab`);
      toast(`Sent to ${res.client}: ${res.release}`, 'success');
      setGrabbed((s) => new Set(s).add(r.id));
      onGrabbed();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setGrabbing(null);
    }
  };

  return (
    <Modal wide title={<>Interactive Search – {track.artist} – {track.title}</>} onClose={onClose}
      footer={<button className="btn" onClick={onClose}>Close</button>}>
      {error && <div className="alert error">{error}</div>}
      {data?.errors.map((e) => <div key={e} className="alert warning">{e}</div>)}
      {!data && !error && <div className="empty"><Loader className="spin" /> Searching indexers…</div>}
      {data && data.results.length === 0 && <div className="empty">No results found</div>}
      {data && data.results.length > 0 && (
        <table className="table">
          <thead>
            <tr><th>Source</th><th>Title</th><th>Indexer</th><th>Format</th><th>Size</th><th>Peers</th><th>Score</th><th></th></tr>
          </thead>
          <tbody>
            {data.results.map((r) => (
              <tr key={r.id} className={r.rejection ? 'rejected' : undefined}>
                <td><span className={`label ${r.protocol}`}>{r.protocol}</span></td>
                <td style={{ wordBreak: 'break-word' }}>
                  {r.infoUrl ? <a href={r.infoUrl} target="_blank" rel="noreferrer noopener">{r.title}</a> : r.title}
                  <div className="muted" style={{ fontSize: 11 }}>
                    {r.rejection ? <span style={{ color: '#f07070' }}>{r.rejection}</span> : r.reasons.join(' · ')}
                  </div>
                </td>
                <td>{r.indexer}</td>
                <td>{r.format}</td>
                <td>{formatBytes(r.size)}</td>
                <td>{r.protocol === 'torrent' ? `${r.seeders ?? '?'} / ${r.peers ?? '?'}` : '-'}</td>
                <td><span className={`label ${r.score >= 50 && !r.rejection ? 'available' : 'outline'}`}>{r.score}</span></td>
                <td>
                  {grabbed.has(r.id)
                    ? <span className="label downloaded"><Check size={12} />Grabbed</span>
                    : <button className="btn small" disabled={!!grabbing} onClick={() => grab(r)} title="Send to download client">
                        {grabbing === r.id ? <Loader size={13} className="spin" /> : <Download size={13} />}
                      </button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Modal>
  );
}
