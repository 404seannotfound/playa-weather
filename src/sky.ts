// Sun and moon, computed locally with no network.
// Sun: the standard sunrise equation (about a minute of accuracy).
// Moon: Meeus, Astronomical Algorithms, ch. 49 (principal terms; within a few minutes).

const RAD = Math.PI / 180;
const sin = (deg: number) => Math.sin(deg * RAD);
const cos = (deg: number) => Math.cos(deg * RAD);
const norm360 = (deg: number) => ((deg % 360) + 360) % 360;
const JD_UNIX_EPOCH = 2440587.5;
const J2000 = 2451545.0;
/** TT − UT, about 69 s in the mid-2020s. */
const DELTA_T_DAYS = 69 / 86400;

export const jdFromDate = (date: Date) => date.getTime() / 86400000 + JD_UNIX_EPOCH;
export const dateFromJd = (jd: number) => new Date(Math.round((jd - JD_UNIX_EPOCH) * 86400000));

export interface SunTimes {
  sunrise: Date | null;
  sunset: Date | null;
  solarNoon: Date;
  /** Set only above the polar circles, when the sun never rises or never sets. */
  polar?: 'day' | 'night';
}

/** Sunrise, sunset and solar noon for a calendar date (YYYY-MM-DD) at a place. */
export function sunTimes(localDate: string, latitude: number, longitude: number): SunTimes {
  const [year, month, day] = localDate.split('-').map(Number) as [number, number, number];
  const n = Math.round(jdFromDate(new Date(Date.UTC(year, month - 1, day, 12))) - J2000);
  const meanNoon = n - longitude / 360;
  const anomaly = norm360(357.5291 + 0.98560028 * meanNoon);
  const center = 1.9148 * sin(anomaly) + 0.02 * sin(2 * anomaly) + 0.0003 * sin(3 * anomaly);
  const eclipticLongitude = norm360(anomaly + center + 180 + 102.9372);
  const transit = J2000 + meanNoon + 0.0053 * sin(anomaly) - 0.0069 * sin(2 * eclipticLongitude);
  const sinDeclination = sin(eclipticLongitude) * sin(23.4397);
  const cosDeclination = Math.cos(Math.asin(sinDeclination));
  const cosHourAngle = (sin(-0.833) - sin(latitude) * sinDeclination) / (cos(latitude) * cosDeclination);
  const solarNoon = dateFromJd(transit);
  if (cosHourAngle > 1) return { sunrise: null, sunset: null, solarNoon, polar: 'night' };
  if (cosHourAngle < -1) return { sunrise: null, sunset: null, solarNoon, polar: 'day' };
  const hourAngle = Math.acos(cosHourAngle) / RAD;
  return { sunrise: dateFromJd(transit - hourAngle / 360), sunset: dateFromJd(transit + hourAngle / 360), solarNoon };
}

export type PrincipalPhase = 'new moon' | 'first quarter' | 'full moon' | 'last quarter';
const PRINCIPAL: PrincipalPhase[] = ['new moon', 'first quarter', 'full moon', 'last quarter'];
export const SYNODIC_DAYS = 29.530588861;

/** Julian Ephemeris Day of the principal phase with lunation index k (integer = new, .25 first quarter, .5 full, .75 last quarter). */
function phaseJde(k: number): number {
  const T = k / 1236.85;
  const T2 = T * T, T3 = T2 * T, T4 = T3 * T;
  let jde = 2451550.09766 + SYNODIC_DAYS * k + 0.00015437 * T2 - 0.00000015 * T3 + 0.00000000073 * T4;
  const E = 1 - 0.002516 * T - 0.0000074 * T2;
  const M = norm360(2.5534 + 29.1053567 * k - 0.0000014 * T2 - 0.00000011 * T3);
  const Mp = norm360(201.5643 + 385.81693528 * k + 0.0107582 * T2 + 0.00001238 * T3 - 0.000000058 * T4);
  const F = norm360(160.7108 + 390.67050284 * k - 0.0016118 * T2 - 0.00000227 * T3 + 0.000000011 * T4);
  const Om = norm360(124.7746 - 1.56375588 * k + 0.0020672 * T2 + 0.00000215 * T3);
  const fraction = Math.round((k - Math.floor(k)) * 4) % 4;

  if (fraction === 0 || fraction === 2) {
    const full = fraction === 2;
    jde += (full ? -0.40614 : -0.4072) * sin(Mp)
      + (full ? 0.17302 : 0.17241) * E * sin(M)
      + (full ? 0.01614 : 0.01608) * sin(2 * Mp)
      + (full ? 0.01043 : 0.01039) * sin(2 * F)
      + (full ? 0.00734 : 0.00739) * E * sin(Mp - M)
      - (full ? 0.00515 : 0.00514) * E * sin(Mp + M)
      + (full ? 0.00209 : 0.00208) * E * E * sin(2 * M)
      - 0.00111 * sin(Mp - 2 * F)
      - 0.00057 * sin(Mp + 2 * F)
      + 0.00056 * E * sin(2 * Mp + M)
      - 0.00042 * sin(3 * Mp)
      + 0.00042 * E * sin(M + 2 * F)
      + 0.00038 * E * sin(M - 2 * F)
      - 0.00024 * E * sin(2 * Mp - M)
      - 0.00017 * sin(Om)
      - 0.00007 * sin(Mp + 2 * M)
      + 0.00004 * sin(2 * Mp - 2 * F)
      + 0.00004 * sin(3 * M)
      + 0.00003 * sin(Mp + M - 2 * F)
      + 0.00003 * sin(2 * Mp + 2 * F)
      - 0.00003 * sin(Mp + M + 2 * F)
      + 0.00003 * sin(Mp - M + 2 * F)
      - 0.00002 * sin(Mp - M - 2 * F)
      - 0.00002 * sin(3 * Mp + M)
      + 0.00002 * sin(4 * Mp);
  } else {
    jde += -0.62801 * sin(Mp)
      + 0.17172 * E * sin(M)
      - 0.01183 * E * sin(Mp + M)
      + 0.00862 * sin(2 * Mp)
      + 0.00804 * sin(2 * F)
      + 0.00454 * E * sin(Mp - M)
      + 0.00204 * E * E * sin(2 * M)
      - 0.0018 * sin(Mp - 2 * F)
      - 0.0007 * sin(Mp + 2 * F)
      - 0.0004 * sin(3 * Mp)
      - 0.00034 * E * sin(2 * Mp - M)
      + 0.00032 * E * sin(M + 2 * F)
      + 0.00032 * E * sin(M - 2 * F)
      - 0.00028 * E * E * sin(Mp + 2 * M)
      + 0.00027 * E * sin(2 * Mp + M)
      - 0.00017 * sin(Om)
      - 0.00005 * sin(Mp - M - 2 * F)
      + 0.00004 * sin(2 * Mp + 2 * F)
      - 0.00004 * sin(Mp + M + 2 * F)
      + 0.00004 * sin(Mp - 2 * M)
      + 0.00003 * sin(Mp + M - 2 * F)
      + 0.00003 * sin(3 * M)
      + 0.00002 * sin(2 * Mp - 2 * F)
      + 0.00002 * sin(Mp - M + 2 * F)
      - 0.00002 * sin(3 * Mp + M);
    const W = 0.00306 - 0.00038 * E * cos(M) + 0.00026 * cos(Mp) - 0.00002 * cos(Mp - M) + 0.00002 * cos(Mp + M) + 0.00002 * cos(2 * F);
    jde += fraction === 1 ? W : -W;
  }
  return jde;
}

export interface PhaseEvent {
  phase: PrincipalPhase;
  date: Date;
}

/** Principal moon phases between two instants, in order. */
export function moonPhasesBetween(start: Date, end: Date): PhaseEvent[] {
  const year = 2000 + (jdFromDate(start) - J2000) / 365.25;
  const k0 = Math.floor((year - 2000) * 12.3685) - 1;
  const events: PhaseEvent[] = [];
  for (let i = 0; i < 2000; i++) {
    const date = dateFromJd(phaseJde(k0 + i * 0.25) - DELTA_T_DAYS);
    if (date.getTime() > end.getTime()) break;
    if (date.getTime() >= start.getTime()) events.push({ phase: PRINCIPAL[i % 4]!, date });
  }
  return events;
}

export interface MoonState {
  phase: string;
  /** Approximate fraction of the disk lit, 0–1. */
  illumination: number;
  ageDays: number;
  previousNewMoon: Date;
  nextNewMoon: Date;
}

export function moonState(at: Date): MoonState {
  const day = 86400000;
  const events = moonPhasesBetween(new Date(at.getTime() - 35 * day), new Date(at.getTime() + 35 * day));
  const news = events.filter(event => event.phase === 'new moon');
  const previousNewMoon = [...news].reverse().find(event => event.date <= at)!.date;
  const nextNewMoon = news.find(event => event.date > at)!.date;
  const age = (at.getTime() - previousNewMoon.getTime()) / day;
  const fraction = age / ((nextNewMoon.getTime() - previousNewMoon.getTime()) / day);
  const nearest = events.reduce((best, event) =>
    Math.abs(event.date.getTime() - at.getTime()) < Math.abs(best.date.getTime() - at.getTime()) ? event : best);
  let phase: string;
  if (Math.abs(nearest.date.getTime() - at.getTime()) <= day / 2) phase = nearest.phase;
  else if (fraction < 0.25) phase = 'waxing crescent';
  else if (fraction < 0.5) phase = 'waxing gibbous';
  else if (fraction < 0.75) phase = 'waning gibbous';
  else phase = 'waning crescent';
  return { phase, illumination: (1 - Math.cos(2 * Math.PI * fraction)) / 2, ageDays: age, previousNewMoon, nextNewMoon };
}
