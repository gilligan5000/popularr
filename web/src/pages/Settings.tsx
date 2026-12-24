import { useEffect, useRef, useState } from 'react';
import { NavLink, useParams } from 'react-router-dom';
import { Check, Loader, Plus, RotateCcw, Save, Trash2, TriangleAlert } from 'lucide-react';
import { api, del, post, put, type FieldDef, type ImplementationDef, type Integration, type MediaSettings, type MediaSettingsResponse, type Schedule } from '../api';
import { ScheduleEditor } from '../components/schedule';
import { Modal, useToast } from '../components/common';

const TABS: Array<[string, string]> = [
  ['general', 'General'], ['mediamanagement', 'Media Management'], ['indexers', 'Indexers'], ['downloadclients', 'Download Clients'], ['connect', 'Connect'], ['security', 'Security'],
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
      {tab === 'mediamanagement' && <MediaTab />}
      {tab === 'indexers' && <IntegrationsTab kind="indexer" title="Indexers" help="Newznab (Usenet) and Torznab (torrent) indexers – e.g. Prowlarr or Jackett feeds. Searched in priority order for every song." />}
      {tab === 'downloadclients' && <IntegrationsTab kind="downloadClient" title="Download Clients" help="Usenet releases go to SABnzbd, torrents to qBittorrent. Popularr adds downloads, reads their status and imports finished songs it grabbed (see Media Management). It never deletes anything in the client." />}
      {tab === 'connect' && <IntegrationsTab kind="mediaServer" title="Media Servers" help="Popularr lists the tracks in your Plex music libraries and counts them as 'On Disk'. After imports or Organize it can ask Plex to rescan (Media Management)." />}
      {tab === 'security' && <SecurityTab />}
    </div>
  );
}

// ---------------------------------------------------------------- general
interface General {
  libraryPaths: string[]; libraryScanHours: number; searchDelaySeconds: number; preferredFormat: 'flac' | 'mp3' | 'any';
  audioOnly: boolean; minAutoGrabScore: number; maxReleaseSizeMb: number; regrabAfterDays: number; envLibraryPaths?: string[];
  libraryScanSchedule: Schedule | null;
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
            <div className="help">Set with POPULARR_LIBRARY_PATHS. The first one is where imported and organized songs go unless set otherwise under Media Management.</div></div></div>
        <div className="form-row"><label>Additional folders</label>
          <div><textarea className="input" rows={3} value={paths} onChange={(e) => setPaths(e.target.value)} placeholder="/music2" />
            <div className="help">One path per line (inside the container). Scanned for songs; files are only moved by imports or when you run Organize.</div></div></div>
        <div className="form-row"><label>Library scan schedule</label>
          <div><ScheduleEditor value={g.libraryScanSchedule} onChange={(v) => setG({ ...g, libraryScanSchedule: v })} defaultLabel={g.libraryScanHours > 0 ? `Every ${g.libraryScanHours} hours (default)` : 'Off (default)'} /></div></div>
        {!g.libraryScanSchedule && <div className="form-row"><label>Rescan every (hours)</label><div><input className="input" type="number" min={0} value={g.libraryScanHours} onChange={num('libraryScanHours')} /><div className="help">0 = only scan manually or when a chart's schedule runs.</div></div></div>}
      </div>
      <div className="panel">
        <h3>Searching</h3>
        <div className="form-row"><label>Preferred format</label>
          <select className="input" value={g.preferredFormat} onChange={(e) => setG({ ...g, preferredFormat: e.target.value as General['preferredFormat'] })}>
            <option value="any">Any</option><option value="flac">FLAC (lossless)</option><option value="mp3">MP3</option>
          </select></div>
        <div className="form-row"><label>Audio only</label>
          <div><input type="checkbox" checked={g.audioOnly !== false} onChange={(e) => setG({ ...g, audioOnly: e.target.checked })} />
            <div className="help">Skip music videos and other video releases (mkv, mp4, 1080p, Audio/Video category) when picking downloads.</div></div></div>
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

// ---------------------------------------------------------------- media management
function MediaTab() {
  const toast = useToast();
  const [data, setData] = useState<MediaSettingsResponse | null>(null);
  const [m, setM] = useState<MediaSettings | null>(null);
  const [preview, setPreview] = useState<{ errors: string[]; examples: Array<{ input: string; output: string }> } | null>(null);
  const lastField = useRef<'fileFormat' | 'folderFormat'>('fileFormat');
  const inputs = { fileFormat: useRef<HTMLInputElement>(null), folderFormat: useRef<HTMLInputElement>(null) };

  useEffect(() => {
    api<MediaSettingsResponse>('/settings/media').then((d) => {
      setData(d);
      const { defaults: _d, tokens: _t, roots: _r, musicReadOnly: _mr, downloadsPath: _dp, writeBlockedReason: _w, ...rest } = d;
      setM(rest);
    }, (e: Error) => toast(e.message, 'error'));
  }, []);
  useEffect(() => {
    if (!m) return;
    const t = setTimeout(() => {
      post<{ errors: string[]; examples: Array<{ input: string; output: string }> }>('/settings/media/preview', m).then(setPreview, () => undefined);
    }, 300);
    return () => clearTimeout(t);
  }, [m?.fileFormat, m?.folderFormat, m?.renameFiles, m?.rootFolder, m?.replaceIllegal, m?.colonReplacement]);
  if (!data || !m) return null;

  const set = <K extends keyof MediaSettings>(k: K, v: MediaSettings[K]) => setM({ ...m, [k]: v });
  const insertToken = (token: string) => {
    const field = lastField.current;
    const el = inputs[field].current;
    const cur = m[field];
    const start = el?.selectionStart ?? cur.length;
    const end = el?.selectionEnd ?? cur.length;
    set(field, cur.slice(0, start) + token + cur.slice(end));
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + token.length, start + token.length);
    });
  };
  const save = async () => {
    try {
      setM(await put<MediaSettings>('/settings/media', m));
      toast('Media management saved', 'success');
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  };
  const maps = m.remotePathMappings;
  return (
    <>
      {data.musicReadOnly && <div className="alert warning">Read-only mode is on (POPULARR_MUSIC_READONLY=true): nothing is renamed, moved or imported. Remove the variable and redeploy to enable file management.</div>}
      {!data.musicReadOnly && data.writeBlockedReason && <div className="alert warning">{data.writeBlockedReason}</div>}
      <div className="panel">
        <h3>Track Naming</h3>
        <div className="form-row"><label>Rename tracks</label>
          <div><input type="checkbox" checked={m.renameFiles} onChange={(e) => set('renameFiles', e.target.checked)} />
            <div className="help">On: imported/organized files get a clean name from the format below. Off: the original file name is kept (the folder layout is still used).</div></div></div>
        <div className="form-row"><label>Standard track format</label>
          <div><input ref={inputs.fileFormat} className="input mono" value={m.fileFormat} disabled={!m.renameFiles}
            onFocus={() => { lastField.current = 'fileFormat'; }} onChange={(e) => set('fileFormat', e.target.value)} />
            <div className="help">Default: <code>{data.defaults.fileFormat}</code>. The extension is added automatically.</div></div></div>
        <div className="form-row"><label>Artist folder format</label>
          <div><input ref={inputs.folderFormat} className="input mono" value={m.folderFormat}
            onFocus={() => { lastField.current = 'folderFormat'; }} onChange={(e) => set('folderFormat', e.target.value)} />
            <div className="help">Default: <code>{data.defaults.folderFormat}</code>. Use / for sub-folders; the result is always inside the root folder.</div></div></div>
        <div className="form-row"><label>Tokens</label>
          <div>
            <div className="token-chips">
              {data.tokens.map((t) => (
                <button key={t.token} type="button" className="token-chip" title={`${t.description} – e.g. "${t.example}"`} onClick={() => insertToken(t.token)}>{t.token}</button>
              ))}
            </div>
            <div className="help">Click a token to insert it into the last field you clicked. Titles are cleaned of bloat (track numbers, site/release tags, bitrate, "Official Video", "Remastered") but keep Live / Remix / Acoustic etc.</div>
          </div></div>
        <div className="form-row"><label>Example</label>
          <div className="examples">
            {preview?.errors.map((e) => <div key={e} style={{ color: '#f07070' }}>{e}</div>)}
            {preview?.examples.map((x) => (
              <div key={x.input} className="example"><span className="muted">{x.input}</span><br /><code>{x.output}</code></div>
            ))}
          </div></div>
        <div className="form-row"><label>Replace illegal characters</label>
          <div><input type="checkbox" checked={m.replaceIllegal} onChange={(e) => set('replaceIllegal', e.target.checked)} />
            <div className="help">Replace characters like <code>? * " &lt; &gt; |</code> instead of removing them.</div></div></div>
        <div className="form-row"><label>Colon replacement</label>
          <select className="input" value={m.colonReplacement} onChange={(e) => set('colonReplacement', e.target.value as MediaSettings['colonReplacement'])}>
            <option value="spaceDash">Space dash ("Song: Part" → "Song - Part")</option>
            <option value="dash">Dash ("Song: Part" → "Song- Part")</option>
            <option value="delete">Delete ("Song: Part" → "Song Part")</option>
          </select></div>
      </div>

      <div className="panel">
        <h3>Root Folder</h3>
        <div className="form-row"><label>Root folder</label>
          <div><select className="input" value={m.rootFolder} onChange={(e) => set('rootFolder', e.target.value)}>
            <option value="">First library folder{data.roots[0] ? ` (${data.roots[0]})` : ''}</option>
            {data.roots.map((r) => <option key={r} value={r}>{r}</option>)}
          </select>
            <div className="help">Imported songs go here. Organize keeps each file inside the library folder it is already in.</div></div></div>
      </div>

      <div className="panel">
        <h3>Importing</h3>
        <div className="form-row"><label>Import completed downloads</label>
          <div><input type="checkbox" checked={m.importCompleted} onChange={(e) => set('importCompleted', e.target.checked)} />
            <div className="help">When a download that Popularr grabbed finishes, the matching audio file is put into the library using the naming above. Other files in the download are left alone.</div></div></div>
        <div className="form-row"><label>Torrent import</label>
          <div><select className="input" value={m.torrentImportMode} onChange={(e) => set('torrentImportMode', e.target.value as MediaSettings['torrentImportMode'])}>
            <option value="hardlink">Hardlink (falls back to copy) – keeps seeding</option>
            <option value="copy">Copy</option>
          </select>
            <div className="help">Usenet downloads are moved. Hardlinks only work when the downloads and music folders are on the same filesystem <b>and</b> inside the same container mount; otherwise Popularr copies.</div></div></div>
        <div className="form-row"><label>Downloads folder</label>
          <div>{data.downloadsPath ? <code>{data.downloadsPath}</code> : <span className="muted">not mounted</span>}
            <div className="help">Mount the download client's completed folder with POPULARR_DOWNLOADS_PATH (or keep it inside the music folder). If the client reports a different path than Popularr sees, add a mapping below.</div></div></div>
        <div className="form-row"><label>Remote path mappings</label>
          <div>
            {maps.map((mp, i) => (
              <div key={i} className="inline-fields" style={{ marginBottom: 6 }}>
                <input className="input mono" placeholder="Client path, e.g. /data/complete" value={mp.remote}
                  onChange={(e) => set('remotePathMappings', maps.map((x, j) => (j === i ? { ...x, remote: e.target.value } : x)))} />
                <span>→</span>
                <input className="input mono" placeholder="Popularr path, e.g. /downloads/complete" value={mp.local}
                  onChange={(e) => set('remotePathMappings', maps.map((x, j) => (j === i ? { ...x, local: e.target.value } : x)))} />
                <button className="btn small" title="Remove" onClick={() => set('remotePathMappings', maps.filter((_, j) => j !== i))}><Trash2 size={13} /></button>
              </div>
            ))}
            <button className="btn small" onClick={() => set('remotePathMappings', [...maps, { remote: '', local: '' }])}><Plus size={13} />Add mapping</button>
          </div></div>
        <div className="form-row"><label>Refresh Plex</label>
          <div><input type="checkbox" checked={m.plexRefresh} onChange={(e) => set('plexRefresh', e.target.checked)} />
            <div className="help">Ask Plex to scan its music libraries after files were imported or moved.</div></div></div>
      </div>
      <div style={{ display: 'flex', gap: 8 }}>
        <button className="btn primary" onClick={save}><Save size={14} />Save Changes</button>
        <button className="btn" onClick={() => setM({ ...m, fileFormat: data.defaults.fileFormat, folderFormat: data.defaults.folderFormat })}><RotateCcw size={14} />Default formats</button>
      </div>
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
