'use strict';

// The arguments `crew task run` hands to a worker engine come from engines.<name>.worker in the
// global config; the default for codex gives today's array. A FAKE codex records its argv; the real
// Codex is never started.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const h = require('./helpers');
const u = require('./workflow-util');
const paths = require('../lib/core/paths');
const project = require('../lib/core/project');
const config = require('../lib/core/config');
const enginedef = require('../lib/features/enginedef');

h.setupHome();

const FAKE = [
  "const fs = require('fs');",
  "const a = process.argv.slice(2);",
  "fs.writeFileSync(process.env.FAKE_LOG, JSON.stringify({ argv: a }));",
  "const out = a[a.indexOf('-o') + 1];",
  "if (out) fs.writeFileSync(out, JSON.stringify({ changes: 'c', tests: 't', assumptions: 'none', realenv: 'no' }));",
  "fs.writeFileSync(require('path').join(a[a.indexOf('-C') + 1], 'made.txt'), 'x');",
].join('\n');

function setGlobal(engines) {
  fs.mkdirSync(path.dirname(paths.configFile()), { recursive: true });
  fs.writeFileSync(paths.configFile(), JSON.stringify({ version: 1, engines }));
}

function setup(engines) {
  const repo = u.initRepo();
  for (const [k, v] of [['user.name', 'Repo Person'], ['user.email', 'repo@example.test'], ['commit.gpgsign', 'false']]) {
    spawnSync('git', ['config', k, v], { cwd: repo });
  }
  const bin = h.tmpDir('crew-fakebin-');
  const script = u.writeFile(bin, 'fake-codex.js', FAKE);
  const log = path.join(bin, 'log.json');
  if (process.platform === 'win32') fs.writeFileSync(path.join(bin, 'codex.cmd'), `@echo off\r\n"${process.execPath}" "%~dp0${path.basename(script)}" %*\r\n`);
  else fs.writeFileSync(path.join(bin, 'codex'), `#!${process.execPath}\n${FAKE}\n`, { mode: 0o755 });
  setGlobal(engines);
  const wt = path.join(h.tmpDir('crew-wt-'), 'wt');
  const task = u.createTask(repo, { worktree: wt });
  const pid = project.findByCwd(repo).id;
  const dir = paths.taskDir(pid, task.id);
  const env = { PATH: `${bin}${path.delimiter}${process.env.PATH || process.env.Path}`, FAKE_LOG: log };
  const run = (...more) => h.crew(['task', 'run', task.id, ...more], repo, env);
  const argv = () => JSON.parse(fs.readFileSync(log, 'utf8')).argv;
  return { repo, wt, task, dir, run, argv, log, pid };
}

const SENTENCE = (f) => `Read the file ${f} and follow it exactly. Your final message must be the JSON object it asks for.`;
// Written out here on purpose: not computed by the function under test.
const today = (s, model) => [
  'exec', '-C', s.wt, '--sandbox', 'workspace-write', '--skip-git-repo-check',
  '--output-schema', path.join(s.dir, 'codex-schema.json'), '-o', path.join(s.dir, 'codex-last-message.json'),
  ...(model ? ['-m', model] : []),
  SENTENCE(path.join(s.dir, 'worker-prompt.md')),
];

test('default settings: the array equals today\'s, without and with a model', () => {
  const s = setup({ codex: { command: 'codex', args: [] } });
  { const r = s.run(); assert.equal(r.code, 0, r.err); }
  assert.deepEqual(s.argv(), today(s, ''));
  const m = setup({ codex: { command: 'codex', args: [] } });
  { const r = m.run("--model", "gpt-x"); assert.equal(r.code, 0, r.err); }
  assert.deepEqual(m.argv(), today(m, 'gpt-x'));
});

test('control: a different worker.args in the global config gives a different array', () => {
  const s = setup({ codex: { command: 'codex', args: [], worker: { args: ['exec', '-C', '{cwd}', '--output-schema', '{schema_file}', '-o', '{result_file}', '--flag={prompt_file}'] } } });
  assert.equal(s.run('--model', 'gpt-x').code, 0);
  const a = s.argv();
  assert.deepEqual(a, [
    'exec', '-C', s.wt, '--output-schema', path.join(s.dir, 'codex-schema.json'), '-o', path.join(s.dir, 'codex-last-message.json'),
    `--flag=${path.join(s.dir, 'worker-prompt.md')}`, '-m', 'gpt-x',
  ]);
  assert.notDeepEqual(a, today(s, 'gpt-x'));
});

test('old-style global codex (only command and args) falls back to the default worker definition', () => {
  setGlobal({ codex: { command: 'codex', args: ['exec', '-'] } });
  const w = config.globalEngines().codex.worker;
  assert.deepEqual(w.model_args, ['-m', '{model}']);
  assert.equal(w.prompt, 'file');
  const s = setup({ codex: { command: 'codex', args: ['exec', '-'] } });
  { const r = s.run(); assert.equal(r.code, 0, r.err); }
  assert.deepEqual(s.argv(), today(s, ''));
});

test('an unknown placeholder is refused, naming it, before anything starts', () => {
  const s = setup({ codex: { command: 'codex', args: [], worker: { args: ['exec', '{nope}'] } } });
  const r = s.run();
  assert.equal(r.code, 1, r.err);
  assert.match(r.err, /\{nope\}/);
  assert.ok(!fs.existsSync(s.log), 'the engine was not started');
  assert.ok(!fs.existsSync(s.wt), 'no worktree was made');
  assert.equal(u.crewJson(['task', 'show', s.task.id], s.repo).data.task.state, 'created');
  assert.throws(() => enginedef.readWorker('x', { worker: { args: ['a'], model_args: ['-m', '{modle}'] } }), /\{modle\}/);
});

test('an engine without a worker definition is refused by task run before anything starts', () => {
  const s = setup({ codex: { command: 'codex', args: [] }, other: { command: 'codex', args: [] } });
  const r = s.run('--engine', 'other');
  assert.equal(r.code, 1, r.err);
  assert.match(r.err, /no worker definition/);
  assert.match(r.err, /engines\.other\.worker/);
  assert.ok(!fs.existsSync(s.log));
  assert.ok(!fs.existsSync(s.wt));
  assert.equal(u.crewJson(['task', 'show', s.task.id], s.repo).data.task.state, 'created');
});

test('bad effort placeholder is refused before a worker can start', () => {
  assert.throws(() => enginedef.readWorker('x', { worker: { args: ['exec'], effort_args: ['{efort}'] } }), /efort/);
});

// This fake is on PATH only for the actual worker call.
test('tiered Codex keeps the prompt last and passes model plus effort to the actual child', () => {
  const s = setup({ codex: { command: 'codex', args: [] } });
  config.saveGlobal({ tiers: { standard: { engines: ['codex'] } } });
  const task = u.createTask(s.repo, { worktree: s.wt });
  const run = h.crew(['task', 'run', task.id], s.repo, {
    PATH: path.dirname(s.log) + path.delimiter + (process.env.PATH || process.env.Path),
    FAKE_LOG: s.log,
  });
  assert.equal(run.code, 0, run.err);
  assert.deepEqual(s.argv().slice(-5), ['-m', 'gpt-6.2-sol', '-c', 'model_reasoning_effort=medium',
    SENTENCE(path.join(paths.taskDir(s.pid, task.id), 'worker-prompt.md'))]);
});
