import type { Place } from './env';
import { quakes, type Quake } from './quakes';
import { moonPhasesBetween, moonState, sunTimes } from './sky';
import { compass, localClock, localDate, localDay, localStamp } from './time';
import { alerts, conditions, forecast, UpstreamError } from './weather';

// Mars re-reviews an extension whenever a tool's name, title, description, schema or annotations change,
// so everything in these definitions stays static. Live data goes only in results.

interface Property {
  type: 'boolean' | 'integer' | 'number' | 'string';
  description: string;
  minimum?: number;
  maximum?: number;
  pattern?: string;
}

interface ToolDefinition {
  name: string;
  title: string;
  description: string;
  inputSchema: { type: 'object'; properties: Record<string, Property>; additionalProperties: false };
  annotations: { title: string; readOnlyHint: true; destructiveHint: false; idempotentHint: true; openWorldHint: boolean };
}

export class ToolInputError extends Error {}

interface ToolOutput { text: string; data: Record<string, unknown> }
type Handler = (args: Record<string, unknown>, place: Place) => Promise<ToolOutput>;

const schema = (properties: Record<string, Property> = {}) => ({ type: 'object' as const, properties, additionalProperties: false as const });
const annotations = (title: string, openWorldHint: boolean) =>
  ({ title, readOnlyHint: true as const, destructiveHint: false as const, idempotentHint: true as const, openWorldHint });

const staleNote = (stale: boolean, fetchedAt: string, place: Place) =>
  stale ? `\nNote: the weather service did not answer, so this is the copy from ${localStamp(new Date(fetchedAt), place.timeZone)}.` : '';

const TOOLS: (ToolDefinition & { run: Handler })[] = [
  {
    name: 'forecast',
    title: 'Playa forecast',
    description:
      'Official National Weather Service forecast for the Mars College campus area near Bombay Beach, California, on the Salton Sea. ' +
      'By default returns the next 7 days in day and night periods, each with temperature, wind, chance of rain and the forecaster\'s detailed text. ' +
      'Set hourly to true for hour-by-hour periods instead. Read-only; stores nothing and receives no personal information.',
    inputSchema: schema({
      hourly: { type: 'boolean', description: 'Return hourly periods instead of day and night periods. Default false.' },
      hours: { type: 'integer', minimum: 1, maximum: 48, description: 'With hourly set, how many hours to return. Default 24.' },
    }),
    annotations: annotations('Playa forecast', true),
    async run(args, place) {
      const hourly = args.hourly === true;
      const result = await forecast(place, hourly, hourly ? (args.hours as number | undefined) ?? 24 : 14);
      const updated = result.updated ? `, updated ${localStamp(new Date(result.updated), place.timeZone)}` : '';
      const lines = result.periods.map(period => hourly
        ? `${localStamp(new Date(period.start), place.timeZone)}: ${period.temperatureF ?? '?'}°F, ${period.summary}, wind ${period.wind}` +
          (period.rainChancePercent !== null ? `, rain chance ${period.rainChancePercent}%` : '')
        : `${period.name}: ${period.detail || `${period.summary}. ${period.temperatureF ?? '?'}°F. Wind ${period.wind}.`}`);
      return {
        text: `${hourly ? 'Hourly forecast' : 'Forecast'} for ${place.name}, from the ${result.source} (${result.office})${updated}.\n` +
          lines.join('\n') + staleNote(result.stale, result.fetchedAt, place),
        data: { place, ...result },
      };
    },
  },
  {
    name: 'alerts',
    title: 'Weather alerts',
    description:
      'Active National Weather Service alerts for the Mars College campus area near Bombay Beach: flash flood, high wind, blowing dust, freeze, ' +
      'heat and other watches, warnings and advisories, with what to do. Returns an empty list when nothing is active. Read-only.',
    inputSchema: schema(),
    annotations: annotations('Weather alerts', true),
    async run(_args, place) {
      const result = await alerts(place);
      const checked = localStamp(new Date(result.fetchedAt), place.timeZone);
      const text = result.alerts.length === 0
        ? `No active National Weather Service alerts for ${place.name} (checked ${checked}).`
        : `${result.alerts.length} active National Weather Service alert${result.alerts.length === 1 ? '' : 's'} for ${place.name} (checked ${checked}):\n\n` +
          result.alerts.map(alert => [
            `${alert.event}${alert.severity ? ` (${alert.severity})` : ''}` +
              (alert.ends ? ` until ${localStamp(new Date(alert.ends), place.timeZone)}` : ''),
            alert.headline,
            alert.instruction ? `What to do: ${alert.instruction}` : null,
          ].filter(Boolean).join('\n')).join('\n\n');
      return { text: text + staleNote(result.stale, result.fetchedAt, place), data: { place, ...result } };
    },
  },
  {
    name: 'conditions',
    title: 'Current conditions and recent rain',
    description:
      'Current conditions at the Mars College campus area near Bombay Beach (temperature, feels-like, humidity, wind and gusts, sky), ' +
      'plus estimated rainfall over the last 24, 48 and 72 hours, which helps judge whether the dry lake bed is wet or muddy. ' +
      'Values are Open-Meteo model estimates, not readings from a gauge on site. Read-only.',
    inputSchema: schema(),
    annotations: annotations('Current conditions and recent rain', true),
    async run(_args, place) {
      const now = await conditions(place);
      const rain = now.rainInches;
      return {
        text: `Conditions near ${place.name} at ${localClock(new Date(now.observedAt), place.timeZone)} (${now.source}): ` +
          `${now.temperatureF}°F, feels like ${now.feelsLikeF}°F, humidity ${now.humidityPercent}%, ` +
          `wind ${compass(now.windFromDegrees)} ${now.windMph} mph gusting to ${now.gustMph} mph, ${now.sky}.\n` +
          `Estimated rain: ${rain.last24h.toFixed(2)} in over the last 24 hours, ${rain.last48h.toFixed(2)} in over 48 hours, ` +
          `${rain.last72h.toFixed(2)} in over 72 hours.` + staleNote(now.stale, now.fetchedAt, place),
        data: { place, ...now, windFrom: compass(now.windFromDegrees) },
      };
    },
  },
  {
    name: 'sky',
    title: 'Sun and moon',
    description:
      'Sunrise, sunset, solar noon, daylight length and moon phase for the Mars College campus area near Bombay Beach, computed locally ' +
      'without any network call, plus the dates of the next new, quarter and full moons. Optional date for another day. Read-only.',
    inputSchema: schema({
      date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'Day to describe, as YYYY-MM-DD in Pacific time. Default today.' },
    }),
    annotations: annotations('Sun and moon', false),
    async run(args, place) {
      const today = localDate(new Date(), place.timeZone);
      const date = (args.date as string | undefined) ?? today;
      const parsed = Date.parse(`${date}T12:00:00Z`);
      if (Number.isNaN(parsed) || new Date(parsed).toISOString().slice(0, 10) !== date) throw new ToolInputError('date must be a real calendar date, as YYYY-MM-DD.');
      if (Math.abs(parsed - Date.now()) > 2 * 366 * 86400000) throw new ToolInputError('date must be within two years of today.');

      const sun = sunTimes(date, place.latitude, place.longitude);
      const at = date === today ? new Date() : sun.solarNoon;
      const moon = moonState(at);
      const upcoming = moonPhasesBetween(at, new Date(at.getTime() + 62 * 86400000)).slice(0, 8);
      const clock = (d: Date | null) => (d ? localClock(d, place.timeZone) : 'none');
      const minutes = sun.sunrise && sun.sunset ? Math.round((sun.sunset.getTime() - sun.sunrise.getTime()) / 60000) : null;
      const daylight = minutes === null ? (sun.polar === 'day' ? '24 h' : '0 h') : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
      return {
        text: `Sky over ${place.name} on ${localDay(sun.solarNoon, place.timeZone)} (computed locally):\n` +
          `Sunrise ${clock(sun.sunrise)}, sunset ${clock(sun.sunset)}, solar noon ${clock(sun.solarNoon)}, ${daylight} of daylight.\n` +
          `Moon ${date === today ? 'now' : 'that day'}: ${moon.phase}, about ${Math.round(moon.illumination * 100)}% lit, ${moon.ageDays.toFixed(1)} days old.\n` +
          `Next phases: ${upcoming.map(event => `${event.phase} ${localStamp(event.date, place.timeZone)}`).join('; ')}.`,
        data: {
          place,
          date,
          sunrise: sun.sunrise?.toISOString() ?? null,
          sunset: sun.sunset?.toISOString() ?? null,
          solarNoon: sun.solarNoon.toISOString(),
          daylightMinutes: minutes,
          moon: { phase: moon.phase, illuminationPercent: Math.round(moon.illumination * 100), ageDays: Math.round(moon.ageDays * 10) / 10 },
          nextPhases: upcoming.map(event => ({ phase: event.phase, at: event.date.toISOString() })),
        },
      };
    },
  },
  {
    name: 'quakes',
    title: 'Recent earthquakes',
    description:
      'Recent earthquakes near the Mars College campus at Bombay Beach, at the southern end of the San Andreas Fault, from the U.S. Geological Survey: ' +
      'how many, the strongest and the most recent, each with magnitude, time, depth, felt reports and distance and direction from camp. ' +
      'Defaults to the last 7 days, within 50 km, magnitude 1 and up. The newest events are preliminary and may be revised. Read-only.',
    inputSchema: schema({
      days: { type: 'integer', minimum: 1, maximum: 30, description: 'How many days back to look. Default 7.' },
      radius_km: { type: 'integer', minimum: 5, maximum: 100, description: 'How far from camp, in kilometres. Default 50.' },
      min_magnitude: { type: 'number', minimum: 1, maximum: 9, description: 'Smallest magnitude to include. Default 1.' },
    }),
    annotations: annotations('Recent earthquakes', true),
    async run(args, place) {
      const days = (args.days as number | undefined) ?? 7;
      const radius = (args.radius_km as number | undefined) ?? 50;
      const minMagnitude = (args.min_magnitude as number | undefined) ?? 1;
      const report = await quakes(place, days, radius, minMagnitude);
      const describe = (quake: Quake) =>
        `M${quake.magnitude.toFixed(1)} ${localStamp(new Date(quake.at), place.timeZone)}, ` +
        `${quake.distanceKm} km ${compass(quake.bearingFromCamp)} of camp` +
        (quake.place ? ` (${quake.place})` : '') + `, ${quake.depthKm} km deep` +
        (quake.feltReports ? `, ${quake.feltReports} felt report${quake.feltReports === 1 ? '' : 's'}` : '') +
        (quake.preliminary ? ', preliminary' : '');
      const scope = `within ${radius} km of ${place.name} in the last ${days} day${days === 1 ? '' : 's'}, magnitude ${minMagnitude.toFixed(1)} and up`;
      const text = report.count === 0
        ? `No earthquakes ${scope} (${report.source}).`
        : `${report.count} earthquake${report.count === 1 ? '' : 's'} ${scope} (${report.source}).\n` +
          `Strongest: ${describe(report.strongest[0]!)}.\n` +
          `Most recent:\n${report.mostRecent.map(quake => `- ${describe(quake)}`).join('\n')}`;
      return { text: text + staleNote(report.stale, report.fetchedAt, place), data: { place, ...report } };
    },
  },
];

export const toolDefinitions: ToolDefinition[] = TOOLS.map(({ run: _run, ...definition }) => definition);

function validate(definition: ToolDefinition, args: unknown): Record<string, unknown> {
  if (args === undefined || args === null) return {};
  if (typeof args !== 'object' || Array.isArray(args)) throw new ToolInputError('arguments must be an object.');
  const properties = definition.inputSchema.properties;
  for (const [key, value] of Object.entries(args)) {
    const property = properties[key];
    if (!property) throw new ToolInputError(`Unknown argument "${key}". Allowed: ${Object.keys(properties).join(', ') || 'none'}.`);
    if (value === undefined || value === null) continue;
    if (property.type === 'boolean' && typeof value !== 'boolean') throw new ToolInputError(`${key} must be true or false.`);
    if (property.type === 'integer' || property.type === 'number') {
      if (property.type === 'integer' && !Number.isInteger(value)) throw new ToolInputError(`${key} must be a whole number.`);
      if (typeof value !== 'number' || !Number.isFinite(value)) throw new ToolInputError(`${key} must be a number.`);
      if ((property.minimum !== undefined && (value as number) < property.minimum) || (property.maximum !== undefined && (value as number) > property.maximum)) {
        throw new ToolInputError(`${key} must be between ${property.minimum} and ${property.maximum}.`);
      }
    }
    if (property.type === 'string') {
      if (typeof value !== 'string') throw new ToolInputError(`${key} must be a string.`);
      if (property.pattern && !new RegExp(property.pattern).test(value)) throw new ToolInputError(`${key} has the wrong format.`);
    }
  }
  return args as Record<string, unknown>;
}

export interface CallToolResult {
  content: { type: 'text'; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export const hasTool = (name: unknown) => TOOLS.some(tool => tool.name === name);

export async function callTool(name: string, args: unknown, place: Place): Promise<CallToolResult> {
  const tool = TOOLS.find(candidate => candidate.name === name)!;
  try {
    const output = await tool.run(validate(tool, args), place);
    return { content: [{ type: 'text', text: output.text }], structuredContent: output.data };
  } catch (error) {
    const message = error instanceof ToolInputError ? error.message
      : error instanceof UpstreamError ? `${error.message}. Try again in a minute.`
      : 'The tool failed unexpectedly.';
    if (!(error instanceof ToolInputError) && !(error instanceof UpstreamError)) console.error('tool failure', name, error);
    return { content: [{ type: 'text', text: message }], isError: true };
  }
}
