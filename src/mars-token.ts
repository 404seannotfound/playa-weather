// Verifies the caller token Mars attaches to every community-extension tools/call.
// Contract (mars-mcp EXTENSIONS.md and src/extensions.ts): header {alg: EdDSA, typ: mars-extension+jwt, kid};
// claims {iss, aud, sub, ext, iat, exp = iat + 60, jti}; keys at <issuer>/extensions/jwks.json.
// The tools here are read-only and serve public data, so jti replay tracking is deliberately left out.

export interface VerifyOptions {
  issuer: string;
  audience: string;
  slug: string;
  nowMs?: number;
}

export type VerifyResult = { ok: true; subject: string } | { ok: false; reason: string };

const BEARER = /^Bearer ([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/;
const SKEW_SECONDS = 5;
const JWKS_TTL_MS = 10 * 60_000;
const JWKS_MIN_REFRESH_MS = 60_000;

interface KeySet { fetchedAt: number; keys: Map<string, CryptoKey> }
const keySets = new Map<string, KeySet>();

export function resetKeyCacheForTests(): void {
  keySets.clear();
}

function base64url(text: string): Uint8Array {
  if (text.length % 4 === 1) throw new Error('bad base64url');
  const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

const json = (part: string) => JSON.parse(new TextDecoder().decode(base64url(part))) as Record<string, unknown>;

async function loadKeys(issuer: string, nowMs: number): Promise<KeySet> {
  const response = await fetch(new URL('/extensions/jwks.json', issuer).href, {
    headers: { accept: 'application/json' },
    redirect: 'manual',
    signal: AbortSignal.timeout(2500),
  });
  if (!response.ok) throw new Error(`JWKS HTTP ${response.status}`);
  const body = await response.json() as { keys?: unknown };
  const keys = new Map<string, CryptoKey>();
  for (const key of Array.isArray(body.keys) ? body.keys.slice(0, 10) : []) {
    const { kty, crv, x, kid, alg, use } = key as Record<string, unknown>;
    if (kty !== 'OKP' || crv !== 'Ed25519' || typeof x !== 'string' || typeof kid !== 'string') continue;
    if ((alg !== undefined && alg !== 'EdDSA') || (use !== undefined && use !== 'sig')) continue;
    keys.set(kid, await crypto.subtle.importKey('jwk', { kty: 'OKP', crv: 'Ed25519', x }, { name: 'Ed25519' }, false, ['verify']));
  }
  return { fetchedAt: nowMs, keys };
}

async function keyFor(issuer: string, kid: string, nowMs: number): Promise<CryptoKey | undefined> {
  let set = keySets.get(issuer);
  const fresh = set !== undefined && nowMs - set.fetchedAt < JWKS_TTL_MS;
  if (set && fresh && set.keys.has(kid)) return set.keys.get(kid);
  // Refetch when the cache is old, or when an unknown kid appears (rotation), at most once a minute.
  if (!set || !fresh || nowMs - set.fetchedAt >= JWKS_MIN_REFRESH_MS) {
    try {
      set = await loadKeys(issuer, nowMs);
      keySets.set(issuer, set);
    } catch {
      // Keep any previous key set; an unreachable JWKS must not unlock anything.
    }
  }
  return set?.keys.get(kid);
}

export async function verifyMarsCaller(authorization: string | null, options: VerifyOptions): Promise<VerifyResult> {
  const fail = (reason: string): VerifyResult => ({ ok: false, reason });
  if (!authorization) return fail('missing bearer token');
  if (authorization.length > 2100) return fail('token too long');
  const match = BEARER.exec(authorization);
  if (!match) return fail('malformed bearer token');
  const [, headerPart, claimsPart, signaturePart] = match as unknown as [string, string, string, string];

  let header: Record<string, unknown>;
  let claims: Record<string, unknown>;
  try {
    header = json(headerPart);
    claims = json(claimsPart);
  } catch {
    return fail('malformed token');
  }
  if (header.alg !== 'EdDSA') return fail('unexpected alg');
  if (header.typ !== 'mars-extension+jwt') return fail('unexpected typ');
  if (typeof header.kid !== 'string') return fail('missing kid');

  const nowMs = options.nowMs ?? Date.now();
  const now = Math.floor(nowMs / 1000);
  const { iss, aud, ext, sub, iat, exp } = claims;
  if (iss !== options.issuer) return fail('issuer mismatch');
  if (aud !== options.audience) return fail('audience mismatch');
  if (ext !== options.slug) return fail('extension slug mismatch');
  if (typeof sub !== 'string' || sub.length === 0) return fail('missing subject');
  if (!Number.isSafeInteger(iat) || !Number.isSafeInteger(exp)) return fail('missing timestamps');
  if ((exp as number) - (iat as number) !== 60) return fail('unexpected token lifetime');
  if ((iat as number) > now + SKEW_SECONDS) return fail('token issued in the future');
  if ((exp as number) + SKEW_SECONDS <= now) return fail('token expired');

  // Claims are checked first so garbage tokens never trigger a JWKS fetch.
  const key = await keyFor(options.issuer, header.kid, nowMs);
  if (!key) return fail('unknown signing key');
  let signature: Uint8Array;
  try {
    signature = base64url(signaturePart);
  } catch {
    return fail('malformed signature');
  }
  const valid = await crypto.subtle.verify({ name: 'Ed25519' }, key, signature, new TextEncoder().encode(`${headerPart}.${claimsPart}`));
  return valid ? { ok: true, subject: sub } : fail('bad signature');
}
