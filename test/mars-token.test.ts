import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetKeyCacheForTests, verifyMarsCaller } from '../src/mars-token';
import { AUDIENCE, ISSUER, SLUG, jwksResponse, makeSigner, marsToken, type Signer } from './helpers';

const options = { issuer: ISSUER, audience: AUDIENCE, slug: SLUG };
let signer: Signer;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  resetKeyCacheForTests();
  signer = await makeSigner();
  fetchMock = vi.fn(async (url: string) => {
    expect(url).toBe('https://mcp.mars.college/extensions/jwks.json');
    return jwksResponse(signer);
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const verify = async (token: string | null) => verifyMarsCaller(token === null ? null : `Bearer ${token}`, options);

describe('verifyMarsCaller', () => {
  it('accepts a token signed the way Mars signs it', async () => {
    expect(await verify(await marsToken(signer))).toEqual({ ok: true, subject: 'pseudonymous-subject' });
  });

  it.each([
    ['wrong typ', { header: { typ: 'JWT' } }, 'unexpected typ'],
    ['wrong alg', { header: { alg: 'none' } }, 'unexpected alg'],
    ['another issuer', { claims: { iss: 'https://evil.example' } }, 'issuer mismatch'],
    ['another extension URL', { claims: { aud: 'https://other.example/mcp' } }, 'audience mismatch'],
    ['another slug', { claims: { ext: 'weather' } }, 'extension slug mismatch'],
    ['an expired token', { claims: { iat: Math.floor(Date.now() / 1000) - 120, exp: Math.floor(Date.now() / 1000) - 60 } }, 'token expired'],
    ['a token from the future', { claims: { iat: Math.floor(Date.now() / 1000) + 60, exp: Math.floor(Date.now() / 1000) + 120 } }, 'token issued in the future'],
    ['a longer lifetime', { claims: { exp: Math.floor(Date.now() / 1000) + 3600 } }, 'unexpected token lifetime'],
    ['no subject', { claims: { sub: '' } }, 'missing subject'],
  ])('rejects %s', async (_label, overrides, reason) => {
    expect(await verify(await marsToken(signer, overrides))).toEqual({ ok: false, reason });
  });

  it('rejects missing and malformed headers without fetching keys', async () => {
    expect(await verify(null)).toEqual({ ok: false, reason: 'missing bearer token' });
    expect(await verifyMarsCaller('Basic abc', options)).toEqual({ ok: false, reason: 'malformed bearer token' });
    expect(await verify('a.b')).toEqual({ ok: false, reason: 'malformed bearer token' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects tampered claims', async () => {
    const [header, , signature] = (await marsToken(signer)).split('.');
    const forged = btoa(JSON.stringify({ iss: ISSUER, aud: AUDIENCE, sub: 'someone-else', ext: SLUG, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 60 }))
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    expect(await verify(`${header}.${forged}.${signature}`)).toEqual({ ok: false, reason: 'bad signature' });
  });

  it('rejects a token signed by a different key under the same kid', async () => {
    const impostor = await makeSigner(signer.kid);
    expect(await verify(await marsToken(impostor))).toEqual({ ok: false, reason: 'bad signature' });
  });

  it('rejects an unknown kid and refetches keys at most once a minute', async () => {
    expect(await verify(await marsToken(signer))).toMatchObject({ ok: true });
    const stranger = await makeSigner('unknown-kid');
    expect(await verify(await marsToken(stranger))).toEqual({ ok: false, reason: 'unknown signing key' });
    expect(await verify(await marsToken(stranger))).toEqual({ ok: false, reason: 'unknown signing key' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('picks up a rotated key after the refresh interval', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      expect(await verify(await marsToken(signer))).toMatchObject({ ok: true });
      const rotated = await makeSigner('rotated-kid');
      fetchMock.mockImplementation(async () => jwksResponse(signer, rotated));
      vi.setSystemTime(Date.now() + 61_000);
      expect(await verify(await marsToken(rotated))).toMatchObject({ ok: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it('fails closed when the key set cannot be fetched', async () => {
    fetchMock.mockImplementation(async () => new Response('down', { status: 503 }));
    expect(await verify(await marsToken(signer))).toEqual({ ok: false, reason: 'unknown signing key' });
  });

  it('ignores keys that are not Ed25519', async () => {
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ keys: [{ ...signer.jwk, alg: 'RS256' }] })));
    expect(await verify(await marsToken(signer))).toEqual({ ok: false, reason: 'unknown signing key' });
  });
});
