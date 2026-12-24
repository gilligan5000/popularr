import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, Loader } from 'lucide-react';
import { api, post, type ApplyResult, type OrganizePlan } from '../api';
import { Modal, useToast } from './common';

/**
 * Preview of renaming / moving files that are already in the library. Nothing happens until the user clicks
 * "Organize"; the server recomputes the plan and only acts on the selected ids.
 */
export function OrganizeModal({ chartId, title, onClose, onDone }: { chartId?: number; title: string; onClose: () => void; onDone?: () => void }) {
  const toast = useToast();
  const [plan, setPlan] = useState<OrganizePlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [applying, setApplying] = useState(false);
  const [result, setResult] = useState<ApplyResult | null>(null);

  const load = () => {
    setPlan(null);
    api<OrganizePlan>(`/organize/preview${chartId ? `?chartId=${chartId}` : ''}`).then((p) => {
      setPlan(p);
      setSelected(new Set(p.items.filter((i) => i.selected && i.status === 'move').map((i) => i.id)));
    }, (e: Error) => setError(e.message));
  };
  useEffect(load, [chartId]);

  const selectable = useMemo(() => (plan?.items ?? []).filter((i) => i.status !== 'conflict'), [plan]);
  const allOn = selectable.length > 0 && selectable.every((i) => selected.has(i.id));
  const toggle = (id: string) => setSelected((s) => {
    const n = new Set(s);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    return n;
  });

  const apply = async () => {
    setApplying(true);
    try {
      const r = await post<ApplyResult>('/organize/apply', { ids: [...selected], chartId });
      setResult(r);
      toast(`Moved ${r.moved.length} file(s)${r.failed.length ? `, ${r.failed.length} failed` : ''}`, r.failed.length ? 'error' : 'success');
      onDone?.();
      load();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setApplying(false);
    }
  };

  const blocked = plan && !plan.writable;
  return (
    <Modal wide title={title} onClose={onClose}
      footer={<>
        <button className="btn" onClick={onClose}>Close</button>
        <button className="btn primary" onClick={apply} disabled={applying || !!blocked || selected.size === 0}>
          {applying ? <Loader size={14} className="spin" /> : null} Organize {selected.size || ''} file{selected.size === 1 ? '' : 's'}
        </button>
      </>}>
      {error && <div className="alert error">{error}</div>}
      {!plan && !error && <div className="empty"><Loader className="spin" /> Building preview…</div>}
      {plan && (
        <>
          {blocked && <div className="alert warning">Files can't be moved: {plan.blockedReason}</div>}
          <div className="help" style={{ marginBottom: 10 }}>
            Naming: <code>{plan.format.folder}/{plan.format.rename ? plan.format.file : '{Original Filename}'}</code> (change it under Settings → Media Management).
            Files are only moved within your music folder, never overwritten or deleted, and tags are not changed. Every run can be undone from the Library page.
            {plan.alreadyOrganized > 0 && <> {plan.alreadyOrganized} file(s) are already named correctly.</>}
          </div>
          {result && result.failed.length > 0 && (
            <div className="alert error">{result.failed.map((f) => <div key={f.source}>{f.source}: {f.error}</div>)}</div>
          )}
          {plan.items.length === 0 ? <div className="empty">Nothing to organize: every matched file is already in place.</div> : (
            <table className="table organize-table">
              <thead>
                <tr>
                  <th style={{ width: 28 }}>
                    <input type="checkbox" checked={allOn} onChange={() => setSelected(allOn ? new Set() : new Set(selectable.map((i) => i.id)))} />
                  </th>
                  <th>Current → New</th>
                </tr>
              </thead>
              <tbody>
                {plan.items.map((i) => (
                  <tr key={i.id} className={i.status === 'conflict' ? 'rejected' : undefined}>
                    <td><input type="checkbox" disabled={i.status === 'conflict'} checked={selected.has(i.id)} onChange={() => toggle(i.id)} /></td>
                    <td style={{ wordBreak: 'break-all' }}>
                      <div className="muted">{i.source}</div>
                      <div><ArrowRight size={12} /> {i.dest}</div>
                      {i.reason && <div style={{ fontSize: 11, color: i.status === 'conflict' ? '#f07070' : 'var(--grabbed)' }}>{i.reason}</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
    </Modal>
  );
}
