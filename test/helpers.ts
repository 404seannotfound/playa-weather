// Signs caller tokens exactly as mars-mcp's Extensions.assertion() does (src/extensions.ts).

export const ISSUER = 'https://mcp.mars.college';
export const AUDIENCE = 'https://playa-weather.example.workers.dev/mcp';
export const SLUG = 'playa-weather';

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const encode = (value: unknown) => b64url(new TextEncoder().encode(JSON.stringify(value)));

export interface Signer { kid: string; jwk: JsonWebKey; privateKey: CryptoKey }

export async function makeSigner(kid = '1e735f2c3a3ffd1a9bf4ec47'): Promise<Signer> {
  const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']) as CryptoKeyPair;
  const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey) as JsonWebKey;
  return { kid, jwk: { ...jwk, alg: 'EdDSA', use: 'sig', kid } as JsonWebKey, privateKey: pair.privateKey };
}

export async function marsToken(signer: Signer, overrides: { header?: object; claims?: object } = {}): Promise<string> {
  const iat = Math.floor(Date.now() / 1000);
  const header = { alg: 'EdDSA', typ: 'mars-extension+jwt', kid: signer.kid, ...overrides.header };
  const claims = { iss: ISSUER, aud: AUDIENCE, sub: 'pseudonymous-subject', ext: SLUG, iat, exp: iat + 60, jti: 'abc123', ...overrides.claims };
  const parts = `${encode(header)}.${encode(claims)}`;
  const signature = new Uint8Array(await crypto.subtle.sign({ name: 'Ed25519' }, signer.privateKey, new TextEncoder().encode(parts)));
  return `${parts}.${b64url(signature)}`;
}

export const jwksResponse = (...signers: Signer[]) =>
  new Response(JSON.stringify({ keys: signers.map(signer => signer.jwk) }), { headers: { 'content-type': 'application/json' } });
