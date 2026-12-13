import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import catalogFixture from '../../contracts/access/v1/catalog.default.json';
import rulesFixture from '../../contracts/access/v1/rules.default.json';

/**
 * contracts/access/v1 is og-lab-fe's copy of the access catalogue and its
 * default rules. Only GET /access/me serves part of it so far, so this test keeps it honest against
 * the database instead: replaying the migrations' top-level seeds must give
 * the catalogue in catalog.default.json, and every seeded rule must appear in
 * rules.default.json as the migrations set it.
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

const CATALOGUE_WRITE = /^(?:insert into|update|delete from)\s+public\.access_(?:areas|pages|levels|plans|rules|rule_roles)\b/;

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
    // `on conflict do nothing` keeps an earlier rule, as a replay must.
    const ruleRow = /\('([^']+)', '([^']+)', (null|'[^']+'), (null|'[^']+')\)/g;
    for (const [, targetId = '', action = '', level = '', plan = ''] of statement.matchAll(ruleRow)) {
      const key = ruleKey(targetId, action);
      if (seeds.rules.has(key)) {
        continue;
      }
      const minLevelId = nullable(level);
      const minPlanId = nullable(plan);
      const levelAndPlan = minLevelId === null || minPlanId === null ? null : { minLevelId, minPlanId };
      seeds.rules.set(key, { targetId, action, rule: { levelAndPlan, roleIds: [] } });
    }
    return true;
  }
  if (statement.startsWith('insert into public.access_rule_roles (target_id, action, role_id) values')) {
    for (const [, targetId = '', action = '', roleId = ''] of statement.matchAll(/\('([^']+)', '([^']+)', '([^']+)'\)/g)) {
      seeds.rules.get(ruleKey(targetId, action))?.rule.roleIds.push(roleId);
    }
    return true;
  }
  // A rule seeded only where the function still exists: the seeds have it.
  const ruleOfRole =
    /^insert into public\.access_(rules|rule_roles) \(target_id, action, [a-z_, ]+\)\s+select '([^']+)', '([^']+)', (?:null, null|id)\s+from public\.roles\s+where id = '([^']+)'$/.exec(statement);
  if (ruleOfRole) {
    const [, table, targetId = '', action = '', roleId = ''] = ruleOfRole;
    const key = ruleKey(targetId, action);
    if (table === 'rules') {
      seeds.rules.set(key, { targetId, action, rule: { levelAndPlan: null, roleIds: [] } });
      return true;
    }
    const rule = seeds.rules.get(key)?.rule;
    rule?.roleIds.push(roleId);
    return rule !== undefined;
  }
  const roleRemoval = /^delete from public\.access_rule_roles\s+where target_id = '([^']+)'\s+and action = '([^']+)'\s+and role_id = '([^']+)'$/.exec(statement);
  if (roleRemoval) {
    const [, targetId = '', action = '', roleId = ''] = roleRemoval;
    const key = ruleKey(targetId, action);
    const rule = seeds.rules.get(key)?.rule;
    if (rule === undefined || !rule.roleIds.includes(roleId)) {
      return false;
    }
    rule.roleIds = rule.roleIds.filter((id) => id !== roleId);
    // access_rule_roles_drop_empty_rule removes a rule left allowing no one.
    if (rule.levelAndPlan === null && rule.roleIds.length === 0) {
      seeds.rules.delete(key);
    }
    return true;
  }
  return false;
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

  it('lets Mestre schedule live classes, as 20261213150000 sets, and nobody create courses', () => {
    expect(catalog.pages.find((page) => page.id === 'academia.aula-ao-vivo')?.actions).toEqual(['view', 'create-content']);
    expect(seeds.rules.get(ruleKey('academia.aula-ao-vivo', 'create-content'))?.rule).toEqual({
      levelAndPlan: null,
      roleIds: ['00000000-0000-4000-8000-000000000301'],
    });
    expect(seeds.rules.has(ruleKey('academia', 'create-content'))).toBe(false);
  });

  it('seeds no moderate rule for Diários, so only admins moderate', () => {
    expect(seeds.rules.has(ruleKey('diarios', 'moderate'))).toBe(false);
    expect(rules.some((rule) => rule.targetId === 'diarios' && rule.action === 'moderate')).toBe(false);
  });
});
