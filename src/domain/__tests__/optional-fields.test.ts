import { withOptionalFields } from '../optional-fields.js';

describe('withOptionalFields', () => {
  const optional = { note: '', until: null, tags: [] } as const;

  it('fills every optional field left out with its empty value', () => {
    expect(withOptionalFields({ title: 'A' }, ['title'], optional)).toEqual({ title: 'A', note: '', until: null, tags: [] });
  });

  it('takes null as the empty value of every optional field', () => {
    expect(withOptionalFields({ title: 'A', note: null, until: null, tags: null }, ['title'], optional)).toEqual({
      title: 'A',
      note: '',
      until: null,
      tags: [],
    });
  });

  it('takes a blank string as null where the field stores null', () => {
    expect(withOptionalFields({ title: 'A', until: '' }, ['title'], optional)).toMatchObject({ until: null });
    expect(withOptionalFields({ title: 'A', until: '  ' }, ['title'], optional)).toMatchObject({ until: null });
  });

  it('passes any other value on unchanged, for the route to check', () => {
    const body = { title: 'A', note: ' x ', until: '2027-01-31', tags: ['a'] };

    expect(withOptionalFields(body, ['title'], optional)).toEqual(body);
    expect(withOptionalFields({ title: 'A', note: 3, tags: 'a' }, ['title'], optional)).toMatchObject({ note: 3, tags: 'a' });
    expect(withOptionalFields({ title: null }, ['title'], {})).toEqual({ title: null });
  });

  it('never changes the body it was given', () => {
    const body = { title: 'A' };

    withOptionalFields(body, ['title'], optional);

    expect(body).toEqual({ title: 'A' });
  });

  it('refuses a body without a required key, with an unknown key, or not an object', () => {
    expect(withOptionalFields({ note: 'x' }, ['title'], optional)).toBeNull();
    expect(withOptionalFields({ title: 'A', other: 1 }, ['title'], optional)).toBeNull();
    expect(withOptionalFields({ title: 'A', toString: 1 }, ['title'], optional)).toBeNull();
    expect(withOptionalFields(undefined, [], optional)).toBeNull();
    expect(withOptionalFields(null, [], optional)).toBeNull();
    expect(withOptionalFields([], [], optional)).toBeNull();
    expect(withOptionalFields('x', [], optional)).toBeNull();
  });
});
