import { describe, expect, it } from 'vitest';
import { bearingDegrees, distanceKm } from '../src/quakes';
import { compass } from '../src/time';

const CAMP = [33.3506, -115.7297] as const;
const ANZA = [33.538, -116.7115] as const;

describe('distance and direction from camp', () => {
  it('puts Anza about 93 km west-northwest', () => {
    expect(distanceKm(...CAMP, ...ANZA)).toBeGreaterThan(91);
    expect(distanceKm(...CAMP, ...ANZA)).toBeLessThan(95);
    expect(compass(bearingDegrees(...CAMP, ...ANZA))).toBe('WNW');
  });

  it('is zero at camp and symmetric', () => {
    expect(distanceKm(...CAMP, ...CAMP)).toBe(0);
    expect(distanceKm(...CAMP, ...ANZA)).toBeCloseTo(distanceKm(...ANZA, ...CAMP), 6);
  });

  it('gives the four cardinal directions', () => {
    expect(compass(bearingDegrees(...CAMP, 33.45, -115.7297))).toBe('N');
    expect(compass(bearingDegrees(...CAMP, 33.3506, -115.6))).toBe('E');
    expect(compass(bearingDegrees(...CAMP, 33.25, -115.7297))).toBe('S');
    expect(compass(bearingDegrees(...CAMP, 33.3506, -115.85))).toBe('W');
  });
});
