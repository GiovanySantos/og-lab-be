import { HmacRegistrantPseudonym } from '../hmac-registrant-pseudonym.js';

const SUB = '6f1c2b9a-4d3e-4a51-9b7c-2e8f0a1d3c55';

describe('HmacRegistrantPseudonym', () => {
  it('gives 32 lowercase hex characters of HMAC-SHA256 of the sub, at the domain', () => {
    const pseudonym = new HmacRegistrantPseudonym('test-registrant-id-key', 'registrants.example.com');

    expect(pseudonym.emailFor(SUB)).toBe(
      'bf98ead73b323d627699ee7007d11efd@registrants.example.com',
    );
    expect(pseudonym.emailFor(SUB)).toMatch(/^[0-9a-f]{32}@registrants\.example\.com$/);
  });

  it('is stable for one sub and differs between subs and between keys', () => {
    const pseudonym = new HmacRegistrantPseudonym('test-registrant-id-key', 'registrants.example.com');
    const otherKey = new HmacRegistrantPseudonym('another-key', 'registrants.example.com');

    expect(pseudonym.emailFor(SUB)).toBe(pseudonym.emailFor(SUB));
    expect(pseudonym.emailFor('another-sub')).not.toBe(pseudonym.emailFor(SUB));
    expect(otherKey.emailFor(SUB)).not.toBe(pseudonym.emailFor(SUB));
  });

  it('never contains the sub', () => {
    const pseudonym = new HmacRegistrantPseudonym('test-registrant-id-key', 'registrants.example.com');

    expect(pseudonym.emailFor(SUB)).not.toContain(SUB);
  });
});
