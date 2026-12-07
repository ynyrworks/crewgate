'use strict';

// `crew roles`: the roster (lib/core/roster.js) as it applies here: each role's engines in order, model, agent, fallback,
// and where each value comes from (built-in default, the global table, or this project's override). Read-only.
const { parse } = require('../core/args');
const config = require('../core/config');
const roster = require('../core/roster');
const cooldown = require('../core/cooldown');
const exec = require('../core/exec');

const SPECS = { show: { positionals: [], options: {} } };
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
  const engines = [...new Set([...Object.keys(defined), ...known])].sort().map((name) => {
    const e = defined[name];
    const usedBy = roles.filter((r) => r.engines.includes(name)).map((r) => r.role);
    let found = false;
    try { found = !!(e && e.command && resolve(e.command)); } catch { found = false; }
    const cool = cooldown.entry(name);
    return { name, defined: !!(e && e.command), found, used_by: usedBy, ...(cool ? { cooling_until: cool.until } : {}) };
  });
  return { roles, engines };
}

function run(argv, ctx) {
  const action = argv[0] && !argv[0].startsWith('-') ? argv[0] : 'show';
  const rest = action === argv[0] ? argv.slice(1) : argv;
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
  L.push(ctx.t('roles.enginesTitle'));
  for (const e of data.engines) {
    const state = !e.defined ? ctx.t('roles.engine.undefined') : !e.found ? ctx.t('roles.engine.notFound') : ctx.t('roles.engine.ok');
    const use = e.used_by.length ? ctx.t('roles.engine.usedBy', { roles: e.used_by.join(', ') }) : ctx.t('roles.engine.unused');
    const cool = e.cooling_until ? ctx.t('roles.engine.cooling', { until: new Date(e.cooling_until).toISOString() }) : '';
    L.push(ctx.t('roles.engine.line', { name: e.name, state: state + cool, use }));
  }
  ctx.emit(data, L);
  return 0;
}

module.exports = {
  name: 'roles',
  requiresAction: false,
  summary: { en: 'The roster: which engine and model each role uses', 'zh-TW': '排班表：每個角色用哪個引擎與模型' },
  usage: {
    en: '  crew roles [show] [--json]   (read-only; the table is "roles" in the global config, a project\'s .claude/crew.json may override single fields)',
    'zh-TW': '  crew roles [show] [--json]   （唯讀；排班表是全域設定的 "roles"，專案的 .claude/crew.json 可以覆寫個別欄位）',
  },
  run,
  collect,
};
