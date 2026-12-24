import { useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { BarChart3, EyeOff, Plus, RefreshCw, Search } from 'lucide-react';
import { useApp } from '../App';
import { post } from '../api';
import { ToolbarButton, useToast } from '../components/common';
import { timeAgo, formatDate } from '../format';

export function ChartsPage() {
  const { charts, reloadCharts, job, startSearchAll } = useApp();
  const navigate = useNavigate();
  const toast = useToast();
  useEffect(() => { void reloadCharts(); }, [reloadCharts]);

  const refreshAll = async () => {
    toast('Refreshing all charts…');
    for (const c of charts) {
      try {
        await post(`/charts/${c.id}/refresh`);
      } catch (err) {
        toast(`${c.name}: ${(err as Error).message}`, 'error');
      }
    }
    await reloadCharts();
    toast('Charts refreshed', 'success');
  };

  return (
    <>
      <div className="toolbar">
        <ToolbarButton icon={<Plus size={20} />} label="Add Chart" onClick={() => navigate('/add')} />
        <ToolbarButton icon={<RefreshCw size={20} />} label="Refresh All" onClick={refreshAll} disabled={!charts.length} />
        <div className="sep" />
        <ToolbarButton icon={<Search size={20} />} label="Search All Missing" onClick={() => startSearchAll(null)} disabled={!charts.length || job?.running} spinning={job?.running} />
      </div>
      <div className="content">
        {charts.length === 0 ? (
          <div className="empty">
            <BarChart3 size={64} />
            <h2 style={{ fontWeight: 300 }}>No charts yet</h2>
            <p>Add the Billboard Hot 100 or any other chart to see which songs are missing from your library.</p>
            <Link to="/add" className="btn primary"><Plus size={16} />Add Chart</Link>
          </div>
        ) : (
          <div className="chart-grid">
            {charts.map((c) => {
              const pct = (n: number) => `${c.stats.total ? (n / c.stats.total) * 100 : 0}%`;
              return (
                <Link key={c.id} to={`/chart/${c.id}`} className="card chart-card">
                  <div className="cover" style={c.coverUrl ? { backgroundImage: `url("${c.coverUrl}")` } : undefined}>
                    <span className="badge label" style={{ background: 'rgba(0,0,0,0.75)' }}>{c.provider}</span>
                    {!c.monitored && <div className="unmonitored"><EyeOff size={32} /></div>}
                  </div>
                  <div className="progress" title={`${c.stats.available} on disk · ${c.stats.wanted} in progress · ${c.stats.missing} missing`}>
                    <div className="bg-available" style={{ width: pct(c.stats.available) }} />
                    <div className="bg-grabbed" style={{ width: pct(c.stats.wanted) }} />
                    <div className="bg-missing" style={{ width: pct(c.stats.missing) }} />
                  </div>
                  <div className="info">
                    <div className="name">{c.name}</div>
                    <div className="meta">{c.stats.available} / {c.stats.total} on disk · {c.stats.missing} missing</div>
                    <div className="meta">
                      {c.lastError ? <span style={{ color: '#ffa500' }}>Refresh failed</span> : <>Week of {formatDate(c.chartDate)} · {timeAgo(c.lastRefreshedAt)}</>}
                    </div>
                  </div>
                </Link>
              );
            })}
          </div>
        )}
      </div>
    </>
  );
}
