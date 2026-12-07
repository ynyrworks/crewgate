'use strict';
// The owner's habit of changing a role's engine becomes a proposal; only the owner's own yes (a quote from this turn's
// prompt) writes the roster.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./helpers');
const H = require('./hooks-helpers');
const u = require('./workflow-util');

h.setupHome();
const paths = require('../lib/core/paths');
const config = require('../lib/core/config');
const events = require('../lib/core/events');
const prefs = require('../lib/core/prefs');
const { orchestratorCrew } = require('../lib/hooks/agentlimits');

const CFG = { roles: { reviewer: { engine: 'a' }, refuter: { engine: 'claude' } } };
const T0 = 1000;
const note = (engine, i, role = 'reviewer') => prefs.noteOverride(CFG, { role, engine }, T0 + i);

function setGlobal(extra = {}) {
  const scratch = h.tmpDir();
  const script = u.writeFile(scratch, 'fake.js', "let i='';process.stdin.on('data',d=>i+=d);process.stdin.on('end',()=>console.log('[]'));");
  const eng = { command: process.execPath, args: [script] };
  fs.mkdirSync(path.dirname(paths.configFile()), { recursive: true });
  fs.writeFileSync(paths.configFile(), JSON.stringify({ version: 1, engines: { a: eng, b: eng }, roles: { reviewer: { engine: 'a' } }, ...extra }));
}
const globalRaw = () => JSON.parse(fs.readFileSync(paths.configFile(), 'utf8'));

test('proposals: three changes of a role in a row to one engine; mixed changes, the roster engine or a decline make none', () => {
  fs.rmSync(prefs.file(), { force: true });
  assert.equal(note('b', 1), null);
  assert.equal(note('b', 2), null);
  assert.deepEqual(note('b', 3), { role: 'reviewer', engine: 'b', count: 3, current: 'a' });
  assert.equal(note('a', 4), null, 'the roster engine itself is no change');
  assert.equal(prefs.proposals(CFG).length, 1);
  note('claude', 5);
  assert.deepEqual(prefs.proposals(CFG), [], 'the last three differ');
  // the roster already starts with it
  fs.rmSync(prefs.file(), { force: true });
  for (let i = 0; i < 3; i++) note('b', i);
  assert.deepEqual(prefs.proposals({ roles: { reviewer: { engine: 'b' } } }), []);
  // a decline holds until three newer changes
  prefs.decline('reviewer', 'b', T0 + 10);
  assert.deepEqual(prefs.proposals(CFG), []);
  note('b', 11);
  note('b', 12);
  assert.deepEqual(prefs.proposals(CFG), []);
  assert.equal(note('b', 13).count, 3);
});

test('crew review run --engine b three times: the third run proposes in plain words; the roster is not touched', () => {
  h.setupHome();
  setGlobal();
  const before = fs.readFileSync(paths.configFile(), 'utf8');
  const repo = u.initRepo();
  const base = h.git(repo, 'rev-parse', '--abbrev-ref', 'HEAD');
  h.git(repo, 'add', '.');
  h.git(repo, 'commit', '-q', '-m', 'init');
  h.git(repo, 'checkout', '-q', '-b', 'feat/p');
  u.writeFile(repo, 'src/x.js', 'module.exports = 4;\n');
  h.git(repo, 'add', '.');
  h.git(repo, 'commit', '-q', '-m', 'w');
  h.git(repo, 'checkout', '-q', base);
  u.patchCfg(repo, (c) => { for (const k of ['reviewer', 'refuter']) delete c.roles[k].engine; });
  const t = u.createTask(repo, { branch: 'feat/p' });
  const errs = [];
  for (let round = 1; round <= 3; round++) {
    const r = h.crew(['review', 'run', t.id, '--engine', 'b', '--round', String(round)], repo);
    assert.equal(r.code, 0, r.err);
    errs.push(r.err);
  }
  assert.doesNotMatch(errs[0] + errs[1], /Make b the default/);
  assert.match(errs[2], /You changed the reviewer to b the last 3 times \(the roster says a\)\. Make b the default for the reviewer\?/);
  const ro = u.crewJson(['roles'], repo);
  assert.deepEqual(ro.data.proposals, [{ role: 'reviewer', engine: 'b', count: 3, current: 'a' }]);
  assert.match(h.crew(['roles'], repo).out, /crew roles accept reviewer b --quote/);
  assert.equal(fs.readFileSync(paths.configFile(), 'utf8'), before);
  // zh-TW wording
  const zh = h.crew(['--lang', 'zh-TW', 'roles'], repo);
  assert.match(zh.out, /要不要把 reviewer 角色預設改成 b？/);
});

test('crew roles accept: refused without the owner\'s words of this turn; with them the global roster changes and the proposal is spent', () => {
  const f = H.fixture({ config: { gates: { enforce: 'confirm' } } });
  setGlobal({ roles: { reviewer: { engines: ['a', 'claude'] } } });
  H.start(f);
  const env = { CLAUDE_CODE_SESSION_ID: f.sid };
  const cfg = config.load(f.repo).config;
  for (let i = 0; i < 3; i++) prefs.noteOverride(cfg, { role: 'reviewer', engine: 'b' }, T0 + i);
  assert.equal(prefs.proposals(cfg).length, 1);
  const before = fs.readFileSync(paths.configFile(), 'utf8');
  H.runHook('user-prompt-submit', H.base(f, { prompt: 'ok, use b for reviews from now on' }), { cwd: f.repo });
  for (const extra of [[], ['--quote', 'switch everything to b'], ['--quote', 'x']]) {
    const r = h.crew(['roles', 'accept', 'reviewer', 'b', ...extra], f.repo, env);
    assert.notEqual(r.code, 0, extra.join(' '));
    assert.match(r.err, /needs the owner's own yes/);
    assert.equal(fs.readFileSync(paths.configFile(), 'utf8'), before);
  }
  const ok = h.crew(['--json', 'roles', 'accept', 'reviewer', 'b', '--quote', 'use b for reviews'], f.repo, env);
  assert.equal(ok.code, 0, ok.err);
  assert.deepEqual(globalRaw().roles.reviewer, { engine: 'b', engines: ['b', 'a', 'claude'] });
  assert.deepEqual(prefs.proposals(config.load(f.repo).config), []);
  const ev = events.read(f.pid, { types: 'roles.accepted' });
  assert.deepEqual([ev.length, ev[0].data.engine, ev[0].data.quote], [1, 'b', 'use b for reviews']);
});

test('crew roles decline drops the proposal without touching the roster; a subagent may neither accept nor decline', () => {
  h.setupHome();
  setGlobal();
  const repo = u.initRepo();
  u.patchCfg(repo, (c) => { delete c.roles.reviewer.engine; });
  const cfg = config.load(repo).config;
  for (let i = 0; i < 3; i++) prefs.noteOverride(cfg, { role: 'reviewer', engine: 'b' }, Date.now() - 1000 + i);
  const before = fs.readFileSync(paths.configFile(), 'utf8');
  const r = h.crew(['roles', 'decline', 'reviewer', 'b'], repo);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(prefs.proposals(config.load(repo).config), []);
  assert.equal(fs.readFileSync(paths.configFile(), 'utf8'), before);
  assert.notEqual(h.crew(['roles', 'decline', 'nobody', 'b'], repo).code, 0);
  assert.notEqual(h.crew(['roles', 'decline', 'reviewer', 'ghost'], repo).code, 0);
  assert.equal(orchestratorCrew(['roles', 'accept', 'reviewer', 'b', '--quote', 'x']), 'crew roles accept');
  assert.equal(orchestratorCrew(['roles', 'decline', 'reviewer', 'b']), 'crew roles decline');
  assert.equal(orchestratorCrew(['roles']), null);
});

test('session start lists a proposal in the crew-state block', () => {
  const f = H.fixture();
  setGlobal();
  const cfg = config.load(f.repo).config;
  for (let i = 0; i < 3; i++) prefs.noteOverride(cfg, { role: 'refuter', engine: 'b' }, T0 + i);
  const r = H.start(f);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /roster proposals from the user's recent engine changes: refuter -> b \(3x\)/);
});
