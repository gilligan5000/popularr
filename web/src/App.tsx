import logoUrl from './assets/logo.svg?inline';
import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { Activity, BarChart3, ListMusic, LogOut, Search, Server, Settings as SettingsIcon, Library as LibraryIcon, TriangleAlert, Loader } from 'lucide-react';
import { api, del, post, setUnauthorizedHandler, type ChartSummary, type SearchAllState } from './api';
import { ToastProvider, useToast } from './components/common';
import { AuthPage } from './pages/Auth';
import { ChartsPage } from './pages/Charts';
import { AddChartPage } from './pages/AddChart';
import { ChartDetailPage } from './pages/ChartDetail';
import { WantedPage } from './pages/Wanted';
import { ActivityPage } from './pages/Activity';
import { LibraryPage } from './pages/Library';
import { SettingsPage } from './pages/Settings';
import { SystemPage } from './pages/System';

interface AuthStatus { authDisabled: boolean; setupRequired: boolean; user: { username: string } | null }

// ---------------------------------------------------------------- shared app state
interface AppState {
  charts: ChartSummary[];
  reloadCharts: () => Promise<void>;
  job: SearchAllState | null;
  startSearchAll: (chartId: number | null) => Promise<void>;
  cancelSearchAll: () => Promise<void>;
}
const AppCtx = createContext<AppState>(null as unknown as AppState);
export const useApp = () => useContext(AppCtx);

export default function App() {
  const [auth, setAuth] = useState<AuthStatus | null>(null);
  const loadAuth = useCallback(() => api<AuthStatus>('/auth/status').then(setAuth).catch(() => setAuth({ authDisabled: false, setupRequired: false, user: null })), []);
  useEffect(() => {
    void loadAuth();
    setUnauthorizedHandler(() => setAuth((a) => (a ? { ...a, user: null } : a)));
  }, [loadAuth]);

  if (!auth) return null;
  return (
    <ToastProvider>
      {!auth.authDisabled && (auth.setupRequired || !auth.user)
        ? <AuthPage setup={auth.setupRequired} onDone={loadAuth} />
        : <Shell username={auth.authDisabled ? null : auth.user?.username ?? null} onLogout={loadAuth} />}
    </ToastProvider>
  );
}

function Shell({ username, onLogout }: { username: string | null; onLogout: () => void }) {
  const toast = useToast();
  const [charts, setCharts] = useState<ChartSummary[]>([]);
  const [job, setJob] = useState<SearchAllState | null>(null);

  const reloadCharts = useCallback(async () => {
    try {
      setCharts(await api<ChartSummary[]>('/charts'));
    } catch { /* surfaced on pages */ }
  }, []);
  const loadJob = useCallback(async () => {
    try {
      setJob(await api<SearchAllState>('/search-all'));
    } catch { /* ignore */ }
  }, []);

  useEffect(() => {
    void reloadCharts();
    void loadJob();
  }, [reloadCharts, loadJob]);
  useEffect(() => {
    const t = setInterval(() => void loadJob(), job?.running ? 2000 : 10000);
    return () => clearInterval(t);
  }, [job?.running, loadJob]);
  // When a job finishes, refresh the chart stats once.
  const [wasRunning, setWasRunning] = useState(false);
  useEffect(() => {
    if (job?.running) setWasRunning(true);
    else if (wasRunning) {
      setWasRunning(false);
      void reloadCharts();
      if (job) toast(`Search finished: ${job.grabbed} grabbed, ${job.notFound} not found, ${job.skipped} skipped`, 'success');
    }
  }, [job, wasRunning, reloadCharts, toast]);

  const startSearchAll = useCallback(async (chartId: number | null) => {
    try {
      setJob(await post<SearchAllState>('/search-all', { chartId }));
      toast('Searching all missing songs…');
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  }, [toast]);
  const cancelSearchAll = useCallback(async () => {
    setJob(await del<SearchAllState>('/search-all'));
  }, []);

  const logout = async () => {
    await post('/auth/logout');
    onLogout();
  };

  return (
    <AppCtx.Provider value={{ charts, reloadCharts, job, startSearchAll, cancelSearchAll }}>
      <Header username={username} onLogout={logout} />
      <Sidebar charts={charts} job={job} onCancel={cancelSearchAll} />
      <main className="main">
        <Routes>
          <Route path="/" element={<ChartsPage />} />
          <Route path="/add" element={<AddChartPage />} />
          <Route path="/chart/:id" element={<ChartDetailPage />} />
          <Route path="/wanted" element={<WantedPage />} />
          <Route path="/activity" element={<ActivityPage />} />
          <Route path="/library" element={<LibraryPage />} />
          <Route path="/settings" element={<Navigate to="/settings/general" replace />} />
          <Route path="/settings/:tab" element={<SettingsPage />} />
          <Route path="/system" element={<SystemPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
    </AppCtx.Provider>
  );
}

function Header({ username, onLogout }: { username: string | null; onLogout: () => void }) {
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  return (
    <header className="header">
      <NavLink to="/" className="logo"><img src={logoUrl} alt="" />Popularr</NavLink>
      <form className="search" onSubmit={(e) => { e.preventDefault(); navigate(`/library?q=${encodeURIComponent(q)}`); }}>
        <Search size={16} />
        <input placeholder="Search your library" value={q} onChange={(e) => setQ(e.target.value)} />
      </form>
      <div className="right">
        {username && <span className="muted" style={{ fontSize: 13 }}>{username}</span>}
        {username && <button className="icon-btn" onClick={onLogout} title="Log out"><LogOut size={18} /></button>}
      </div>
    </header>
  );
}

function Sidebar({ charts, job, onCancel }: { charts: ChartSummary[]; job: SearchAllState | null; onCancel: () => void }) {
  const loc = useLocation();
  const inCharts = loc.pathname === '/' || loc.pathname.startsWith('/chart') || loc.pathname === '/add';
  const item = (to: string, icon: React.ReactNode, label: string, end = false) => (
    <NavLink to={to} end={end} className={({ isActive }) => `item${isActive ? ' active' : ''}`}>{icon}{label}</NavLink>
  );
  return (
    <nav className="sidebar">
      <NavLink to="/" end className={() => `item${inCharts ? ' active' : ''}`}><BarChart3 size={18} />Charts</NavLink>
      {inCharts && (
        <div className="children">
          <NavLink to="/add">Add New Chart</NavLink>
          {charts.map((c) => (
            <NavLink key={c.id} to={`/chart/${c.id}`} title={c.name}>
              {c.lastError && <TriangleAlert size={11} color="#ffa500" style={{ marginRight: 4 }} />}{c.name}
            </NavLink>
          ))}
        </div>
      )}
      {item('/wanted', <ListMusic size={18} />, 'Wanted')}
      {item('/activity', <Activity size={18} />, 'Activity')}
      {item('/library', <LibraryIcon size={18} />, 'Library')}
      {item('/settings/general', <SettingsIcon size={18} />, 'Settings')}
      {item('/system', <Server size={18} />, 'System')}
      {job?.running && (
        <div className="job">
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: '#ddd', marginBottom: 6 }}>
            <Loader size={13} className="spin" /> Search all missing
          </div>
          <div className="progress" style={{ marginBottom: 6 }}>
            <div className="bg-grabbed" style={{ width: `${job.total ? (job.done / job.total) * 100 : 0}%` }} />
          </div>
          <div>{job.done} / {job.total} · {job.grabbed} grabbed</div>
          {job.current && <div className="muted" style={{ marginTop: 4, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{job.current}</div>}
          <button className="btn small" style={{ marginTop: 8 }} onClick={onCancel} disabled={job.cancelRequested}>
            {job.cancelRequested ? 'Stopping…' : 'Stop'}
          </button>
        </div>
      )}
    </nav>
  );
}
