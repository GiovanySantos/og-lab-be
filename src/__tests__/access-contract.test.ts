import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import catalogFixture from '../../contracts/access/v1/catalog.default.json';
import rulesFixture from '../../contracts/access/v1/rules.default.json';

/**
 * contracts/access/v1 is og-lab-fe's copy of the access catalogue and its
 * default rules. Only GET /access/me serves part of it so far, so this test keeps it honest against
 * the database instead: replaying the migrations' top-level seeds must give
 * the catalogue in catalog.default.json, and the seeded rules must be exactly
 * the rules of rules.default.json, as the migrations set them.
 */

const ROOT = join(__dirname, '..', '..');
const MIGRATIONS = join(ROOT, 'supabase', 'migrations');

interface Area {
  id: string;
  name: string;
  actions: string[];
}

interface Page {
  id: string;
  areaId: string | null;
  name: string;
  gate: string;
  actions: string[];
}

interface Level {
  id: string;
  name: string;
  rank: number;
  minXp: number;
}

interface Plan {
  id: string;
  name: string;
  rank: number;
}

interface Rule {
  targetId: string;
  action: string;
  rule: {
    levelAndPlan: { minLevelId: string; minPlanId: string } | null;
    roleIds: string[];
  };
}

interface Seeds {
  areas: Map<string, Area & { position: number }>;
  pages: Map<string, Page & { position: number }>;
  levels: Level[];
  plans: Plan[];
  rules: Map<string, Rule>;
}

/** A migration's top-level statements: function bodies and comments left out. */
function statements(sql: string): string[] {
  return sql
    .replace(/\$(\w*)\$[\s\S]*?\$\1\$/g, '')
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('--'))
    .join('\n')
    .split(';')
    .map((statement) => statement.trim())
    .filter((statement) => statement !== '');
}

function textArray(list: string): string[] {
  return [...list.matchAll(/'([^']*)'/g)].map(([, item = '']) => item);
}

function nullable(literal: string): string | null {
  return literal === 'null' ? null : literal.slice(1, -1);
}

function ruleKey(targetId: string, action: string): string {
  return `${targetId}/${action}`;
}

const CATALOGUE_WRITE =
  /^(?:with seeded as \(\s*insert into|insert into|update|delete from)\s+public\.access_(?:areas|pages|levels|plans|rules|rule_roles)\b/;
const RULE_ROW = /\('([^']+)', '([^']+)', (null|'[^']+'), (null|'[^']+')\)/g;

function replaySeeds(): Seeds {
  const seeds: Seeds = { areas: new Map(), pages: new Map(), levels: [], plans: [], rules: new Map() };
  const files = readdirSync(MIGRATIONS).filter((name) => name.endsWith('.sql')).sort();
  for (const file of files) {
    for (const statement of statements(readFileSync(join(MIGRATIONS, file), 'utf8'))) {
      if (!CATALOGUE_WRITE.test(statement)) {
        continue;
      }
      if (!applySeed(seeds, statement)) {
        throw new Error(`${file}: this test does not replay "${statement.split('\n')[0] ?? ''}"`);
      }
    }
  }
  return seeds;
}

function applySeed(seeds: Seeds, statement: string): boolean {
  if (statement.startsWith('insert into public.access_levels (id, name, rank, min_xp) values')) {
    for (const [, id = '', name = '', rank, minXp] of statement.matchAll(/\('([^']+)', '([^']+)', (\d+), (\d+)\)/g)) {
      seeds.levels.push({ id, name, rank: Number(rank), minXp: Number(minXp) });
    }
    return true;
  }
  if (statement.startsWith('insert into public.access_plans (id, name, rank) values')) {
    for (const [, id = '', name = '', rank] of statement.matchAll(/\('([^']+)', '([^']+)', (\d+)\)/g)) {
      seeds.plans.push({ id, name, rank: Number(rank) });
    }
    return true;
  }
  if (statement.startsWith('insert into public.access_areas (id, name, position, actions) values')) {
    for (const [, id = '', name = '', position, actions = ''] of statement.matchAll(/\('([^']+)', '([^']+)', (\d+), array\[([^\]]*)\]\)/g)) {
      seeds.areas.set(id, { id, name, position: Number(position), actions: textArray(actions) });
    }
    return true;
  }
  if (statement.startsWith('insert into public.access_pages (id, area_id, name, gate, position, actions) values')) {
    const pageRow = /\('([^']+)', (null|'[^']+'), '([^']+)', '([^']+)', (\d+), array\[([^\]]*)\]\)/g;
    for (const [, id = '', areaId = '', name = '', gate = '', position, actions = ''] of statement.matchAll(pageRow)) {
      seeds.pages.set(id, { id, areaId: nullable(areaId), name, gate, position: Number(position), actions: textArray(actions) });
    }
    return true;
  }
  // 20261228130000: pages placed after the catalogue's last page, which an
  // admin's new Comunidade tab may have moved; a fresh database has none.
  const appended =
    /^insert into public\.access_pages \(id, area_id, name, gate, position, actions\)\s*select page\.id, '([^']+)', page\.name, '([^']+)', base\.top \+ page\.n, array\[([^\]]*)\]\s*from \(select coalesce\(max\(position\), 0\) as top from public\.access_pages\) as base\s*cross join \(\s*values([\s\S]*)\) as page \(n, id, name\)$/.exec(
      statement,
    );
  if (appended) {
    const [, areaId = '', gate = '', actions = '', rows = ''] = appended;
    const top = Math.max(0, ...[...seeds.pages.values()].map((page) => page.position));
    for (const [, n, id = '', name = ''] of rows.matchAll(/\((\d+), '([^']+)', '([^']+)'\)/g)) {
      seeds.pages.set(id, { id, areaId, name, gate, position: top + Number(n), actions: textArray(actions) });
    }
    return true;
  }
  const actionsUpdate = /^update public\.access_(areas|pages)\s+set actions = array\[([^\]]*)\]\s+where id = '([^']+)'$/.exec(statement);
  if (actionsUpdate) {
    const [, table, actions = '', id = ''] = actionsUpdate;
    const row = (table === 'areas' ? seeds.areas : seeds.pages).get(id);
    if (row === undefined) {
      return false;
    }
    row.actions = textArray(actions);
    return true;
  }
  if (statement.startsWith('insert into public.access_rules (target_id, action, min_level_id, min_plan_id) values')) {
    seedRules(seeds, statement);
    return true;
  }
  // 20261223200000: the rules, then a role for each rule of one action that
  // this very statement wrote, so a rule an admin already set keeps its roles.
  const seededRoles =
    /^with seeded as \(\s*insert into public\.access_rules \(target_id, action, min_level_id, min_plan_id\) values[\s\S]*\)\s*insert into public\.access_rule_roles \(target_id, action, role_id\)\s*select seeded\.target_id, seeded\.action, '([^']+)'::uuid\s*from seeded\s*where seeded\.action = '([^']+)'$/.exec(
      statement,
    );
  if (seededRoles) {
    const [, roleId = '', roleAction = ''] = seededRoles;
    for (const rule of seedRules(seeds, statement.slice(0, statement.indexOf('returning')))) {
      if (rule.action === roleAction) {
        rule.rule.roleIds.push(roleId);
      }
    }
    return true;
  }
  if (statement.startsWith('insert into public.access_rule_roles (target_id, action, role_id) values')) {
    for (const [, targetId = '', action = '', roleId = ''] of statement.matchAll(/\('([^']+)', '([^']+)', '([^']+)'\)/g)) {
      seeds.rules.get(ruleKey(targetId, action))?.rule.roleIds.push(roleId);
    }
    return true;
  }
  return false;
}

/** Replays a statement's rule rows; `on conflict do nothing` keeps an earlier rule, as a replay must. Answers the rules it wrote. */
function seedRules(seeds: Seeds, statement: string): Rule[] {
  const written: Rule[] = [];
  for (const [, targetId = '', action = '', level = '', plan = ''] of statement.matchAll(RULE_ROW)) {
    const key = ruleKey(targetId, action);
    if (seeds.rules.has(key)) {
      continue;
    }
    const minLevelId = nullable(level);
    const minPlanId = nullable(plan);
    const levelAndPlan = minLevelId === null || minPlanId === null ? null : { minLevelId, minPlanId };
    const rule: Rule = { targetId, action, rule: { levelAndPlan, roleIds: [] } };
    seeds.rules.set(key, rule);
    written.push(rule);
  }
  return written;
}

function byPosition<T extends { position: number }>(rows: Iterable<T>): T[] {
  return [...rows].sort((a, b) => a.position - b.position);
}

function areasInOrder(seeds: Seeds): Area[] {
  return byPosition(seeds.areas.values()).map(({ id, name, actions }) => ({ id, name, actions }));
}

function pagesInOrder(seeds: Seeds): Page[] {
  return byPosition(seeds.pages.values()).map(({ id, areaId, name, gate, actions }) => ({ id, areaId, name, gate, actions }));
}

describe('contracts/access/v1 against the migrations', () => {
  const seeds = replaySeeds();
  const catalog = catalogFixture.body;
  const rules: Rule[] = rulesFixture.body.rules;

  it('lists the areas, their names and actions, in the migrations\' order', () => {
    expect(catalog.areas).toEqual(areasInOrder(seeds));
  });

  it('lists the pages, their areas, gates and actions, in the migrations\' order', () => {
    expect(catalog.pages).toEqual(pagesInOrder(seeds));
  });

  it('lists the levels and plans the migrations seed', () => {
    expect(catalog.levels).toEqual(seeds.levels);
    expect(catalog.plans).toEqual(seeds.plans);
  });

  it('gives Diários view, participate, create-space and moderate, as 20261211120000 sets', () => {
    const actions = ['view', 'participate', 'create-space', 'moderate'];
    expect(catalog.areas.find((area) => area.id === 'diarios')?.actions).toEqual(actions);
    expect(catalog.pages.find((page) => page.id === 'diarios')?.actions).toEqual(actions);
  });

  it('holds every seeded rule as the migrations set it', () => {
    expect(seeds.rules.size).toBeGreaterThan(0);
    for (const seeded of seeds.rules.values()) {
      expect(rules.filter((rule) => rule.targetId === seeded.targetId && rule.action === seeded.action)).toEqual([seeded]);
    }
  });

  it('seeds every rule the fixture lists, so the contract promises no rule the database lacks', () => {
    for (const listed of rules) {
      expect(seeds.rules.get(ruleKey(listed.targetId, listed.action))).toEqual(listed);
    }
    expect(rules).toHaveLength(seeds.rules.size);
  });

  it('opens Parceiros as 20261217120000 seeds it: view to every member, a space to each section\'s function, moderate to Moderador', () => {
    const roleIds = (targetId: string, action: string): string[] | undefined => seeds.rules.get(ruleKey(targetId, action))?.rule.roleIds;
    expect(seeds.rules.get(ruleKey('parceiros', 'view'))?.rule.levelAndPlan).toEqual({ minLevelId: 'novato', minPlanId: 'basic' });
    expect(roleIds('parceiros', 'moderate')).toEqual(['00000000-0000-4000-8000-000000000302']);
    expect(roleIds('parceiros.oficiais', 'create-space')).toEqual(['00000000-0000-4000-8000-000000000304']);
    expect(roleIds('parceiros.empreendedores', 'create-space')).toEqual(['00000000-0000-4000-8000-000000000305']);
    expect(roleIds('parceiros.criadores', 'create-space')).toEqual(['00000000-0000-4000-8000-000000000306']);
  });

  it('gives Biblioteca its four actions as 20261228120000 sets, create-content to Professor and moderate to Moderador, and opens it to every member as 20261229190000 seeds', () => {
    const actions = ['view', 'participate', 'create-content', 'moderate'];
    expect(catalog.areas.find((area) => area.id === 'biblioteca')?.actions).toEqual(actions);
    expect(catalog.pages.find((page) => page.id === 'biblioteca')?.actions).toEqual(actions);
    expect(seeds.rules.get(ruleKey('biblioteca', 'create-content'))?.rule).toEqual({ levelAndPlan: null, roleIds: ['00000000-0000-4000-8000-000000000307'] });
    expect(seeds.rules.get(ruleKey('biblioteca', 'moderate'))?.rule).toEqual({ levelAndPlan: null, roleIds: ['00000000-0000-4000-8000-000000000302'] });
    for (const action of ['view', 'participate']) {
      expect(seeds.rules.get(ruleKey('biblioteca', action))?.rule).toEqual({ levelAndPlan: { minLevelId: 'novato', minPlanId: 'basic' }, roleIds: [] });
    }
  });

  it('seeds no moderate rule for Diários, so only admins moderate', () => {
    expect(seeds.rules.has(ruleKey('diarios', 'moderate'))).toBe(false);
    expect(rules.some((rule) => rule.targetId === 'diarios' && rule.action === 'moderate')).toBe(false);
  });
});
