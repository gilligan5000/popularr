import { RefreshCw } from 'lucide-react';
import { api } from '../api';
import { Loading, ToolbarButton, usePoll } from '../components/common';

interface Status { version: string; uptimeSec: number; node: string; authDisabled: boolean; dataDir: string; libraryRoots: Array<{ path: string; readable: boolean; writable: boolean }> }
interface LogEntry { time: string; level: string; message: string }
const LEVEL_COLOR: Record<string, string> = { error: '#f05050', warn: '#ffa500', info: '#5d9cec', debug: '#888' };

export function SystemPage() {
  const { data: status } = usePoll(() => api<Status>('/system/status'), 0);
  const { data: logs, reload } = usePoll(() => api<LogEntry[]>('/system/logs'), 10000);
  const up = status ? `${Math.floor(status.uptimeSec / 3600)}h ${Math.floor((status.uptimeSec % 3600) / 60)}m` : '';
  return (
    <>
      <div className="toolbar"><ToolbarButton icon={<RefreshCw size={20} />} label="Refresh Logs" onClick={reload} /></div>
      <div className="content">
        <h1 className="page-title">System</h1>
        {!status ? <Loading /> : (
          <div className="panel">
            <h3>Status</h3>
            {status.authDisabled && <div className="alert warning">Authentication is disabled (POPULARR_AUTH_DISABLED). Only do this behind a trusted reverse proxy that handles login.</div>}
            <table className="table"><tbody>
              <tr><td style={{ width: 200 }}>Version</td><td>{status.version}</td></tr>
              <tr><td>Uptime</td><td>{up}</td></tr>
              <tr><td>Node.js</td><td>{status.node}</td></tr>
              <tr><td>Data directory</td><td><code>{status.dataDir}</code></td></tr>
              <tr><td>Library folders</td><td>{status.libraryRoots.map((r) => <div key={r.path}><code>{r.path}</code> {r.readable ? '· readable' : '· NOT readable'} {r.writable ? '· writable' : '· read-only (imports/Organize disabled)'}</div>)}</td></tr>
            </tbody></table>
          </div>
        )}
        <div className="panel">
          <h3>Logs</h3>
          <div style={{ fontFamily: 'ui-monospace, monospace', fontSize: 12, maxHeight: 520, overflowY: 'auto' }}>
            {logs?.map((l, i) => (
              <div key={i} style={{ padding: '3px 0', borderTop: '1px solid #333', display: 'flex', gap: 10 }}>
                <span className="muted" style={{ whiteSpace: 'nowrap' }}>{new Date(l.time).toLocaleString()}</span>
                <span style={{ color: LEVEL_COLOR[l.level] ?? '#ccc', width: 44 }}>{l.level}</span>
                <span style={{ wordBreak: 'break-word' }}>{l.message}</span>
              </div>
            ))}
            {logs?.length === 0 && <div className="muted">No log entries</div>}
          </div>
        </div>
      </div>
    </>
  );
}
