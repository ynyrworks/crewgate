'use strict';

// CREWGATE_ENGINE_PROBE=off (a test aid): detect/doctor/init resolve the engine on PATH but start nothing.
// The only engine here is a fake codex that writes a marker file whenever it is started; PATH holds nothing else of the machine's.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const h = require('./helpers');
const known = require('../lib/features/knownengines');

h.setupHome();
const WIN = process.platform === 'win32';

test('setupHome turns engine probing off for the whole test process', () => {
  delete process.env.CREWGATE_ENGINE_PROBE;
  h.setupHome();
  assert.equal(process.env.CREWGATE_ENGINE_PROBE, 'off');
});

function setup() {
  const dir = h.tmpDir();
  const marker = path.join(dir, 'started.txt');
  const js = path.join(dir, 'fake.js');
  fs.writeFileSync(js, [
    `require('fs').appendFileSync(${JSON.stringify(marker)}, process.argv.slice(2).join(' ') + '\\n');`,
    "if (process.argv[2] === '--version') console.log('codex 9.9.9');",
    'process.exit(0);',
  ].join('\n'));
  for (const name of ['codex', 'gemini']) { // codex is configured by default, gemini is what init proposes
    if (WIN) fs.writeFileSync(path.join(dir, name + '.cmd'), `@echo off
"${process.execPath}" "%~dp0${path.basename(js)}" %*
`);
    else {
      fs.writeFileSync(path.join(dir, name), `#!/bin/sh
exec "${process.execPath}" "${js}" "$@"
`);
      fs.chmodSync(path.join(dir, name), 0o755);
    }
  }
  const g = spawnSync(WIN ? 'where' : 'which', ['git'], { encoding: 'utf8' });
  const first = (g.stdout || '').split(/\r?\n/).find(Boolean);
  const env = { ...process.env, CREWGATE_ENGINE_PROBE_MS: '60000' };
  for (const k of Object.keys(env)) if (k.toLowerCase() === 'path') delete env[k];
  env[WIN ? 'Path' : 'PATH'] = [dir, path.dirname(process.execPath), first ? path.dirname(first) : null, ...(WIN ? [] : ['/usr/bin', '/bin'])].filter(Boolean).join(path.delimiter);
  return { dir, marker, env };
}

function run(args, cwd, env) {
  const r = spawnSync(process.execPath, [h.BIN, ...args], { cwd, encoding: 'utf8', env });
  return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
}

test('switch off: detect, crew doctor --json and crew init start no engine; the file is still resolved; version and login say not checked', async () => {
  const s = setup();
  const env = { ...s.env, CREWGATE_ENGINE_PROBE: 'off' };
  const d = (await known.detect({ cwd: s.dir, env, engines: {} })).find((x) => x.name === 'codex');
  assert.ok(d.file.toLowerCase().startsWith(s.dir.toLowerCase()));
  assert.equal(d.kind, 'unconfigured');
  assert.equal(d.version, '');
  assert.equal(d.versionReason, 'probe-off');
  assert.equal(d.login, 'not-checked');
  assert.equal(d.reason, 'probe-off');

  const doc = run(['--json', 'doctor'], h.tmpDir(), env);
  const c = JSON.parse(doc.out).checks.find((x) => x.name === 'engine' && x.engine.name === 'codex');
  assert.ok(c.engine.file.toLowerCase().startsWith(s.dir.toLowerCase()));
  assert.equal(c.engine.version, '');
  assert.equal(c.engine.login, 'not-checked');
  assert.equal(c.engine.reason, 'probe-off');
  assert.match(c.detail, /not read \(probing is switched off\)/);
  assert.match(c.detail, /not checked \(probing is switched off\)/);
  assert.match(run(['--lang', 'zh-TW', 'doctor'], h.tmpDir(), env).out, /未檢查（探測已關閉）/);

  const init = run(['init'], h.makeRepo(), env);
  assert.equal(init.code, 0, init.err);
  assert.match(init.out, /Engine found but not configured: gemini/);
  assert.ok(JSON.parse(run(['--json', 'init'], h.makeRepo(), env).out).engines_proposed[0].file.toLowerCase().startsWith(s.dir.toLowerCase()));
  assert.equal(fs.existsSync(s.marker), false, 'a fake codex was started although probing is off');
});

test('control: the same calls with the switch on do start the fake codex', async () => {
  const s = setup();
  const env = { ...s.env, CREWGATE_ENGINE_PROBE: 'on' };
  const d = (await known.detect({ cwd: s.dir, env, engines: {} })).find((x) => x.name === 'codex');
  assert.equal(d.version, 'codex 9.9.9');
  assert.equal(d.login, 'logged-in');
  assert.equal(fs.existsSync(s.marker), true);
  fs.rmSync(s.marker);
  const c = JSON.parse(run(['--json', 'doctor'], h.tmpDir(), env).out).checks.find((x) => x.name === 'engine' && x.engine.name === 'codex');
  assert.equal(c.engine.version, 'codex 9.9.9');
  assert.equal(fs.existsSync(s.marker), true, 'doctor did not start the fake');
  fs.rmSync(s.marker);
  assert.equal(run(['init'], h.makeRepo(), env).code, 0);
  assert.equal(fs.existsSync(s.marker), true, 'init did not start the fake');
});

test('i18n: the new reason exists in both languages', () => {
  const dir = path.join(__dirname, '..', 'lib', 'i18n');
  for (const l of ['en', 'zh-TW']) {
    const j = JSON.parse(fs.readFileSync(path.join(dir, `workflow.${l}.json`), 'utf8'));
    assert.ok(j['wf.doctor.engineReason.probe-off']);
  }
});
