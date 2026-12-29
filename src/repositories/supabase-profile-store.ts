import { readString, type JsonObject, type JsonValue } from '../clients/json.js';
import { isUuid } from '../domain/accounts.js';
import {
  NicknameTakenError,
  parsePronoun,
  type AccountExport,
  type ErasureAnswer,
  type LegalVersions,
  type PrivacyChoices,
  type Profile,
  type MemberPhoto,
  type ProfilePhoto,
  type ProfileStore,
  type Pronoun,
} from '../domain/profiles.js';
import type { Deadline } from '../domain/time.js';
import type { AccessFunctions } from './supabase-access-store.js';
import { objectOf } from './supabase-access-store.js';
import { SupabaseResponseError, SupabaseRestError } from './supabase-rest-port.js';

/** The SQLSTATE `profile_set_nickname` raises when another account holds the nickname. */
export const NICKNAME_TAKEN_SQLSTATE = 'OGP01';

/** The SQLSTATEs `account_erasure_request` raises: the session is not open, the account is an admin. */
export const ERASURE_SESSION_GONE_SQLSTATE = 'OGA01';
export const ERASURE_ADMIN_SQLSTATE = 'OGA10';

/**
 * The profile functions of `20261210120000`, called under the service role.
 * Every write to `profiles` and every audit row happens inside them.
 */
export class SupabaseProfileStore implements ProfileStore {
  public constructor(private readonly functions: AccessFunctions) {}

  public async read(userId: string, deadline: Deadline): Promise<Profile> {
    return profileOf(await this.functions.rpc('profile_get', { p_user: userId }, deadline));
  }

  public async setNickname(userId: string, nickname: string, deadline: Deadline): Promise<void> {
    try {
      done(await this.functions.rpc('profile_set_nickname', { p_user: userId, p_nickname: nickname }, deadline));
    } catch (error) {
      if (error instanceof SupabaseRestError && error.code === NICKNAME_TAKEN_SQLSTATE) {
        throw new NicknameTakenError();
      }

      throw error;
    }
  }

  public async recordRename(
    userId: string,
    previousName: string | null,
    displayName: string,
    deadline: Deadline,
  ): Promise<void> {
    done(
      await this.functions.rpc(
        'profile_record_rename',
        { p_user: userId, p_previous_name: previousName, p_display_name: displayName },
        deadline,
      ),
    );
  }

  public async setPronoun(userId: string, pronoun: Pronoun | null, deadline: Deadline): Promise<void> {
    done(await this.functions.rpc('profile_set_pronoun', { p_user: userId, p_pronoun: pronoun }, deadline));
  }

  public async passwordChanged(userId: string, sessionId: string, deadline: Deadline): Promise<boolean> {
    const value: JsonValue | null = await this.functions.rpc(
      'profile_password_changed',
      { p_user: userId, p_session: sessionId },
      deadline,
    );

    if (value !== 0 && value !== 1) {
      throw new SupabaseResponseError();
    }

    return value === 1;
  }

  public async requestErasure(userId: string, sessionId: string, deadline: Deadline): Promise<ErasureAnswer> {
    let value: JsonValue | null;

    try {
      value = await this.functions.rpc('account_erasure_request', { p_user: userId, p_session: sessionId }, deadline);
    } catch (error) {
      if (error instanceof SupabaseRestError && error.code === ERASURE_SESSION_GONE_SQLSTATE) {
        return { kind: 'session-gone' };
      }

      if (error instanceof SupabaseRestError && error.code === ERASURE_ADMIN_SQLSTATE) {
        return { kind: 'admin' };
      }

      throw error;
    }

    const eraseAfter: string | null = readString(objectOf(value), 'eraseAfter');

    if (eraseAfter === null || Number.isNaN(Date.parse(eraseAfter))) {
      throw new SupabaseResponseError();
    }

    return { kind: 'scheduled', eraseAfter: new Date(eraseAfter).toISOString() };
  }

  public async readPrivacy(userId: string, deadline: Deadline): Promise<PrivacyChoices> {
    return privacyOf(await this.functions.rpc('privacy_get', { p_user: userId }, deadline));
  }

  public async setActivityMetrics(userId: string, activityMetrics: boolean, deadline: Deadline): Promise<PrivacyChoices> {
    return privacyOf(
      await this.functions.rpc(
        'privacy_set_activity_metrics',
        { p_user: userId, p_activity_metrics: activityMetrics },
        deadline,
      ),
    );
  }

  public async readPhoto(userId: string, deadline: Deadline): Promise<ProfilePhoto> {
    const photo: ProfilePhoto | null = photoOf(await this.functions.rpc('profile_photo_get', { p_user: userId }, deadline));

    if (photo === null) {
      throw new SupabaseResponseError();
    }

    return photo;
  }

  public async setPhoto(userId: string, imageId: string | null, deadline: Deadline): Promise<ProfilePhoto | null> {
    return photoOf(await this.functions.rpc('profile_photo_set', { p_user: userId, p_image: imageId }, deadline));
  }

  public async readPhotosOf(userId: string, nicknames: readonly string[], deadline: Deadline): Promise<readonly MemberPhoto[]> {
    const value: JsonValue | null = await this.functions.rpc(
      'profile_photos_of',
      { p_user: userId, p_nicknames: [...nicknames] },
      deadline,
    );

    if (!Array.isArray(value)) {
      throw new SupabaseResponseError();
    }

    return value.map(memberPhotoOf);
  }

  public async readLegalAcceptance(userId: string, versions: LegalVersions, deadline: Deadline): Promise<boolean> {
    return acceptedOf(await this.functions.rpc('legal_get', legalArguments(userId, versions), deadline));
  }

  public async acceptLegal(userId: string, versions: LegalVersions, deadline: Deadline): Promise<void> {
    if (!acceptedOf(await this.functions.rpc('legal_accept', legalArguments(userId, versions), deadline))) {
      throw new SupabaseResponseError();
    }
  }

  public async exportData(userId: string, deadline: Deadline): Promise<AccountExport> {
    const object: JsonObject = objectOf(await this.functions.rpc('account_export', { p_user: userId }, deadline));

    if (object['format'] !== 'oglab-export/1') {
      throw new SupabaseResponseError();
    }

    return { ...object, format: 'oglab-export/1' };
  }
}

/**
 * The photo as `profile_photo_get` and `profile_photo_set` write it; `null`
 * for `{"unusable": true}`, or the read fails.
 */
function photoOf(value: JsonValue | null): ProfilePhoto | null {
  const object: JsonObject = objectOf(value);
  const keys: string[] = Object.keys(object);

  if (keys.length === 1 && object['unusable'] === true) {
    return null;
  }

  const imageId: JsonValue | undefined = object['imageId'];

  if (keys.length !== 1 || !(imageId === null || (typeof imageId === 'string' && isUuid(imageId)))) {
    throw new SupabaseResponseError();
  }

  return { imageId };
}

/** One entry as `profile_photos_of` writes it, or the read fails. */
function memberPhotoOf(value: JsonValue): MemberPhoto {
  const object: JsonObject = objectOf(value);
  const nickname: JsonValue | undefined = object['nickname'];
  const imageId: JsonValue | undefined = object['imageId'];

  if (
    typeof nickname !== 'string' ||
    !(imageId === null || (typeof imageId === 'string' && isUuid(imageId))) ||
    Object.keys(object).length !== 2
  ) {
    throw new SupabaseResponseError();
  }

  return { nickname, imageId };
}

function legalArguments(userId: string, versions: LegalVersions): JsonObject {
  return { p_user: userId, p_terms_version: versions.termsVersion, p_privacy_version: versions.privacyVersion };
}

/** The `accepted` that `legal_get` and `legal_accept` write, or the read fails. */
function acceptedOf(value: JsonValue | null): boolean {
  const accepted: JsonValue | undefined = objectOf(value)['accepted'];

  if (typeof accepted !== 'boolean') {
    throw new SupabaseResponseError();
  }

  return accepted;
}

/** The choices as `privacy_get` and `privacy_set_activity_metrics` write them, or the read fails. */
function privacyOf(value: JsonValue | null): PrivacyChoices {
  const activityMetrics: JsonValue | undefined = objectOf(value)['activityMetrics'];

  if (typeof activityMetrics !== 'boolean') {
    throw new SupabaseResponseError();
  }

  return { activityMetrics };
}

/** The 1 every profile write returns, or the call fails. */
function done(value: JsonValue | null): void {
  if (value !== 1) {
    throw new SupabaseResponseError();
  }
}

/** A profile as `profile_get` writes it, or the read fails. */
function profileOf(value: JsonValue | null): Profile {
  const object: JsonObject = objectOf(value);
  const email: string | null = readString(object, 'email');
  const displayName: JsonValue | undefined = object['displayName'];
  const nickname: JsonValue | undefined = object['nickname'];
  const pronoun: Pronoun | null | undefined = parsePronoun(object['pronoun']);

  if (
    email === null ||
    !(displayName === null || typeof displayName === 'string') ||
    !(nickname === null || typeof nickname === 'string') ||
    pronoun === undefined
  ) {
    throw new SupabaseResponseError();
  }

  return {
    displayName: displayName === '' ? null : displayName,
    email,
    nickname: nickname === '' ? null : nickname,
    pronoun,
  };
}
