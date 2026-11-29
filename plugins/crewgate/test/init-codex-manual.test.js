'use strict';

// crew init: the three manual Codex steps at the end of the run, and doctor's Codex hook line (only with a .codex folder).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./helpers');
const u = require('./workflow-util');
const hookseen = require('../lib/core/hookseen');

h.setupHome();

test('init --engine codex prints exactly three manual items (en) and carries them in --json', () => {
  const repo = h.makeRepo();
  const r = h.crew(['init', '--engine', 'codex'], repo);
  assert.equal(r.code, 0, r.err);
  const lines = r.out.split('\n');
  const at = lines.findIndex((l) => l.includes('Three things only you can do'));
  assert.ok(at > 0, r.out);
  assert.match(lines[at + 1], /^ {2}1\. .*`\/hooks`/);
  assert.match(lines[at + 2], /^ {2}2\. .*`crew`.*~\/\.crewgate/);
  assert.match(lines[at + 3], /^ {2}3\. .*`\/hooks`.*plugin update/);
  assert.equal(lines.slice(at + 4).filter((l) => /^ {2}\d\. /.test(l)).length, 0);
  const j = u.crewJson(['init', '--engine', 'codex'], repo);
  assert.equal(j.data.manual_steps.length, 3);
  assert.ok(j.data.manual_steps[0].includes('/hooks'));
});

test('init --engine codex --lang zh-TW prints the items in Chinese', () => {
  const repo = h.makeRepo();
  const r = h.crew(['init', '--engine', 'codex', '--lang', 'zh-TW'], repo);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes('只有你能做'), r.out);
  assert.match(r.out, /\n {2}1\. .*\/hooks/);
  assert.match(r.out, /\n {2}3\. .*再信任一次/);
});

test('init without Codex prints and returns no manual items; AGENTS.md never carries them', () => {
  const repo = h.makeRepo();
  const j = u.crewJson(['init'], repo);
  assert.equal(j.code, 0, j.err);
  assert.equal(j.data.manual_steps, undefined);
  assert.ok(!h.crew(['init'], repo).out.includes('/hooks'));
  const repo2 = h.makeRepo();
  assert.equal(h.crew(['init', '--engine', 'codex'], repo2).code, 0);
  const md = fs.readFileSync(path.join(repo2, 'AGENTS.md'), 'utf8');
  assert.ok(!md.includes('/hooks') && !md.includes('Three things'));
});

const codexLine = (repo) => u.crewJson(['doctor'], repo).data.checks.find((c) => c.name === 'codexhooks');

test('doctor: Codex hook line only with .codex; never seen vs seen', () => {
  const repo = h.makeRepo();
  assert.equal(h.crew(['init'], repo).code, 0);
  assert.equal(codexLine(repo), undefined, 'no .codex, no line');
  fs.mkdirSync(path.join(repo, '.codex'));
  const none = codexLine(repo);
  assert.ok(none && none.status === 'ok' && /cannot tell/.test(none.detail) && /no hook event has been recorded/.test(none.detail), JSON.stringify(none));
  assert.ok(none.detail.includes('/hooks'));
  const id = u.crewJson(['doctor'], repo).data.checks.find((c) => c.name === 'registration').detail.split(' ')[0];
  hookseen.note(id, 'session-start');
  const seen = codexLine(repo);
  assert.ok(/cannot tell/.test(seen.detail) && /last 20/.test(seen.detail) && !/no hook event/.test(seen.detail), JSON.stringify(seen));
  assert.match(h.crew(['doctor'], repo).out, /OK {4}Codex hooks: cannot tell/);
});
