'use strict';

// crew init: proposes known engines it finds (writes nothing), and `crew init --add-engine <name>` writes one entry to the
// global config. Every engine is a small fake script in a temp folder on a PATH that holds nothing else of the machine's
// own AI tools; the real codex/gemini/grok are never run. The fakes record their argv to a log.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const h = require('./helpers');
const paths = require('../lib/core/paths');
const known = require('../lib/features/knownengines');

h.setupHome();

const WIN = process.platform === 'win32';

function fake(dir, name, log) {
  const js = path.join(dir, `${name}-fake.js`);
  fs.writeFileSync(js, [
    `require('fs').appendFileSync(${JSON.stringify(log)}, ${JSON.stringify(name)} + ' ' + process.argv.slice(2).join(' ') + '\\n');`,
    "if (process.argv[2] === '--version') console.log('" + name + " 9.9.9');",
    'else process.exit(2);',
  ].join('\n'));
  if (WIN) fs.writeFileSync(path.join(dir, `${name}.cmd`), `@echo off\r\n"${process.execPath}" "%~dp0${path.basename(js)}" %*\r\n`);
  else {
    fs.writeFileSync(path.join(dir, name), `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`);
    fs.chmodSync(path.join(dir, name), 0o755);
  }
}

// a PATH with the fakes first, node, and git (init asks git for the work tree); no real AI tool
function gitDir() {
  const r = spawnSync(WIN ? 'where' : 'which', ['git'], { encoding: 'utf8' });
  const first = (r.stdout || '').split(/\r?\n/).find(Boolean);
  return first ? path.dirname(first) : null;
}
function envFor(dir) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.toLowerCase() === 'path') delete env[k];
  env.CREWGATE_ENGINE_PROBE = 'on'; // these tests are about the probing itself, and only ever see their fake engines
  env[WIN ? 'Path' : 'PATH'] = [dir, path.dirname(process.execPath), gitDir(), ...(WIN ? [] : ['/usr/bin', '/bin'])].filter(Boolean).join(path.delimiter);
  env.CREWGATE_ENGINE_PROBE_MS = '60000';
  return env;
}

// a fresh temp folder with the given fake engines; returns { dir, log, env }
function setup(...names) {
  const dir = h.tmpDir();
  const log = path.join(dir, 'argv.log');
  for (const n of names) fake(dir, n, log);
  return { dir, log, env: envFor(dir) };
}

function run(args, cwd, env) {
  const r = spawnSync(process.execPath, [h.BIN, ...args], { cwd, encoding: 'utf8', env });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

const cfgFile = () => paths.configFile();
function resetCfg(obj) {
  fs.rmSync(cfgFile(), { force: true });
  if (obj !== undefined) {
    fs.mkdirSync(path.dirname(cfgFile()), { recursive: true });
    fs.writeFileSync(cfgFile(), typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2));
  }
}
const readCfg = () => JSON.parse(fs.readFileSync(cfgFile(), 'utf8'));

test('agy is proposed only when detected and its unverified worker never reaches config', () => {
  const s = setup('agy');
  const repo = h.makeRepo();
  resetCfg();
  const result = run(['--json', 'init'], repo, s.env);
  const proposed = JSON.parse(result.out).engines_proposed;
  assert.deepEqual(proposed.map((x) => x.name), ['agy']);
  assert.match(proposed[0].note, /outside the worktree/);
  assert.equal(fs.existsSync(cfgFile()), false);
  assert.equal(run(['init', '--add-engine', 'agy'], repo, s.env).code, 0);
  assert.equal(readCfg().engines.agy.worker, undefined);
  assert.ok(fs.readFileSync(s.log, 'utf8').trim().split(/\r?\n/).every((line) => line === 'agy --version'));
});

test('proposalFor: the review definition with only the non-default fields; unknown name is null', () => {
  assert.deepEqual(known.proposalFor('grok'), { command: 'grok', args: known.KNOWN.grok.review.args, prompt: 'file', result_path: 'text', worker: known.KNOWN.grok.worker, tiers: known.KNOWN.grok.tiers });
  assert.deepEqual(known.proposalFor('gemini').result_path, 'response');
  assert.equal('result' in known.proposalFor('gemini'), false);
  assert.equal(known.proposalFor('nope'), null);
  assert.equal(known.proposalFor('constructor'), null);
});

test('init proposes a found, unconfigured engine; the global file is untouched; the login command is not run', () => {
  const s = setup('gemini');
  const repo = h.makeRepo();
  resetCfg();
  const r = run(['init'], repo, s.env);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Engine found but not configured: gemini/);
  assert.match(r.out, /"command": "gemini"/);
  assert.match(r.out, /"result_path": "response"/);
  assert.match(r.out, /Note: not verified: both test runs ended with exit 41/);
  assert.match(r.out, /To add it: crew init --add-engine gemini/);
  assert.match(r.out, /Nothing was written\. An engine entry allows Crewgate to run that command/);
  assert.equal(fs.existsSync(cfgFile()), false);
  const lines = fs.readFileSync(s.log, 'utf8').trim().split('\n');
  assert.ok(lines.every((l) => l === 'gemini --version'), lines.join('|'));
  const j = JSON.parse(run(['--json', 'init'], repo, s.env).out);
  assert.equal(j.engines_proposed.length, 1);
  const p = j.engines_proposed[0];
  assert.equal(p.name, 'gemini');
  assert.equal(p.verified, false);
  assert.match(p.note, /^not verified/);
  assert.equal(p.command, 'crew init --add-engine gemini');
  assert.deepEqual(p.entry, known.proposalFor('gemini'));
  assert.ok(p.file.toLowerCase().startsWith(s.dir.toLowerCase()));
  assert.equal(fs.existsSync(cfgFile()), false);
});

test('init: a verified engine has no note; an existing global file is byte-identical afterwards; zh-TW text', () => {
  const s = setup('grok');
  const repo = h.makeRepo();
  const text = '{\n  "version": 1,\n  "language": "en",\n  "custom": [1, 2]\n}\n';
  resetCfg(text);
  const r = run(['init'], repo, s.env);
  assert.match(r.out, /Engine found but not configured: grok/);
  assert.doesNotMatch(r.out, /^ {2}Note: /m);
  assert.equal(fs.readFileSync(cfgFile(), 'utf8'), text);
  const zh = run(['--lang', 'zh-TW', 'init'], repo, s.env);
  assert.match(zh.out, /找到尚未設定的引擎：grok/);
  assert.match(zh.out, /尚未寫入任何內容/);
  assert.equal(fs.readFileSync(cfgFile(), 'utf8'), text);
  resetCfg();
});

test('init: no proposal when already configured, or when the engine is not installed', () => {
  const s = setup('gemini');
  const repo = h.makeRepo();
  resetCfg({ version: 1, engines: { gemini: { command: 'gemini', args: [] } } });
  let r = run(['init'], repo, s.env);
  assert.doesNotMatch(r.out, /Engine found/);
  assert.equal('engines_proposed' in JSON.parse(run(['--json', 'init'], repo, s.env).out), false);
  resetCfg();
  const none = setup();
  r = run(['init'], repo, none.env);
  assert.equal(r.code, 0, r.err);
  assert.doesNotMatch(r.out, /Engine found|engines/);
  resetCfg();
});

test('--add-engine writes the entry, keeps other keys, creates the file; doctor then shows it configured and found', () => {
  const s = setup('grok');
  const cwd = h.tmpDir(); // not a project
  resetCfg({ version: 1, language: 'en', custom: { keep: true }, engines: { other: { command: 'other-tool', args: [] } } });
  const r = run(['init', '--add-engine', 'grok'], cwd, s.env);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Added engines\.grok to /);
  assert.ok(r.out.includes(cfgFile()));
  assert.match(r.out, /crew review run <task> --engine grok/);
  assert.match(r.out, /roles\.reviewer\.engine/);
  const c = readCfg();
  assert.deepEqual(c.engines.grok, known.proposalFor('grok'));
  assert.deepEqual(c.engines.other, { command: 'other-tool', args: [] });
  assert.deepEqual(c.custom, { keep: true });
  assert.equal(c.language, 'en');
  assert.equal(fs.existsSync(path.join(cwd, '.claude')), false);
  const d = JSON.parse(run(['--json', 'doctor'], cwd, s.env).out).checks.find((x) => x.name === 'engine' && x.engine.name === 'grok');
  assert.equal(d.engine.kind, 'configured');
  assert.ok(d.engine.file);
  // no file at all: created with just this entry
  resetCfg();
  const r2 = run(['init', '--add-engine', 'grok'], cwd, s.env);
  assert.equal(r2.code, 0, r2.err);
  assert.deepEqual(readCfg().engines, { grok: known.proposalFor('grok') });
  resetCfg();
});

test('--add-engine: unknown name lists the known ones; not found; PowerShell wrapper only; nothing written', () => {
  const s = setup();
  const cwd = h.tmpDir();
  resetCfg();
  let r = run(['init', '--add-engine', 'nope'], cwd, s.env);
  assert.equal(r.code, 1);
  assert.match(r.err, /no known engine named "nope" \(known: codex, gemini, grok, agy\)/);
  r = run(['init', '--add-engine', 'gemini'], cwd, s.env);
  assert.equal(r.code, 1);
  assert.match(r.err, /"gemini" for engine "gemini" was not found on PATH/);
  assert.equal(fs.existsSync(cfgFile()), false);
  if (WIN) {
    fs.writeFileSync(path.join(s.dir, 'grok.ps1'), 'throw "must not run"\r\n');
    r = run(['init', '--add-engine', 'grok'], cwd, s.env);
    assert.equal(r.code, 1);
    assert.match(r.err, /only as a PowerShell wrapper/);
    assert.equal(fs.existsSync(cfgFile()), false);
  }
});

test('--add-engine: an existing entry is never overwritten (identical: exit 0; different: both shown, exit 1); codex is the default', () => {
  const s = setup('gemini', 'codex');
  const cwd = h.tmpDir();
  resetCfg({ version: 1, engines: { gemini: known.proposalFor('gemini') } });
  const before = fs.readFileSync(cfgFile(), 'utf8');
  let r = run(['init', '--add-engine', 'gemini'], cwd, s.env);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /already equals the proposed entry/);
  assert.equal(fs.readFileSync(cfgFile(), 'utf8'), before);
  resetCfg({ version: 1, engines: { gemini: { command: 'gemini', args: ['--mine'] } } });
  const diff = fs.readFileSync(cfgFile(), 'utf8');
  r = run(['init', '--add-engine', 'gemini'], cwd, s.env);
  assert.equal(r.code, 1);
  assert.match(r.out, /already exists and differs/);
  assert.match(r.out, /Existing:[\s\S]*--mine[\s\S]*Proposed:[\s\S]*approval-mode[\s\S]*was kept/);
  assert.equal(fs.readFileSync(cfgFile(), 'utf8'), diff);
  resetCfg();
  r = run(['init', '--add-engine', 'codex'], cwd, s.env);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /codex is already available by default/);
  assert.equal(fs.existsSync(cfgFile()), false);
});

test('--add-engine: the fake never sees a login command, and zh-TW text exists', () => {
  const s = setup('grok');
  const cwd = h.tmpDir();
  resetCfg();
  const r = run(['--lang', 'zh-TW', 'init', '--add-engine', 'grok'], cwd, s.env);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /已將 engines\.grok 寫入/);
  assert.ok(fs.readFileSync(s.log, 'utf8').trim().split('\n').every((l) => l === 'grok --version'));
  const bad = run(['--lang', 'zh-TW', 'init', '--add-engine', 'nope'], cwd, s.env);
  assert.match(bad.err, /沒有名為「nope」的已知引擎/);
  resetCfg();
});

test('i18n: the new keys exist in both languages', () => {
  const dir = path.join(__dirname, '..', 'lib', 'i18n');
  const en = JSON.parse(fs.readFileSync(path.join(dir, 'workflow.en.json'), 'utf8'));
  const zh = JSON.parse(fs.readFileSync(path.join(dir, 'workflow.zh-TW.json'), 'utf8'));
  const keys = Object.keys(en).filter((k) => /^wf\.init\.engine/.test(k));
  assert.ok(keys.length >= 15);
  for (const k of keys) assert.ok(k in zh, k);
});
