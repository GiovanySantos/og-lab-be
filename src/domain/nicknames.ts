/**
 * The public `@apelido` (og-lab-fe `docs/specs/diaries.md`, «The nickname»):
 * 3 to 20 characters from `a-z`, `0-9`, `_` and `.`, starting with a letter
 * or a digit, lower-cased before the check and stored in lower case.
 */
const NICKNAME = /^[a-z0-9][a-z0-9_.]{2,19}$/;

/**
 * The reserved nicknames (owner's decision, `docs/specs/diaries.md`,
 * «Reserved nicknames»): staff and authority words in every gender form.
 * This is the one place they are kept; adding an entry needs no contract
 * change, since a reserved nickname answers the same `nickname-taken` as a
 * taken one, and nicknames already in use are not changed.
 */
export const RESERVED_NICKNAMES: ReadonlySet<string> = new Set([
  'admin',
  'adm',
  'administrador',
  'administradora',
  'administradore',
  'mod',
  'moderador',
  'moderadora',
  'moderadore',
  'moderacao',
  'suporte',
  'sistema',
  'gestao',
  'gestor',
  'gestora',
  'gestore',
  'equipe',
  'staff',
  'oficial',
  'oglab',
  'root',
  'dono',
  'dona',
  'done',
  'fundador',
  'fundadora',
  'fundadore',
  'coordenador',
  'coordenadora',
  'coordenadore',
  'diretor',
  'diretora',
  'diretore',
  'ceo',
  'presidente',
  'coop',
  'curadoria',
  'seguranca',
  'contato',
  'ajuda',
  'bot',
]);

/** Anything that starts with one of these is reserved too (`oglab_oficial`, `admin2`, `suporte.ana`). */
export const RESERVED_NICKNAME_PREFIXES: readonly string[] = ['oglab', 'admin', 'suporte'];

/** The nickname in lower case when it has the form, else `null`. */
export function parseNickname(value: string): string | null {
  const nickname: string = value.toLowerCase();

  return NICKNAME.test(nickname) ? nickname : null;
}

/**
 * Whether a nickname is reserved: compared after lower-casing, removing
 * accents and removing `.`, `_` and `-`, so `Mod.Erador` and `mod_eradora`
 * are refused.
 */
export function isReservedNickname(nickname: string): boolean {
  const folded: string = nickname
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[._-]/g, '');

  return RESERVED_NICKNAMES.has(folded) || RESERVED_NICKNAME_PREFIXES.some((prefix) => folded.startsWith(prefix));
}
