'use strict';
// An engine is one entry of data (prompt on stdin or in a file, result on stdout or in a file, optional result_path).
// Fake engine scripts record their argv and stdin; the real CLI path is used (crew review run <task> --engine <name>).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./helpers');
const u = require('./workflow-util');

h.setupHome();
const config = require('../lib/core/config');
const paths = require('../lib/core/paths');
const project = require('../lib/core/project');
const known = require('../lib/features/knownengines');

const SRC = 'const total = compute(1);\nmodule.exports = total;\n';

// argv: record file, mode, payload file, then whatever the definition adds.
const FAKE = [
  "const fs = require('fs');",
  "let input = '';",
  "process.stdin.on('data', (d) => { input += d; });",
  "process.stdin.on('end', () => {",
  "  const [rec, mode, payload, ...rest] = process.argv.slice(2);",
  "  const pf = rest.map((x) => x.replace(/^--in=/, '')).find((x) => /prompt\\.txt$/.test(x));",
  "  const rf = rest.find((x) => /result\\.txt$/.test(x));",
  "  fs.writeFileSync(rec, JSON.stringify({ rest, stdin: input, promptFile: pf || null, promptText: pf ? fs.readFileSync(pf, 'utf8') : null, resultFile: rf || null }));",
  "  const arr = fs.readFileSync(payload, 'utf8');",
  "  const text = 'Preface line.\\n```json\\n' + arr + '\\n```';",
  "  if (mode === 'stdout') console.log(text);",
  "  else if (mode === 'wrap') console.log(JSON.stringify({ text, stopReason: 'end_turn' }));",
  "  else if (mode === 'wraparr') console.log(JSON.stringify({ text: JSON.parse(arr) }));",
  "  else if (mode === 'notjson') console.log('plain words, not json');",
  "  else if (mode === 'missing') console.log(JSON.stringify({ other: 'x' }));",
  "  else if (mode === 'file') { fs.writeFileSync(rf, text); console.log('ignore me'); }",
  "});",
].join('\n');

function setGlobal(engines) {
  fs.mkdirSync(path.dirname(paths.configFile()), { recursive: true });
  fs.writeFileSync(paths.configFile(), JSON.stringify({ version: 1, ...(engines ? { engines } : {}) }));
}

// A task with a branch to review and a fake engine "fake": the definition `def` plus the fake command.
function setup(mode, def = {}, { viaCmd = false } = {}) {
  const repo = u.initRepo();
  const base = h.git(repo, 'rev-parse', '--abbrev-ref', 'HEAD');
  h.git(repo, 'add', '.');
  h.git(repo, 'commit', '-q', '-m', 'crew init');
  h.git(repo, 'checkout', '-q', '-b', 'feat/e');
  u.writeFile(repo, 'src/x.js', SRC);
  h.git(repo, 'add', '.');
  h.git(repo, 'commit', '-q', '-m', 'work');
  h.git(repo, 'checkout', '-q', base);
  const scratch = h.tmpDir();
  const script = u.writeFile(scratch, 'fake-engine.js', FAKE);
  const payload = u.writeFile(scratch, 'payload.json', JSON.stringify([u.finding('e1')]));
  const rec = path.join(scratch, 'rec.json');
  let command = process.execPath;
  let lead = [script, rec, mode, payload];
  if (viaCmd && process.platform === 'win32') {
    command = u.writeFile(scratch, 'fake.cmd', `@"${process.execPath}" "%~dp0${path.basename(script)}" "%~dp0${path.basename(rec)}" ${mode} "%~dp0${path.basename(payload)}" %*\r\n`);
    lead = [];
  }
  const { args = [], ...more } = def;
  setGlobal({ fake: { command, args: [...lead, ...args], ...more } });
  u.patchCfg(repo, (c) => {
    c.roles.reviewer = { engine: 'fake', model: 'inherit', agent: 'crew-reviewer' };
    c.roles.refuter = { engine: 'fake', model: 'inherit', agent: 'crew-refuter' };
  });
  const t = u.createTask(repo, { branch: 'feat/e' });
  const pid = project.findByCwd(repo).id;
  const findings = path.join(paths.taskDir(pid, t.id), 'findings');
  return { repo, t, rec: () => JSON.parse(fs.readFileSync(rec, 'utf8')), recPath: rec, findings };
}

test('old-style engine (command + args): the prompt arrives on stdin and the array is saved', () => {
  const s = setup('stdout');
  const r = u.crewJson(['review', 'run', s.t.id], s.repo);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.data.count, 1);
  assert.match(s.rec().stdin, /crew-task/);
  assert.deepEqual(s.rec().rest, []);
  assert.equal(s.rec().promptFile, null);
});

test('prompt "file": only the path is an argument, the file holds the prompt, stdin is empty, the file is gone afterwards', () => {
  const s = setup('stdout', { prompt: 'file', args: ['--in={prompt_file}'] }, { viaCmd: true });
  const r = u.crewJson(['review', 'run', s.t.id], s.repo);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.data.count, 1);
  const rec = s.rec();
  assert.equal(rec.stdin, '');
  assert.ok(rec.promptFile && path.isAbsolute(rec.promptFile));
  assert.match(rec.promptText, /crew-task/);
  assert.ok(rec.rest.every((a) => a.length < 400), 'the prompt is not in an argument');
  assert.ok(!fs.existsSync(rec.promptFile));
  assert.ok(!fs.existsSync(path.dirname(rec.promptFile)));
  assert.ok(!path.resolve(rec.promptFile).startsWith(path.resolve(s.repo)));
});

test('result_path "text": the field holds a preface line and an array; an array field works too', () => {
  const s = setup('wrap', { result_path: 'text' });
  const r = u.crewJson(['review', 'run', s.t.id], s.repo);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.data.count, 1);
  const a = setup('wraparr', { result_path: 'text' });
  const r2 = u.crewJson(['review', 'run', a.t.id], a.repo);
  assert.equal(r2.code, 0, r2.err);
  assert.equal(r2.data.count, 1);
});

test('result_path: output that is not JSON, or lacks the field, falls back with a reason and keeps engine.txt', () => {
  for (const [mode, re] of [['notjson', /not JSON/], ['missing', /missing or not a string/]]) {
    const s = setup(mode, { result_path: 'text' });
    const r = u.crewJson(['review', 'run', s.t.id], s.repo);
    assert.equal(r.code, 0, r.err);
    assert.equal(r.data.subagent_type, 'crew-reviewer');
    assert.match(r.data.fallback.reason, re);
    assert.ok(fs.readFileSync(path.join(s.findings, '1.engine.txt'), 'utf8').length > 0);
  }
});

test('result "file": the answer is read from {result_file}, not from stdout, and the file is removed', () => {
  const s = setup('file', { result: 'file', args: ['{result_file}'] });
  const r = u.crewJson(['review', 'run', s.t.id], s.repo);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.data.count, 1);
  assert.match(s.rec().stdin, /crew-task/);
  assert.ok(!fs.existsSync(s.rec().resultFile));
  assert.ok(!fs.existsSync(path.dirname(s.rec().resultFile)));
});

test('unknown placeholder and field/args mismatch are refused before the engine runs', () => {
  const cases = [
    [{ args: ['{nope}'] }, /\{nope\}/],
    [{ prompt: 'file' }, /prompt/],
    [{ result: 'file' }, /result/],
    [{ args: ['{prompt_file}'] }, /prompt/],
  ];
  for (const [def, re] of cases) {
    const s = setup('stdout', def);
    const r = h.crew(['review', 'run', s.t.id], s.repo);
    assert.equal(r.code, 1, JSON.stringify([def, r.out, r.err]));
    assert.match(r.err, re);
    assert.equal(fs.existsSync(s.recPath), false, 'the engine did not run');
  }
});

test('the default codex review argv is the literal array, and the templates are not defaults', () => {
  assert.deepEqual(config.GLOBAL_DEFAULTS.engines.codex.args, ['exec', '-s', 'read-only', '--skip-git-repo-check', '-']);
  assert.deepEqual(Object.keys(config.GLOBAL_DEFAULTS.engines), ['codex']);
  assert.deepEqual(known.KNOWN.codex.review, { command: 'codex', args: config.GLOBAL_DEFAULTS.engines.codex.args });
  assert.equal(known.KNOWN.grok.verified, true);
  assert.equal(known.KNOWN.grok.review.prompt, 'file');
  assert.equal(known.KNOWN.gemini.verified, false);
  assert.match(known.KNOWN.gemini.note, /not verified/);
  assert.equal(known.KNOWN.gemini.review.result_path, 'response');
});

test('default config + --engine grok is refused with the "no such engine" error', () => {
  const s = setup('stdout');
  setGlobal(null);
  const r = h.crew(['review', 'run', s.t.id, '--engine', 'grok'], s.repo);
  assert.equal(r.code, 1);
  assert.match(r.err, /No engine named "grok"/);
});
