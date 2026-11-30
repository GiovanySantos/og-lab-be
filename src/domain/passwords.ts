/**
 * The password rule of NIST SP 800-63B-4 §3.1.1.2 (auth layer spec,
 * «Password rule»), for every password a person chooses: at least 15 code
 * points, at most 72 UTF-8 bytes (bcrypt's limit), not on the blocklist and
 * not the account's own e-mail, its local part or its display name. No
 * composition rules, no hints, no periodic change. Temporary passwords are
 * random and skip it.
 */
export const MIN_PASSWORD_CODE_POINTS = 15;
export const MAX_PASSWORD_BYTES = 72;

/** Words a password must not be, besides the account's own e-mail and name. */
const PRODUCT_NAMES: readonly string[] = ['oglab', 'og lab'];

export interface PasswordBlocklist {
  /** Whether the list holds the password, given in NFKC and lower case. */
  has(password: string): boolean;
}

export type PasswordVerdict = 'accepted' | 'too-short' | 'too-long' | 'blocklisted' | 'personal';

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

  // Code points, as NIST counts them, not UTF-16 units or graphemes.
  if (Array.from(normalized).length < MIN_PASSWORD_CODE_POINTS) {
    return 'too-short';
  }

  if (new TextEncoder().encode(normalized).length > MAX_PASSWORD_BYTES) {
    return 'too-long';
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
