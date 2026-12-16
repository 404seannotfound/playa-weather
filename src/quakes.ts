import type { Place } from './env';
import { cachedJson, HOUR, MINUTE } from './weather';

// One cached USGS window (100 km, 30 days, magnitude 1+) is fetched and filtered locally, so every
// combination of days, radius and magnitude is answered from a single upstream request.
const FEED_RADIUS_KM = 100;
const FEED_DAYS = 30;
const FEED_MIN_MAGNITUDE = 1;
const DAY = 24 * HOUR;
const EARTH_RADIUS_KM = 6371;
const RAD = Math.PI / 180;

interface UsgsFeature {
  id: string;
  properties: {
    mag: number | null; magType?: string | null; place: string | null; time: number; url: string;
    felt: number | null; status: string; type: string;
  };
  geometry: { coordinates: [number, number, number] };
}

export interface Quake {
  magnitude: number;
  magnitudeType: string | null;
  at: string;
  place: string | null;
  distanceKm: number;
  /** Bearing from camp to the epicenter, in degrees. */
  bearingFromCamp: number;
  depthKm: number;
  feltReports: number | null;
  preliminary: boolean;
  url: string;
}

export interface QuakeReport {
  source: string;
  fetchedAt: string;
  stale: boolean;
  days: number;
  radiusKm: number;
  minMagnitude: number;
  count: number;
  strongest: Quake[];
  mostRecent: Quake[];
}

export function distanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = (lat2 - lat1) * RAD;
  const dLon = (lon2 - lon1) * RAD;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(a));
}

export function bearingDegrees(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const y = Math.sin((lon2 - lon1) * RAD) * Math.cos(lat2 * RAD);
  const x = Math.cos(lat1 * RAD) * Math.sin(lat2 * RAD) - Math.sin(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.cos((lon2 - lon1) * RAD);
  return ((Math.atan2(y, x) / RAD) + 360) % 360;
}

export async function quakes(place: Place, days: number, radiusKm: number, minMagnitude: number): Promise<QuakeReport> {
  // Start the window on the hour so the upstream URL, and therefore the cache key, holds for an hour.
  const hourStart = Math.floor(Date.now() / HOUR) * HOUR;
  const params = new URLSearchParams({
    format: 'geojson',
    latitude: place.latitude.toFixed(4),
    longitude: place.longitude.toFixed(4),
    maxradiuskm: String(FEED_RADIUS_KM),
    starttime: new Date(hourStart - FEED_DAYS * DAY).toISOString().slice(0, 19),
    minmagnitude: String(FEED_MIN_MAGNITUDE),
    eventtype: 'earthquake',
    orderby: 'time',
  });
  const data = await cachedJson<{ features: UsgsFeature[] }>(`https://earthquake.usgs.gov/fdsnws/event/1/query?${params}`, 2 * MINUTE, HOUR);
  const since = Date.now() - days * DAY;
  const matching: Quake[] = [];
  for (const { properties: p, geometry } of data.value.features) {
    if (p.type !== 'earthquake' || p.mag === null || p.mag < minMagnitude || p.time < since) continue;
    const [lon, lat, depth] = geometry.coordinates;
    const distance = distanceKm(place.latitude, place.longitude, lat, lon);
    if (distance > radiusKm) continue;
    matching.push({
      magnitude: Math.round(p.mag * 10) / 10,
      magnitudeType: p.magType ?? null,
      at: new Date(p.time).toISOString(),
      place: p.place,
      distanceKm: Math.round(distance),
      bearingFromCamp: Math.round(bearingDegrees(place.latitude, place.longitude, lat, lon)),
      depthKm: Math.round(depth * 10) / 10,
      feltReports: p.felt,
      preliminary: p.status === 'automatic',
      url: p.url,
    });
  }
  return {
    source: 'U.S. Geological Survey',
    fetchedAt: data.fetchedAt.toISOString(),
    stale: data.stale,
    days,
    radiusKm,
    minMagnitude,
    count: matching.length,
    strongest: [...matching].sort((a, b) => b.magnitude - a.magnitude || Date.parse(b.at) - Date.parse(a.at)).slice(0, 5),
    mostRecent: [...matching].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, 5),
  };
}
