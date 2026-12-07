'use strict';

// The roster: which engine (and in which order of standby engines), model, agent and fallback each role uses. It is one
// table with one reader. config.load() builds cfg.roles from it, so every place that reads cfg.roles reads the roster;
// engineOf() and chainOf() are the way to ask which engine a role uses.
//
// The table lives in the global config (~/.crewgate/config.json, key "roles"): change a model there and every project
// follows. A project's .claude/crew.json "roles" still works, as an override of single fields for that project (older
// projects have one). Per field, the last layer that sets it wins:
//   built-in defaults -> review default (codex for reviewer and refuter when the global config sets it up) -> global -> project.
// engines: an ordered list, the first is the engine in use and the rest stand by (a cooling engine is skipped, see
// cooldown.js). A layer that sets `engine` alone sets a list of one. `claude` is the subagent of the session.
// Nothing here reads a file: config.js passes the layers in (no cycle with config.js).

const FIELDS = ['model', 'agent', 'fallback'];
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const names = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()) : []);

// A layer's chain for one role, or null when the layer does not say. bad(path) -> true for a field that failed validation.
function chainIn(r, bad, prefix) {
  if (!isObj(r)) return null;
  const list = names(r.engines);
  if (list.length && !bad(`${prefix}.engines`)) return list;
  if (typeof r.engine === 'string' && r.engine.trim() && !bad(`${prefix}.engine`)) return [r.engine.trim()];
  return null;
}

// build({ defaults, global, project, reviewDefault, reviewRoles, projectBad }) -> { roles, sources }
//   defaults: built-in roles; global / project: the "roles" objects of the two files (or null);
//   reviewDefault(): { engine } for the review roles when neither file names one (called at most once);
//   projectBad(path): a project field that failed validation counts as not set.
function build({ defaults, global, project, reviewDefault, reviewRoles = ['reviewer', 'refuter'], projectBad = () => false }) {
  const g = isObj(global) ? global : {};
  const p = isObj(project) ? project : {};
  const roles = {};
  const sources = {};
  let rd = null;
  for (const role of new Set([...Object.keys(defaults || {}), ...Object.keys(g), ...Object.keys(p)])) {
    const d = isObj(defaults[role]) ? defaults[role] : {};
    const gr = isObj(g[role]) ? g[role] : null;
    const pr = isObj(p[role]) ? p[role] : null;
    const out = { ...d, ...(gr || {}), ...(pr || {}) };
    const src = {};
    for (const k of FIELDS) {
      let v = d[k];
      if (v !== undefined) src[k] = 'default';
      if (gr && typeof gr[k] === 'string' && gr[k]) { v = gr[k]; src[k] = 'global'; }
      if (pr && typeof pr[k] === 'string' && pr[k] && !projectBad(`roles.${role}.${k}`)) { v = pr[k]; src[k] = 'project'; }
      if (v === undefined) delete out[k]; else out[k] = v;
    }
    let chain = chainIn(pr, projectBad, `roles.${role}`);
    let from = 'project';
    if (!chain) { chain = chainIn(gr, () => false, `roles.${role}`); from = 'global'; }
    if (!chain && reviewRoles.includes(role) && reviewDefault) {
      if (!rd) rd = reviewDefault();
      chain = [rd.engine];
      from = 'default';
    }
    if (!chain) { chain = [typeof d.engine === 'string' ? d.engine : 'claude']; from = 'default'; }
    // a role no layer gives an engine keeps none (as before the roster); readers take it as claude
    if (from === 'default' && typeof d.engine !== 'string' && !reviewRoles.includes(role)) delete out.engine; else out.engine = chain[0];
    // a list of one stays in the old shape (engine alone); a bad list from a layer never survives the spread above
    if (chain.length > 1) out.engines = chain; else delete out.engines;
    src.engine = from;
    roles[role] = out;
    sources[role] = src;
  }
  return { roles, sources };
}

// The ordered engines of a role in a loaded config.
function chainOf(cfg, role) {
  const r = cfg && isObj(cfg.roles) && isObj(cfg.roles[role]) ? cfg.roles[role] : {};
  const list = names(r.engines);
  if (list.length) return list;
  return [typeof r.engine === 'string' && r.engine ? r.engine : 'claude'];
}

// The engine a role uses now: the first of its chain that is not cooling (opts.cooling(name) -> true while it cools).
// When every engine of the chain cools: claude when the role may fall back to it, else the first one (it will fail and say why).
// -> { engine, chain, skipped: [name] }
function pick(cfg, role, opts = {}) {
  const chain = chainOf(cfg, role);
  const cooling = typeof opts.cooling === 'function' ? opts.cooling : () => false;
  const skipped = [];
  for (const e of chain) {
    if (e !== 'claude' && cooling(e)) { skipped.push(e); continue; }
    return { engine: e, chain, skipped };
  }
  const r = cfg && isObj(cfg.roles) && isObj(cfg.roles[role]) ? cfg.roles[role] : {};
  return { engine: r.fallback === 'none' ? chain[0] : 'claude', chain, skipped };
}

const engineOf = (cfg, role, opts) => pick(cfg, role, opts).engine;

module.exports = { build, chainOf, pick, engineOf, FIELDS };
