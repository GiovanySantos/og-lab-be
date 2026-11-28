import type { ServerResponse } from 'node:http';
import {
  createRemoteJWKSet,
  exportJWK,
  generateKeyPair,
  jwtVerify,
  SignJWT,
  type JWK,
  type JWTPayload,
} from 'jose';
import { sendJson, StandInServer } from '../../__tests__/support/stand-in-server.js';
import {
  createSigningKeys,
  hs256WithPublicKey,
  signToken,
  studentClaims,
  TEST_KID,
  unsignedToken,
  type SigningKeys,
} from '../../__tests__/support/supabase-tokens.js';
import { systemClock } from '../../clients/system-clock.js';
import { InvalidAccessTokenError } from '../../domain/students.js';
import {
  DEFAULT_JWKS_OPTIONS,
  JwksUnavailableError,
  SupabaseJwtVerifier,
} from '../supabase-jwt-verifier.js';

const JWKS_PATH = '/auth/v1/.well-known/jwks.json';

describe('SupabaseJwtVerifier', () => {
  let supabase: StandInServer;
  let keys: SigningKeys;
  let verifier: SupabaseJwtVerifier;

  beforeAll(async () => {
    keys = await createSigningKeys();
  });

  beforeEach(async () => {
    supabase = await StandInServer.start();
    supabase.handle((request, response) => {
      if (request.url === JWKS_PATH) {
        sendJson(response, 200, { keys: [keys.publicJwk] });
      } else {
        response.writeHead(404).end();
      }
    });
    verifier = new SupabaseJwtVerifier({ projectUrl: supabase.origin, clock: systemClock });
  });

  afterEach(async () => {
    await supabase.stop();
  });

  it('keeps the key set for 10 min, fetched within 3 s and refetched at most every 30 s', () => {
    expect(DEFAULT_JWKS_OPTIONS).toEqual({
      timeoutMs: 3_000,
      cooldownMs: 30_000,
      cacheMaxAgeMs: 600_000,
    });
  });

  it('returns the student by sub with the display name from app_metadata', async () => {
    const token = await signToken(keys, studentClaims(supabase.origin));

    await expect(verifier.verify(token)).resolves.toEqual({
      id: '6f1c2b9a-4d3e-4a51-9b7c-2e8f0a1d3c55',
      displayName: 'Ana Souza',
    });
    expect(supabase.requests.map(({ method, url }) => `${method} ${url}`)).toEqual([
      `GET ${JWKS_PATH}`,
    ]);
  });

  it('reads the key set once for many tokens', async () => {
    const token = await signToken(keys, studentClaims(supabase.origin));

    await verifier.verify(token);
    await verifier.verify(token);

    expect(supabase.requests).toHaveLength(1);
  });

  it.each<{ label: string; overrides: JWTPayload; omit?: string[] }>([
    { label: 'no app_metadata', overrides: {}, omit: ['app_metadata'] },
    { label: 'app_metadata that is not an object', overrides: { app_metadata: 'Ana' } },
    { label: 'app_metadata with no display name', overrides: { app_metadata: { provider: 'email' } } },
    { label: 'a display name that is not a string', overrides: { app_metadata: { display_name: 7 } } },
  ])('returns no display name for $label', async ({ overrides, omit }) => {
    const token = await signToken(keys, studentClaims(supabase.origin, overrides, omit));

    await expect(verifier.verify(token)).resolves.toMatchObject({ displayName: null });
  });

  it('ignores a role and a name claimed in user_metadata', async () => {
    const claimsName = await signToken(
      keys,
      studentClaims(supabase.origin, {
        app_metadata: { provider: 'email' },
        user_metadata: { display_name: 'Professor', role: 'service_role' },
      }),
    );
    const claimsRole = await signToken(
      keys,
      studentClaims(supabase.origin, {
        role: 'anon',
        user_metadata: { role: 'authenticated' },
      }),
    );

    await expect(verifier.verify(claimsName)).resolves.toMatchObject({ displayName: null });
    await expect(verifier.verify(claimsRole)).rejects.toBeInstanceOf(InvalidAccessTokenError);
  });

  it.each<{ label: string; overrides: JWTPayload; omit?: string[] }>([
    { label: 'an expired token', overrides: { exp: Math.floor(Date.now() / 1_000) - 1 } },
    { label: 'no exp', overrides: {}, omit: ['exp'] },
    { label: 'a wrong issuer', overrides: { iss: 'http://127.0.0.1:9/auth/v1' } },
    { label: 'a wrong audience', overrides: { aud: 'anon' } },
    { label: 'role anon', overrides: { role: 'anon' } },
    { label: 'role service_role', overrides: { role: 'service_role' } },
    { label: 'no role', overrides: {}, omit: ['role'] },
    { label: 'is_anonymous true', overrides: { is_anonymous: true } },
    { label: 'no is_anonymous', overrides: {}, omit: ['is_anonymous'] },
    { label: 'no sub', overrides: {}, omit: ['sub'] },
    { label: 'an empty sub', overrides: { sub: '' } },
  ])('refuses $label', async ({ overrides, omit }) => {
    const token = await signToken(keys, studentClaims(supabase.origin, overrides, omit));

    await expect(verifier.verify(token)).rejects.toBeInstanceOf(InvalidAccessTokenError);
  });

  it('refuses alg none', async () => {
    await expect(
      verifier.verify(unsignedToken(studentClaims(supabase.origin))),
    ).rejects.toBeInstanceOf(InvalidAccessTokenError);
  });

  it('refuses HS256 keyed with the public key', async () => {
    await expect(
      verifier.verify(hs256WithPublicKey(keys, studentClaims(supabase.origin))),
    ).rejects.toBeInstanceOf(InvalidAccessTokenError);
  });

  it('refuses another asymmetric algorithm', async () => {
    const { privateKey } = await generateKeyPair('ES384');
    const token = await new SignJWT(studentClaims(supabase.origin))
      .setProtectedHeader({ alg: 'ES384', kid: TEST_KID })
      .sign(privateKey);

    await expect(verifier.verify(token)).rejects.toBeInstanceOf(InvalidAccessTokenError);
  });

  it('refuses an ES384 token whose key the JWKS publishes under its own kid, by the ES256 pin', async () => {
    const es384 = await generateKeyPair('ES384', { extractable: true });
    const es384Jwk: JWK = {
      ...(await exportJWK(es384.publicKey)),
      kid: 'es384-signing-key',
      alg: 'ES384',
      use: 'sig',
    };
    supabase.handle((request, response) => {
      if (request.url === JWKS_PATH) {
        sendJson(response, 200, { keys: [keys.publicJwk, es384Jwk] });
      } else {
        response.writeHead(404).end();
      }
    });
    const token = await new SignJWT(studentClaims(supabase.origin))
      .setProtectedHeader({ alg: 'ES384', kid: 'es384-signing-key', typ: 'JWT' })
      .sign(es384.privateKey);

    // The published key does verify the token once ES384 is allowed.
    await expect(
      jwtVerify(token, createRemoteJWKSet(new URL(`${supabase.origin}${JWKS_PATH}`)), {
        algorithms: ['ES384'],
      }),
    ).resolves.toMatchObject({ protectedHeader: { alg: 'ES384', kid: 'es384-signing-key' } });
    await expect(verifier.verify(token)).rejects.toBeInstanceOf(InvalidAccessTokenError);
  });

  it('refuses a token signed by a key the JWKS does not hold', async () => {
    const stranger = await createSigningKeys();
    const token = await signToken(stranger, studentClaims(supabase.origin), {
      kid: 'unknown-key',
    });

    await expect(verifier.verify(token)).rejects.toBeInstanceOf(InvalidAccessTokenError);
  });

  it('refuses a tampered signature', async () => {
    const token = await signToken(keys, studentClaims(supabase.origin));
    const [header, payload] = token.split('.');
    const forged = await signToken(await createSigningKeys(), studentClaims(supabase.origin));
    const forgedSignature = forged.split('.')[2] ?? '';

    await expect(
      verifier.verify(`${header ?? ''}.${payload ?? ''}.${forgedSignature}`),
    ).rejects.toBeInstanceOf(InvalidAccessTokenError);
  });

  it('refuses a token that is not a JWT', async () => {
    await expect(verifier.verify('not-a-token')).rejects.toBeInstanceOf(
      InvalidAccessTokenError,
    );
  });

  describe('key set cache, as jose applies its options', () => {
    async function unknownKidToken(): Promise<string> {
      return signToken(await createSigningKeys(), studentClaims(supabase.origin), {
        kid: 'rotated-key',
      });
    }

    function verifierWith(jwks: { cooldownMs: number; cacheMaxAgeMs: number }): SupabaseJwtVerifier {
      return new SupabaseJwtVerifier({
        projectUrl: supabase.origin,
        clock: systemClock,
        jwks: { timeoutMs: DEFAULT_JWKS_OPTIONS.timeoutMs, ...jwks },
      });
    }

    it('by default refetches neither for an unknown kid within 30 s nor for a known one within 10 min', async () => {
      const token = await signToken(keys, studentClaims(supabase.origin));

      await verifier.verify(token);
      await expect(verifier.verify(await unknownKidToken())).rejects.toBeInstanceOf(
        InvalidAccessTokenError,
      );
      await verifier.verify(token);

      expect(supabase.requests).toHaveLength(1);
    });

    it('refetches the key set for an unknown kid once its cooldown has passed', async () => {
      const coolingDown = verifierWith({ cooldownMs: 0, cacheMaxAgeMs: 600_000 });

      await coolingDown.verify(await signToken(keys, studentClaims(supabase.origin)));
      await expect(coolingDown.verify(await unknownKidToken())).rejects.toBeInstanceOf(
        InvalidAccessTokenError,
      );

      expect(supabase.requests).toHaveLength(2);
    });

    it('refetches the key set once its maximum age has passed', async () => {
      const ageing = verifierWith({ cooldownMs: 30_000, cacheMaxAgeMs: 0 });
      const token = await signToken(keys, studentClaims(supabase.origin));

      await ageing.verify(token);
      await ageing.verify(token);

      expect(supabase.requests).toHaveLength(2);
    });
  });

  it('reports a stalled JWKS as unavailable after its timeout', async () => {
    supabase.handle(() => undefined);
    const quick = new SupabaseJwtVerifier({
      projectUrl: supabase.origin,
      clock: systemClock,
      jwks: { timeoutMs: 50, cooldownMs: 30_000, cacheMaxAgeMs: 600_000 },
    });
    const token = await signToken(keys, studentClaims(supabase.origin));

    await expect(quick.verify(token)).rejects.toBeInstanceOf(JwksUnavailableError);
  });

  it.each<{ label: string; reply: (response: ServerResponse) => void }>([
    {
      label: 'a 500',
      reply: (response) => {
        sendJson(response, 500, {});
      },
    },
    {
      label: 'a redirect',
      reply: (response) => {
        response.writeHead(302, { Location: 'http://127.0.0.1:9/jwks.json' }).end();
      },
    },
    {
      label: 'a body that is not JSON',
      reply: (response) => {
        response.writeHead(200).end('<html>');
      },
    },
    {
      label: 'a body that is not a key set',
      reply: (response) => {
        sendJson(response, 200, { keys: 'none' });
      },
    },
  ])('reports $label from the JWKS as unavailable', async ({ reply }) => {
    supabase.handle((_request, response) => {
      reply(response);
    });
    const token = await signToken(keys, studentClaims(supabase.origin));

    await expect(verifier.verify(token)).rejects.toBeInstanceOf(JwksUnavailableError);
  });

  it('reports an unreachable JWKS as unavailable', async () => {
    await supabase.stop();
    const token = await signToken(keys, studentClaims(supabase.origin));

    await expect(verifier.verify(token)).rejects.toBeInstanceOf(JwksUnavailableError);
  });
});
