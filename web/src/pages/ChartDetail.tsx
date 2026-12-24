import { useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Bookmark, BookmarkX, Eraser, FolderSync, History, LayoutGrid, List, Pencil, RefreshCw, Search, Trash2 } from 'lucide-react';
import { useApp } from '../App';
import { api, del, post, put, type ChartDetail, type Schedule, type Track } from '../api';
import { Loading, Modal, ToolbarButton, usePoll, useToast } from '../components/common';
import { InteractiveSearch, Legend, TrackCard, TrackTable, type ListMode } from '../components/tracks';
import { OrganizeModal } from '../components/organize';
import { ScheduleEditor } from '../components/schedule';
import { formatDate, timeAgo } from '../format';

type Filter = 'all' | 'missing' | 'available' | 'wanted';
const FILTERS: Array<[Filter, string]> = [['all', 'All'], ['missing', 'Missing'], ['available', 'On Disk'], ['wanted', 'In Progress']];
const matches = (t: Track, f: Filter) =>
  f === 'all' || (f === 'missing' ? t.status === 'missing' || t.status === 'failed' : f === 'available' ? t.status === 'available' : ['grabbed', 'downloading', 'downloaded'].includes(t.status));

type View = 'tiles' | 'list';
const VIEW_KEY = 'popularr.chartView';
function initialView(): View {
  try {
    return localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'tiles';
  } catch {
    return 'tiles';
  }
}

export function ChartDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const toast = useToast();
  const { job, startSearchAll, reloadCharts } = useApp();
  const jobHere = !!job?.running && job.chartId === Number(id);
  const { data: chart, error, reload } = usePoll(() => api<ChartDetail>(`/charts/${id}`), jobHere ? 4000 : 30000, [id, jobHere]);
  const [filter, setFilter] = useState<Filter>('all');
  const [refreshing, setRefreshing] = useState(false);
  const [interactive, setInteractive] = useState<Track | null>(null);
  const [editing, setEditing] = useState(false);
  const [organizing, setOrganizing] = useState(false);
  const [view, setViewState] = useState<View>(initialView);
  const setView = (v: View) => {
    setViewState(v);
    try { localStorage.setItem(VIEW_KEY, v); } catch { /* private mode */ }
  };
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [history, setHistory] = useState<Array<{ chart_date: string; fetched_at: string; entries: number }> | null>(null);

  const { onChart, dropped } = useMemo(() => {
    const tracks = (chart?.tracks ?? []).filter((t) => matches(t, filter));
    return { onChart: tracks.filter((t) => t.onChart), dropped: tracks.filter((t) => !t.onChart) };
  }, [chart, filter]);

  if (error && !chart) return <div className="content"><div className="alert error">{error}</div></div>;
  if (!chart) return <Loading />;

  const changed = () => { void reload(); void reloadCharts(); };
  const refresh = async () => {
    setRefreshing(true);
    try {
      const r = await post<{ entries: number; added: number; dropped: number }>(`/charts/${chart.id}/refresh`);
      toast(`Refreshed: ${r.entries} songs, ${r.added} new, ${r.dropped} fell off`, 'success');
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setRefreshing(false);
      changed();
    }
  };
  const toggleMonitored = async () => {
    await put(`/charts/${chart.id}`, { monitored: !chart.monitored });
    changed();
  };
  const clearDropped = async () => {
    const r = await post<{ removed: number }>(`/charts/${chart.id}/clear-dropped`);
    toast(`Removed ${r.removed} fallen-off songs`);
    changed();
  };
  const remove = async () => {
    await del(`/charts/${chart.id}`);
    await reloadCharts();
    navigate('/');
  };
  const showHistory = async () => setHistory(await api(`/charts/${chart.id}/history`));

  const s = chart.stats;
  // Week-to-week movement only makes sense for regular charts.
  const mode: ListMode = { ranked: chart.ranked !== false, movement: !chart.listKind || chart.listKind === 'weekly' || chart.listKind === 'daily' };
  const pct = (n: number) => `${s.total ? (n / s.total) * 100 : 0}%`;
  const cover = chart.coverUrl ? { backgroundImage: `url("${chart.coverUrl}")` } : undefined;

  return (
    <>
      <div className="toolbar">
        <ToolbarButton icon={<RefreshCw size={20} />} label="Refresh" onClick={refresh} disabled={refreshing} spinning={refreshing || chart.refreshing} />
        <ToolbarButton icon={<Search size={20} />} label="Search All Missing" onClick={() => startSearchAll(chart.id)} disabled={!!job?.running || s.missing === 0} spinning={jobHere} />
        <div className="sep" />
        <ToolbarButton icon={chart.monitored ? <Bookmark size={20} /> : <BookmarkX size={20} />} label={chart.monitored ? 'Monitored' : 'Unmonitored'} onClick={toggleMonitored} active={chart.monitored} />
        <ToolbarButton icon={<Pencil size={20} />} label="Edit" onClick={() => setEditing(true)} />
        <ToolbarButton icon={<History size={20} />} label="History" onClick={showHistory} />
        <ToolbarButton icon={<Eraser size={20} />} label="Clear Dropped" onClick={clearDropped} disabled={s.dropped === 0} />
        <ToolbarButton icon={<FolderSync size={20} />} label="Organize" onClick={() => setOrganizing(true)} disabled={s.available === 0} />
        <div className="sep" />
        <ToolbarButton icon={<LayoutGrid size={20} />} label="Tiles" onClick={() => setView('tiles')} active={view === 'tiles'} />
        <ToolbarButton icon={<List size={20} />} label="List" onClick={() => setView('list')} active={view === 'list'} />
        <div className="spacer" />
        <ToolbarButton icon={<Trash2 size={20} />} label="Delete" onClick={() => setConfirmDelete(true)} />
      </div>

      <div className="chart-header">
        <div className="backdrop" style={cover} />
        <div className="inner">
          <div className="poster" style={cover} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <h1>{chart.name}</h1>
            <div className="sub">{chart.providerName ?? chart.provider}{chart.category ? ` · ${chart.category}` : ''}</div>
            <div className="labels">
              {chart.listKind === 'fixed' || chart.listKind === 'yearly'
                ? <span className="label" title="This list does not change weekly">{chart.listKind === 'fixed' ? 'Fixed list' : 'Yearly list'}</span>
                : chart.listKind === 'rolling'
                  ? <span className="label">Updated {formatDate(chart.chartDate)}</span>
                  : <span className="label">Week of {formatDate(chart.chartDate)}</span>}
              {chart.ranked === false && <span className="label" title="The source does not rank this list; songs are shown in page order">Unranked · page order</span>}
              <span className="label" title={`Last run: ${chart.lastRunText}`}>Refreshed {timeAgo(chart.lastRefreshedAt)} · {chart.scheduleText}</span>
              <span className="label" title={`Times in ${chart.timezone}`}>Next: {chart.nextRunText}{chart.nextRunAt ? ` (${chart.timezone})` : ''}</span>
              <span className="label">{s.total} songs</span>
              <span className="label" style={{ background: 'var(--available)' }}>{s.available} on disk</span>
              <span className="label" style={{ background: 'var(--missing)' }}>{s.missing} missing</span>
              {s.wanted > 0 && <span className="label" style={{ background: 'var(--grabbed)' }}>{s.wanted} in progress</span>}
              {(chart.autoSearch || chart.searchAfterRefresh) && <span className="label">Auto search</span>}
            </div>
            <div className="stat-bar progress" style={{ height: 8 }}>
              <div className="bg-available" style={{ width: pct(s.available) }} />
              <div className="bg-grabbed" style={{ width: pct(s.wanted) }} />
              <div className="bg-missing" style={{ width: pct(s.missing) }} />
            </div>
          </div>
        </div>
      </div>

      <div className="content">
        {chart.lastError && <div className="alert warning">Last refresh failed: {chart.lastError}</div>}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 16, flexWrap: 'wrap', marginBottom: 18 }}>
          <div className="filter-pills">
            {FILTERS.map(([f, label]) => (
              <button key={f} className={filter === f ? 'active' : undefined} onClick={() => setFilter(f)}>{label}</button>
            ))}
          </div>
          <Legend />
        </div>

        {onChart.length === 0 && dropped.length === 0 && <div className="empty">No songs match this filter</div>}
        {view === 'list' ? (
          onChart.length > 0 && <TrackTable tracks={onChart} onChanged={changed} onInteractive={setInteractive} mode={mode} />
        ) : (
          <div className="track-grid">
            {onChart.map((t) => <TrackCard key={t.id} t={t} onChanged={changed} onInteractive={setInteractive} mode={mode} />)}
          </div>
        )}

        {dropped.length > 0 && (
          <>
            <div className="section-title">Fell off the chart <span className="muted" style={{ fontSize: 13 }}>({dropped.length})</span><span className="line" /></div>
            {view === 'list' ? <TrackTable tracks={dropped} onChanged={changed} onInteractive={setInteractive} mode={mode} /> : (
              <div className="track-grid">
                {dropped.map((t) => <TrackCard key={t.id} t={t} onChanged={changed} onInteractive={setInteractive} mode={mode} />)}
              </div>
            )}
          </>
        )}
      </div>

      {interactive && <InteractiveSearch track={interactive} onClose={() => setInteractive(null)} onGrabbed={changed} />}
      {organizing && <OrganizeModal chartId={chart.id} title={`Organize files – ${chart.name}`} onClose={() => setOrganizing(false)} onDone={changed} />}
      {editing && <EditChart chart={chart} onClose={() => setEditing(false)} onSaved={changed} />}
      {confirmDelete && (
        <Modal title={`Delete ${chart.name}?`} onClose={() => setConfirmDelete(false)}
          footer={<><button className="btn" onClick={() => setConfirmDelete(false)}>Cancel</button><button className="btn danger" onClick={remove}>Delete</button></>}>
          Removes the chart and its history from Popularr. No music files are touched.
        </Modal>
      )}
      {history && (
        <Modal title="Chart history" onClose={() => setHistory(null)}>
          {history.length === 0 ? <div className="empty">No snapshots yet</div> : (
            <table className="table">
              <thead><tr><th>Chart week</th><th>Fetched</th><th>Songs</th></tr></thead>
              <tbody>{history.map((h, i) => <tr key={i}><td>{formatDate(h.chart_date)}</td><td>{timeAgo(h.fetched_at)}</td><td>{h.entries}</td></tr>)}</tbody>
            </table>
          )}
        </Modal>
      )}
    </>
  );
}

function EditChart({ chart, onClose, onSaved }: { chart: ChartDetail; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [name, setName] = useState(chart.name);
  const [refreshHours, setRefreshHours] = useState(chart.refreshHours);
  const [autoSearch, setAutoSearch] = useState(chart.autoSearch);
  const [monitored, setMonitored] = useState(chart.monitored);
  const [schedule, setSchedule] = useState<Schedule | null>(chart.schedule);
  const [searchAfterRefresh, setSearchAfterRefresh] = useState(chart.searchAfterRefresh);
  const save = async () => {
    try {
      await put(`/charts/${chart.id}`, { name, refreshHours, autoSearch, monitored, schedule, searchAfterRefresh });
      onSaved();
      onClose();
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  };
  return (
    <Modal title={`Edit – ${chart.name}`} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={save}>Save</button></>}>
      <div className="form-row"><label>Name</label><input className="input" value={name} onChange={(e) => setName(e.target.value)} /></div>
      <div className="form-row"><label>Monitored</label><div><input type="checkbox" checked={monitored} onChange={(e) => setMonitored(e.target.checked)} /><div className="help">Unmonitored charts are not refreshed and not included in Wanted / Search all.</div></div></div>
      <div className="form-row">
        <label>Schedule</label>
        <div>
          <ScheduleEditor value={schedule} onChange={setSchedule} defaultLabel={`Every ${refreshHours} hours (default)`} />
          <div className="help">Billboard publishes new charts once a week (on Tuesdays, dated the following Saturday), so weekly or every-other-week is plenty. A scheduled run refreshes the chart and then rescans your library for matches. Runs missed while Popularr was off happen once at startup.</div>
        </div>
      </div>
      {!schedule && <div className="form-row"><label>Refresh every (hours)</label><input className="input" type="number" min={1} max={720} value={refreshHours} onChange={(e) => setRefreshHours(Number(e.target.value))} /></div>}
      <div className="form-row"><label>Then search for missing songs</label><div><input type="checkbox" checked={searchAfterRefresh} onChange={(e) => setSearchAfterRefresh(e.target.checked)} /><div className="help">After every scheduled run, search the indexers for all missing songs of this chart. Off by default.</div></div></div>
      <div className="form-row"><label>Search new entries</label><div><input type="checkbox" checked={autoSearch} onChange={(e) => setAutoSearch(e.target.checked)} /><div className="help">Search for songs that are new on the chart after a refresh.</div></div></div>
    </Modal>
  );
}
