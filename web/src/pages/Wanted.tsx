import { useState } from 'react';
import { ListMusic, Music, RefreshCw, Search, User } from 'lucide-react';
import { useApp } from '../App';
import { api, post, type Track } from '../api';
import { Loading, ToolbarButton, usePoll, useToast } from '../components/common';
import { InteractiveSearch } from '../components/tracks';
import { STATUS_LABEL } from '../format';

export function WantedPage() {
  const toast = useToast();
  const { job, startSearchAll } = useApp();
  const { data, error, reload } = usePoll(() => api<Track[]>('/wanted'), job?.running ? 4000 : 30000, [job?.running]);
  const [interactive, setInteractive] = useState<Track | null>(null);
  const [busy, setBusy] = useState<number | null>(null);

  const search = async (t: Track) => {
    setBusy(t.id);
    try {
      const r = await post<{ grabbed: boolean; release?: string; message?: string }>(`/tracks/${t.id}/search`);
      toast(r.grabbed ? `Grabbed: ${r.release}` : `${t.artist} – ${t.title}: ${r.message}`, r.grabbed ? 'success' : 'info');
      void reload();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(null);
    }
  };
  const missing = data?.filter((t) => t.status === 'missing' || t.status === 'failed').length ?? 0;

  return (
    <>
      <div className="toolbar">
        <ToolbarButton icon={<Search size={20} />} label="Search All Missing" onClick={() => startSearchAll(null)} disabled={!!job?.running || !missing} spinning={job?.running} />
        <ToolbarButton icon={<RefreshCw size={20} />} label="Reload" onClick={reload} />
      </div>
      <div className="content">
        <h1 className="page-title">Wanted <span className="muted" style={{ fontSize: 15 }}>– songs on monitored charts that are not on disk</span></h1>
        {error && <div className="alert error">{error}</div>}
        {!data ? <Loading /> : data.length === 0 ? (
          <div className="empty"><ListMusic size={56} /><p>Nothing wanted – every monitored song is in your library.</p></div>
        ) : (
          <div className="panel" style={{ padding: 0 }}>
            <table className="table">
              <thead><tr><th style={{ width: 52 }}></th><th>Artist</th><th>Title</th><th>Charts</th><th>Status</th><th style={{ width: 90 }}></th></tr></thead>
              <tbody>
                {data.map((t) => (
                  <tr key={t.key}>
                    <td>{t.imageUrl ? <img src={t.imageUrl} alt="" width={40} height={40} style={{ borderRadius: 3, display: 'block' }} /> : <Music size={24} color="#555" />}</td>
                    <td>{t.artist}</td>
                    <td style={{ color: '#eee' }}>{t.title}</td>
                    <td className="muted">{t.charts?.join(', ')}</td>
                    <td><span className={`label ${t.status}`} title={t.grab?.message ?? undefined}>{STATUS_LABEL[t.status]}</span></td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      <button className="btn small" title="Automatic search" disabled={busy === t.id} onClick={() => search(t)}><Search size={13} /></button>{' '}
                      <button className="btn small" title="Interactive search" onClick={() => setInteractive(t)}><User size={13} /></button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {interactive && <InteractiveSearch track={interactive} onClose={() => setInteractive(null)} onGrabbed={reload} />}
    </>
  );
}
