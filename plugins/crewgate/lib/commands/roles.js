'use strict';

// `crew roles`: the roster (lib/core/roster.js) as it applies here: each role's engines in order, model, agent, fallback,
// and where each value comes from (built-in default, the global table, or this project's override), plus the proposals
// from the owner's habit (lib/core/prefs.js). `show` is read-only. `accept <role> <engine> --quote "..."` writes the global
// roster only when the quote is in the owner's prompt of this turn; `decline <role> <engine>` drops a proposal.
const { parse } = require('../core/args');
const config = require('../core/config');
const roster = require('../core/roster');
const cooldown = require('../core/cooldown');
const exec = require('../core/exec');
const prefs = require('../core/prefs');
const gates = require('../core/gates');
const events = require('../core/events');
const { clean } = require('../core/redact');
const { CrewError } = require('../core/errors');

const SPECS = {
  show: { positionals: [], options: {} },
  accept: { positionals: [{ name: 'role' }, { name: 'engine' }], options: { '--quote': { dest: 'quote' } } },
  decline: { positionals: [{ name: 'role' }, { name: 'engine' }], options: {} },
};
const tiers = require('../core/tiers');
const ORDER = ['orchestrator', 'worker', 'reviewer', 'refuter'];

// -> { roles: [{ role, engines, engine, model, agent, fallback, sources }], engines: [{ name, defined, found, used_by }] }
function collect(loaded, deps = {}) {
  const cfg = loaded.config;
  const sources = loaded.roleSources || {};
  const names = [...ORDER.filter((r) => cfg.roles[r]), ...Object.keys(cfg.roles).filter((r) => !ORDER.includes(r)).sort()];
  const roles = names.map((role) => {
    const r = cfg.roles[role] || {};
    return { role, engines: roster.chainOf(cfg, role), engine: roster.engineOf(cfg, role, { cooling: deps.cooling || ((n) => cooldown.cooling(n)) }), model: r.model || '', agent: r.agent || '', fallback: r.fallback || '', sources: sources[role] || {} };
  });
  const defined = config.globalEngines();
  const known = deps.known || Object.keys(require('../features/knownengines').KNOWN);
  const resolve = deps.resolve || ((cmd) => !!exec.resolveCommand(cmd));
  const rows = tiers.table(cfg, deps);
  const engines = [...new Set([...Object.keys(defined), ...known])].sort().map((name) => {
    const e = defined[name];
    const usedBy = roles.filter((r) => r.engines.includes(name)).map((r) => r.role);
    usedBy.push(...rows.filter((r) => r.chain.includes(name)).map((r) => r.tier));
    let found = false;
    try { found = !!(e && e.command && resolve(e.command)); } catch { found = false; }
    const cool = cooldown.entry(name);
    return { name, defined: !!(e && e.command), found, used_by: usedBy, ...(cool ? { cooling_until: cool.until } : {}) };
  });
  return { roles, engines, ...(rows.length ? { tiers: rows } : {}), proposals: prefs.proposals(cfg) };
}

// One proposal in plain words, for the orchestrator to put to the owner as it is.
const proposalLines = (t, list) => (list || []).map((x) => t('roles.proposal', { role: x.role, engine: x.engine, count: x.count, current: x.current }));

// The role must exist on the roster, the engine be claude or one defined in the global config.
function checkPair(cfg, role, engine) {
  if (!cfg.roles || !cfg.roles[role]) throw new CrewError('roles.err.role', { role });
  if (engine !== 'claude' && !(config.globalEngines()[engine] || {}).command) throw new CrewError('roles.err.engine', { engine });
}

function accept(ctx, a) {
  const loaded = ctx.config();
  checkPair(loaded.config, a.role, a.engine);
  const proj = ctx.requireProject();
  const session = gates.currentSession();
  const opts = require('../hooks/session').answerOptions(proj.id, session, a.quote);
  if (!a.quote || !gates.quoteInTurn({ session, ts: new Date().toISOString() }, session, opts)) throw new CrewError('roles.err.quote', { role: a.role, engine: a.engine });
  const cur = ((config.loadGlobal().config.roles || {})[a.role]) || {};
  const list = Array.isArray(cur.engines) && cur.engines.length ? [a.engine, ...cur.engines.filter((e) => e !== a.engine)] : null;
  config.saveGlobal({ roles: { [a.role]: { engine: a.engine, ...(list ? { engines: list } : {}) } } });
  prefs.settle(a.role);
  const quote = clean(String(a.quote).replace(/\s+/g, ' ').trim(), 200);
  events.append(proj.id, { type: 'roles.accepted', src: 'cli', data: { role: a.role, engine: a.engine, quote } });
  const pinned = (loaded.roleSources || {})[a.role] && loaded.roleSources[a.role].engine === 'project';
  ctx.emit({ role: a.role, engine: a.engine, engines: list || [a.engine], file: require('../core/paths').configFile(), project_pins: !!pinned }, [
    ctx.t('roles.accepted', { role: a.role, engine: a.engine, file: require('../core/paths').configFile() }),
    ...(pinned ? [ctx.t('roles.pinnedHere', { role: a.role })] : []),
  ]);
  return 0;
}

function decline(ctx, a) {
  checkPair(ctx.config().config, a.role, a.engine);
  prefs.decline(a.role, a.engine);
  ctx.emit({ role: a.role, engine: a.engine, declined: true }, ctx.t('roles.declined', { role: a.role, engine: a.engine }));
  return 0;
}

function run(argv, ctx) {
  const action = argv[0] && !argv[0].startsWith('-') ? argv[0] : 'show';
  const rest = action === argv[0] ? argv.slice(1) : argv;
  if (action === 'accept') return accept(ctx, parse(rest, SPECS.accept));
  if (action === 'decline') return decline(ctx, parse(rest, SPECS.decline));
  if (action !== 'show') return ctx.usageError ? ctx.usageError(action) : 2;
  parse(rest, SPECS.show);
  const loaded = ctx.config();
  const data = collect(loaded);
  const src = (s) => ctx.t(`roles.src.${s || 'default'}`);
  const L = [ctx.t('roles.title', { file: config.loadGlobal().file })];
  for (const r of data.roles) {
    const chain = r.engines.join(' → ') + (r.fallback !== 'none' && !r.engines.includes('claude') && r.role !== 'orchestrator' ? ` → claude (${ctx.t('roles.fallback')})` : '');
    L.push(ctx.t('roles.line', { role: r.role.padEnd(12), chain, model: r.model || '-', agent: r.agent || '-', from: src(r.sources.engine) }));
  }
  for (const row of data.tiers || []) L.push('  ' + tiers.line(row));
  L.push(ctx.t('roles.enginesTitle'));
  for (const e of data.engines) {
    const state = !e.defined ? ctx.t('roles.engine.undefined') : !e.found ? ctx.t('roles.engine.notFound') : ctx.t('roles.engine.ok');
    const use = e.used_by.length ? ctx.t('roles.engine.usedBy', { roles: e.used_by.join(', ') }) : ctx.t('roles.engine.unused');
    const cool = e.cooling_until ? ctx.t('roles.engine.cooling', { until: new Date(e.cooling_until).toISOString() }) : '';
    L.push(ctx.t('roles.engine.line', { name: e.name, state: state + cool, use }));
  }
  if (data.proposals.length) L.push(ctx.t('roles.proposalsTitle'), ...proposalLines(ctx.t, data.proposals));
  ctx.emit(data, L);
  return 0;
}

module.exports = {
  name: 'roles',
  requiresAction: false,
  summary: { en: 'The roster: which engine and model each role uses', 'zh-TW': '排班表：每個角色用哪個引擎與模型' },
  usage: {
    en: '  crew roles [show] [--json]   (the table is "roles" in the global config, a project\'s .claude/crew.json may override single fields)\n  crew roles accept <role> <engine> --quote "<the owner\'s words>"   (writes the roster; only with the owner\'s yes in this turn)\n  crew roles decline <role> <engine>',
    'zh-TW': '  crew roles [show] [--json]   （排班表是全域設定的 "roles"，專案的 .claude/crew.json 可以覆寫個別欄位）\n  crew roles accept <角色> <引擎> --quote "<主人的原話>"   （寫入排班表；只有主人在這一回合說好才行）\n  crew roles decline <角色> <引擎>',
  },
  run,
  collect,
  proposalLines,
};
