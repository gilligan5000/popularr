import { describe, expect, it } from 'vitest';
import { describeSchedule, isDue, nextRun, parseSchedule, previousRun, zonedToUtc, type Schedule } from '../src/schedule.js';

const TZ = 'America/New_York';
const iso = (ms: number) => new Date(ms).toISOString();

describe('schedules', () => {
  const now = Date.parse('2027-01-01T12:00:00Z'); // Friday
  const s = parseSchedule({ type: 'weekly', weekday: 0, time: '2:00', everyWeeks: 2 }, now, TZ) as Extract<Schedule, { type: 'weekly' }>;

  it('expresses "every 14 days on Sunday at 02:00"', () => {
    expect(s).toMatchObject({ type: 'weekly', weekday: 0, time: '02:00', everyWeeks: 2, anchor: '2027-01-03', since: now });
    expect(describeSchedule(s)).toBe('Every 2 weeks (14 days) on Sunday at 02:00');
    const first = nextRun(s, { after: now, tz: TZ });
    expect(iso(first)).toBe('2027-01-03T07:00:00.000Z');
    expect(iso(nextRun(s, { after: first, tz: TZ }))).toBe('2027-01-17T07:00:00.000Z');
  });

  it('handles DST start (02:00 does not exist) and DST end', () => {
    // Mar 14 2027 is both a run day and the spring-forward day: runs at 03:00 EDT.
    expect(iso(nextRun(s, { after: Date.parse('2027-03-01T00:00:00Z'), tz: TZ }))).toBe('2027-03-14T07:00:00.000Z');
    expect(iso(nextRun(s, { after: Date.parse('2027-03-15T00:00:00Z'), tz: TZ }))).toBe('2027-03-28T06:00:00.000Z'); // 02:00 EDT
    expect(iso(nextRun(s, { after: Date.parse('2027-11-01T00:00:00Z'), tz: TZ }))).toBe('2027-11-07T07:00:00.000Z'); // 02:00 EST
    // Ambiguous fall-back time resolves to the first occurrence
    expect(iso(zonedToUtc(2027, 11, 7, 1, 30, TZ))).toBe('2027-11-07T05:30:00.000Z');
  });

  it('is due once after a missed run and not again until the next slot', () => {
    expect(isDue(s, null, Date.parse('2027-01-02T12:00:00Z'), TZ)).toBe(false); // before first slot
    expect(isDue(s, null, Date.parse('2027-01-03T07:00:30Z'), TZ)).toBe(true);
    const ranAt = Date.parse('2027-01-03T07:01:00Z');
    expect(isDue(s, ranAt, Date.parse('2027-01-10T08:00:00Z'), TZ)).toBe(false); // the off week
    // Offline over Jan 17: runs once on startup Jan 20 ...
    expect(isDue(s, ranAt, Date.parse('2027-01-20T09:00:00Z'), TZ)).toBe(true);
    // ... and not again until Jan 31
    expect(isDue(s, Date.parse('2027-01-20T09:00:00Z'), Date.parse('2027-01-25T09:00:00Z'), TZ)).toBe(false);
    expect(iso(previousRun(s, Date.parse('2027-01-20T09:00:00Z'), TZ)!)).toBe('2027-01-17T07:00:00.000Z');
  });

  it('does not run immediately when a schedule is created after the slot passed', () => {
    const late = Date.parse('2027-01-03T10:00:00Z'); // Sunday 05:00 local
    const s2 = parseSchedule({ type: 'weekly', weekday: 0, time: '02:00', everyWeeks: 2 }, late, TZ)!;
    expect(s2).toMatchObject({ anchor: '2027-01-10' });
    expect(isDue(s2, null, late + 60_000, TZ)).toBe(false);
  });

  it('interval schedules keep wall-clock time across DST', () => {
    const iv = parseSchedule({ type: 'interval', every: 14, unit: 'days' }, now, TZ)!;
    expect(describeSchedule(iv)).toBe('Every 14 days');
    expect(iso(nextRun(iv, { lastRun: Date.parse('2027-03-10T07:00:00Z'), after: 0, tz: TZ }))).toBe('2027-03-24T06:00:00.000Z');
    expect(isDue(iv, Date.parse('2027-03-10T07:00:00Z'), Date.parse('2027-03-24T06:00:00Z'), TZ)).toBe(true);
    expect(isDue(iv, Date.parse('2027-03-10T07:00:00Z'), Date.parse('2027-03-23T06:00:00Z'), TZ)).toBe(false);
    expect(describeSchedule(parseSchedule({ type: 'interval', every: 1, unit: 'weeks' })!)).toBe('Every week');
  });

  it('rejects invalid input and keeps legacy charts unscheduled', () => {
    expect(parseSchedule(null)).toBeNull();
    expect(parseSchedule('legacy')).toBeNull();
    expect(() => parseSchedule({ type: 'weekly', weekday: 7, time: '02:00' })).toThrow();
    expect(() => parseSchedule({ type: 'weekly', weekday: 0, time: '25:00' })).toThrow();
    expect(() => parseSchedule({ type: 'interval', every: 0, unit: 'days' })).toThrow();
    expect(describeSchedule(null, 12)).toBe('Every 12 hours (default)');
  });
});
