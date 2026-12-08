'use strict';

// The owner's habit of changing a role's engine. Each time a review runs with an engine other than the roster's
// (`--engine`, `--refuter-engine`), the change is noted. When the last THRESHOLD changes of a role all name the same
// engine, that is a proposal: "make <engine> the default for <role>?". A proposal changes nothing: only
// `crew roles accept <role> <engine> --quote "<the owner's words>"` writes the roster, and only when the words are in the
// owner's prompt of this turn. `crew roles decline` drops a proposal until THRESHOLD new changes ask again.
// State: ~/.crewgate/role-prefs.json { overrides: [{ role, engine, from, t, project }], declined: { "<role>:<engine>": t } }
// (global, as the roster is).
const fs = require('fs');
const path = require('path');
const paths = require('./paths');
const roster = require('./roster');

const THRESHOLD = 3;
const KEEP = 60;

const file = () => path.join(paths.home(), 'role-prefs.json');

function readAll() {
  try {
    const o = JSON.parse(fs.readFileSync(file(), 'utf8'));
    return {
      overrides: Array.isArray(o.overrides) ? o.overrides.filter((x) => x && typeof x.role === 'string' && typeof x.engine === 'string') : [],
      declined: o.declined && typeof o.declined === 'object' && !Array.isArray(o.declined) ? o.declined : {},
    };
  } catch { return { overrides: [], declined: {} }; }
}

function writeAll(o) {
  try {
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    const tmp = `${file()}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(o, null, 2));
    fs.renameSync(tmp, file());
    return true;
  } catch { return false; }
}

// The proposals for a loaded config: [{ role, engine, count, current }]. A role's last THRESHOLD changes (after a decline
// of that engine, only the later ones) all name `engine`, and the roster does not already start with it.
function proposals(cfg, data = readAll()) {
  const out = [];
  const roles = [...new Set(data.overrides.map((x) => x.role))];
  for (const role of roles) {
    const mine = data.overrides.filter((x) => x.role === role);
    const last = mine.slice(-THRESHOLD);
    if (last.length < THRESHOLD) continue;
    const engine = last[0].engine;
    if (!last.every((x) => x.engine === engine)) continue;
    const current = roster.chainOf(cfg, role)[0];
    if (engine === current) continue;
    const d = data.declined[`${role}:${engine}`];
    if (Number.isFinite(d) && last.some((x) => !(x.t > d))) continue;
    let count = 0;
    for (let i = mine.length - 1; i >= 0 && mine[i].engine === engine && !(Number.isFinite(d) && !(mine[i].t > d)); i--) count++;
    out.push({ role, engine, count, current });
  }
  return out;
}

// Notes a run whose engine differs from the roster's. -> the proposal for that role now, or null.
function noteOverride(cfg, { role, engine, project }, now = Date.now()) {
  const from = roster.chainOf(cfg, role)[0];
  if (!engine || engine === from) return null;
  const data = readAll();
  data.overrides.push({ role, engine, from, t: now, ...(project ? { project } : {}) });
  data.overrides = data.overrides.slice(-KEEP);
  writeAll(data);
  return proposals(cfg, data).find((p) => p.role === role) || null;
}

function decline(role, engine, now = Date.now()) {
  const data = readAll();
  data.declined[`${role}:${engine}`] = now;
  writeAll(data);
}

// After an accept: the role's notes are spent.
function settle(role) {
  const data = readAll();
  data.overrides = data.overrides.filter((x) => x.role !== role);
  writeAll(data);
}

module.exports = { THRESHOLD, file, readAll, proposals, noteOverride, decline, settle };
