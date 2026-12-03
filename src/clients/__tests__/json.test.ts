import { asArray, asObject, readString } from '../json.js';

describe('asObject', () => {
  it('returns a plain object as it is', () => {
    const value = { id: 'x' };

    expect(asObject(value)).toBe(value);
  });

  it.each([
    { label: 'null', value: null },
    { label: 'an array', value: [] },
    { label: 'a string', value: 'x' },
    { label: 'a number', value: 1 },
    { label: 'a boolean', value: true },
    { label: 'undefined', value: undefined },
  ])('returns null for $label', ({ value }) => {
    expect(asObject(value)).toBeNull();
  });
});

describe('asArray', () => {
  it('returns an array as it is', () => {
    const value = [1, 2];

    expect(asArray(value)).toBe(value);
  });

  it.each([
    { label: 'null', value: null },
    { label: 'an object', value: {} },
    { label: 'undefined', value: undefined },
  ])('returns null for $label', ({ value }) => {
    expect(asArray(value)).toBeNull();
  });
});

describe('readString', () => {
  it('returns a non-empty string', () => {
    expect(readString({ name: 'Ana' }, 'name')).toBe('Ana');
  });

  it.each([
    { label: 'an absent key', object: {} },
    { label: 'an empty string', object: { name: '' } },
    { label: 'a number', object: { name: 1 } },
    { label: 'null', object: { name: null } },
  ])('returns null for $label', ({ object }) => {
    expect(readString(object, 'name')).toBeNull();
  });
});
