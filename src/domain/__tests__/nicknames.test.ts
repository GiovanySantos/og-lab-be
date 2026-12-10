import { isReservedNickname, parseNickname, RESERVED_NICKNAME_PREFIXES, RESERVED_NICKNAMES } from '../nicknames.js';

describe('parseNickname (docs/specs/diaries.md, «The nickname»)', () => {
  it.each([
    ['aninha', 'aninha'],
    ['AnInHa', 'aninha'],
    ['ana.souza_2', 'ana.souza_2'],
    ['9lives', '9lives'],
    ['abc', 'abc'],
    ['a'.repeat(20), 'a'.repeat(20)],
  ])('takes %p as %p', (value, nickname) => {
    expect(parseNickname(value)).toBe(nickname);
  });

  it.each(['ab', 'a'.repeat(21), '.ana', '_ana', 'ana-souza', 'ana souza', 'anínha', ' aninha', ''])('refuses %p', (value) => {
    expect(parseNickname(value)).toBeNull();
  });
});

describe('isReservedNickname (docs/specs/diaries.md, «Reserved nicknames»)', () => {
  it('keeps the owner\'s 41 words and 3 prefixes in one list', () => {
    expect(RESERVED_NICKNAMES.size).toBe(41);
    expect(RESERVED_NICKNAME_PREFIXES).toEqual(['oglab', 'admin', 'suporte']);
  });

  it.each(['admin', 'mod.erador', 'mod_eradora', 'moderacao', 'suporte', 'gestao', 'bot', 'equipe', 'ceo'])(
    'refuses the word %p, after removing ., _ and -',
    (nickname) => {
      expect(isReservedNickname(nickname)).toBe(true);
    },
  );

  it('compares after removing accents and lower-casing', () => {
    expect(isReservedNickname('Moderação')).toBe(true);
    expect(isReservedNickname('Segurança')).toBe(true);
    expect(isReservedNickname('ges-tão')).toBe(true);
  });

  it.each(['oglab_oficial', 'admin2', 'suporte.ana', 'og.lab.fan', 'ad_min_x'])('refuses the prefixed %p', (nickname) => {
    expect(isReservedNickname(nickname)).toBe(true);
  });

  it.each(['aninha', 'breeder', 'mestre', 'moda', 'botanica', 'equipes', 'meuadmin'])('allows %p', (nickname) => {
    expect(isReservedNickname(nickname)).toBe(false);
  });
});
