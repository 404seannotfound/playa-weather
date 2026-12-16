export interface Env {
  /** Mars origin that signs caller tokens, e.g. https://mcp.mars.college. Unset: tool calls need no token (local dev only). */
  MARS_ISSUER?: string;
  /** The slug this extension was submitted under. */
  EXTENSION_SLUG?: string;
  /** The exact endpoint URL submitted to Mars. Unset: this request's origin + path. */
  EXTENSION_URL?: string;
  PLACE_NAME?: string;
  LATITUDE?: string;
  LONGITUDE?: string;
  TIME_ZONE?: string;
}

export interface Place {
  name: string;
  latitude: number;
  longitude: number;
  timeZone: string;
}

export const DEFAULT_SLUG = 'playa-weather';

export function placeFrom(env: Env): Place {
  const latitude = Number(env.LATITUDE ?? '33.3506');
  const longitude = Number(env.LONGITUDE ?? '-115.7297');
  if (!Number.isFinite(latitude) || Math.abs(latitude) > 90 || !Number.isFinite(longitude) || Math.abs(longitude) > 180) {
    throw new Error('LATITUDE and LONGITUDE must be valid coordinates');
  }
  return {
    name: env.PLACE_NAME ?? 'Bombay Beach, CA (Mars College campus area)',
    latitude,
    longitude,
    timeZone: env.TIME_ZONE ?? 'America/Los_Angeles',
  };
}
