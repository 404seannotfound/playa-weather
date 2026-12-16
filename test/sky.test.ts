import { describe, expect, it } from 'vitest';
import { moonPhasesBetween, moonState, sunTimes } from '../src/sky';
import { localClock } from '../src/time';

const BOMBAY_BEACH = { latitude: 33.3506, longitude: -115.7297 };
const minutesApart = (a: Date, b: Date) => Math.abs(a.getTime() - b.getTime()) / 60000;

// U.S. Naval Observatory, aa.usno.navy.mil/api/moon/phases (times in UTC), fetched 2026-12-13.
const USNO: [string, string][] = [
  ['last quarter', '2026-12-01T06:08Z'],
  ['new moon', '2026-12-09T00:52Z'],
  ['first quarter', '2026-12-17T05:42Z'],
  ['full moon', '2026-12-24T01:28Z'],
  ['last quarter', '2026-12-30T18:59Z'],
  ['new moon', '2027-01-07T20:24Z'],
  ['first quarter', '2027-01-15T20:34Z'],
  ['full moon', '2027-01-22T12:17Z'],
  ['last quarter', '2027-01-29T10:55Z'],
  ['new moon', '2027-02-06T15:56Z'],
  ['first quarter', '2027-02-14T07:58Z'],
  ['full moon', '2027-02-20T23:23Z'],
];

describe('moon phases', () => {
  it('match the U.S. Naval Observatory within 3 minutes', () => {
    const events = moonPhasesBetween(new Date('2026-11-30T00:00Z'), new Date('2027-02-21T00:00Z'));
    expect(events.map(event => event.phase)).toEqual(USNO.map(([phase]) => phase));
    events.forEach((event, i) => expect(minutesApart(event.date, new Date(USNO[i]![1]))).toBeLessThan(3));
  });

  it('names the phase and estimates illumination', () => {
    expect(moonState(new Date('2026-12-24T03:00Z')).phase).toBe('full moon');
    expect(moonState(new Date('2026-12-24T03:00Z')).illumination).toBeGreaterThan(0.98);
    expect(moonState(new Date('2026-12-13T20:00Z')).phase).toBe('waxing crescent');
    expect(moonState(new Date('2026-12-28T00:00Z')).phase).toBe('waning gibbous');
    expect(moonState(new Date('2026-12-09T03:00Z')).illumination).toBeLessThan(0.02);
  });
});

describe('sunrise and sunset at Bombay Beach', () => {
  // Open-Meteo daily sunrise/sunset for 33.3506,-115.7297, America/Los_Angeles, fetched 2026-12-13.
  it.each([
    ['2026-12-10', '6:35 AM PST', '4:35 PM PST'],
    ['2026-12-13', '6:38 AM PST', '4:36 PM PST'],
  ])('%s is within a minute or two of the published times', (date, rise, set) => {
    const sun = sunTimes(date, BOMBAY_BEACH.latitude, BOMBAY_BEACH.longitude);
    const toMinutes = (clock: string) => {
      const [, h, m, ampm] = /(\d+):(\d+) (AM|PM)/.exec(clock)!;
      return (Number(h) % 12 + (ampm === 'PM' ? 12 : 0)) * 60 + Number(m);
    };
    expect(Math.abs(toMinutes(localClock(sun.sunrise!, 'America/Los_Angeles')) - toMinutes(rise))).toBeLessThanOrEqual(2);
    expect(Math.abs(toMinutes(localClock(sun.sunset!, 'America/Los_Angeles')) - toMinutes(set))).toBeLessThanOrEqual(2);
  });

  it('reports polar night and day', () => {
    expect(sunTimes('2026-12-21', 80, 0).polar).toBe('night');
    expect(sunTimes('2026-06-21', 80, 0).polar).toBe('day');
  });
});
