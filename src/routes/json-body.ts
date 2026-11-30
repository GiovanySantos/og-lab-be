import type { JsonObject, JsonValue } from '../clients/json.js';

/** A route's parsed JSON body; `undefined` when the request sent none. */
export type BodyValue = JsonValue | undefined;

/** The body as an object with exactly these keys, none missing and none extra, or `null`. */
export function exactObject(body: BodyValue, keys: readonly string[]): JsonObject | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return null;
  }

  const present: string[] = Object.keys(body);

  return present.length === keys.length && keys.every((key) => present.includes(key)) ? body : null;
}

/** A string with no lone surrogate, which JSON allows and UTF-8 cannot carry; else `null`. */
export function wellFormedString(value: BodyValue): string | null {
  return typeof value === 'string' && !/\p{Cs}/u.test(value) ? value : null;
}

/** An array of well-formed strings, or `null`. */
export function stringArray(value: BodyValue): string[] | null {
  if (!Array.isArray(value)) {
    return null;
  }

  const strings: string[] = [];

  for (const item of value) {
    const text: string | null = wellFormedString(item);

    if (text === null) {
      return null;
    }

    strings.push(text);
  }

  return strings;
}
