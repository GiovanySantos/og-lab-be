import { randomUUID } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import { importJWK, jwtVerify, SignJWT } from 'jose';
import { asObject, type JsonObject, type JsonValue } from '../../clients/json.js';
import type { ManualClock } from './manual-clock.js';
import { parseJson, sendJson, type RecordedRequest, type StandInServer } from './stand-in-server.js';
import { ADMIN_ROLE_ID } from '../../domain/students.js';
import { TEST_KID, type SigningKeys } from './supabase-tokens.js';

export const ADMIN_ROLE = '00000000-0000-4000-8000-000000000001';
const SEVEN_DAYS = 7 * 86_400_000;
const ONE_HOUR = 3_600_000;

/** Where the stand-in answers as Turnstile's siteverify (`Infrastructure.turnstileUrl`). */
export const TURNSTILE_PATH = '/turnstile/v0/siteverify';

/**
 * Cloudflare's documented Turnstile test secrets: always passes, always
 * fails, and reports the token already spent. Any other secret is refused
 * as invalid, as siteverify does.
 */
export const TURNSTILE_TEST_SECRETS = {
  passes: '1x0000000000000000000000000000000AA',
  fails: '2x0000000000000000000000000000000AA',
  spent: '3x0000000000000000000000000000000AA',
} as const;

/** siteverify, as it answers the test secrets (with the test keys' own hostname). */
function siteverify(body: JsonObject): { status: number; body: JsonValue } {
  const secret: string = text(body, 'secret');

  if (secret === TURNSTILE_TEST_SECRETS.passes && text(body, 'response') !== '') {
    return {
      status: 200,
      body: { success: true, 'error-codes': [], hostname: 'example.com', action: '', cdata: '' },
    };
  }

  const code: string =
    secret === TURNSTILE_TEST_SECRETS.fails
      ? 'invalid-input-response'
      : secret === TURNSTILE_TEST_SECRETS.spent
        ? 'timeout-or-duplicate'
        : secret === TURNSTILE_TEST_SECRETS.passes
          ? 'missing-input-response'
          : 'invalid-input-secret';

  return { status: 200, body: { success: false, 'error-codes': [code] } };
}

export type FakeUser = {
  id: string;
  email: string;
  password: string;
  displayName: string | null;
  createdAt: number;
  banned: boolean;
  /** GoTrue confirms the e-mail when an invite link is verified; until then the invite was never used. */
  confirmed: boolean;
};

/** An e-mail GoTrue sent, with the token hash its template puts in the link. */
export type FakeMail = { readonly type: 'invite' | 'recovery'; readonly email: string; readonly tokenHash: string };

type FakeLink = { readonly userId: string; readonly type: 'invite' | 'recovery'; used: boolean };

export type FakeStatus = {
  active: boolean;
  mustChange: boolean;
  expiresAt: number | null;
  /** The session an e-mailed link opened, the only one that may complete its change (20261209120000, M-1). */
  linkSession?: string | null;
};

export type FakeRow = {
  sessionId: string;
  userId: string;
  remember: boolean;
  startedAt: number;
  endsAt: number;
  endedAt: number | null;
  endReason: string | null;
};

type FakeNotice = { id: string; title: string; text: string; publishedAt: number; expiresAt: number };

type FakeToken = { token: string; sessionId: string; userId: string; revoked: boolean };

/** Answers a call in a test's own way; returns `true` when it did. */
export type FakeOverride = (recorded: RecordedRequest, response: ServerResponse) => boolean;

function text(body: JsonObject, key: string): string {
  const value: JsonValue | undefined = body[key];

  return typeof value === 'string' ? value : '';
}

/**
 * A GoTrue and PostgREST stand-in that behaves as the local stack did in the
 * premises: tokens rotate, a ban answers user_banned, an admin password
 * update ends every session (P2b), a user's own password change ends the
 * others (P7), and the session functions follow the migrations. It keeps
 * its rows in memory and its clock is the test's.
 */
export class FakeSupabase {
  public readonly users = new Map<string, FakeUser>();
  public readonly status = new Map<string, FakeStatus>();
  /** GoTrue sessions: id to user id. */
  public readonly sessions = new Map<string, string>();
  public readonly tokens = new Map<string, FakeToken>();
  public readonly registry = new Map<string, FakeRow>();
  public readonly roles = new Map<string, { id: string; name: string; isSystem: boolean }>();
  /** `user id|role id` pairs. */
  public readonly userRoles = new Set<string>();
  public readonly liveClasses: JsonObject[] = [];
  /** Class id to role ids. */
  public readonly classRoles = new Map<string, string[]>();
  public readonly audit: JsonObject[] = [];
  /** `METHOD path` of every call but the JWKS's, in order. */
  public readonly journal: string[] = [];
  /** Every e-mail GoTrue sent, in order. */
  public readonly mailbox: FakeMail[] = [];
  private readonly links = new Map<string, FakeLink>();
  /** Account id to its profile row (20261210120100). */
  public readonly profiles = new Map<string, { nickname: string | null; pronoun: string | null }>();
  /** The notices (20261210120200), by id. */
  public readonly notices = new Map<string, FakeNotice>();
  public readonly rulesVersions: Array<{ version: number; text: string; publishedAt: number }> = [];
  /** `user id|version` pairs. */
  public readonly rulesAcceptances = new Set<string>();
  public override: FakeOverride | null = null;
  private tokenCount = 0;

  public constructor(
    private readonly server: StandInServer,
    private readonly keys: SigningKeys,
    private readonly clock: ManualClock,
  ) {
    this.roles.set(ADMIN_ROLE, { id: ADMIN_ROLE, name: 'admin', isSystem: true });
    server.handle((recorded, response) => {
      void this.receive(recorded, response);
    });
  }

  public addUser(user: {
    id?: string;
    email: string;
    password: string;
    displayName?: string | null;
    status?: Partial<FakeStatus> | null;
    roles?: readonly string[];
  }): string {
    const id: string = user.id ?? randomUUID();

    this.users.set(id, {
      id,
      email: user.email,
      password: user.password,
      displayName: user.displayName === undefined ? 'Ana Souza' : user.displayName,
      createdAt: this.clock.now() - 86_400_000,
      banned: false,
      confirmed: true,
    });

    if (user.status !== null) {
      this.status.set(id, { active: true, mustChange: false, expiresAt: null, ...user.status });
    }

    for (const role of user.roles ?? []) {
      this.userRoles.add(`${id}|${role}`);
    }

    return id;
  }

  public userByEmail(email: string): FakeUser | undefined {
    return [...this.users.values()].find((user) => user.email === email);
  }

  public sessionsOf(userId: string): string[] {
    return [...this.sessions].filter(([, owner]) => owner === userId).map(([id]) => id);
  }

  public rowsOf(userId: string): FakeRow[] {
    return [...this.registry.values()].filter((row) => row.userId === userId);
  }

  public holdsAdmin(userId: string): boolean {
    return this.userRoles.has(`${userId}|${ADMIN_ROLE_ID}`);
  }

  public roleIdsOf(userId: string): string[] {
    return [...this.userRoles]
      .filter((pair) => pair.startsWith(`${userId}|`))
      .map((pair) => pair.slice(userId.length + 1))
      .sort();
  }

  /** A valid access token for a session GoTrue holds, as the password grant would sign it. */
  public async accessToken(userId: string, sessionId: string): Promise<string> {
    const user: FakeUser | undefined = this.users.get(userId);
    const issuedAt: number = Math.floor(this.clock.now() / 1_000);

    return new SignJWT({
      iss: `${this.server.origin}/auth/v1`,
      aud: 'authenticated',
      sub: userId,
      session_id: sessionId,
      role: 'authenticated',
      is_anonymous: false,
      email: user?.email,
      app_metadata: { provider: 'email', display_name: user?.displayName },
      iat: issuedAt,
      exp: issuedAt + 3_600,
    })
      .setProtectedHeader({ alg: 'ES256', kid: TEST_KID, typ: 'JWT' })
      .sign(this.keys.privateKey);
  }

  private async receive(recorded: RecordedRequest, response: ServerResponse): Promise<void> {
    const url = new URL(`http://stand-in${recorded.url}`);
    const path: string = url.pathname;

    if (path === '/auth/v1/.well-known/jwks.json') {
      sendJson(response, 200, { keys: [this.keys.publicJwk] });
      return;
    }

    this.journal.push(`${recorded.method} ${path}`);

    if (this.override?.(recorded, response) === true) {
      return;
    }

    const body: JsonObject = recorded.body === '' ? {} : (asObject(await parseJson(recorded.body)) ?? {});
    const answer: { status: number; body: JsonValue } =
      path === TURNSTILE_PATH
        ? siteverify(body)
        : path.startsWith('/auth/v1/')
          ? await this.goTrue(recorded, url, body)
          : this.postgrest(url, body);

    response
      .writeHead(answer.status, { 'Content-Type': 'application/json' })
      .end(JSON.stringify(answer.body));
  }

  private async goTrue(
    recorded: RecordedRequest,
    url: URL,
    body: JsonObject,
  ): Promise<{ status: number; body: JsonValue }> {
    const path: string = url.pathname.slice('/auth/v1'.length);
    const grant: string | null = url.searchParams.get('grant_type');

    if (path === '/token' && grant === 'password') {
      const user: FakeUser | undefined = this.userByEmail(text(body, 'email'));

      if (user?.banned === true) {
        return failure(400, 'user_banned');
      }

      if (user === undefined || user.password !== text(body, 'password')) {
        return failure(400, 'invalid_credentials');
      }

      const sessionId: string = randomUUID();

      this.sessions.set(sessionId, user.id);

      return this.granted(user.id, sessionId);
    }

    if (path === '/token' && grant === 'refresh_token') {
      const token: FakeToken | undefined = this.tokens.get(text(body, 'refresh_token'));

      if (token === undefined || !this.sessions.has(token.sessionId)) {
        return failure(400, 'refresh_token_not_found');
      }

      if (this.users.get(token.userId)?.banned === true) {
        return failure(400, 'user_banned');
      }

      if (token.revoked) {
        return failure(400, 'refresh_token_already_used');
      }

      token.revoked = true;

      return this.granted(token.userId, token.sessionId);
    }

    if (path === '/user' && recorded.method === 'PUT') {
      return this.changeOwnPassword(recorded, body);
    }

    if (path === '/admin/users' && recorded.method === 'POST') {
      if (this.userByEmail(text(body, 'email')) !== undefined) {
        return failure(422, 'email_exists');
      }

      const metadata: JsonObject = asObject(body['app_metadata']) ?? {};
      const id: string = this.addUser({
        email: text(body, 'email'),
        password: text(body, 'password'),
        displayName: text(metadata, 'display_name'),
        status: null,
      });

      return { status: 200, body: { id, email: text(body, 'email') } };
    }

    if (path === '/invite' && recorded.method === 'POST') {
      return this.invite(text(body, 'email'));
    }

    if (path === '/recover' && recorded.method === 'POST') {
      const user: FakeUser | undefined = this.userByEmail(text(body, 'email'));

      if (user !== undefined) {
        this.mail('recovery', user);
      }

      return { status: 200, body: {} };
    }

    if (path === '/verify' && recorded.method === 'POST') {
      return this.verifyLink(text(body, 'token_hash'), text(body, 'type'));
    }

    const adminUser = /^\/admin\/users\/([0-9a-f-]+)$/.exec(path);

    if (adminUser !== null && recorded.method === 'PUT') {
      return this.updateUser(String(adminUser[1]), body);
    }

    return failure(404, 'not_found');
  }

  /** GoTrue's invite: a new account with no password, or the same unconfirmed one again. */
  private invite(email: string): { status: number; body: JsonValue } {
    const existing: FakeUser | undefined = this.userByEmail(email);

    if (existing?.confirmed === true) {
      return failure(422, 'email_exists');
    }

    const id: string =
      existing?.id ?? this.addUser({ email, password: '', displayName: null, status: null });
    const user: FakeUser | undefined = this.users.get(id);

    if (user !== undefined) {
      user.confirmed = false;
      this.mail('invite', user);
    }

    return { status: 200, body: { id, email } };
  }

  private mail(type: 'invite' | 'recovery', user: FakeUser): void {
    const tokenHash = `hash_${randomUUID()}`;

    this.links.set(tokenHash, { userId: user.id, type, used: false });
    this.mailbox.push({ type, email: user.email, tokenHash });
  }

  /** GoTrue's verify: once, for the type it was sent as; it confirms the e-mail and opens a session. */
  private async verifyLink(tokenHash: string, type: string): Promise<{ status: number; body: JsonValue }> {
    const link: FakeLink | undefined = this.links.get(tokenHash);
    const user: FakeUser | undefined = link === undefined ? undefined : this.users.get(link.userId);

    if (link === undefined || link.used || link.type !== type || user === undefined) {
      return failure(403, 'otp_expired');
    }

    link.used = true;

    if (user.banned) {
      return failure(403, 'user_banned');
    }

    user.confirmed = true;

    const sessionId: string = randomUUID();

    this.sessions.set(sessionId, user.id);

    return this.granted(user.id, sessionId);
  }

  private async changeOwnPassword(
    recorded: RecordedRequest,
    body: JsonObject,
  ): Promise<{ status: number; body: JsonValue }> {
    const bearer: string = String(recorded.headers['authorization']).replace(/^Bearer /, '');
    let userId: string;
    let sessionId: string;

    try {
      const { payload } = await jwtVerify(bearer, await importJWK(this.keys.publicJwk, 'ES256'), {
        currentDate: new Date(this.clock.now()),
      });

      userId = String(payload.sub);
      sessionId = String(payload['session_id']);
    } catch {
      return failure(401, 'bad_jwt');
    }

    const user: FakeUser | undefined = this.users.get(userId);

    if (user === undefined || !this.sessions.has(sessionId)) {
      return failure(403, 'session_not_found');
    }

    const password: string = text(body, 'password');

    if (password === user.password) {
      return failure(422, 'same_password');
    }

    if (Array.from(password).length < 15) {
      return failure(422, 'weak_password');
    }

    user.password = password;
    this.endSessions(userId, sessionId);

    return { status: 200, body: { id: userId } };
  }

  private updateUser(id: string, body: JsonObject): { status: number; body: JsonValue } {
    const user: FakeUser | undefined = this.users.get(id);

    if (user === undefined) {
      return failure(404, 'user_not_found');
    }

    const metadata: JsonObject | null = asObject(body['app_metadata']);

    if (metadata !== null && 'display_name' in metadata) {
      user.displayName = text(metadata, 'display_name');
    }

    if (typeof body['password'] === 'string') {
      user.password = body['password'];
      this.endSessions(id, null);
    }

    if (typeof body['ban_duration'] === 'string') {
      user.banned = body['ban_duration'] !== 'none';
    }

    return { status: 200, body: { id, email: user.email } };
  }

  /** Deletes the user's GoTrue sessions but `keep`, with their refresh tokens (the cascade). */
  public endSessions(userId: string, keep: string | null): void {
    for (const sessionId of this.sessionsOf(userId)) {
      if (sessionId !== keep) {
        this.deleteSession(sessionId);
      }
    }
  }

  public deleteSession(sessionId: string): void {
    this.sessions.delete(sessionId);

    for (const [token, row] of this.tokens) {
      if (row.sessionId === sessionId) {
        this.tokens.delete(token);
      }
    }
  }

  private async granted(userId: string, sessionId: string): Promise<{ status: number; body: JsonValue }> {
    this.tokenCount += 1;
    const token = `rt${String(this.tokenCount).padStart(10, '0')}`;

    this.tokens.set(token, { token, sessionId, userId, revoked: false });

    return {
      status: 200,
      body: {
        access_token: await this.accessToken(userId, sessionId),
        token_type: 'bearer',
        expires_in: 3_600,
        refresh_token: token,
        user: { id: userId },
      },
    };
  }

  private postgrest(url: URL, body: JsonObject): { status: number; body: JsonValue } {
    const path: string = url.pathname;

    if (path === '/rest/v1/live_classes') {
      const id: string | undefined = url.searchParams.get('id')?.replace(/^eq\./, '');
      const after: string | undefined = url.searchParams.get('ends_at')?.replace(/^gt\./, '');

      return {
        status: 200,
        body: this.liveClasses
          .filter((row) => (id === undefined || row['id'] === id) && (after === undefined || text(row, 'ends_at') > after))
          .map((row) => ({
            ...row,
            live_class_roles: (this.classRoles.get(text(row, 'id')) ?? []).map((role) => ({ role_id: role })),
          })),
      };
    }

    const rpc = /^\/rest\/v1\/rpc\/([a-z_]+)$/.exec(path);

    return rpc === null ? { status: 404, body: { code: 'PGRST125' } } : this.rpc(String(rpc[1]), body);
  }

  /** The session functions of 20261130120500, in memory. */
  public rpc(fn: string, args: JsonObject): { status: number; body: JsonValue } {
    const now: number = this.clock.now();
    const user: string = text(args, 'p_user');
    const session: string = text(args, 'p_session');

    switch (fn) {
      case 'access_context':
        return { status: 200, body: this.accessContext(user, session) };
      // The access rules let every account see the live classes' page here; their own tests decide.
      case 'access_decide':
        return { status: 200, body: { allowed: true } };
      case 'session_open': {
        const status: FakeStatus | undefined = this.status.get(user);

        if (
          status === undefined ||
          !status.active ||
          (status.mustChange && (status.expiresAt ?? 0) <= now) ||
          this.sessions.get(session) !== user
        ) {
          this.deleteSession(session);
          return { status: 200, body: { open: false, reason: 'deactivated' } };
        }

        this.registry.set(session, {
          sessionId: session,
          userId: user,
          remember: args['p_remember'] === true,
          startedAt: now,
          endsAt: now + SEVEN_DAYS,
          endedAt: null,
          endReason: null,
        });

        return { status: 200, body: this.accessContext(user, session) };
      }
      case 'session_end': {
        const row: FakeRow | undefined = this.registry.get(session);
        const existed: boolean = this.sessions.has(session) || (row !== undefined && row.endedAt === null);

        this.endRow(row, text(args, 'p_reason'));
        this.deleteSession(session);

        return { status: 200, body: existed ? 1 : 0 };
      }
      case 'session_end_by_refresh_token': {
        const token: FakeToken | undefined = this.tokens.get(text(args, 'p_token'));

        if (token === undefined) {
          return { status: 200, body: 0 };
        }

        this.endRow(this.registry.get(token.sessionId), text(args, 'p_reason'));
        this.deleteSession(token.sessionId);

        return { status: 200, body: 1 };
      }
      case 'session_recovery_target': {
        const found: FakeUser | undefined = this.userByEmail(text(args, 'p_email').trim().toLowerCase());

        if (found === undefined) {
          return { status: 200, body: null };
        }

        return {
          status: 200,
          body: {
            eligible: this.status.get(found.id)?.active === true && !found.banned,
            invitePending: !found.confirmed,
          },
        };
      }
      case 'session_open_from_link': {
        const status: FakeStatus | undefined = this.status.get(user);
        const kind: string = text(args, 'p_kind');

        if (
          status === undefined ||
          !status.active ||
          (kind !== 'invite' && kind !== 'recovery') ||
          this.sessions.get(session) !== user
        ) {
          this.deleteSession(session);
          return { status: 200, body: { open: false, reason: 'deactivated' } };
        }

        // 20261209120000 (M-1): 1 hour, bound to this session.
        status.mustChange = true;
        status.expiresAt = now + ONE_HOUR;
        status.linkSession = session;

        if (kind === 'recovery') {
          for (const row of this.rowsOf(user)) {
            this.endRow(row, 'password_reset');
          }

          this.endSessions(user, session);
        }

        this.registry.set(session, {
          sessionId: session,
          userId: user,
          remember: false,
          startedAt: now,
          endsAt: now + SEVEN_DAYS,
          endedAt: null,
          endReason: null,
        });

        return { status: 200, body: this.accessContext(user, session) };
      }
      case 'account_password_changed': {
        const status: FakeStatus | undefined = this.status.get(user);
        const row: FakeRow | undefined = this.registry.get(session);

        // 20261130130000 (M1): only a change still pending on an open session.
        if (
          status === undefined ||
          !status.active ||
          !status.mustChange ||
          (status.expiresAt ?? 0) <= now ||
          (status.linkSession != null && status.linkSession !== session) ||
          row?.userId !== user ||
          row.endedAt !== null ||
          row.endsAt <= now
        ) {
          return { status: 200, body: 0 };
        }

        status.mustChange = false;
        status.expiresAt = null;
        status.linkSession = null;

        for (const row of this.rowsOf(user)) {
          if (row.sessionId !== session) {
            this.endRow(row, 'password_changed');
          }
        }

        this.endSessions(user, session);

        return { status: 200, body: 1 };
      }
      default:
        if (fn.startsWith('profile_')) {
          return this.profileRpc(fn, args);
        }

        if (fn.startsWith('home_')) {
          return this.homeRpc(fn, args);
        }

        return fn.startsWith('admin_') ? this.adminRpc(fn, args) : { status: 404, body: { code: 'PGRST202' } };
    }
  }

  /** The profile functions of 20261210120100, in memory. */
  private profileRpc(fn: string, args: JsonObject): { status: number; body: JsonValue } {
    const user: string = text(args, 'p_user');
    const account: FakeUser | undefined = this.users.get(user);
    const profile = this.profiles.get(user) ?? { nickname: null, pronoun: null };
    const audit = (action: string, details: JsonObject = {}): void => {
      this.audit.push({ action, actor: user, ...details });
    };

    if (this.status.get(user)?.active !== true || account === undefined) {
      return refusal('OGP02');
    }

    switch (fn) {
      case 'profile_get':
        return {
          status: 200,
          body: {
            displayName: account.displayName === '' ? null : account.displayName,
            email: account.email,
            nickname: profile.nickname,
            pronoun: profile.pronoun,
          },
        };
      case 'profile_set_nickname': {
        const nickname: string = text(args, 'p_nickname');

        if (profile.nickname === nickname) {
          return { status: 200, body: 1 };
        }

        if ([...this.profiles].some(([owner, other]) => owner !== user && other.nickname === nickname)) {
          return refusal('OGP01');
        }

        this.profiles.set(user, { ...profile, nickname });
        audit('profile_nickname_changed', { from: profile.nickname, to: nickname });
        return { status: 200, body: 1 };
      }
      case 'profile_record_rename':
        if (args['p_previous_name'] !== args['p_display_name']) {
          audit('profile_renamed', { from: args['p_previous_name'] ?? null, to: args['p_display_name'] ?? null });
        }

        return { status: 200, body: 1 };
      case 'profile_set_pronoun': {
        const rawPronoun: JsonValue | undefined = args['p_pronoun'];
        const pronoun: string | null = typeof rawPronoun === 'string' ? rawPronoun : null;

        if (profile.pronoun !== pronoun) {
          this.profiles.set(user, { ...profile, pronoun });
          audit('profile_pronoun_changed', { from: profile.pronoun, to: pronoun });
        }

        return { status: 200, body: 1 };
      }
      case 'profile_password_changed': {
        const session: string = text(args, 'p_session');
        const row: FakeRow | undefined = this.registry.get(session);

        if (row?.userId !== user || row.endedAt !== null || row.endsAt <= this.clock.now()) {
          return { status: 200, body: 0 };
        }

        for (const other of this.rowsOf(user)) {
          if (other.sessionId !== session) {
            this.endRow(other, 'password_changed');
          }
        }

        this.endSessions(user, session);
        audit('profile_password_changed');
        return { status: 200, body: 1 };
      }
      default:
        return { status: 404, body: { code: 'PGRST202' } };
    }
  }

  /** The home functions of 20261210120200, in memory, by the test's clock. */
  private homeRpc(fn: string, args: JsonObject): { status: number; body: JsonValue } {
    const now: number = this.clock.now();
    const actor: string = text(args, 'p_actor') || text(args, 'p_user');
    const isAdmin: boolean = this.status.get(actor)?.active === true && this.userRoles.has(`${actor}|${ADMIN_ROLE}`);
    const valid = (id: string): FakeNotice | undefined => {
      const notice: FakeNotice | undefined = this.notices.get(id);

      return notice !== undefined && notice.expiresAt > now ? notice : undefined;
    };
    const noticeJson = (notice: FakeNotice): JsonObject => ({
      id: notice.id,
      title: notice.title,
      text: notice.text,
      publishedAt: new Date(notice.publishedAt).toISOString(),
      expiresAt: new Date(notice.expiresAt).toISOString(),
    });
    const current = this.rulesVersions.at(-1);
    const rulesJson = (user: string): JsonObject => {
      const latest = this.rulesVersions.at(-1);

      return latest === undefined
        ? { rules: null, accepted: false }
        : {
            rules: { version: latest.version, text: latest.text, publishedAt: new Date(latest.publishedAt).toISOString() },
            accepted: this.rulesAcceptances.has(`${user}|${String(latest.version)}`),
          };
    };
    const audit = (action: string, details: JsonObject): void => {
      this.audit.push({ action, actor, ...details });
    };

    if (fn === 'home_list_notices') {
      return {
        status: 200,
        body: {
          notices: [...this.notices.values()]
            .filter((notice) => notice.expiresAt > now)
            .sort((left, right) => right.publishedAt - left.publishedAt || left.id.localeCompare(right.id))
            .map(noticeJson),
        },
      };
    }

    if (this.status.get(actor)?.active !== true) {
      return refusal('OGA01');
    }

    if (['home_create_notice', 'home_update_notice', 'home_delete_notice', 'home_publish_rules'].includes(fn) && !isAdmin) {
      return refusal('OGA01');
    }

    switch (fn) {
      case 'home_create_notice': {
        const notice: FakeNotice = {
          id: randomUUID(),
          title: text(args, 'p_title'),
          text: text(args, 'p_text'),
          publishedAt: now,
          expiresAt: now + 86_400_000,
        };

        this.notices.set(notice.id, notice);
        audit('home_notice_created', { noticeId: notice.id });
        return { status: 200, body: noticeJson(notice) };
      }
      case 'home_update_notice': {
        const notice: FakeNotice | undefined = valid(text(args, 'p_notice'));

        if (notice === undefined) {
          return refusal('OGA02');
        }

        if (notice.title !== text(args, 'p_title') || notice.text !== text(args, 'p_text')) {
          notice.title = text(args, 'p_title');
          notice.text = text(args, 'p_text');
          audit('home_notice_edited', { noticeId: notice.id });
        }

        return { status: 200, body: noticeJson(notice) };
      }
      case 'home_delete_notice': {
        const notice: FakeNotice | undefined = valid(text(args, 'p_notice'));

        if (notice === undefined) {
          return refusal('OGA02');
        }

        this.notices.delete(notice.id);
        audit('home_notice_deleted', { noticeId: notice.id });
        return { status: 200, body: 1 };
      }
      case 'home_get_rules':
        return { status: 200, body: rulesJson(actor) };
      case 'home_publish_rules': {
        const version: number = current?.version ?? 0;

        if (args['p_expected_version'] !== version) {
          return refusal('OGA05');
        }

        if (current?.text !== text(args, 'p_text')) {
          this.rulesVersions.push({ version: version + 1, text: text(args, 'p_text'), publishedAt: now });
          this.rulesAcceptances.add(`${actor}|${String(version + 1)}`);
          audit('home_rules_published', { version: version + 1 });
        }

        return { status: 200, body: rulesJson(actor) };
      }
      case 'home_accept_rules':
        if (current === undefined || args['p_version'] !== current.version) {
          return refusal('OGA05');
        }

        this.rulesAcceptances.add(`${actor}|${String(current.version)}`);
        return { status: 200, body: 1 };
      default:
        return { status: 404, body: { code: 'PGRST202' } };
    }
  }

  /** The admin functions of 20261130120500, in memory; each call that changes something writes one audit row. */
  private adminRpc(fn: string, args: JsonObject): { status: number; body: JsonValue } {
    const actor: string = text(args, 'p_actor');
    const user: string = text(args, 'p_user');
    const actorStatus: FakeStatus | undefined = this.status.get(actor);

    if (actorStatus?.active !== true || !this.userRoles.has(`${actor}|${ADMIN_ROLE}`)) {
      return refusal('OGA01');
    }

    const roleIds = (key: string): string[] | null => {
      const value: JsonValue | undefined = args[key];

      return Array.isArray(value) ? value.map(String) : null;
    };
    const sameSet = (left: readonly string[], right: readonly string[]): boolean =>
      [...new Set(left)].sort().join() === [...new Set(right)].sort().join();
    const validRoleIds = (ids: string[] | null): ids is string[] =>
      ids !== null && new Set(ids).size === ids.length && ids.every((id) => this.roles.has(id));
    const audit = (action: string, details: JsonObject = {}): void => {
      this.audit.push({ action, actor, ...details });
    };
    const unknownUser = !this.users.has(user) && fn !== 'admin_list_accounts';

    switch (fn) {
      case 'admin_list_accounts': {
        const search: string = text(args, 'p_search').toLowerCase();
        const page = Number(args['p_page']);
        const matches: FakeUser[] = [...this.users.values()]
          .filter(
            (candidate) =>
              search === '' ||
              candidate.email.toLowerCase().includes(search) ||
              (candidate.displayName ?? '').toLowerCase().includes(search),
          )
          .sort(
            (left, right) =>
              (left.displayName === null ? 1 : 0) - (right.displayName === null ? 1 : 0) ||
              (left.displayName ?? '').toLowerCase().localeCompare((right.displayName ?? '').toLowerCase()) ||
              left.email.localeCompare(right.email),
          );

        return {
          status: 200,
          body: {
            total: matches.length,
            accounts: matches.slice((page - 1) * 25, page * 25).map((candidate) => this.accountJson(candidate.id)),
          },
        };
      }
      case 'admin_get_account':
        return unknownUser ? refusal('OGA02') : { status: 200, body: this.accountJson(user) };
      case 'admin_list_roles':
        return { status: 200, body: { roles: [...this.roles.keys()].map((id) => this.roleJson(id)) } };
      case 'admin_list_live_classes':
        return {
          status: 200,
          body: {
            liveClasses: this.liveClasses
              .filter((row) => Date.parse(text(row, 'ends_at')) > this.clock.now())
              .map((row) => this.liveClassJson(text(row, 'id'))),
          },
        };
      case 'admin_register_account': {
        const ids: string[] | null = roleIds('p_role_ids');

        if (unknownUser) {
          return refusal('OGA02');
        }

        if (!validRoleIds(ids)) {
          return refusal('OGA06');
        }

        if (!this.status.has(user)) {
          this.status.set(user, { active: true, mustChange: true, expiresAt: this.clock.now() + SEVEN_DAYS });
          ids.forEach((id) => this.userRoles.add(`${user}|${id}`));
          audit('account_created', { target: user });
        }

        return { status: 200, body: this.accountJson(user) };
      }
      case 'admin_record_rename':
        if (unknownUser) {
          return refusal('OGA02');
        }

        if (user !== actor && this.holdsAdmin(user)) {
          return refusal('OGA10');
        }

        if (args['p_previous_name'] !== args['p_display_name']) {
          audit('account_renamed', { target: user });
        }

        return { status: 200, body: this.accountJson(user) };
      case 'admin_set_active': {
        const status: FakeStatus | undefined = this.status.get(user);

        if (unknownUser) {
          return refusal('OGA02');
        }

        if (args['p_active'] === false && user === actor) {
          return refusal('OGA03');
        }

        // 20261209120000 (L-1): in both directions.
        if (user !== actor && this.holdsAdmin(user)) {
          return refusal('OGA10');
        }

        if (args['p_active'] === false) {
          if (status?.active === true) {
            status.active = false;
            audit('account_deactivated', { target: user });
          }

          this.rowsOf(user).forEach((row) => {
            this.endRow(row, 'deactivated');
          });
          this.endSessions(user, null);
        } else if (status === undefined) {
          this.status.set(user, { active: true, mustChange: true, expiresAt: this.clock.now() });
          audit('account_reactivated', { target: user, registered: false });
        } else if (!status.active) {
          status.active = true;
          audit('account_reactivated', { target: user, registered: true });
        }

        return { status: 200, body: this.accountJson(user) };
      }
      case 'admin_prepare_password_reset': {
        if (unknownUser) {
          return refusal('OGA02');
        }

        if (user === actor) {
          return refusal('OGA03');
        }

        if (this.holdsAdmin(user)) {
          return refusal('OGA10');
        }

        const status: FakeStatus = this.status.get(user) ?? { active: false, mustChange: false, expiresAt: null };

        this.status.set(user, status);
        this.rowsOf(user).forEach((row) => {
          this.endRow(row, 'password_reset');
        });
        this.endSessions(user, null);

        if (status.mustChange && status.expiresAt === Number.NEGATIVE_INFINITY) {
          return { status: 200, body: 0 };
        }

        status.mustChange = true;
        status.expiresAt = Number.NEGATIVE_INFINITY;
        audit('password_reset', { target: user });

        return { status: 200, body: 1 };
      }
      case 'admin_confirm_password_reset': {
        const status: FakeStatus | undefined = this.status.get(user);

        if (user !== actor && this.holdsAdmin(user)) {
          return refusal('OGA10');
        }

        if (status?.mustChange !== true) {
          return { status: 400, body: { code: 'P0001' } };
        }

        status.expiresAt = this.clock.now() + SEVEN_DAYS;

        return { status: 200, body: 1 };
      }
      case 'admin_set_account_roles': {
        const ids: string[] | null = roleIds('p_role_ids');
        const expected: string[] = roleIds('p_expected_role_ids') ?? [];
        const current: string[] = this.roleIdsOf(user);

        if (unknownUser) {
          return refusal('OGA02');
        }

        if (!validRoleIds(ids)) {
          return refusal('OGA06');
        }

        if (!sameSet(current, expected)) {
          return refusal('OGA05');
        }

        if (user !== actor && current.includes(ADMIN_ROLE_ID) && !ids.includes(ADMIN_ROLE_ID)) {
          return refusal('OGA10');
        }

        if (sameSet(current, ids)) {
          return { status: 200, body: this.accountJson(user) };
        }

        current.forEach((id) => this.userRoles.delete(`${user}|${id}`));
        ids.forEach((id) => this.userRoles.add(`${user}|${id}`));
        audit('account_roles_changed', { target: user });

        return { status: 200, body: this.accountJson(user) };
      }
      case 'admin_set_live_class_roles': {
        const classId: string = text(args, 'p_class');
        const ids: string[] | null = roleIds('p_role_ids');
        const expected: string[] = roleIds('p_expected_role_ids') ?? [];
        const current: string[] = this.classRoles.get(classId) ?? [];

        if (!this.liveClasses.some((row) => row['id'] === classId)) {
          return refusal('OGA02');
        }

        if (!validRoleIds(ids)) {
          return refusal('OGA06');
        }

        if (!sameSet(current, expected)) {
          return refusal('OGA05');
        }

        if (!sameSet(current, ids)) {
          this.classRoles.set(classId, [...ids].sort());
          audit('live_class_roles_changed', { liveClass: classId });
        }

        return { status: 200, body: this.liveClassJson(classId) };
      }
      case 'admin_create_role': {
        const name: string = text(args, 'p_name');

        if ([...this.roles.values()].some((role) => role.name.toLowerCase() === name.toLowerCase())) {
          return refusal('OGA07');
        }

        const id: string = randomUUID();

        this.roles.set(id, { id, name, isSystem: false });
        audit('role_created', { role: id });

        return { status: 200, body: this.roleJson(id) };
      }
      default:
        return { status: 404, body: { code: 'PGRST202' } };
    }
  }

  private accountJson(userId: string): JsonObject {
    const user: FakeUser | undefined = this.users.get(userId);
    const status: FakeStatus | undefined = this.status.get(userId);

    return {
      id: userId,
      email: user?.email ?? '',
      displayName: user?.displayName ?? null,
      status: status?.active === true ? 'active' : 'inactive',
      mustChangePassword: status?.mustChange === true,
      roleIds: this.roleIdsOf(userId),
      createdAt: new Date(user?.createdAt ?? 0).toISOString(),
    };
  }

  private roleJson(roleId: string): JsonObject {
    const role = this.roles.get(roleId);

    return {
      id: roleId,
      name: role?.name ?? '',
      isSystem: role?.isSystem === true,
      accountCount: [...this.userRoles].filter((pair) => pair.endsWith(`|${roleId}`)).length,
      liveClassCount: [...this.classRoles.values()].filter((ids) => ids.includes(roleId)).length,
    };
  }

  private liveClassJson(classId: string): JsonObject {
    const row: JsonObject = this.liveClasses.find((candidate) => candidate['id'] === classId) ?? {};

    return {
      id: classId,
      title: text(row, 'title'),
      startsAt: text(row, 'starts_at'),
      endsAt: text(row, 'ends_at'),
      timeZone: text(row, 'time_zone'),
      roleIds: [...(this.classRoles.get(classId) ?? [])].sort(),
    };
  }

  public endRow(row: FakeRow | undefined, reason: string): void {
    if (row !== undefined && row.endedAt === null) {
      row.endedAt = this.clock.now();
      row.endReason = reason;
    }
  }

  public accessContext(userId: string, sessionId: string): JsonObject {
    const now: number = this.clock.now();
    const status: FakeStatus | undefined = this.status.get(userId);
    const row: FakeRow | undefined = this.registry.get(sessionId);
    const user: FakeUser | undefined = this.users.get(userId);

    if (status === undefined || !status.active || user === undefined) {
      return { open: false, reason: 'deactivated' };
    }

    if (
      row?.userId !== userId ||
      row.endedAt !== null ||
      row.endsAt <= now ||
      (status.mustChange && (status.expiresAt ?? 0) <= now)
    ) {
      return { open: false, reason: 'expired' };
    }

    return {
      open: true,
      email: user.email,
      displayName: user.displayName,
      roleIds: this.roleIdsOf(userId),
      mustChangePassword: status.mustChange,
      remember: row.remember,
      startedAt: new Date(row.startedAt).toISOString(),
      endsAt: new Date(row.endsAt).toISOString(),
    };
  }
}

function failure(status: number, code: string): { status: number; body: JsonValue } {
  return { status, body: { code: status, error_code: code, msg: 'stand-in refusal' } };
}

/** A PostgREST error for a function that raised with this SQLSTATE. */
function refusal(code: string): { status: number; body: JsonValue } {
  return { status: 400, body: { code, message: 'stand-in refusal', details: null, hint: null } };
}
