/**
 * Schedules for chart refreshes and library scans. Pure functions (no DB) so they are easy to test.
 * Times are wall-clock times in the container time zone (TZ), DST-aware.
 */

export type Schedule =
  | { type: 'interval'; every: number; unit: 'hours' | 'days' | 'weeks'; since?: number }
  | {
      type: 'weekly';
      /** 0 = Sunday ... 6 = Saturday */
      weekday: number;
      /** "HH:MM", 24h */
      time: string;
      /** Repeat every N weeks (2 = every 14 days). */
      everyWeeks: number;
      /** Local date (YYYY-MM-DD) of the first run; later runs are N weeks apart from it. */
      anchor: string;
      since?: number;
    };

export class ScheduleError extends Error {}

export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const DAY = 86400_000;

export function containerTimeZone(): string {
  return process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

interface Wall { y: number; m: number; d: number; h: number; mi: number; wd: number }

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function wall(ms: number, tz: string): Wall {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', weekday: 'short',
    });
    fmtCache.set(tz, f);
  }
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour % 24, mi: +p.minute, wd: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday) };
}

function offset(ms: number, tz: string): number {
  const w = wall(ms, tz);
  return Date.UTC(w.y, w.m - 1, w.d, w.h, w.mi) - Math.floor(ms / 60000) * 60000;
}

/**
 * UTC instant for a local wall time. Non-existent times (spring-forward gap) move forward by the gap
 * (02:30 -> 03:30); ambiguous times (fall-back) use the first occurrence.
 */
export function zonedToUtc(y: number, m: number, d: number, h: number, mi: number, tz: string): number {
  const guess = Date.UTC(y, m - 1, d, h, mi);
  const t1 = guess - offset(guess, tz);
  const t2 = guess - offset(t1, tz);
  const target = Date.UTC(y, m - 1, d, h, mi);
  const matches = [t1, t2].filter((t) => {
    const w = wall(t, tz);
    return Date.UTC(w.y, w.m - 1, w.d, w.h, w.mi) === target;
  });
  if (matches.length) {
    const first = Math.min(...matches);
    // Fall-back: the same wall time may also occur one hour earlier.
    const earlier = first - 3600_000;
    const we = wall(earlier, tz);
    return Date.UTC(we.y, we.m - 1, we.d, we.h, we.mi) === target ? earlier : first;
  }
  // Gap: keep the offset from before the transition, which lands after the gap.
  return guess - offset(guess - DAY / 2, tz);
}

function parseTime(time: string): [number, number] {
  const m = /^(\d{1,2}):(\d{2})$/.exec(time.trim());
  if (!m || +m[1] > 23 || +m[2] > 59) throw new ScheduleError(`Invalid time "${time}" (use HH:MM, 24h)`);
  return [+m[1], +m[2]];
}

function dateParts(s: string): [number, number, number] {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) throw new ScheduleError(`Invalid date "${s}"`);
  return [+m[1], +m[2], +m[3]];
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Local date string of the first day on/after `fromMs` (local) that is `weekday`. */
export function nextWeekdayDate(weekday: number, fromMs: number, tz: string): string {
  const w = wall(fromMs, tz);
  const base = Date.UTC(w.y, w.m - 1, w.d + ((weekday - w.wd + 7) % 7));
  const d = new Date(base);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/** Validate untrusted input. null / undefined / 'legacy' = no schedule (keep the old refresh interval). */
export function parseSchedule(input: unknown, now = Date.now(), tz = containerTimeZone()): Schedule | null {
  if (input === null || input === undefined || input === '' || input === 'legacy') return null;
  if (typeof input !== 'object') throw new ScheduleError('Invalid schedule');
  const s = input as Record<string, unknown>;
  const since = Number.isFinite(Number(s.since)) && Number(s.since) > 0 ? Number(s.since) : now;
  if (s.type === 'interval') {
    const every = Math.floor(Number(s.every));
    const unit = String(s.unit);
    if (!['hours', 'days', 'weeks'].includes(unit)) throw new ScheduleError('Interval unit must be hours, days or weeks');
    const max = unit === 'hours' ? 24 * 90 : unit === 'days' ? 365 : 52;
    if (!Number.isFinite(every) || every < 1 || every > max) throw new ScheduleError(`Interval must be between 1 and ${max} ${unit}`);
    return { type: 'interval', every, unit: unit as 'hours' | 'days' | 'weeks', since };
  }
  if (s.type === 'weekly') {
    const weekday = Math.floor(Number(s.weekday));
    if (!(weekday >= 0 && weekday <= 6)) throw new ScheduleError('Weekday must be 0 (Sunday) to 6 (Saturday)');
    const [h, mi] = parseTime(String(s.time ?? ''));
    const everyWeeks = Math.floor(Number(s.everyWeeks ?? 1));
    if (!(everyWeeks >= 1 && everyWeeks <= 52)) throw new ScheduleError('Repeat must be every 1 to 52 weeks');
    let anchor = typeof s.anchor === 'string' && s.anchor ? s.anchor : '';
    if (anchor) {
      const [y, m, d] = dateParts(anchor);
      // Snap to the chosen weekday (on/after the given date).
      anchor = nextWeekdayDate(weekday, zonedToUtc(y, m, d, 12, 0, tz), tz);
    } else {
      // First run: the next such weekday whose time has not passed yet.
      anchor = nextWeekdayDate(weekday, now, tz);
      const [y, m, d] = dateParts(anchor);
      if (zonedToUtc(y, m, d, h, mi, tz) <= now) anchor = nextWeekdayDate(weekday, now + DAY, tz);
    }
    return { type: 'weekly', weekday, time: `${pad(h)}:${pad(mi)}`, everyWeeks, anchor, since };
  }
  throw new ScheduleError('Schedule type must be "interval" or "weekly"');
}

function occurrence(s: Extract<Schedule, { type: 'weekly' }>, k: number, tz: string): number {
  const [y, m, d] = dateParts(s.anchor);
  const [h, mi] = parseTime(s.time);
  const day = new Date(Date.UTC(y, m - 1, d + k * 7 * s.everyWeeks));
  return zonedToUtc(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), h, mi, tz);
}

function weeklyIndex(s: Extract<Schedule, { type: 'weekly' }>, ms: number, tz: string): number {
  const [y, m, d] = dateParts(s.anchor);
  const w = wall(ms, tz);
  const days = Math.round((Date.UTC(w.y, w.m - 1, w.d) - Date.UTC(y, m - 1, d)) / DAY);
  return Math.floor(days / (7 * s.everyWeeks));
}

function addInterval(s: Extract<Schedule, { type: 'interval' }>, from: number, tz: string): number {
  if (s.unit === 'hours') return from + s.every * 3600_000;
  const days = s.every * (s.unit === 'weeks' ? 7 : 1);
  const w = wall(from, tz);
  const day = new Date(Date.UTC(w.y, w.m - 1, w.d + days));
  return zonedToUtc(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), w.h, w.mi, tz);
}

/** Most recent scheduled time at or before `now` (weekly), or undefined. */
export function previousRun(s: Schedule, now: number, tz = containerTimeZone()): number | undefined {
  if (s.type !== 'weekly') return undefined;
  let k = weeklyIndex(s, now, tz);
  if (k < 0) return undefined;
  let t = occurrence(s, k, tz);
  if (t > now) {
    k -= 1;
    if (k < 0) return undefined;
    t = occurrence(s, k, tz);
  }
  return t;
}

/** Next scheduled time strictly after `after`. For intervals, `lastRun` is the reference point. */
export function nextRun(s: Schedule, opts: { lastRun?: number | null; after: number; tz?: string }): number {
  const tz = opts.tz ?? containerTimeZone();
  if (s.type === 'interval') {
    const base = opts.lastRun ?? s.since ?? opts.after;
    return addInterval(s, base, tz);
  }
  let k = Math.max(0, weeklyIndex(s, opts.after, tz));
  let t = occurrence(s, k, tz);
  while (t <= opts.after) t = occurrence(s, ++k, tz);
  return t;
}

/**
 * Should it run now? Weekly: a scheduled time passed since the last run (a run missed while Popularr
 * was offline runs once at startup). Interval: the interval since the last run has elapsed.
 */
export function isDue(s: Schedule, lastRun: number | null | undefined, now: number, tz = containerTimeZone()): boolean {
  if (s.type === 'interval') return now >= nextRun(s, { lastRun: lastRun ?? s.since ?? 0, after: now, tz });
  const prev = previousRun(s, now, tz);
  if (prev === undefined) return false;
  const ref = Math.max(lastRun ?? 0, s.since ?? 0);
  return prev > ref;
}

export function describeSchedule(s: Schedule | null, legacyHours?: number): string {
  if (!s) return legacyHours ? `Every ${legacyHours} hour${legacyHours === 1 ? '' : 's'} (default)` : 'Not scheduled';
  if (s.type === 'interval') {
    const unit = s.every === 1 ? s.unit.slice(0, -1) : s.unit;
    return `Every ${s.every === 1 ? '' : `${s.every} `}${unit}`;
  }
  const day = WEEKDAYS[s.weekday];
  if (s.everyWeeks === 1) return `Every ${day} at ${s.time}`;
  return `Every ${s.everyWeeks} weeks (${s.everyWeeks * 7} days) on ${day} at ${s.time}`;
}

/** "Sun, Jan 3, 2027, 02:00" in the given zone. */
export function formatLocal(ms: number, tz = containerTimeZone()): string {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: tz, weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(new Date(ms));
}
