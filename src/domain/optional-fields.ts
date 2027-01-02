import type { JsonObject, JsonValue } from '../clients/json.js';

/**
 * What an optional field holds when nothing was filled in: `""` for a text
 * stored as an empty string, `null` for a value stored as null, `[]` for a
 * list.
 */
export type EmptyValue = '' | null | readonly [];

/**
 * A request body's object with its optional fields filled in (owner,
 * 2027-01-01: «sempre que um campo for OPCIONAL … A API NÃO DEVE RECUSAR NEM
 * QUEBRAR»). The object must hold every key of `required`, and no key outside
 * `required` and `optional`; each key of `optional` may be left out or sent as
 * any of the empty forms a client writes, and is given back in the one form
 * the route stores:
 *
 * - a missing key or `null` becomes the field's `empty` value;
 * - with `empty` `null`, a string of white space alone (`""` included) becomes `null`.
 *
 * Any other value goes on unchanged, for the route's own checks. Anything not
 * an object answers `null`.
 */
export function withOptionalFields(
  value: JsonValue | undefined,
  required: readonly string[],
  optional: Readonly<Record<string, EmptyValue>>,
): JsonObject | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }

  const present: string[] = Object.keys(value);
  const known = (key: string): boolean => required.includes(key) || Object.hasOwn(optional, key);

  if (!required.every((key) => present.includes(key)) || !present.every(known)) {
    return null;
  }

  const filled: JsonObject = { ...value };

  for (const [key, empty] of Object.entries(optional)) {
    filled[key] = filledValue(value[key], empty);
  }

  return filled;
}

function filledValue(given: JsonValue | undefined, empty: EmptyValue): JsonValue {
  if (given === undefined || given === null) {
    return empty === null ? null : empty === '' ? '' : [];
  }

  return empty === null && typeof given === 'string' && given.trim() === '' ? null : given;
}
