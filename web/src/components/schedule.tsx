import { useEffect, useState } from 'react';
import { post, type Schedule } from '../api';

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/**
 * Editor for an optional schedule: null = the legacy/default behaviour (described by `defaultLabel`),
 * an interval (every N hours/days/weeks) or a weekday + time repeated every N weeks.
 */
export function ScheduleEditor({ value, onChange, defaultLabel }: { value: Schedule | null; onChange: (s: Schedule | null) => void; defaultLabel: string }) {
  const [preview, setPreview] = useState<{ text: string; timezone: string; next: string[]; error?: string } | null>(null);
  const mode = value?.type ?? 'default';

  useEffect(() => {
    const t = setTimeout(() => {
      post<{ text: string; timezone: string; next: string[] }>('/schedule/preview', { schedule: value })
        .then(setPreview, (e: Error) => setPreview({ text: '', timezone: '', next: [], error: e.message }));
    }, 250);
    return () => clearTimeout(t);
  }, [JSON.stringify(value)]);

  const setMode = (m: string) => {
    if (m === 'interval') onChange({ type: 'interval', every: 1, unit: 'days' });
    else if (m === 'weekly') onChange({ type: 'weekly', weekday: 0, time: '02:00', everyWeeks: 1 });
    else onChange(null);
  };

  return (
    <div className="schedule-editor">
      <select className="input" value={mode} onChange={(e) => setMode(e.target.value)}>
        <option value="default">{defaultLabel}</option>
        <option value="interval">Every N hours / days / weeks</option>
        <option value="weekly">On a weekday at a set time</option>
      </select>
      {value?.type === 'interval' && (
        <div className="inline-fields">
          <span>Every</span>
          <input className="input" type="number" min={1} max={value.unit === 'hours' ? 720 : value.unit === 'days' ? 365 : 52} value={value.every}
            onChange={(e) => onChange({ ...value, every: Math.max(1, Number(e.target.value) || 1) })} />
          <select className="input" value={value.unit} onChange={(e) => onChange({ ...value, unit: e.target.value as 'hours' | 'days' | 'weeks' })}>
            <option value="hours">hours</option><option value="days">days</option><option value="weeks">weeks</option>
          </select>
        </div>
      )}
      {value?.type === 'weekly' && (
        <div className="inline-fields">
          <span>Every</span>
          <select className="input" value={value.everyWeeks} onChange={(e) => onChange({ ...value, everyWeeks: Number(e.target.value), anchor: undefined })}>
            {[1, 2, 3, 4, 6, 8].map((n) => <option key={n} value={n}>{n === 1 ? 'week' : `${n} weeks (${n * 7} days)`}</option>)}
          </select>
          <span>on</span>
          <select className="input" value={value.weekday} onChange={(e) => onChange({ ...value, weekday: Number(e.target.value), anchor: undefined })}>
            {WEEKDAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}
          </select>
          <span>at</span>
          <input className="input" type="time" value={value.time} onChange={(e) => onChange({ ...value, time: e.target.value || '02:00', anchor: undefined })} />
        </div>
      )}
      {preview?.error && <div className="help" style={{ color: '#f07070' }}>{preview.error}</div>}
      {preview && !preview.error && value && (
        <div className="help">
          {preview.text}. Next runs: {preview.next.join(' · ')}
        </div>
      )}
      {preview && !preview.error && (
        <div className="help">
          Times use the container time zone <b>{preview.timezone}</b>{preview.timezone === 'UTC' || preview.timezone === 'Etc/UTC' ? ' – set the TZ stack variable (e.g. America/New_York) to use your local time' : ''}. Daylight saving is handled automatically.
        </div>
      )}
    </div>
  );
}
