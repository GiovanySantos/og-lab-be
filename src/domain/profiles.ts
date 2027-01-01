import { parseDisplayName, type AccountDirectory } from './accounts.js';
import type { Admission, AttemptLimiter } from './limits.js';
import { admitMember, type MemberGate } from './members.js';
import { isReservedNickname } from './nicknames.js';
import { checkNewPassword, normalizePassword, type PasswordBlocklist } from './passwords.js';
import {
  GOTRUE_RETRY_AFTER_SECONDS,
  type AuthGateway,
  type ClientAddress,
  type PasswordUpdateAnswer,
  type SessionRegistry,
  type SignInAnswer,
} from './sessions.js';
import type { AccessContext, AuthenticationDependencies, VerifiedToken } from './students.js';
import type { Deadline } from './time.js';

/** The longest password the profile reads, before normalisation (profile v1). */
export const MAX_PROFILE_PASSWORD_LENGTH = 1_024;

export type Pronoun = 'ela' | 'ele' | 'elu';

const PRONOUNS: readonly Pronoun[] = ['ela', 'ele', 'elu'];

/** The signed-in person's own profile (profile v1, «The model»). */
export type Profile = {
  /** The display name in GoTrue's `app_metadata`; `null` when an account never had one. */
  readonly displayName: string | null;
  readonly email: string;
  /** `null` until the account sets one; an account created before profiles reads `null`. */
  readonly nickname: string | null;
  readonly pronoun: Pronoun | null;
};

/** The nickname is held by another account (`profile_set_nickname`, OGP01). */
export class NicknameTakenError extends Error {
  public constructor() {
    super('The nickname is held by another account.');
  }
}

/** The profile functions of `20261210120000`, under the service role. */
export interface ProfileStore {
  read(userId: string, deadline: Deadline): Promise<Profile>;
  /** Rejects with `NicknameTakenError` when another account holds it; writes an audit row when it changes. */
  setNickname(userId: string, nickname: string, deadline: Deadline): Promise<void>;
  /** Writes the audit row of a name GoTrue already changed. */
  recordRename(userId: string, previousName: string | null, displayName: string, deadline: Deadline): Promise<void>;
  /** Writes an audit row when it changes. */
  setPronoun(userId: string, pronoun: Pronoun | null, deadline: Deadline): Promise<void>;
  /**
   * Ends the account's other sessions, rows and GoTrue sessions, and writes
   * the audit row; false, changing nothing, unless the account is active and
   * this session is open.
   */
  passwordChanged(userId: string, sessionId: string, deadline: Deadline): Promise<boolean>;
  /**
   * Schedules the account's erasure 7 days ahead and ends every session of
   * the account (`account_erasure_request`); a new session cancels it.
   */
  requestErasure(userId: string, sessionId: string, deadline: Deadline): Promise<ErasureAnswer>;
  /** The account's privacy choices (`privacy_get`). */
  readPrivacy(userId: string, deadline: Deadline): Promise<PrivacyChoices>;
  /** Records the choice, with an audit row when it changes; `false` erases the recorded activity (`privacy_set_activity_metrics`). */
  setActivityMetrics(userId: string, activityMetrics: boolean, deadline: Deadline): Promise<PrivacyChoices>;
  /** Whether the account accepted this pair of versions of the terms and the privacy notice (`legal_get`). */
  readLegalAcceptance(userId: string, versions: LegalVersions, deadline: Deadline): Promise<boolean>;
  /** Records the acceptance of this pair with the 18+ declaration, and an audit row the first time (`legal_accept`). */
  acceptLegal(userId: string, versions: LegalVersions, deadline: Deadline): Promise<void>;
  /** Everything the database holds about the account and everything it wrote (`account_export`). */
  exportData(userId: string, deadline: Deadline): Promise<AccountExport>;
  /** The account's photo (`profile_photo_get`). */
  readPhoto(userId: string, deadline: Deadline): Promise<ProfilePhoto>;
  /**
   * Makes the image the photo, or removes it with `null`, deleting the
   * previous one (`profile_photo_set`); `null` answers when the image is not
   * the account's own pending avatar image.
   */
  setPhoto(userId: string, imageId: string | null, deadline: Deadline): Promise<ProfilePhoto | null>;
  /**
   * Each distinct nickname's photo, in the order asked, `null` for one with
   * no photo and for one no account holds (`profile_photos_of`).
   */
  readPhotosOf(userId: string, nicknames: readonly string[], deadline: Deadline): Promise<readonly MemberPhoto[]>;
}

/** The profile photo (profile v1, reading 13): a media v1 image id, or `null`. */
export type ProfilePhoto = { readonly imageId: string | null };

/** Another member's photo by nickname (profile v1, reading 15). */
export type MemberPhoto = { readonly nickname: string; readonly imageId: string | null };

/** The most nicknames one `GET /profile/photos` asks for (reading 15). */
export const MAX_PHOTO_NICKNAMES = 50;

export type ProfilePhotoOutcome = { readonly kind: 'done'; readonly photo: ProfilePhoto } | { readonly kind: 'unusable' };

/** What `account_erasure_request` answers. */
export type ErasureAnswer =
  | { readonly kind: 'scheduled'; readonly eraseAfter: string }
  /** An admin account cannot ask: another admin must take the role away first. */
  | { readonly kind: 'admin' }
  /** The session ended before the request reached the database. */
  | { readonly kind: 'session-gone' };

export type ProfileLimiters = {
  /** `GET /profile`: 120 per minute per account. */
  readonly reads: AttemptLimiter;
  /** The writes: 60 per minute per account. */
  readonly writes: AttemptLimiter;
  /** `POST /profile/password`: 5 per 15 min per account, as the forced change. */
  readonly password: AttemptLimiter;
  /** `GET /profile/export`: 5 per hour per account, since one export reads every table. */
  readonly exports: AttemptLimiter;
  /** The sign-in limits a current-password check also counts toward (profile v1, «Shared by every route»). */
  readonly signInPerAddress: AttemptLimiter;
  readonly signInFailures: AttemptLimiter;
  readonly signInFailuresPerEmail: AttemptLimiter;
};

export type ProfileDependencies = {
  readonly authentication: AuthenticationDependencies;
  readonly store: ProfileStore;
  readonly directory: Pick<AccountDirectory, 'rename'>;
  readonly gateway: Pick<AuthGateway, 'signIn' | 'updatePassword'>;
  readonly registry: Pick<SessionRegistry, 'end'>;
  readonly limiters: ProfileLimiters;
  /** `null` when the blocklist is missing or unreadable: the change answers 503. */
  readonly blocklist: PasswordBlocklist | null;
  /** Writes one log line, which never holds a name, a nickname, an e-mail or a password. */
  readonly log: (line: string) => void;
};

type RateLimited = { readonly kind: 'rate-limited'; readonly retryAfterSeconds: number };

export type IdentityOutcome = { readonly kind: 'done'; readonly profile: Profile } | { readonly kind: 'nickname-taken' };

/**
 * The account's privacy choices (profile v1, reading 12): `activityMetrics`
 * is whether «Dados» may count its active days and views; true until it says no.
 */
export type PrivacyChoices = { readonly activityMetrics: boolean };

/** A pair of versions of the terms of use and the privacy notice: dates, `YYYY-MM-DD`. */
export type LegalVersions = { readonly termsVersion: string; readonly privacyVersion: string };

/**
 * The versions in force (profile v1, reading 14). The texts live in og-lab-fe, which shows the
 * same dates; publishing a new text means changing both, and every member accepts again.
 */
export const currentLegalVersions: LegalVersions = { termsVersion: '2026-12-29', privacyVersion: '2027-01-01' };

/** The versions in force and whether the account accepted them. */
export type LegalStanding = LegalVersions & { readonly accepted: boolean };

export type LegalAcceptOutcome = { readonly kind: 'done'; readonly legal: LegalStanding } | { readonly kind: 'outdated' };

/** A value of the export: JSON, read only. */
export type ExportValue =
  | string
  | number
  | boolean
  | null
  | readonly ExportValue[]
  | { readonly [key: string]: ExportValue };

/**
 * The export of one's own data (LGPD art. 18, II and V; profile v1,
 * reading 11), as `account_export` writes it: `format` is `oglab-export/1`.
 * It never holds another person's identity or words.
 */
export type AccountExport = { readonly format: 'oglab-export/1'; readonly [key: string]: ExportValue };

export type ProfileExportOutcome = { readonly kind: 'done'; readonly data: AccountExport } | RateLimited;

export type ProfileErasureOutcome =
  | { readonly kind: 'scheduled'; readonly eraseAfter: string }
  | { readonly kind: 'password-wrong' }
  | { readonly kind: 'admin' }
  /** The session is no longer open. */
  | { readonly kind: 'unauthorized' }
  | RateLimited;

export type ProfilePasswordOutcome =
  | { readonly kind: 'changed' }
  | { readonly kind: 'current-wrong' }
  | { readonly kind: 'weak' }
  /** GoTrue no longer knows the caller's session. */
  | { readonly kind: 'unauthorized' }
  /** No blocklist, or GoTrue asks for a reauthentication the profile cannot give. */
  | { readonly kind: 'unavailable' }
  /** The account has a device and this session has not confirmed a code (second factor v1). */
  | { readonly kind: 'code-required' }
  | RateLimited;

/**
 * Admin v1's account name, as profile v1 asks (og-lab-fe #35): NFC, trimmed,
 * 1 to 64 UTF-16 code units (Zoom's `first_name`), no Cc or Cf character, so
 * `""` is never accepted. One rule for both, `parseDisplayName`.
 */
export function parseProfileName(value: string): string | null {
  return parseDisplayName(value);
}

function isPronoun(value: string): value is Pronoun {
  return PRONOUNS.some((pronoun) => pronoun === value);
}

/** `ela`, `ele`, `elu`, or `null` for none; any other value is `undefined` (refused). */
export function parsePronoun(value: string | number | boolean | object | null | undefined): Pronoun | null | undefined {
  if (value === null) {
    return null;
  }

  return typeof value === 'string' && isPronoun(value) ? value : undefined;
}

/** A non-empty password of at most 1024 UTF-16 units, else `null`. */
export function parseProfilePassword(value: string): string | null {
  return value !== '' && value.length <= MAX_PROFILE_PASSWORD_LENGTH ? value : null;
}

/**
 * The profile's use cases (og-lab-fe `docs/specs/profile.md`, profile v1):
 * read, name and nickname, pronoun, and the voluntary password change. Every
 * route is a `signed-in` page's, so the gate asks only for an active account
 * in standing `ok` with no pending change.
 */
export class ProfileService {
  public constructor(private readonly dependencies: ProfileDependencies) {}

  public admit(accessToken: string | null, access: 'read' | 'write', deadline: Deadline): Promise<MemberGate> {
    const { authentication, limiters } = this.dependencies;

    return admitMember(
      { authentication, limiter: access === 'read' ? limiters.reads : limiters.writes },
      accessToken,
      false,
      deadline,
    );
  }

  /** The account's own data, at most 5 times an hour (profile v1, reading 11). */
  public async exportData(member: AccessContext, deadline: Deadline): Promise<ProfileExportOutcome> {
    const { store, limiters } = this.dependencies;
    const admission: Admission = await limiters.exports.take(member.id);

    if (!admission.admitted) {
      return limited(admission.retryAfterSeconds);
    }

    return { kind: 'done', data: await store.exportData(member.id, deadline) };
  }

  public async readLegal(member: AccessContext, deadline: Deadline): Promise<LegalStanding> {
    const accepted: boolean = await this.dependencies.store.readLegalAcceptance(member.id, currentLegalVersions, deadline);

    return { ...currentLegalVersions, accepted };
  }

  /**
   * Accepts the versions the member read, with the 18+ declaration the route already required.
   * Versions other than those in force answer `outdated` before any store call (reading 14).
   */
  public async acceptLegal(member: AccessContext, versions: LegalVersions, deadline: Deadline): Promise<LegalAcceptOutcome> {
    if (
      versions.termsVersion !== currentLegalVersions.termsVersion ||
      versions.privacyVersion !== currentLegalVersions.privacyVersion
    ) {
      return { kind: 'outdated' };
    }

    await this.dependencies.store.acceptLegal(member.id, currentLegalVersions, deadline);

    return { kind: 'done', legal: { ...currentLegalVersions, accepted: true } };
  }

  public readPrivacy(member: AccessContext, deadline: Deadline): Promise<PrivacyChoices> {
    return this.dependencies.store.readPrivacy(member.id, deadline);
  }

  /** Saying no erases the recorded activity at once; a repeat changes nothing (reading 12). */
  public setActivityMetrics(member: AccessContext, activityMetrics: boolean, deadline: Deadline): Promise<PrivacyChoices> {
    return this.dependencies.store.setActivityMetrics(member.id, activityMetrics, deadline);
  }

  public readPhoto(member: AccessContext, deadline: Deadline): Promise<ProfilePhoto> {
    return this.dependencies.store.readPhoto(member.id, deadline);
  }

  /** Only the account's own pending avatar image can become the photo; the previous one is deleted (reading 13). */
  public async setPhoto(member: AccessContext, imageId: string | null, deadline: Deadline): Promise<ProfilePhotoOutcome> {
    const photo: ProfilePhoto | null = await this.dependencies.store.setPhoto(member.id, imageId, deadline);

    return photo === null ? { kind: 'unusable' } : { kind: 'done', photo };
  }

  /** The photos of the members on screen, by nickname: any member reads an attached avatar (reading 15). */
  public readPhotosOf(member: AccessContext, nicknames: readonly string[], deadline: Deadline): Promise<readonly MemberPhoto[]> {
    return this.dependencies.store.readPhotosOf(member.id, nicknames, deadline);
  }

  public read(member: AccessContext, deadline: Deadline): Promise<Profile> {
    return this.dependencies.store.read(member.id, deadline);
  }

  /**
   * The nickname is checked against the reserved list (unless the account
   * already holds it), then set, which the database refuses when another
   * account holds it; then the name, at GoTrue and then in the audit log.
   * A repeat that changes nothing writes nothing (reading 5).
   */
  public async setIdentity(
    member: AccessContext,
    input: { readonly displayName: string; readonly nickname: string },
    deadline: Deadline,
  ): Promise<IdentityOutcome> {
    const { store, directory } = this.dependencies;
    const current: Profile = await store.read(member.id, deadline);

    if (current.nickname !== input.nickname) {
      if (isReservedNickname(input.nickname)) {
        return { kind: 'nickname-taken' };
      }

      try {
        await store.setNickname(member.id, input.nickname, deadline);
      } catch (error) {
        if (error instanceof NicknameTakenError) {
          return { kind: 'nickname-taken' };
        }

        throw error;
      }
    }

    if (current.displayName !== input.displayName) {
      if ((await directory.rename(member.id, input.displayName, deadline)) === 'not-found') {
        throw new ProfileAccountGoneError();
      }

      await store.recordRename(member.id, current.displayName, input.displayName, deadline);
    }

    return { kind: 'done', profile: { ...current, displayName: input.displayName, nickname: input.nickname } };
  }

  public async setPronoun(member: AccessContext, pronoun: Pronoun | null, deadline: Deadline): Promise<Profile> {
    const { store } = this.dependencies;
    const current: Profile = await store.read(member.id, deadline);

    if (current.pronoun !== pronoun) {
      await store.setPronoun(member.id, pronoun, deadline);
    }

    return { ...current, pronoun };
  }

  /**
   * The voluntary change (profile v1, readings 1 to 3). Its own limit, then
   * the sign-in limits; then the current password, checked through GoTrue's
   * password grant before the new one is judged (a wrong one counts as a
   * failed sign-in), whose session is deleted at once; then the rule, then
   * GoTrue's own change as the caller's session, which keeps it and ends the
   * others at GoTrue; then the registry ends the other rows.
   */
  public async changePassword(
    member: AccessContext,
    input: {
      readonly accessToken: string;
      readonly currentPassword: string;
      readonly newPassword: string;
      readonly client: ClientAddress;
    },
    deadline: Deadline,
  ): Promise<ProfilePasswordOutcome> {
    const { gateway, store, limiters, blocklist, log } = this.dependencies;
    const email: string = member.email.trim().toLowerCase();
    const failureKey = `${input.client.key}|${email}`;

    for (const admission of [
      () => limiters.password.take(member.id),
      () => limiters.signInPerAddress.take(input.client.key),
      () => limiters.signInFailures.check(failureKey),
      () => limiters.signInFailuresPerEmail.check(email),
    ]) {
      const answer: Admission = await admission();

      if (!answer.admitted) {
        return limited(answer.retryAfterSeconds);
      }
    }

    if (blocklist === null) {
      return { kind: 'unavailable' };
    }

    const current: SignInAnswer = await gateway.signIn(
      email,
      normalizePassword(input.currentPassword),
      input.client,
      deadline,
    );

    if (current.kind === 'rate-limited') {
      return limited(GOTRUE_RETRY_AFTER_SECONDS);
    }

    if (current.kind !== 'granted') {
      await limiters.signInFailures.record(failureKey);
      await limiters.signInFailuresPerEmail.record(email);
      return { kind: 'current-wrong' };
    }

    await this.endCheckSession(member, current.grant.accessToken, deadline);

    if (checkNewPassword(input.newPassword, member, blocklist) !== 'accepted') {
      return { kind: 'weak' };
    }

    const answer: PasswordUpdateAnswer = await gateway.updatePassword(
      input.accessToken,
      normalizePassword(input.newPassword),
      deadline,
    );

    switch (answer.kind) {
      case 'changed':
        if (!(await store.passwordChanged(member.id, member.sessionId, deadline))) {
          // A deactivation or a reset ended this session after GoTrue's 200.
          log('[profile] the password changed but the session was no longer open');
          return { kind: 'unauthorized' };
        }

        return { kind: 'changed' };
      case 'refused':
        return { kind: 'weak' };
      case 'reauthentication-needed':
        log('[profile] GoTrue asked for a reauthentication; secure_password_change must stay off');
        return { kind: 'unavailable' };
      case 'session-gone':
        return { kind: 'unauthorized' };
      case 'second-factor-needed':
        return { kind: 'code-required' };
      case 'rate-limited':
        return limited(GOTRUE_RETRY_AFTER_SECONDS);
    }
  }

  /**
   * The account asks to be erased (LGPD art. 18, VI; owner, 2026-12-21).
   * The same limits as the password change, then the password, checked
   * through GoTrue's password grant (a wrong one counts as a failed
   * sign-in), whose session is deleted at once; then the request, which
   * ends every session of the account. Signing in again within 7 days
   * cancels it.
   */
  public async requestErasure(
    member: AccessContext,
    input: { readonly password: string; readonly client: ClientAddress },
    deadline: Deadline,
  ): Promise<ProfileErasureOutcome> {
    const { gateway, store, limiters } = this.dependencies;
    const email: string = member.email.trim().toLowerCase();
    const failureKey = `${input.client.key}|${email}`;

    for (const admission of [
      () => limiters.password.take(member.id),
      () => limiters.signInPerAddress.take(input.client.key),
      () => limiters.signInFailures.check(failureKey),
      () => limiters.signInFailuresPerEmail.check(email),
    ]) {
      const answer: Admission = await admission();

      if (!answer.admitted) {
        return limited(answer.retryAfterSeconds);
      }
    }

    const check: SignInAnswer = await gateway.signIn(email, normalizePassword(input.password), input.client, deadline);

    if (check.kind === 'rate-limited') {
      return limited(GOTRUE_RETRY_AFTER_SECONDS);
    }

    if (check.kind !== 'granted') {
      await limiters.signInFailures.record(failureKey);
      await limiters.signInFailuresPerEmail.record(email);
      return { kind: 'password-wrong' };
    }

    await this.endCheckSession(member, check.grant.accessToken, deadline);

    const answer: ErasureAnswer = await store.requestErasure(member.id, member.sessionId, deadline);

    return answer.kind === 'session-gone' ? { kind: 'unauthorized' } : answer;
  }

  /**
   * The password grant opened a GoTrue session of its own, whose tokens
   * never leave the backend: `session_end` deletes it now. It must be the
   * caller's account; anything else fails the request.
   */
  private async endCheckSession(member: AccessContext, accessToken: string, deadline: Deadline): Promise<void> {
    const { authentication, registry } = this.dependencies;
    const token: VerifiedToken = await authentication.verifier.verify(accessToken);

    await registry.end(token.userId, token.sessionId, 'logout', deadline);

    if (token.userId !== member.id) {
      throw new ProfileAccountGoneError();
    }
  }
}

/** GoTrue no longer knows the account, or a grant named another one: 503. */
export class ProfileAccountGoneError extends Error {
  public constructor() {
    super('GoTrue answered for an account other than the caller.');
  }
}

function limited(retryAfterSeconds: number): RateLimited {
  return { kind: 'rate-limited', retryAfterSeconds };
}
