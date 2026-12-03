export type JsonObject = { [key: string]: JsonValue };

export type JsonValue = string | number | boolean | null | JsonValue[] | JsonObject;

export function asObject(value: JsonValue | undefined): JsonObject | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value
    : null;
}

export function asArray(value: JsonValue | undefined): JsonValue[] | null {
  return Array.isArray(value) ? value : null;
}

/** The string at `key`, or `null` when it is absent, not a string or empty. */
export function readString(object: JsonObject, key: string): string | null {
  const value: JsonValue | undefined = object[key];

  return typeof value === 'string' && value !== '' ? value : null;
}
