import { Activity as ActivityIcon, RefreshCw, Trash2 } from 'lucide-react';
import { api, del, post, type Grab } from '../api';
import { Loading, ToolbarButton, usePoll, useToast } from '../components/common';
import { formatBytes, timeAgo } from '../format';

const STATUS_CLASS: Record<Grab['status'], string> = { grabbed: 'grabbed', downloading: 'downloading', completed: 'downloaded', failed: 'failed' };

export function ActivityPage() {
  const toast = useToast();
  const { data, error, reload, setData } = usePoll(() => api<Grab[]>('/activity'), 5000);

  const poll = async () => {
    try {
      setData(await post<Grab[]>('/activity/refresh'));
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  };
  const remove = async (g: Grab) => {
    await del(`/activity/${g.id}`);
    void reload();
  };

  return (
    <>
      <div className="toolbar">
        <ToolbarButton icon={<RefreshCw size={20} />} label="Check Clients" onClick={poll} />
      </div>
      <div className="content">
        <h1 className="page-title">Activity</h1>
        <div className="alert info">Popularr only hands releases to your download clients and tracks their progress. It never imports, moves or renames files – point your client's completed folder at your music library (or let another tool do the import), then rescan.</div>
        {error && <div className="alert error">{error}</div>}
        {!data ? <Loading /> : data.length === 0 ? (
          <div className="empty"><ActivityIcon size={56} /><p>No grabs yet</p></div>
        ) : (
          <div className="panel" style={{ padding: 0 }}>
            <table className="table">
              <thead><tr><th>Song</th><th>Release</th><th>Protocol</th><th>Indexer → Client</th><th>Size</th><th>Status</th><th>Grabbed</th><th></th></tr></thead>
              <tbody>
                {data.map((g) => (
                  <tr key={g.id}>
                    <td><div style={{ color: '#eee' }}>{g.title}</div><div className="muted" style={{ fontSize: 12 }}>{g.artist}</div></td>
                    <td style={{ wordBreak: 'break-word', maxWidth: 380 }}>{g.release_title}{g.message && <div className="muted" style={{ fontSize: 11 }}>{g.message}</div>}</td>
                    <td><span className={`label ${g.protocol}`}>{g.protocol}</span></td>
                    <td className="muted">{g.indexer_name ?? '-'} → {g.client_name ?? '-'}</td>
                    <td>{formatBytes(g.size)}</td>
                    <td style={{ minWidth: 120 }}>
                      <span className={`label ${STATUS_CLASS[g.status]}`}>{g.status}</span>
                      {g.status === 'downloading' && g.progress != null && (
                        <div className="progress" style={{ marginTop: 6 }}><div className="bg-downloading" style={{ width: `${g.progress}%` }} /></div>
                      )}
                    </td>
                    <td className="muted">{timeAgo(g.grabbed_at)}</td>
                    <td><button className="btn small" title="Remove from history (does not touch the download client)" onClick={() => remove(g)}><Trash2 size={13} /></button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}
