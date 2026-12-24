import { describe, expect, it } from 'vitest';
import { formatBytes, movement, timeAgo } from './format';

describe('format helpers', () => {
  it('formats bytes', () => {
    expect(formatBytes(0)).toBe('-');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(30 * 1024 * 1024)).toBe('30.0 MB');
  });
  it('computes chart movement', () => {
    expect(movement(3, 7)).toEqual({ kind: 'up', delta: 4 });
    expect(movement(9, 2)).toEqual({ kind: 'down', delta: 7 });
    expect(movement(5, null)).toEqual({ kind: 'new', delta: 0 });
    expect(movement(5, 5)).toEqual({ kind: 'same', delta: 0 });
  });
  it('relative time handles sqlite timestamps', () => {
    const now = Date.parse('2026-12-23T12:00:00Z');
    expect(timeAgo('2026-12-23 11:00:00', now)).toBe('1h ago');
    expect(timeAgo(null, now)).toBe('never');
  });
});
