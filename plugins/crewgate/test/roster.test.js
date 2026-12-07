'use strict';
// The roster: one table (global "roles") read through config.load and roster.js; a project's roles override single fields.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./helpers');
const u = require('./workflow-util');

h.setupHome();
const config = require('../lib/core/config');
const paths = require('../lib/core/paths');
const roster = require('../lib/core/roster');

function setGlobal(obj) {
  fs.mkdirSync(path.dirname(paths.configFile()), { recursive: true });
  fs.writeFileSync(paths.configFile(), JSON.stringify({ version: 1, ...obj }));
}
const fakeEngines = (script) => ({ fake: { command: process.execPath, args: [script] }, other: { command: process.execPath, args: [script] } });

test('build: per field the last layer wins, engines is an ordered list, a bad project field counts as unset, own keys stay', () => {
  const defaults = { worker: { engine: 'claude', model: 'sonnet', agent: 'crew-worker' }, reviewer: { engine: 'claude', model: 'sonnet', agent: 'crew-reviewer' } };
  const { roles, sources } = roster.build({
    defaults,
    global: { reviewer: { engines: ['codex', 'grok'], model: 'opus' }, worker: { model: 'haiku' } },
    project: { reviewer: { model: 'sonnet', note: 'mine' }, worker: { engine: 'gemini', model: 'x' } },
    reviewDefault: () => ({ engine: 'codex' }),
    projectBad: (p) => p === 'roles.worker.engine',
  });
  assert.deepEqual([roles.reviewer.engine, roles.reviewer.engines, roles.reviewer.model, roles.reviewer.note], ['codex', ['codex', 'grok'], 'sonnet', 'mine']);
  assert.deepEqual([sources.reviewer.engine, sources.reviewer.model], ['global', 'project']);
  assert.deepEqual([roles.worker.engine, roles.worker.model, sources.worker.engine], ['claude', 'x', 'default']);
});

test('build: the review default applies only when neither file names an engine', () => {
  const defaults = { reviewer: { engine: 'claude' }, worker: { engine: 'claude' } };
  let calls = 0;
  const { roles, sources } = roster.build({ defaults, global: null, project: null, reviewDefault: () => { calls++; return { engine: 'codex' }; } });
  assert.deepEqual([roles.reviewer.engine, sources.reviewer.engine, roles.worker.engine, calls], ['codex', 'default', 'claude', 1]);
});

test('pick: a cooling engine is skipped for the next one; all cooling falls back to claude, or the first with fallback none', () => {
  const cfg = { roles: { reviewer: { engine: 'a', engines: ['a', 'b'] }, refuter: { engine: 'a', engines: ['a'], fallback: 'none' } } };
  assert.equal(roster.engineOf(cfg, 'reviewer'), 'a');
  assert.deepEqual(roster.pick(cfg, 'reviewer', { cooling: (e) => e === 'a' }), { engine: 'b', chain: ['a', 'b'], skipped: ['a'] });
  assert.equal(roster.engineOf(cfg, 'reviewer', { cooling: () => true }), 'claude');
  assert.equal(roster.engineOf(cfg, 'refuter', { cooling: () => true }), 'a');
  assert.equal(roster.engineOf({ roles: {} }, 'worker'), 'claude');
});

test('config.load: a project without roles follows the global roster; a project field overrides only that field', () => {
  const scratch = h.tmpDir();
  setGlobal({ engines: fakeEngines(path.join(scratch, 'x.js')), roles: { reviewer: { engines: ['fake', 'other'], model: 'opus' }, worker: { model: 'haiku' } } });
  const repo = h.makeRepo();
  let r = config.load(repo);
  assert.deepEqual([r.config.roles.reviewer.engine, r.config.roles.reviewer.engines, r.config.roles.reviewer.model, r.config.roles.worker.model], ['fake', ['fake', 'other'], 'opus', 'haiku']);
  assert.deepEqual(r.roleEngines.reviewer, { engine: 'fake', source: 'global' });
  fs.mkdirSync(path.join(repo, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.claude', 'crew.json'), JSON.stringify({ version: 1, roles: { reviewer: { model: 'sonnet' }, refuter: { engine: 'claude' } } }));
  r = config.load(repo);
  assert.deepEqual([r.config.roles.reviewer.engine, r.config.roles.reviewer.model, r.roleSources.reviewer.model], ['fake', 'sonnet', 'project']);
  assert.deepEqual(r.roleEngines.refuter, { engine: 'claude', source: 'project' });
});

test('config: an unknown engine in a roles.*.engines list is an error and the role keeps the layer below', () => {
  const scratch = h.tmpDir();
  setGlobal({ engines: fakeEngines(path.join(scratch, 'x.js')), roles: { reviewer: { engine: 'fake' } } });
  const repo = h.makeRepo();
  fs.mkdirSync(path.join(repo, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.claude', 'crew.json'), JSON.stringify({ version: 1, roles: { reviewer: { engines: ['nope'] } } }));
  const r = config.load(repo);
  assert.ok(r.errors.some((e) => e.path === 'roles.reviewer.engines'), JSON.stringify(r.errors));
  assert.equal(r.config.roles.reviewer.engine, 'fake');
  assert.equal(r.config.roles.reviewer.engines, undefined);
  assert.equal(roster.engineOf(r.config, 'reviewer'), 'fake');
});

test('crew roles --json: chain, sources, and an engine on no role (gemini) is listed as not used', () => {
  const scratch = h.tmpDir();
  setGlobal({ engines: { ...fakeEngines(path.join(scratch, 'x.js')), gemini: { command: 'gemini-not-installed-xyz', args: [] } }, roles: { refuter: { engines: ['other', 'fake'] } } });
  const repo = u.initRepo();
  const r = u.crewJson(['roles', '--json'], repo);
  assert.equal(r.code, 0, r.err);
  const ref = r.data.roles.find((x) => x.role === 'refuter');
  assert.deepEqual([ref.engines, ref.engine, ref.sources.engine], [['other', 'fake'], 'other', 'global']);
  const gem = r.data.engines.find((e) => e.name === 'gemini');
  assert.deepEqual([gem.defined, gem.found, gem.used_by], [true, false, []]);
  const text = h.crew(['roles'], repo);
  assert.equal(text.code, 0);
  assert.match(text.out, /refuter\s+engines: other → fake → claude \(fallback\)/);
});

test('crew review run takes the reviewer engine from the global roster when the project names none', () => {
  const scratch = h.tmpDir();
  const script = u.writeFile(scratch, 'fake.js', "let i='';process.stdin.on('data',d=>i+=d);process.stdin.on('end',()=>{require('fs').writeFileSync(process.argv[2],'ran');console.log('[]');});");
  const marker = path.join(scratch, 'ran.txt');
  setGlobal({ engines: { fake: { command: process.execPath, args: [script, marker] } }, roles: { reviewer: { engine: 'fake' }, refuter: { engine: 'fake' } } });
  const repo = u.initRepo();
  const base = h.git(repo, 'rev-parse', '--abbrev-ref', 'HEAD');
  h.git(repo, 'add', '.');
  h.git(repo, 'commit', '-q', '-m', 'init');
  h.git(repo, 'checkout', '-q', '-b', 'feat/r');
  u.writeFile(repo, 'src/x.js', 'module.exports = 2;\n');
  h.git(repo, 'add', '.');
  h.git(repo, 'commit', '-q', '-m', 'w');
  h.git(repo, 'checkout', '-q', base);
  u.patchCfg(repo, (c) => { for (const k of ['reviewer', 'refuter']) delete c.roles[k].engine; });
  const t = u.createTask(repo, { branch: 'feat/r' });
  const r = u.crewJson(['review', 'run', t.id], repo);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.data.engine, 'fake');
  assert.ok(fs.existsSync(marker));
});
