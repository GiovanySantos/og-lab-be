/**
 * The password rule (contracts/session/v1, «The password rule», og-lab-fe
 * #35; owner 2026-12-09 and 2026-12-10), for every password a person
 * chooses: after NFKC, at least 8 code points with an uppercase letter
 * (`\p{Lu}`), a lowercase letter (`\p{Ll}`), a number (any `\p{N}`) and a
 * special character, any code point that is not a letter, a number or a
 * space (`[^\p{L}\p{N}\p{White_Space}]`), at most 72 UTF-8 bytes (bcrypt's limit), not on
 * the blocklist and not the account's own e-mail, its local part, its display
 * name, «oglab» or «og lab». It replaces the 15-character rule of 2026-11-30.
 * Temporary passwords are random and skip it.
 */
export const MIN_PASSWORD_CODE_POINTS = 8;
export const MAX_PASSWORD_BYTES = 72;

/** Words a password must not be, besides the account's own e-mail and name. */
const PRODUCT_NAMES: readonly string[] = ['oglab', 'og lab'];

/** The four kinds of character every new password holds at least one of. */
const REQUIRED_CLASSES: readonly RegExp[] = [/\p{Lu}/u, /\p{Ll}/u, /\p{N}/u, /[^\p{L}\p{N}\p{White_Space}]/u];

export interface PasswordBlocklist {
  /** Whether the list holds the password, given in NFKC and lower case. */
  has(password: string): boolean;
}

export type PasswordVerdict =
  | 'accepted'
  | 'too-short'
  | 'too-long'
  /** It lacks an uppercase letter, a lowercase letter, a number or a special character. */
  | 'composition'
  | 'blocklisted'
  | 'personal';

/**
 * Every password the backend sends to GoTrue goes in NFKC, at sign-in too,
 * so one phrase typed on two keyboards matches. ASCII is unchanged.
 */
export function normalizePassword(password: string): string {
  return password.normalize('NFKC');
}

export function checkNewPassword(
  password: string,
  account: { readonly email: string; readonly displayName: string | null },
  blocklist: PasswordBlocklist,
): PasswordVerdict {
  const normalized: string = normalizePassword(password);

  // Code points, not UTF-16 units or graphemes.
  if (Array.from(normalized).length < MIN_PASSWORD_CODE_POINTS) {
    return 'too-short';
  }

  if (new TextEncoder().encode(normalized).length > MAX_PASSWORD_BYTES) {
    return 'too-long';
  }

  if (!REQUIRED_CLASSES.every((required) => required.test(normalized))) {
    return 'composition';
  }

  const lowered: string = normalized.toLowerCase();

  if (blocklist.has(lowered)) {
    return 'blocklisted';
  }

  const email: string = normalizePassword(account.email).toLowerCase();
  const personal: readonly string[] = [
    email,
    email.replace(/@.*$/s, ''),
    ...PRODUCT_NAMES,
    ...(account.displayName === null ? [] : [normalizePassword(account.displayName).toLowerCase()]),
  ];

  return personal.includes(lowered) ? 'personal' : 'accepted';
}
