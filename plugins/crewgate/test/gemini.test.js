'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const h = require('./helpers');
const u = require('./workflow-util');
const config = require('../lib/core/config');
const { authHint, childEnv } = require('../lib/core/gemini');

test('Gemini checks local login hints without requiring a key or mutating settings', () => {
  const home = h.tmpDir();
  const dir = path.join(home, '.gemini');
  fs.mkdirSync(dir);
  const env = { HOME: home, USERPROFILE: home };
  const select = (value) => u.writeFile(dir, 'settings.json', JSON.stringify(value));
  assert.equal(authHint(env), 'missing');
  assert.equal(authHint({ ...env, GEMINI_API_KEY: 'fixture' }), 'key');
  select({ security: { auth: { selectedType: 'oauth-personal' } } });
  assert.equal(authHint(env), 'oauth');
  select({ selectedAuthType: 'oauth-personal' });
  assert.equal(authHint(env), 'oauth');
  const file = select({ security: { auth: { selectedType: 'gemini-api-key' } } });
  assert.equal(authHint(env), 'missing');
  fs.writeFileSync(file, '{');
  assert.equal(authHint(env), 'missing');
  u.writeFile(dir, 'oauth_creds.json', '');
  assert.equal(childEnv(authHint(env), env).GOOGLE_GENAI_USE_GCA, 'true');
  assert.equal(env.GOOGLE_GENAI_USE_GCA, undefined);
  assert.equal(fs.readFileSync(file, 'utf8'), '{');
});

test('explicit Gemini worker stops before dispatch without auth, then receives OAuth mode', () => {
  h.setupHome();
  const dir = h.tmpDir();
  process.env.GEMINI_CLI_HOME = dir;
  for (const key of ['GEMINI_API_KEY', 'GOOGLE_GENAI_USE_GCA', 'GOOGLE_GENAI_USE_VERTEXAI', 'GOOGLE_GEMINI_BASE_URL']) delete process.env[key];
  const repo = u.initRepo();
  h.git(repo, 'config', 'user.name', 'Test');
  h.git(repo, 'config', 'user.email', 'test@example.test');
  h.git(repo, 'config', 'commit.gpgsign', 'false');
  const script = u.writeFile(dir, 'fake.js', [
    "const fs = require('fs'); fs.readFileSync(0, 'utf8');",
    "fs.writeFileSync('mode.txt', String(process.env.GOOGLE_GENAI_USE_GCA));",
    "console.log(JSON.stringify({ changes: 'c', tests: 't', assumptions: 'none', realenv: 'no' }));",
  ].join('\n'));
  config.saveGlobal({ engines: { gemini: { command: process.execPath, worker: {
    args: [script], prompt: 'stdin', result: 'stdout',
  } } } });
  const task = u.crewJson(['task', 'create', '--title', 'auth', '--brief-file', u.writeFile(dir, 'brief.md', h.GOOD_BRIEF), '--worktree', path.join(dir, 'wt')], repo);
  const run = () => u.crewJson(['task', 'run', task.data.task.id, '--engine', 'gemini'], repo);
  const stopped = run();
  assert.notEqual(stopped.code, 0);
  assert.match(stopped.out + stopped.err, /Login with Google/);
  fs.mkdirSync(path.join(dir, '.gemini'));
  u.writeFile(dir, '.gemini/oauth_creds.json', '');
  const result = run();
  assert.equal(result.code, 0, result.err + result.out);
  assert.equal(fs.readFileSync(path.join(result.data.worktree, 'mode.txt'), 'utf8'), 'true');
});
