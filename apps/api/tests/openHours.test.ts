import { describe, expect, it } from 'vitest';
import {
  isRestaurantCurrentlyOpen,
  isWithinOpenHours,
  parseOpenHours
} from '../src/modules/catalog/openHours.js';

describe('openHours (Asia/Kolkata)', () => {
  it('parses valid same-day and overnight open_hours', () => {
    expect(parseOpenHours('10:00-23:00')).toEqual({ openMinutes: 600, closeMinutes: 1380 });
    expect(parseOpenHours('18:00-02:00')).toEqual({ openMinutes: 1080, closeMinutes: 120 });
  });

  it('rejects invalid hour/minute ranges', () => {
    expect(() => parseOpenHours('24:00-02:00')).toThrow();
    expect(() => parseOpenHours('10:60-23:00')).toThrow();
    expect(() => parseOpenHours('9:00-23:00')).toThrow();
  });

  it('evaluates same-day 10:00-23:00 IST with [open, close) boundaries', () => {
    // 09:59 IST = 04:29 UTC
    expect(isWithinOpenHours('10:00-23:00', new Date('2026-12-21T04:29:00Z'))).toBe(false);
    // 10:00 IST = 04:30 UTC (inclusive)
    expect(isWithinOpenHours('10:00-23:00', new Date('2026-12-21T04:30:00Z'))).toBe(true);
    // 22:59 IST = 17:29 UTC
    expect(isWithinOpenHours('10:00-23:00', new Date('2026-12-21T17:29:00Z'))).toBe(true);
    // 23:00 IST = 17:30 UTC (exclusive)
    expect(isWithinOpenHours('10:00-23:00', new Date('2026-12-21T17:30:00Z'))).toBe(false);
  });

  it('evaluates overnight 18:00-02:00 IST across midnight', () => {
    // 17:59 IST = 12:29 UTC
    expect(isWithinOpenHours('18:00-02:00', new Date('2026-12-21T12:29:00Z'))).toBe(false);
    // 18:00 IST = 12:30 UTC (inclusive)
    expect(isWithinOpenHours('18:00-02:00', new Date('2026-12-21T12:30:00Z'))).toBe(true);
    // 00:00 IST = 18:30 UTC previous day
    expect(isWithinOpenHours('18:00-02:00', new Date('2026-12-21T18:30:00Z'))).toBe(true);
    // 01:59 IST = 20:29 UTC previous day
    expect(isWithinOpenHours('18:00-02:00', new Date('2026-12-21T20:29:00Z'))).toBe(true);
    // 02:00 IST = 20:30 UTC previous day (exclusive)
    expect(isWithinOpenHours('18:00-02:00', new Date('2026-12-21T20:30:00Z'))).toBe(false);
  });

  it('keeps is_open flag as a separate availability condition', () => {
    const insideHours = new Date('2026-12-21T06:00:00Z'); // 11:30 IST
    expect(isRestaurantCurrentlyOpen(true, '10:00-23:00', insideHours)).toBe(true);
    expect(isRestaurantCurrentlyOpen(false, '10:00-23:00', insideHours)).toBe(false);
  });
});
