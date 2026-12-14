'use strict';

// Routing is opt-in and global, like the commands it may start. Never trust a
// project's "tiers" or "engines". Task files store a level, not an executable.
const config = require('./config');
const cooldown = require('./cooldown');
const roster = require('./roster');
const { resolveCommand } = require('./exec');

const LEVELS = config.WORKER_TIERS;
const SIZES = { small: 'light', medium: 'standard', large: 'deep' };
const enabled = (g) => LEVELS.some((k) => Array.isArray(g.tiers?.[k]?.engines) && g.tiers[k].engines.length);

function initial(role, size, tier, global = config.loadGlobal().config) {
  if (role !== 'worker' || !enabled(global)) return {};
  return { tier: tier || SIZES[size || 'medium'], tier_reason: tier ? 'override' : size || 'medium' };
}

// Called under the task file lock. Count only send-backs since the last promotion.
function promote(task, reason) {
  const index = LEVELS.indexOf(task.tier);
  if (index < 0 || index === LEVELS.length - 1 || !enabled(config.loadGlobal().config)) return null;
  if (reason === 'two-send-backs') {
    task.tier_returns = (task.tier_returns || 0) + 1;
    if (task.tier_returns < 2) return null;
  }
  const from = task.tier;
  task.tier = LEVELS[index + 1];
  task.tier_reason = reason;
  task.tier_returns = 0;
  return { from, to: task.tier, reason };
}

function resolve(cfg, tier, explicit, global, deps = {}) {
  if (!LEVELS.includes(tier)) return null;
  global = global || config.loadGlobal().config;
  if (!enabled(global)) return null;
  const order = global.tiers[tier]?.engines;
  const chain = explicit ? [explicit] : order?.length ? order : roster.chainOf(cfg, 'worker');
  const skipped = [];
  for (const engine of chain) {
    const claude = engine === 'claude';
    const def = global.engines?.[engine];
    if (!explicit && !claude) {
      const why = !def?.worker ? 'no-worker' : !(deps.resolve || resolveCommand)(def.command) ? 'missing'
        : engine === 'gemini' && require('./gemini').authHint() === 'missing' ? 'no-auth'
        : (deps.cooling || cooldown.cooling)(engine) ? 'cooling' : '';
      if (why) { skipped.push({ engine, why }); continue; }
    }
    const row = (claude ? global.claude_tiers : def?.tiers)?.[tier];
    const model = claude || def?.worker?.model_args?.length ? row?.model || '' : '';
    const effort = claude || def?.worker?.effort_args?.length ? row?.effort || '' : '';
    return { tier, engine, model, effort, chain, skipped };
  }
  return { tier, engine: null, model: '', effort: '', chain, skipped };
}

function table(cfg, deps) {
  const g = config.loadGlobal().config;
  return LEVELS.map((k) => resolve(cfg, k, '', g, deps)).filter(Boolean);
}

function line(r) {
  const skipped = r.skipped.map((s) => s.engine + ' (' + s.why + ')').join(', ');
  return [r.tier, r.engine || '—', r.model || '—', r.effort || '—', skipped].filter(Boolean).join(' / ');
}

module.exports = { LEVELS, SIZES, initial, promote, resolve, table, line };
