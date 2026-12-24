import { useEffect, useState } from 'react';
import { NavLink, useParams } from 'react-router-dom';
import { Check, Loader, Plus, Save, TriangleAlert } from 'lucide-react';
import { api, del, post, put, type FieldDef, type ImplementationDef, type Integration } from '../api';
import { Modal, useToast } from '../components/common';

const TABS: Array<[string, string]> = [
  ['general', 'General'], ['indexers', 'Indexers'], ['downloadclients', 'Download Clients'], ['connect', 'Connect'], ['security', 'Security'],
];

export function SettingsPage() {
  const { tab = 'general' } = useParams();
  return (
    <div className="content">
      <h1 className="page-title">Settings</h1>
      <div className="tabs">
        {TABS.map(([k, label]) => <NavLink key={k} to={`/settings/${k}`} className={({ isActive }) => (isActive ? 'active' : '')}>{label}</NavLink>)}
      </div>
      {tab === 'general' && <GeneralTab />}
      {tab === 'indexers' && <IntegrationsTab kind="indexer" title="Indexers" help="Newznab (Usenet) and Torznab (torrent) indexers – e.g. Prowlarr or Jackett feeds. Searched in priority order for every song." />}
      {tab === 'downloadclients' && <IntegrationsTab kind="downloadClient" title="Download Clients" help="Usenet releases go to SABnzbd, torrents to qBittorrent. Popularr only adds downloads and reads their status; it never imports or moves files." />}
      {tab === 'connect' && <IntegrationsTab kind="mediaServer" title="Media Servers" help="Plex is used read-only: Popularr lists the tracks in your music libraries and counts them as 'On Disk'." />}
      {tab === 'security' && <SecurityTab />}
    </div>
  );
}

// ---------------------------------------------------------------- general
interface General {
  libraryPaths: string[]; libraryScanHours: number; searchDelaySeconds: number; preferredFormat: 'flac' | 'mp3' | 'any';
  minAutoGrabScore: number; maxReleaseSizeMb: number; regrabAfterDays: number; envLibraryPaths?: string[];
}

function GeneralTab() {
  const toast = useToast();
  const [g, setG] = useState<General | null>(null);
  const [paths, setPaths] = useState('');
  useEffect(() => {
    api<General>('/settings/general').then((d) => { setG(d); setPaths(d.libraryPaths.join('\n')); });
  }, []);
  if (!g) return null;
  const num = (k: keyof General) => (e: React.ChangeEvent<HTMLInputElement>) => setG({ ...g, [k]: Number(e.target.value) });
  const save = async () => {
    try {
      const { envLibraryPaths: _ignored, ...rest } = g;
      const saved = await put<General>('/settings/general', { ...rest, libraryPaths: paths.split('\n').map((p) => p.trim()).filter(Boolean) });
      setG({ ...saved, envLibraryPaths: g.envLibraryPaths });
      toast('Settings saved', 'success');
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  };
  return (
    <>
      <div className="panel">
        <h3>Library</h3>
        <div className="form-row"><label>Folders from environment</label>
          <div>{g.envLibraryPaths?.length ? g.envLibraryPaths.map((p) => <div key={p}><code>{p}</code></div>) : <span className="muted">none</span>}
            <div className="help">Set with POPULARR_LIBRARY_PATHS. Mount these read-only (:ro).</div></div></div>
        <div className="form-row"><label>Additional folders</label>
          <div><textarea className="input" rows={3} value={paths} onChange={(e) => setPaths(e.target.value)} placeholder="/music2" />
            <div className="help">One path per line (inside the container). Only read, never modified.</div></div></div>
        <div className="form-row"><label>Rescan every (hours)</label><input className="input" type="number" min={0} value={g.libraryScanHours} onChange={num('libraryScanHours')} /></div>
      </div>
      <div className="panel">
        <h3>Searching</h3>
        <div className="form-row"><label>Preferred format</label>
          <select className="input" value={g.preferredFormat} onChange={(e) => setG({ ...g, preferredFormat: e.target.value as General['preferredFormat'] })}>
            <option value="any">Any</option><option value="flac">FLAC (lossless)</option><option value="mp3">MP3</option>
          </select></div>
        <div className="form-row"><label>Minimum score to auto-grab</label>
          <div><input className="input" type="number" min={0} max={200} value={g.minAutoGrabScore} onChange={num('minAutoGrabScore')} />
            <div className="help">Automatic searches only grab the best release if it scores at least this much.</div></div></div>
        <div className="form-row"><label>Maximum release size (MB)</label><input className="input" type="number" min={1} value={g.maxReleaseSizeMb} onChange={num('maxReleaseSizeMb')} /></div>
        <div className="form-row"><label>Delay between songs (s)</label>
          <div><input className="input" type="number" min={0} value={g.searchDelaySeconds} onChange={num('searchDelaySeconds')} />
            <div className="help">Rate limit for "Search All Missing" to be gentle on your indexers.</div></div></div>
        <div className="form-row"><label>Search again after (days)</label>
          <div><input className="input" type="number" min={1} value={g.regrabAfterDays} onChange={num('regrabAfterDays')} />
            <div className="help">A grabbed song that never appears in the library becomes searchable again after this many days.</div></div></div>
      </div>
      <button className="btn primary" onClick={save}><Save size={14} />Save Changes</button>
    </>
  );
}

// ---------------------------------------------------------------- integrations
function IntegrationsTab({ kind, title, help }: { kind: ImplementationDef['kind']; title: string; help: string }) {
  const [impls, setImpls] = useState<ImplementationDef[]>([]);
  const [items, setItems] = useState<Integration[] | null>(null);
  const [editing, setEditing] = useState<{ impl: ImplementationDef; item?: Integration } | null>(null);
  const [choosing, setChoosing] = useState(false);
  const load = () => api<Integration[]>(`/integrations?kind=${kind}`).then(setItems);
  useEffect(() => {
    void load();
    api<ImplementationDef[]>('/implementations').then((all) => setImpls(all.filter((i) => i.kind === kind)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind]);

  const open = (impl: ImplementationDef, item?: Integration) => { setChoosing(false); setEditing({ impl, item }); };

  return (
    <div className="panel">
      <h3>{title}</h3>
      <p className="muted" style={{ marginTop: 0 }}>{help}</p>
      <div className="provider-cards">
        {items?.map((it) => {
          const impl = impls.find((i) => i.implementation === it.implementation);
          return (
            <div key={it.id} className="provider-card" onClick={() => impl && open(impl, it)}>
              <div className="name">{it.name}</div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <span className="label outline">{impl?.name ?? it.implementation}</span>
                {impl?.protocol && <span className={`label ${impl.protocol}`}>{impl.protocol}</span>}
                {it.enabled ? <span className="label available">Enabled</span> : <span className="label">Disabled</span>}
                {kind === 'indexer' && <span className="label outline">Priority {it.priority}</span>}
              </div>
            </div>
          );
        })}
        <div className="provider-card add" onClick={() => (impls.length === 1 ? open(impls[0]) : setChoosing(true))}><Plus size={28} /></div>
      </div>
      {choosing && (
        <Modal title={`Add ${title.replace(/s$/, '')}`} onClose={() => setChoosing(false)}>
          <div className="provider-cards">
            {impls.map((i) => (
              <div key={i.implementation} className="provider-card" onClick={() => open(i)}>
                <div className="name">{i.name}</div>
                {i.protocol && <span className={`label ${i.protocol}`}>{i.protocol}</span>}
              </div>
            ))}
          </div>
        </Modal>
      )}
      {editing && <IntegrationModal impl={editing.impl} item={editing.item} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void load(); }} />}
    </div>
  );
}

function initialSettings(fields: FieldDef[], item?: Integration): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of fields) out[f.name] = item?.settings[f.name] ?? f.default ?? (f.type === 'checkbox' ? false : '');
  return out;
}

function IntegrationModal({ impl, item, onClose, onSaved }: { impl: ImplementationDef; item?: Integration; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [name, setName] = useState(item?.name ?? impl.name);
  const [enabled, setEnabled] = useState(item?.enabled ?? true);
  const [priority, setPriority] = useState(item?.priority ?? 25);
  const [settings, setSettings] = useState(() => initialSettings(impl.fields, item));
  const [test, setTest] = useState<{ ok: boolean; message: string } | 'running' | null>(null);
  const [saving, setSaving] = useState(false);
  const body = () => ({ id: item?.id, implementation: impl.implementation, name, enabled, priority, settings });

  const runTest = async () => {
    setTest('running');
    try {
      setTest(await post<{ ok: boolean; message: string }>('/integrations/test', body()));
    } catch (err) {
      setTest({ ok: false, message: (err as Error).message });
    }
  };
  const save = async () => {
    setSaving(true);
    try {
      if (item) await put(`/integrations/${item.id}`, body());
      else await post('/integrations', body());
      toast(`${name} saved`, 'success');
      onSaved();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setSaving(false);
    }
  };
  const remove = async () => {
    if (!item) return;
    await del(`/integrations/${item.id}`);
    onSaved();
  };
  const set = (k: string, v: unknown) => setSettings((s) => ({ ...s, [k]: v }));

  return (
    <Modal title={`${item ? 'Edit' : 'Add'} ${impl.name}`} onClose={onClose}
      footer={<>
        <div className="left">{item && <button className="btn danger" onClick={remove}>Delete</button>}</div>
        <button className="btn" onClick={runTest} disabled={test === 'running'}>
          {test === 'running' ? <Loader size={14} className="spin" /> : test && test.ok ? <Check size={14} /> : test ? <TriangleAlert size={14} /> : null}Test
        </button>
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" onClick={save} disabled={saving}>Save</button>
      </>}>
      {test && test !== 'running' && <div className={`alert ${test.ok ? 'success' : 'error'}`}>{test.message}</div>}
      <div className="form-row"><label>Name</label><input className="input" value={name} onChange={(e) => setName(e.target.value)} /></div>
      <div className="form-row"><label>Enable</label><div><input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /></div></div>
      {impl.kind !== 'mediaServer' && (
        <div className="form-row"><label>Priority</label>
          <div><input className="input" type="number" min={1} max={50} value={priority} onChange={(e) => setPriority(Number(e.target.value))} />
            <div className="help">Lower numbers are used first.</div></div></div>
      )}
      {impl.fields.map((f) => (
        <div key={f.name} className="form-row">
          <label>{f.label}{f.required ? ' *' : ''}</label>
          <div>
            {f.type === 'checkbox' ? (
              <input type="checkbox" checked={!!settings[f.name]} onChange={(e) => set(f.name, e.target.checked)} />
            ) : f.type === 'select' ? (
              <select className="input" value={String(settings[f.name] ?? '')} onChange={(e) => set(f.name, e.target.value)}>
                {f.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            ) : (
              <input className="input" type={f.type === 'password' || f.secret ? 'password' : f.type === 'number' ? 'number' : 'text'}
                autoComplete="off" value={String(settings[f.name] ?? '')}
                onFocus={(e) => f.secret && e.target.value === '********' && e.target.select()}
                onChange={(e) => set(f.name, f.type === 'number' ? (e.target.value === '' ? '' : Number(e.target.value)) : e.target.value)} />
            )}
            {f.help && <div className="help">{f.help}</div>}
            {f.secret && settings[f.name] === '********' && <div className="help">Stored – leave unchanged to keep the saved value.</div>}
          </div>
        </div>
      ))}
    </Modal>
  );
}

// ---------------------------------------------------------------- security
function SecurityTab() {
  const toast = useToast();
  const [sec, setSec] = useState<{ apiKeyHint: string; authDisabled: boolean } | null>(null);
  const [newKey, setNewKey] = useState<string | null>(null);
  const [cur, setCur] = useState('');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const load = () => api<{ apiKeyHint: string; authDisabled: boolean }>('/settings/security').then(setSec);
  useEffect(() => { void load(); }, []);

  const regen = async () => {
    const r = await post<{ apiKey: string }>('/settings/security/api-key');
    setNewKey(r.apiKey);
    void load();
  };
  const changePassword = async () => {
    if (pw !== pw2) return toast('Passwords do not match', 'error');
    try {
      await post('/auth/password', { currentPassword: cur, newPassword: pw });
      toast('Password changed; other sessions were signed out', 'success');
      setCur(''); setPw(''); setPw2('');
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  };

  return (
    <>
      <div className="panel">
        <h3>API key</h3>
        <p className="muted" style={{ marginTop: 0 }}>For scripts: send it in the <code>X-Api-Key</code> header. The full key is only shown once, right after it is generated.</p>
        <div className="form-row"><label>Current key</label><code style={{ paddingTop: 8 }}>{sec?.apiKeyHint}</code></div>
        {newKey && <div className="alert success">New API key (copy it now): <code style={{ userSelect: 'all' }}>{newKey}</code></div>}
        <button className="btn danger" onClick={regen}>Regenerate API key</button>
      </div>
      <div className="panel">
        <h3>Change password</h3>
        {sec?.authDisabled ? <div className="alert warning">Authentication is disabled via POPULARR_AUTH_DISABLED.</div> : (
          <>
            <div className="form-row"><label>Current password</label><input className="input" type="password" autoComplete="current-password" value={cur} onChange={(e) => setCur(e.target.value)} /></div>
            <div className="form-row"><label>New password</label><input className="input" type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} /></div>
            <div className="form-row"><label>Confirm</label><input className="input" type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} /></div>
            <button className="btn primary" onClick={changePassword} disabled={!cur || !pw}>Change password</button>
          </>
        )}
      </div>
    </>
  );
}
