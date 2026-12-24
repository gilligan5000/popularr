import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Check, Loader, Plus } from 'lucide-react';
import { useApp } from '../App';
import { api, post, type ChartDetail } from '../api';
import { useToast } from '../components/common';

interface Source { id: string; name: string; description: string; allowCustomKey: boolean; customKeyHint?: string }
interface ChartDef {
  key: string; name: string; category: string; description?: string;
  kind?: 'daily' | 'weekly' | 'rolling' | 'yearly' | 'fixed'; ranked?: boolean; defaultRefreshHours?: number;
}

const KIND_LABEL: Record<string, string> = { fixed: 'Fixed list', yearly: 'Yearly list', rolling: 'Updated often' };

function refreshText(h?: number): string | null {
  if (!h) return null;
  return h % 24 === 0 ? `refreshes every ${h / 24} day${h === 24 ? '' : 's'}` : `refreshes every ${h} hours`;
}

export function AddChartPage() {
  const { charts, reloadCharts } = useApp();
  const navigate = useNavigate();
  const toast = useToast();
  const [sources, setSources] = useState<Source[]>([]);
  const [source, setSource] = useState('billboard');
  const [catalog, setCatalog] = useState<ChartDef[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [customKey, setCustomKey] = useState('');
  const [adding, setAdding] = useState<string | null>(null);
  const [autoSearch, setAutoSearch] = useState(false);

  useEffect(() => { api<Source[]>('/sources').then(setSources).catch((e: Error) => setError(e.message)); }, []);
  useEffect(() => {
    setCatalog(null);
    setError(null);
    api<ChartDef[]>(`/sources/${source}/charts`).then(setCatalog).catch((e: Error) => setError(e.message));
  }, [source]);

  const existing = useMemo(() => new Map(charts.filter((c) => c.provider === source).map((c) => [c.key, c.id])), [charts, source]);
  const groups = useMemo(() => {
    const f = filter.toLowerCase();
    const m = new Map<string, ChartDef[]>();
    for (const c of catalog ?? []) {
      if (f && !`${c.name} ${c.category} ${c.key}`.toLowerCase().includes(f)) continue;
      m.set(c.category, [...(m.get(c.category) ?? []), c]);
    }
    return [...m.entries()];
  }, [catalog, filter]);
  const src = sources.find((s) => s.id === source);

  const add = async (key: string, name?: string, category?: string) => {
    setAdding(key);
    try {
      const d = await post<ChartDetail & { refreshError?: string }>('/charts', { provider: source, key, name, category, autoSearch });
      await reloadCharts();
      if (d.refreshError) toast(`Added, but the first refresh failed: ${d.refreshError}`, 'error');
      else toast(`Added ${d.name} (${d.tracks.length} songs)`, 'success');
      navigate(`/chart/${d.id}`);
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setAdding(null);
    }
  };

  return (
    <div className="content">
      <h1 className="page-title">Add New Chart</h1>
      <div className="panel">
        <div className="form-row">
          <label>Source</label>
          <div>
            <select className="input" value={source} onChange={(e) => setSource(e.target.value)}>
              {sources.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
            {src && <div className="help">{src.description}</div>}
          </div>
        </div>
        <div className="form-row">
          <label>Search automatically</label>
          <div>
            <input type="checkbox" checked={autoSearch} onChange={(e) => setAutoSearch(e.target.checked)} />
            <div className="help">When a refresh brings new songs, search for the missing ones automatically.</div>
          </div>
        </div>
        {src?.allowCustomKey && (
          <div className="form-row">
            <label>Custom chart</label>
            <div>
              <div style={{ display: 'flex', gap: 8, maxWidth: 520 }}>
                <input className="input" placeholder="e.g. hot-dance-electronic-songs" value={customKey} onChange={(e) => setCustomKey(e.target.value)} />
                <button className="btn primary" disabled={!customKey.trim() || !!adding} onClick={() => add(customKey.trim())}><Plus size={14} />Add</button>
              </div>
              {src.customKeyHint && <div className="help">{src.customKeyHint}</div>}
            </div>
          </div>
        )}
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16 }}>
        <input className="input" style={{ maxWidth: 360 }} placeholder="Filter charts…" value={filter} onChange={(e) => setFilter(e.target.value)} />
        {catalog && <span className="muted">{catalog.length} charts available</span>}
      </div>
      {error && <div className="alert error">{error}</div>}
      {!catalog && !error && <div className="empty"><Loader className="spin" /> Loading chart catalog…</div>}
      {groups.map(([cat, list]) => (
        <div key={cat} className="catalog-group">
          <h4>{cat}</h4>
          <div className="catalog-list">
            {list.map((c) => {
              const id = existing.get(c.key);
              return (
                <div key={c.key} className={`catalog-item${id ? ' added' : ''}`}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ color: '#eee' }}>{c.name}</div>
                    {(c.kind && KIND_LABEL[c.kind]) || c.ranked === false ? (
                      <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', margin: '3px 0' }}>
                        {c.kind && KIND_LABEL[c.kind] && <span className="label" title={refreshText(c.defaultRefreshHours) ?? undefined}>{KIND_LABEL[c.kind]}</span>}
                        {c.ranked === false && <span className="label" title="The source does not rank this list; songs keep page order">Unranked</span>}
                      </div>
                    ) : null}
                    {c.description && <div className="muted" style={{ fontSize: 11 }}>{c.description}</div>}
                    <div className="muted" style={{ fontSize: 11 }}>{c.key}{refreshText(c.defaultRefreshHours) ? ` · ${refreshText(c.defaultRefreshHours)}` : ''}</div>
                  </div>
                  {id
                    ? <button className="btn small" onClick={() => navigate(`/chart/${id}`)}><Check size={13} />Added</button>
                    : <button className="btn small primary" disabled={!!adding} onClick={() => add(c.key, c.name, c.category)}>
                        {adding === c.key ? <Loader size={13} className="spin" /> : <Plus size={13} />}Add
                      </button>}
                </div>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}
