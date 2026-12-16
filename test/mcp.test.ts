import {
  CallToolResultSchema, InitializeResultSchema, JSONRPCErrorResponseSchema, ListToolsResultSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../src/env';
import { handle } from '../src/index';
import { resetKeyCacheForTests } from '../src/mars-token';
import { resetWeatherCacheForTests } from '../src/weather';
import { AUDIENCE, ISSUER, SLUG, jwksResponse, makeSigner, marsToken, type Signer } from './helpers';

const env: Env = { MARS_ISSUER: ISSUER, EXTENSION_SLUG: SLUG, EXTENSION_URL: AUDIENCE };
const hour = 3600_000;

function nwsPeriods(hourly: boolean) {
  const start = Date.now() - hour;
  return Array.from({ length: hourly ? 60 : 14 }, (_, i) => ({
    number: i + 1,
    name: hourly ? '' : (i % 2 ? 'Tonight' : 'Today'),
    startTime: new Date(start + i * (hourly ? hour : 12 * hour)).toISOString(),
    endTime: new Date(start + (i + 1) * (hourly ? hour : 12 * hour)).toISOString(),
    isDaytime: i % 2 === 0,
    temperature: 60 + i % 5,
    temperatureUnit: 'F',
    windSpeed: '5 to 15 mph',
    windDirection: 'N',
    shortForecast: 'Sunny',
    detailedForecast: 'Sunny, with a high near 62. North wind 5 to 15 mph.',
    probabilityOfPrecipitation: { unitCode: 'wmoUnit:percent', value: i === 3 ? 40 : 0 },
  }));
}

const upstream = {
  failWeather: false,
  async handle(url: string, signer: Signer): Promise<Response> {
    const ok = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/geo+json' } });
    if (url === `${ISSUER}/extensions/jwks.json`) return jwksResponse(signer);
    if (this.failWeather) return new Response('busy', { status: 503 });
    if (url.startsWith('https://api.weather.gov/points/')) {
      return ok({ properties: { gridId: 'PSR', gridX: 25, gridY: 72,
        forecast: 'https://api.weather.gov/gridpoints/PSR/25,72/forecast', forecastHourly: 'https://api.weather.gov/gridpoints/PSR/25,72/forecast/hourly' } });
    }
    if (url.endsWith('/forecast')) return ok({ properties: { updateTime: new Date().toISOString(), periods: nwsPeriods(false) } });
    if (url.endsWith('/forecast/hourly')) return ok({ properties: { updateTime: new Date().toISOString(), periods: nwsPeriods(true) } });
    if (url.startsWith('https://api.weather.gov/alerts/active')) {
      return ok({ features: [{ properties: { event: 'Flash Flood Watch', severity: 'Severe', urgency: 'Expected', certainty: 'Possible',
        headline: 'Flash Flood Watch issued for Imperial County', onset: new Date().toISOString(), ends: new Date(Date.now() + 6 * hour).toISOString(),
        senderName: 'NWS Phoenix AZ', description: 'Heavy rain may cause flash flooding. '.repeat(80), instruction: 'Move vehicles off low ground.' } }] });
    }
    if (url.startsWith('https://api.open-meteo.com/')) {
      const now = Math.floor(Date.now() / 3600_000) * 3600;
      const time = Array.from({ length: 96 }, (_, i) => now - 72 * 3600 + i * 3600);
      return ok({
        current: { time: now, temperature_2m: 63.7, apparent_temperature: 49.8, relative_humidity_2m: 8, precipitation: 0, weather_code: 61,
          wind_speed_10m: 17.6, wind_gusts_10m: 23, wind_direction_10m: 6 },
        // 0.1 in during each of the last 3 hours, 0.2 in two days ago.
        hourly: { time, precipitation: time.map(t => (t > now - 3 * 3600 && t <= now ? 0.1 : t === now - 47 * 3600 ? 0.2 : 0)) },
      });
    }
    if (url.startsWith('https://earthquake.usgs.gov/fdsnws/event/1/query?')) {
      const params = new URL(url).searchParams;
      expect(params.get('maxradiuskm')).toBe('100');
      expect(params.get('eventtype')).toBe('earthquake');
      const ago = (h: number) => Date.now() - h * hour;
      const quake = (mag: number | null, hoursAgo: number, lat: number, lon: number, extra: object = {}) => ({
        id: `q${hoursAgo}`, geometry: { coordinates: [lon, lat, 7.24] },
        properties: { mag, magType: 'ml', place: 'near Bombay Beach, CA', time: ago(hoursAgo), url: `https://earthquake.usgs.gov/earthquakes/eventpage/q${hoursAgo}`,
          felt: null, status: 'automatic', type: 'earthquake', ...extra },
      });
      return ok({ features: [
        quake(1.24, 1, 33.48, -115.85),                                                     // ~18 km NW, newest
        quake(1.0, 3, 33.36, -115.70),                                                      // ~3 km, exactly at the default floor
        quake(1.5, 20, 33.35, -115.73, { type: 'quarry blast' }),                           // not an earthquake
        quake(null, 22, 33.35, -115.73),                                                    // no magnitude yet
        quake(2.5, 24, 33.538, -116.7115, { place: '4 km WSW of Anza, CA' }),               // ~93 km WNW
        quake(3.36, 48, 33.29, -115.66, { felt: 14, status: 'reviewed', place: '6 km SE of Bombay Beach, CA' }), // ~9 km SE
        quake(2.0, 240, 33.33, -115.75, { status: 'reviewed' }),                            // 10 days ago
      ] });
    }
    throw new Error(`unexpected fetch ${url}`);
  },
};

let signer: Signer;
beforeEach(async () => {
  resetKeyCacheForTests();
  resetWeatherCacheForTests();
  upstream.failWeather = false;
  signer = await makeSigner();
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL) => upstream.handle(String(input), signer)));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

let nextId = 0;
async function rpc(method: string, params?: unknown, headers: Record<string, string> = {}, environment = env) {
  const body = JSON.stringify({ jsonrpc: '2.0', id: ++nextId, method, params });
  const response = await handle(new Request(AUDIENCE, {
    method: 'POST', body,
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'accept-encoding': 'identity', ...headers },
  }), environment);
  return { response, body: await response.json() as any };
}
async function call(name: string, args: Record<string, unknown> = {}) {
  const { response, body } = await rpc('tools/call', { name, arguments: args }, { authorization: `Bearer ${await marsToken(signer)}` });
  expect(response.status).toBe(200);
  return CallToolResultSchema.parse(body.result);
}

describe('MCP handshake and discovery (what Mars checks)', () => {
  it('negotiates the protocol version Mars asks for', async () => {
    const { response, body } = await rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'mars-mcp', version: '0.1.0' } });
    expect(response.headers.get('content-type')).toBe('application/json');
    expect(response.headers.get('content-encoding')).toBeNull();
    expect(response.headers.get('mcp-session-id')).toBeNull();
    expect(InitializeResultSchema.parse(body.result).protocolVersion).toBe('2025-11-25');
    expect((await rpc('initialize', { protocolVersion: '2099-01-01', capabilities: {}, clientInfo: { name: 'x', version: '1' } })).body.result.protocolVersion).toBe('2025-11-25');
  });

  it('answers notifications with 202 and no body', async () => {
    const response = await handle(new Request(AUDIENCE, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) }), env);
    expect(response.status).toBe(202);
    expect(await response.text()).toBe('');
  });

  it('lists every tool in one page, within Mars limits, without a token', async () => {
    const { body } = await rpc('tools/list');
    const page = ListToolsResultSchema.parse(body.result);
    expect(page.nextCursor).toBeUndefined();
    expect(page.tools.map(tool => tool.name)).toEqual(['forecast', 'alerts', 'conditions', 'sky', 'quakes']);
    expect(page.tools.length).toBeLessThanOrEqual(20);
    for (const tool of page.tools) expect(tool.name).toMatch(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,35}$/);
    expect(new TextEncoder().encode(JSON.stringify(page.tools)).length).toBeLessThan(24 * 1024);
  });

  it('rejects batches, bad JSON, unknown methods and unsupported versions', async () => {
    const post = (body: string, headers: Record<string, string> = {}) => handle(new Request(AUDIENCE, { method: 'POST', body, headers }), env);
    expect((await post('[]')).status).toBe(400);
    expect((await post('{nope')).status).toBe(400);
    const unknown = await rpc('resources/list');
    expect(JSONRPCErrorResponseSchema.parse(unknown.body).error.code).toBe(-32601);
    expect((await rpc('tools/list', undefined, { 'mcp-protocol-version': '1999-01-01' })).response.status).toBe(400);
  });

  it('serves an info page and refuses GET on the endpoint', async () => {
    const info = await handle(new Request('https://playa-weather.example.workers.dev/'), env);
    expect(await info.text()).toContain('/mcp');
    expect((await handle(new Request(AUDIENCE), env)).status).toBe(405);
  });
});

describe('tool calls', () => {
  it('require a valid Mars caller token', async () => {
    const missing = await rpc('tools/call', { name: 'sky', arguments: {} });
    expect(missing.response.status).toBe(401);
    expect(missing.body.error.message).toBe('Unauthorized: missing bearer token');
    const wrongAudience = await rpc('tools/call', { name: 'sky', arguments: {} },
      { authorization: `Bearer ${await marsToken(signer, { claims: { aud: 'https://somewhere.else/mcp' } })}` });
    expect(wrongAudience.response.status).toBe(401);
  });

  it('accept the request URL as the audience when EXTENSION_URL is unset', async () => {
    const { response } = await rpc('tools/call', { name: 'sky', arguments: {} },
      { authorization: `Bearer ${await marsToken(signer)}` }, { MARS_ISSUER: ISSUER, EXTENSION_SLUG: SLUG });
    expect(response.status).toBe(200);
  });

  it('forecast returns day and night periods with the detailed text', async () => {
    const result = await call('forecast');
    expect(result.isError).toBeUndefined();
    expect(result.content[0]).toMatchObject({ type: 'text' });
    const text = (result.content[0] as { text: string }).text;
    expect(text).toContain('National Weather Service (PSR 25,72)');
    expect(text).toContain('Today: Sunny, with a high near 62.');
    expect((result.structuredContent as any).periods).toHaveLength(14);
  });

  it('forecast can return a chosen number of hours', async () => {
    const result = await call('forecast', { hourly: true, hours: 6 });
    expect((result.structuredContent as any).periods).toHaveLength(6);
    expect((result.content[0] as { text: string }).text).toMatch(/rain chance 40%/);
  });

  it('alerts summarize what to do and trim long descriptions', async () => {
    const result = await call('alerts');
    const text = (result.content[0] as { text: string }).text;
    expect(text).toContain('Flash Flood Watch (Severe) until');
    expect(text).toContain('What to do: Move vehicles off low ground.');
    expect((result.structuredContent as any).alerts[0].description.length).toBeLessThanOrEqual(1501);
  });

  it('conditions add up recent rain by window', async () => {
    const result = await call('conditions');
    expect((result.structuredContent as any).rainInches).toEqual({ last24h: 0.3, last48h: 0.5, last72h: 0.5 });
    expect((result.content[0] as { text: string }).text).toContain('wind N 18 mph gusting to 23 mph, light rain');
  });

  it('sky works for another date and rejects bad ones as tool errors', async () => {
    const result = await call('sky', { date: '2027-03-27' });
    expect((result.content[0] as { text: string }).text).toContain('Sky over Bombay Beach, CA (Mars College campus area) on Sat, Mar 27');
    const bad = await call('sky', { date: '2027-02-30' });
    expect(bad.isError).toBe(true);
    const extra = await call('sky', { place: 'Mars' });
    expect(extra.isError).toBe(true);
    expect((extra.content[0] as { text: string }).text).toContain('Unknown argument "place"');
  });

  it('quakes defaults to 7 days, 50 km, magnitude 1, and skips non-earthquakes and missing magnitudes', async () => {
    const result = await call('quakes');
    const data = result.structuredContent as any;
    expect(data.count).toBe(3);
    expect(data.strongest[0]).toMatchObject({ magnitude: 3.4, distanceKm: 9, feltReports: 14, preliminary: false });
    expect(data.mostRecent.map((q: any) => q.magnitude)).toEqual([1.2, 1, 3.4]);
    const text = (result.content[0] as { text: string }).text;
    expect(text).toContain('3 earthquakes within 50 km of Bombay Beach');
    expect(text).toMatch(/Strongest: M3\.4 .*, 9 km SE of camp \(6 km SE of Bombay Beach, CA\), 7\.2 km deep, 14 felt reports\./);
    expect(text).toMatch(/Most recent:\n- M1\.2 .*18 km NW of camp.*preliminary/);
  });

  it('quakes filters by radius, days and magnitude from one cached upstream request', async () => {
    expect((await call('quakes', { radius_km: 100 })).structuredContent).toMatchObject({ count: 4 });
    expect((await call('quakes', { days: 30 })).structuredContent).toMatchObject({ count: 4 });
    expect((await call('quakes', { min_magnitude: 2, radius_km: 100 })).structuredContent).toMatchObject({ count: 2 });
    expect((await call('quakes', { min_magnitude: 1.5 })).structuredContent).toMatchObject({ count: 1 });
    const none = await call('quakes', { min_magnitude: 9 });
    expect((none.content[0] as { text: string }).text).toMatch(/^No earthquakes within 50 km/);
    const usgsCalls = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.filter(([url]) => String(url).includes('earthquake.usgs.gov'));
    expect(usgsCalls).toHaveLength(1);
  });

  it('quakes rejects out-of-range arguments as tool errors', async () => {
    for (const [args, message] of [
      [{ radius_km: 500 }, 'radius_km must be between 5 and 100.'],
      [{ min_magnitude: 'big' }, 'min_magnitude must be a number.'],
      [{ days: 2.5 }, 'days must be a whole number.'],
    ] as const) {
      const result = await call('quakes', args);
      expect(result.isError).toBe(true);
      expect((result.content[0] as { text: string }).text).toBe(message);
    }
  });

  it('unknown tools are a JSON-RPC error', async () => {
    const { body } = await rpc('tools/call', { name: 'nope', arguments: {} }, { authorization: `Bearer ${await marsToken(signer)}` });
    expect(body.error.code).toBe(-32602);
  });

  it('serve a flagged stale copy when the weather service fails, and an error when there is none', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    await call('conditions');
    upstream.failWeather = true;
    vi.setSystemTime(Date.now() + 20 * 60_000);
    const stale = await call('conditions');
    expect((stale.structuredContent as any).stale).toBe(true);
    expect((stale.content[0] as { text: string }).text).toContain('did not answer');
    const none = await call('alerts');
    expect(none.isError).toBe(true);
    expect((none.content[0] as { text: string }).text).toContain('returned HTTP 503');
  });
});
