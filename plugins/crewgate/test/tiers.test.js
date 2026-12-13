'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./helpers');
const u = require('./workflow-util');
const config = require('../lib/core/config');
const tasks = require('../lib/core/tasks');
const project = require('../lib/core/project');
const events = require('../lib/core/events');
const known = require('../lib/features/knownengines');
const { workerReport } = require('../lib/features/codexrun');
const { readWorker, buildArgs } = require('../lib/features/enginedef');
const tiers = require('../lib/core/tiers');

test('inactive candidates cannot be installed as workers. Grok has scoped edits and optional effort', () => {
  for (const name of ['agy', 'gemini']) {
    assert.ok(known.KNOWN[name].candidate);
    assert.equal(known.proposalFor(name).worker, undefined);
  }
  const w = readWorker('grok', known.proposalFor('grok'));
  const args = buildArgs(w, { model: 'm', effort: 'low', prompt_file: 'brief' });
  assert.ok(args.includes('Write(./**)'));
  assert.ok(args.includes('Edit(./**)'));
  assert.deepEqual(args.slice(-8), ['--model', 'm', '--reasoning-effort', 'low', '--output-format', 'json', '--prompt-file', 'brief']);
  assert.ok(!buildArgs(w, {}).includes('--reasoning-effort'));
  const fields = { changes: 'yes', tests: 'none', assumptions: 'none', realenv: 'no' };
  const text = JSON.stringify(fields);
  assert.deepEqual(workerReport(JSON.stringify({ text: text + '\n\n' + text, stopReason: 'end_turn' }), w), fields);
  assert.equal(workerReport(JSON.stringify({ text, stopReason: 'cancelled' }), w), null);
  assert.equal(workerReport(JSON.stringify({ bad: text }), w), null);
});

test('tier routing is opt-in, skips unavailable engines and never invents a fallback', () => {
  h.setupHome();
  assert.deepEqual(tiers.initial('worker', 'small'), {});
  assert.equal(config.validateGlobal({ tiers: { typo: { engines: ['claude'] } } })[0].path, 'tiers.typo');
  assert.equal(config.validateGlobal({ tiers: { light: { engines: [] } } })[0].path, 'tiers.light.engines');
  const g = config.deepMerge(config.GLOBAL_DEFAULTS, { tiers: { light: { engines: ['absent', 'codex', 'claude'] } } });
  const row = tiers.resolve({}, 'light', '', g, { resolve: () => true, cooling: () => true });
  assert.deepEqual([row.engine, row.model, row.effort], ['claude', 'haiku', 'low']);
  assert.equal(row.skipped.length, 2);
  g.tiers.light.engines.pop();
  assert.equal(tiers.resolve({}, 'light', '', g, { resolve: () => false }).engine, null);
  assert.deepEqual(tiers.initial('investigate', 'small', '', g), {});
  assert.equal(tiers.initial('worker', 'large', '', g).tier, 'deep');
  assert.equal(tiers.initial('worker', 'small', 'max', g).tier, 'max');
});

function fixture() {
  h.setupHome();
  const repo = u.initRepo();
  h.git(repo, 'config', 'user.name', 'Tier Test');
  h.git(repo, 'config', 'user.email', 'tier@example.test');
  h.git(repo, 'config', 'commit.gpgsign', 'false');
  const dir = h.tmpDir();
  const script = u.writeFile(dir, 'worker.js', [
    "const fs = require('fs'), args = process.argv.slice(2);",
    "if (args[0] === 'limit') { console.error('usage limit retry after 120 seconds'); process.exit(1); }",
    "if (args[0] === 'error') process.exit(2);",
    "fs.writeFileSync('made.txt', JSON.stringify({ args, input: fs.readFileSync(0, 'utf8') }));",
    "console.log(JSON.stringify({ out: { changes: 'c', tests: 't', assumptions: 'none', realenv: 'no' } }));",
  ].join('\n'));
  const fake = (mode) => ({ command: process.execPath, worker: {
    args: [script, mode, '{effort_args}', '{model_args}'], effort_args: ['--effort', '{effort}'], model_args: ['-m', '{model}'],
    prompt: 'stdin', result: 'stdout', result_path: 'out',
  }, tiers: { standard: { model: 'fake', effort: 'medium' } } });
  config.saveGlobal({ engines: { limit: fake('limit'), ok: fake('ok'), bad: fake('error') },
    tiers: { light: { engines: ['bad'] }, standard: { engines: ['limit', 'ok'] }, deep: { engines: ['claude'] }, max: { engines: ['claude'] } } });
  const create = (...args) => u.crewJson(['task', 'create', '--title', 'tier', '--brief-file', u.writeFile(dir, 'brief.md', h.GOOD_BRIEF), '--worktree', path.join(dir, 'wt'), ...args], repo);
  return { repo, create, pid: project.findByCwd(repo).id };
}

test('failure upgrades; retry cools a limited engine and runs the next fake with stdin, model and effort', () => {
  const { repo, create, pid } = fixture();
  const r = create('--size', 'small');
  assert.equal(r.code, 0, r.err);
  const id = r.data.task.id;
  assert.equal(r.data.engine, 'bad');
  const run = () => u.crewJson(['task', 'run', id], repo);
  assert.equal(run().code, 1);
  assert.equal(tasks.load(pid, id).tier, 'standard');
  const done = run();
  assert.equal(done.code, 0, done.err);
  assert.equal(done.data.engine, 'ok');
  const made = JSON.parse(fs.readFileSync(path.join(done.data.worktree, 'made.txt')));
  assert.deepEqual(made.args, ['ok', '--effort', 'medium', '-m', 'fake']);
  assert.match(made.input, /crew-task:/);
  const rows = u.crewJson(['roles'], repo).data.tiers;
  assert.equal(rows[1].engine, 'ok');
  assert.deepEqual(u.crewJson(['doctor'], repo).data.tiers, rows);
  assert.equal(tasks.load(pid, id).tier, 'standard');
  assert.equal(events.read(pid, { types: ['task.tier_upgraded'] }).length, 1);
});

test('second send-back promotes once, show and Agent prompt agree, missing report caps at max', () => {
  const { repo, create, pid } = fixture();
  const id = create('--tier', 'standard', '--size', 'large').data.task.id;
  for (const expected of ['standard', 'deep']) {
    assert.equal(h.crew(['task', 'report', id, '--report-file', u.reportFiles().report], repo).code, 0);
    const back = u.crewJson(['task', 'send-back', id, '--note', 'fix'], repo);
    assert.equal(back.data.tier, expected);
  }
  const shown = u.crewJson(['task', 'show', id], repo).data.task;
  assert.equal(shown.tier_reason, 'two-send-backs');
  assert.equal(shown.model, 'opus');
  assert.match(h.crew(['--lang', 'zh-TW', 'task', 'show', id], repo).out, /deep.*claude.*opus.*high.*同級退回兩次/);
  assert.match(h.crew(['--lang', 'zh-TW', 'task', 'list'], repo).out, /同級退回兩次/);
  assert.equal(u.crewJson(['task', 'show', id, '--prompt'], repo).data.effort, 'high');
  tasks.transition(pid, id, 'returned', { workerFailed: true });
  assert.equal(tasks.load(pid, id).tier, 'max');
  assert.equal(tiers.promote(tasks.load(pid, id), 'worker-exit'), null);
});

test('installed Grok template uses the prompt file, parses its wrapper and never credits Codex', () => {
  const { repo, create } = fixture();
  const engine = known.proposalFor('grok');
  const script = u.writeFile(h.tmpDir(), 'grok.js', [
    "const fs = require('fs'), args = process.argv.slice(2);",
    "const prompt = fs.readFileSync(args[args.indexOf('--prompt-file') + 1], 'utf8');",
    "if (!prompt.includes('crew-task:') || !args.includes('dontAsk')) process.exit(3);",
    "fs.writeFileSync('edit.md', 'ok');",
    "const text = JSON.stringify({changes:'edit',tests:'none',assumptions:'none',realenv:'no'});",
    "console.log(JSON.stringify({ stopReason: 'end_turn', text }));",
  ].join('\n'));
  config.saveGlobal({ engines: { grok: { ...engine, command: process.execPath, worker: { ...engine.worker, args: [script, ...engine.worker.args] } } } });
  const task = create().data.task;
  const r = u.crewJson(['task', 'run', task.id, '--engine', 'grok'], repo);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.data.engine, 'grok');
  assert.equal(r.data.model, 'grok-4.7');
  assert.equal(r.data.effort, 'low');
  const message = h.git(task.worktree, 'log', '-1', '--format=%B');
  assert.match(message, /grok worker/);
  assert.doesNotMatch(message, /Co-Authored-By: Codex/);
});

test('a quota exit after an edit must not hand that edit to another worker', () => {
  const { repo, create, pid } = fixture();
  const script = u.writeFile(h.tmpDir(), 'partial.js', "require('fs').writeFileSync('partial.txt','inspect'); console.error('429'); process.exit(1);");
  config.saveGlobal({ engines: { limit: { worker: { args: [script] } } } });
  const id = create().data.task.id;
  const r = u.crewJson(['task', 'run', id], repo);
  assert.equal(r.code, 1);
  const task = tasks.load(pid, id);
  assert.equal(task.tier, 'standard');
  assert.equal(task.state, 'dispatched');
  assert.ok(fs.existsSync(path.join(task.worktree, 'partial.txt')));
  assert.ok(!fs.existsSync(path.join(task.worktree, 'made.txt')));
});
