import { createHmac } from 'node:crypto';
import {
  exportJWK,
  generateKeyPair,
  SignJWT,
  type CryptoKey,
  type JWK,
  type JWTPayload,
} from 'jose';

export const TEST_KID = 'test-signing-key';

export type SigningKeys = {
  readonly privateKey: CryptoKey;
  readonly publicJwk: JWK;
};

/** A fresh ES256 key pair, as the local Supabase would sign with. */
export async function createSigningKeys(): Promise<SigningKeys> {
  const { privateKey, publicKey } = await generateKeyPair('ES256', { extractable: true });
  const publicJwk: JWK = {
    ...(await exportJWK(publicKey)),
    kid: TEST_KID,
    alg: 'ES256',
    use: 'sig',
  };

  return { privateKey, publicJwk };
}

/**
 * The claims of a signed-in, non-anonymous Supabase user, with `overrides`
 * applied and the `omit` claims left out.
 */
export function studentClaims(
  projectUrl: string,
  overrides: JWTPayload = {},
  omit: readonly string[] = [],
): JWTPayload {
  const issuedAt: number = Math.floor(Date.now() / 1_000);
  const claims: JWTPayload = {
    iss: `${projectUrl}/auth/v1`,
    aud: 'authenticated',
    sub: '6f1c2b9a-4d3e-4a51-9b7c-2e8f0a1d3c55',
    session_id: '0b7e4c2a-1d3f-4e5a-8b6c-9d0e1f2a3b4c',
    role: 'authenticated',
    is_anonymous: false,
    iat: issuedAt,
    exp: issuedAt + 3_600,
    email: 'ana@example.com',
    app_metadata: { provider: 'email', display_name: 'Ana Souza' },
    user_metadata: {},
    ...overrides,
  };

  return Object.fromEntries(Object.entries(claims).filter(([name]) => !omit.includes(name)));
}

export async function signToken(
  keys: SigningKeys,
  claims: JWTPayload,
  header: { alg?: string; kid?: string } = {},
): Promise<string> {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: 'ES256', kid: TEST_KID, typ: 'JWT', ...header })
    .sign(keys.privateKey);
}

function base64url(value: string | Buffer): string {
  return Buffer.from(value).toString('base64url');
}

/** A token with `alg: none` and no signature. */
export function unsignedToken(claims: JWTPayload): string {
  return `${base64url(JSON.stringify({ alg: 'none', typ: 'JWT' }))}.${base64url(JSON.stringify(claims))}.`;
}

/** The algorithm-confusion attack: HS256 keyed with the public key. */
export function hs256WithPublicKey(keys: SigningKeys, claims: JWTPayload): string {
  const signingInput = `${base64url(JSON.stringify({ alg: 'HS256', kid: TEST_KID, typ: 'JWT' }))}.${base64url(JSON.stringify(claims))}`;
  const signature: string = createHmac('sha256', JSON.stringify(keys.publicJwk))
    .update(signingInput)
    .digest('base64url');

  return `${signingInput}.${signature}`;
}
