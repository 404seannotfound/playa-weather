import type { Place } from './env';

export class UpstreamError extends Error {}

const USER_AGENT = 'playa-weather-mcp/0.1 (community extension for mcp.mars.college)';
/** Mars allows 8 s for initialize + list + call together, so each upstream fetch gets 3 s. */
const UPSTREAM_TIMEOUT_MS = 3000;
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;

interface Entry { at: number; value: unknown }
const cache = new Map<string, Entry>();
const inflight = new Map<string, Promise<unknown>>();

export function resetWeatherCacheForTests(): void {
  cache.clear();
  inflight.clear();
}

export interface Fetched<T> {
  value: T;
  fetchedAt: Date;
  /** True when the upstream failed and an older copy was served instead. */
  stale: boolean;
}

async function fetchJson(url: string, headers: Record<string, string>): Promise<unknown> {
  const host = new URL(url).host;
  let response: Response;
  try {
    response = await fetch(url, { headers: { 'user-agent': USER_AGENT, ...headers }, signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) });
  } catch {
    throw new UpstreamError(`${host} did not respond in time`);
  }
  if (!response.ok) throw new UpstreamError(`${host} returned HTTP ${response.status}`);
  try {
    return await response.json();
  } catch {
    throw new UpstreamError(`${host} returned unreadable data`);
  }
}

/** Fetch JSON with a per-isolate cache; serve a stale copy (flagged) if the upstream fails. */
export async function cachedJson<T>(url: string, ttlMs: number, staleMs: number, headers: Record<string, string> = {}): Promise<Fetched<T>> {
  const started = Date.now();
  const hit = cache.get(url);
  if (hit && started - hit.at < ttlMs) return { value: hit.value as T, fetchedAt: new Date(hit.at), stale: false };
  try {
    let pending = inflight.get(url);
    if (!pending) {
      pending = fetchJson(url, headers).finally(() => inflight.delete(url));
      inflight.set(url, pending);
    }
    const value = await pending;
    const at = Date.now();
    cache.set(url, { at, value });
    return { value: value as T, fetchedAt: new Date(at), stale: false };
  } catch (error) {
    if (hit && started - hit.at < staleMs) return { value: hit.value as T, fetchedAt: new Date(hit.at), stale: true };
    throw error instanceof UpstreamError ? error : new UpstreamError('The weather service failed');
  }
}

// ---------- National Weather Service ----------

const NWS_HEADERS = { accept: 'application/geo+json' };

interface NwsPoint { properties: { forecast: string; forecastHourly: string; gridId: string; gridX: number; gridY: number } }

async function nwsPoint(place: Place): Promise<NwsPoint['properties']> {
  const url = `https://api.weather.gov/points/${place.latitude.toFixed(4)},${place.longitude.toFixed(4)}`;
  const point = await cachedJson<NwsPoint>(url, 24 * HOUR, 30 * 24 * HOUR, NWS_HEADERS);
  return point.value.properties;
}

interface NwsPeriod {
  name: string; startTime: string; endTime: string; isDaytime: boolean;
  temperature: number | null; temperatureUnit: string; windSpeed: string; windDirection: string;
  shortForecast: string; detailedForecast: string;
  probabilityOfPrecipitation?: { value: number | null };
}
interface NwsForecast { properties: { updateTime?: string; generatedAt?: string; periods: NwsPeriod[] } }

export interface ForecastPeriod {
  name: string;
  start: string;
  end: string;
  isDaytime: boolean;
  temperatureF: number | null;
  wind: string;
  rainChancePercent: number | null;
  summary: string;
  detail?: string;
}

export interface Forecast {
  source: string;
  office: string;
  updated: string | null;
  fetchedAt: string;
  stale: boolean;
  periods: ForecastPeriod[];
}

const toF = (value: number | null, unit: string) =>
  value === null ? null : unit === 'C' ? Math.round(value * 9 / 5 + 32) : value;

export async function forecast(place: Place, hourly: boolean, limit: number): Promise<Forecast> {
  const point = await nwsPoint(place);
  const data = await cachedJson<NwsForecast>(hourly ? point.forecastHourly : point.forecast, 10 * MINUTE, 6 * HOUR, NWS_HEADERS);
  const now = Date.now();
  const periods = data.value.properties.periods
    .filter(period => Date.parse(period.endTime) > now)
    .slice(0, limit)
    .map(period => ({
      name: period.name,
      start: period.startTime,
      end: period.endTime,
      isDaytime: period.isDaytime,
      temperatureF: toF(period.temperature, period.temperatureUnit),
      wind: [period.windDirection, period.windSpeed].filter(Boolean).join(' '),
      rainChancePercent: period.probabilityOfPrecipitation?.value ?? null,
      summary: period.shortForecast,
      ...(hourly ? {} : { detail: period.detailedForecast }),
    }));
  return {
    source: 'National Weather Service',
    office: `${point.gridId} ${point.gridX},${point.gridY}`,
    updated: data.value.properties.updateTime ?? data.value.properties.generatedAt ?? null,
    fetchedAt: data.fetchedAt.toISOString(),
    stale: data.stale,
    periods,
  };
}

interface NwsAlerts { features: { properties: Record<string, string | null> }[] }

export interface Alert {
  event: string;
  severity: string | null;
  urgency: string | null;
  certainty: string | null;
  headline: string | null;
  onset: string | null;
  ends: string | null;
  issuedBy: string | null;
  description: string | null;
  instruction: string | null;
}

const trim = (text: string | null | undefined, max: number) =>
  !text ? null : text.length <= max ? text.trim() : `${text.slice(0, max).trim()}…`;

export async function alerts(place: Place): Promise<{ source: string; fetchedAt: string; stale: boolean; alerts: Alert[] }> {
  const url = `https://api.weather.gov/alerts/active?point=${place.latitude.toFixed(4)},${place.longitude.toFixed(4)}`;
  const data = await cachedJson<NwsAlerts>(url, 2 * MINUTE, 30 * MINUTE, NWS_HEADERS);
  return {
    source: 'National Weather Service',
    fetchedAt: data.fetchedAt.toISOString(),
    stale: data.stale,
    alerts: data.value.features.slice(0, 10).map(({ properties: p }) => ({
      event: p.event ?? 'Weather alert',
      severity: p.severity ?? null,
      urgency: p.urgency ?? null,
      certainty: p.certainty ?? null,
      headline: p.headline ?? null,
      onset: p.onset ?? p.effective ?? null,
      ends: p.ends ?? p.expires ?? null,
      issuedBy: p.senderName ?? null,
      description: trim(p.description, 1500),
      instruction: trim(p.instruction, 800),
    })),
  };
}

// ---------- Open-Meteo (current conditions and recent rain) ----------

interface OpenMeteo {
  current: {
    time: number; temperature_2m: number; apparent_temperature: number; relative_humidity_2m: number;
    precipitation: number; weather_code: number; wind_speed_10m: number; wind_gusts_10m: number; wind_direction_10m: number;
  };
  hourly: { time: number[]; precipitation: (number | null)[] };
}

const WMO: Record<number, string> = {
  0: 'clear sky', 1: 'mainly clear', 2: 'partly cloudy', 3: 'overcast', 45: 'fog', 48: 'freezing fog',
  51: 'light drizzle', 53: 'drizzle', 55: 'heavy drizzle', 56: 'freezing drizzle', 57: 'heavy freezing drizzle',
  61: 'light rain', 63: 'rain', 65: 'heavy rain', 66: 'freezing rain', 67: 'heavy freezing rain',
  71: 'light snow', 73: 'snow', 75: 'heavy snow', 77: 'snow grains',
  80: 'light rain showers', 81: 'rain showers', 82: 'violent rain showers', 85: 'snow showers', 86: 'heavy snow showers',
  95: 'thunderstorm', 96: 'thunderstorm with hail', 99: 'thunderstorm with heavy hail',
};

export interface Conditions {
  source: string;
  observedAt: string;
  fetchedAt: string;
  stale: boolean;
  temperatureF: number;
  feelsLikeF: number;
  humidityPercent: number;
  windMph: number;
  gustMph: number;
  windFromDegrees: number;
  sky: string;
  rainInches: { last24h: number; last48h: number; last72h: number };
}

export async function conditions(place: Place): Promise<Conditions> {
  const params = new URLSearchParams({
    latitude: place.latitude.toFixed(4),
    longitude: place.longitude.toFixed(4),
    current: 'temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m,wind_gusts_10m,wind_direction_10m',
    hourly: 'precipitation',
    past_days: '3',
    forecast_days: '1',
    timezone: 'GMT',
    timeformat: 'unixtime',
    temperature_unit: 'fahrenheit',
    wind_speed_unit: 'mph',
    precipitation_unit: 'inch',
  });
  const data = await cachedJson<OpenMeteo>(`https://api.open-meteo.com/v1/forecast?${params}`, 10 * MINUTE, 3 * HOUR);
  const { current, hourly } = data.value;
  // Each hourly value is the total for the hour ending at its timestamp.
  const rain = (hours: number) => {
    let total = 0;
    hourly.time.forEach((time, i) => {
      if (time <= current.time && time > current.time - hours * 3600) total += hourly.precipitation[i] ?? 0;
    });
    return Math.round(total * 100) / 100;
  };
  return {
    source: 'Open-Meteo model estimate, not an on-site gauge',
    observedAt: new Date(current.time * 1000).toISOString(),
    fetchedAt: data.fetchedAt.toISOString(),
    stale: data.stale,
    temperatureF: Math.round(current.temperature_2m),
    feelsLikeF: Math.round(current.apparent_temperature),
    humidityPercent: Math.round(current.relative_humidity_2m),
    windMph: Math.round(current.wind_speed_10m),
    gustMph: Math.round(current.wind_gusts_10m),
    windFromDegrees: Math.round(current.wind_direction_10m),
    sky: WMO[current.weather_code] ?? `weather code ${current.weather_code}`,
    rainInches: { last24h: rain(24), last48h: rain(48), last72h: rain(72) },
  };
}
