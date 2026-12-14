'use strict';

// crew doctor: known engines (command, version, login). Every engine here is a small fake script in a temp folder
// put first on a PATH that holds nothing else of the machine's own tools; the real codex/gemini/grok are never run.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const h = require('./helpers');
const paths = require('../lib/core/paths');
const known = require('../lib/features/knownengines');

h.setupHome();
// Calls that are not about the limit get a generous one, so only a real hang fails them (the timeout test sets its own).
process.env.CREWGATE_ENGINE_PROBE_MS = '60000';

const WIN = process.platform === 'win32';

// A fake engine command: `--version` prints `version`; `login ...` sleeps then exits with `loginExit`.
function fake(dir, name, { version = `${name} 1.2.3\nsecond line`, loginExit = 0, loginSleepMs = 0 } = {}) {
  const js = path.join(dir, `${name}-fake.js`);
  fs.writeFileSync(js, [
    'const a = process.argv.slice(2);',
    `if (a[0] === '--version') { console.log(${JSON.stringify(version)}); process.exit(0); }`,
    `if (a[0] === 'login') setTimeout(() => process.exit(${loginExit}), ${loginSleepMs});`,
    'else process.exit(2);',
  ].join('\n'));
  if (WIN) fs.writeFileSync(path.join(dir, `${name}.cmd`), `@echo off\r\n"${process.execPath}" "%~dp0${path.basename(js)}" %*\r\n`);
  else {
    fs.writeFileSync(path.join(dir, name), `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`);
    fs.chmodSync(path.join(dir, name), 0o755);
  }
}

function envFor(dir) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.toLowerCase() === 'path') delete env[k];
  env.CREWGATE_ENGINE_PROBE = 'on'; // these tests are about the probing itself, and only ever see their fake engines
  env[WIN ? 'Path' : 'PATH'] = [dir, path.dirname(process.execPath), ...(WIN ? [] : ['/usr/bin', '/bin'])].join(path.delimiter);
  env.GEMINI_CLI_HOME = dir;
  for (const key of ['GEMINI_API_KEY', 'GOOGLE_GENAI_USE_GCA', 'GOOGLE_GENAI_USE_VERTEXAI', 'GOOGLE_GEMINI_BASE_URL']) delete env[key];
  return env;
}

const by = (list) => Object.fromEntries(list.map((x) => [x.name, x]));

test('found and configured: command, file, version first line, login ok', async () => {
  const dir = h.tmpDir();
  fake(dir, 'codex');
  const r = by(await known.detect({ cwd: dir, env: envFor(dir), engines: { codex: { command: 'codex', args: [] } } }));
  assert.equal(r.codex.kind, 'configured');
  assert.equal(r.codex.command, 'codex');
  assert.ok(r.codex.file.toLowerCase().startsWith(dir.toLowerCase()));
  assert.equal(r.codex.version, 'codex 1.2.3');
  assert.equal(r.codex.login, 'logged-in');
});

test('configured but missing; found but not configured; known and neither is not installed', async () => {
  const dir = h.tmpDir();
  fake(dir, 'gemini');
  const r = by(await known.detect({ cwd: dir, env: envFor(dir), engines: { ghost: { command: 'definitely-not-installed-xyz' } } }));
  assert.equal(r.ghost.kind, 'configured-missing');
  assert.equal(r.ghost.file, '');
  assert.equal(r.gemini.kind, 'unconfigured');
  assert.equal(r.gemini.version, 'gemini 1.2.3');
  assert.equal(r.grok.kind, 'not-installed');
  assert.equal(r.codex.kind, 'not-installed');
});

test('login: failing exit code means not logged in; no login command means not checked', async () => {
  const dir = h.tmpDir();
  fake(dir, 'codex', { loginExit: 1 });
  fake(dir, 'gemini');
  const r = by(await known.detect({ cwd: dir, env: envFor(dir), engines: { codex: { command: 'codex' } } }));
  assert.equal(r.codex.login, 'not-logged-in');
  assert.equal(r.gemini.login, 'not-checked');
  assert.equal(r.gemini.reason, 'gemini-missing');
});

test('a login command slower than the limit ends in not checked: timed out, and does not hang', async () => {
  const dir = h.tmpDir();
  fake(dir, 'codex', { loginSleepMs: 120000 });
  const t0 = Date.now();
  const r = by(await known.detect({ cwd: dir, env: envFor(dir), engines: { codex: { command: 'codex' } }, timeoutMs: 3000 }));
  const took = Date.now() - t0;
  assert.equal(r.codex.login, 'not-checked');
  assert.equal(r.codex.reason, 'timed-out');
  // the version probe shares the limit; on a slow machine it may time out too, so the version is not asserted here
  assert.ok(took < 20000, `took ${took} ms: the limit (3 s per call) did not end the 120 s login`);
});

test('a version line is cut in length and passes through redaction', async () => {
  const dir = h.tmpDir();
  fake(dir, 'gemini', { version: `tool token=abcdef1234567890abcdef ${'x'.repeat(300)}` });
  const r = by(await known.detect({ cwd: dir, env: envFor(dir), engines: {} }));
  assert.ok(r.gemini.version.length <= 120);
  assert.doesNotMatch(r.gemini.version, /abcdef1234567890abcdef/);
});

test('only a .ps1 wrapper on PATH: not found, with the reason, never started', { skip: !WIN }, async () => {
  const dir = h.tmpDir();
  fs.writeFileSync(path.join(dir, 'gemini.ps1'), 'throw "must not run"\r\n');
  const r = by(await known.detect({ cwd: dir, env: envFor(dir), engines: { gemini: { command: 'gemini' } } }));
  assert.equal(r.gemini.kind, 'configured-missing');
  assert.equal(r.gemini.reason, 'powershell-only');
  assert.ok(r.gemini.file.toLowerCase().endsWith('gemini.ps1'));
});

function doctor(args, env) {
  const r = spawnSync(process.execPath, [h.BIN, ...args, 'doctor'], { cwd: h.tmpDir(), encoding: 'utf8', env });
  return r.stdout;
}

test('crew doctor lines and --json fields, English and zh-TW; the config is not written', () => {
  const dir = h.tmpDir();
  fake(dir, 'codex');
  fake(dir, 'gemini');
  fs.mkdirSync(path.dirname(paths.configFile()), { recursive: true });
  const cfgText = JSON.stringify({ version: 1, engines: { codex: { command: 'codex', args: [] }, ghost: { command: 'definitely-not-installed-xyz', args: [] } } });
  fs.writeFileSync(paths.configFile(), cfgText);
  const env = { ...envFor(dir), CREWGATE_ENGINE_PROBE_MS: '60000' };
  const en = JSON.parse(doctor(['--json'], env)).checks.filter((c) => c.name === 'engine');
  const get = (n) => en.find((c) => c.engine.name === n);
  assert.equal(get('codex').status, 'ok');
  assert.match(get('codex').detail, /^codex: codex \(.*\); version: codex 1\.2\.3; login: logged in$/);
  assert.equal(get('ghost').status, 'warn');
  assert.match(get('ghost').detail, /^ghost: "definitely-not-installed-xyz" not found on PATH/);
  assert.equal(get('gemini').status, 'ok');
  assert.match(get('gemini').detail, /login: not checked \(No usable Gemini login detected.*Login with Google.*\)\. Found but not configured: add it with `crew init --add-engine gemini`/);
  assert.equal(get('grok').detail, 'grok: not installed');
  assert.deepEqual(Object.keys(get('gemini').engine).sort(), ['command', 'file', 'kind', 'login', 'name', 'reason', 'version']);
  const zh = doctor(['--lang', 'zh-TW'], env);
  assert.match(zh, /grok：未安裝/);
  assert.match(zh, /登入：已登入/);
  assert.equal(fs.readFileSync(paths.configFile(), 'utf8'), cfgText);
  fs.rmSync(paths.configFile(), { force: true });
});
