'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./helpers');
const u = require('./workflow-util');

h.setupHome();

function project() {
  const main = u.initRepo();
  u.patchCfg(main, (c) => { c.worktree = { remove_on_merge: false }; });   // task merge keeps the worktree, so doctor has something to list
  h.git(main, 'add', '-A');
  h.git(main, 'commit', '-q', '-m', 'crew files');
  return main;
}
function worker(main, name) {
  const wt = `${h.tmpDir('crew-dwt-')}${path.sep}wt`;
  h.git(main, 'worktree', 'add', '-q', wt, '-b', `feat/${name}`);
  fs.writeFileSync(path.join(wt, `${name}.txt`), 'x\n');
  h.git(wt, 'add', `${name}.txt`);
  h.git(wt, 'commit', '-q', '-m', `work ${name}`);
  return { wt, task: u.createTask(main, { branch: `feat/${name}`, worktree: wt }) };
}
function accepted(main, name) {
  const w = worker(main, name);
  assert.equal(h.crew(['task', 'report', w.task.id, '--report-file', u.reportFiles().report], w.wt).code, 0);
  assert.equal(h.crew(['task', 'accept', w.task.id, '--read-by-orchestrator', 'read the one-line change'], main).code, 0);
  return w;
}
function merged(main, name) {
  const w = accepted(main, name);
  h.git(main, 'merge', '-q', '--no-ff', '-m', `merge ${name}`, `feat/${name}`);
  const r = u.crewJson(['task', 'merge', w.task.id], main);
  assert.equal(r.code, 0, r.err);
  return w;
}
const doctor = (main) => u.crewJson(['doctor'], main);
const wts = (r) => r.data.checks.filter((c) => c.name === 'worktrees');
const of = (r, id) => wts(r).find((c) => c.worktree.task === id && c.worktree.verdict !== 'merged-not-recorded');

test('merged task with a clean worktree is removable; doctor prints the command and removes nothing', () => {
  const main = project();
  const A = merged(main, 'a');
  const r = doctor(main);
  const e = of(r, A.task.id);
  assert.equal(e.status, 'warn');
  assert.equal(e.worktree.verdict, 'removable');
  assert.equal(e.worktree.state, 'merged');
  const sum = wts(r).find((c) => c.worktree.verdict === 'summary');
  assert.equal(sum.worktree.command, 'crew task clean --apply');
  assert.match(sum.detail, /crew task clean --apply/);
  assert.match(sum.detail, /Nothing was removed/);
  assert.ok(fs.existsSync(A.wt));
  const text = h.crew(['doctor'], main).out;
  assert.match(text, /Task worktrees: .*can be removed/);
});

test('dirty worktree and unmerged branch are kept with the reason; in-progress task is kept', () => {
  const main = project();
  const B = merged(main, 'b');
  fs.writeFileSync(path.join(B.wt, 'scratch.txt'), 'x\n');
  const C = worker(main, 'c');
  assert.equal(h.crew(['task', 'cancel', C.task.id], main).code, 0);
  const D = worker(main, 'd');
  const r = doctor(main);
  assert.equal(of(r, B.task.id).worktree.reason, 'dirty');
  assert.equal(of(r, B.task.id).status, 'ok');
  assert.equal(of(r, C.task.id).worktree.reason, 'cancelled');
  const d = of(r, D.task.id);
  assert.equal(d.worktree.reason, 'in-progress');
  assert.match(d.detail, /task still in progress/);
  assert.ok(!wts(r).some((c) => c.worktree.verdict === 'summary'));
});

test('merged on record but branch not in HEAD: kept as not-merged', () => {
  const main = project();
  const w = accepted(main, 'e');
  assert.equal(u.crewJson(['task', 'merge', w.task.id], main).code, 0);
  const r = doctor(main);
  const e = of(r, w.task.id);
  assert.equal(e.worktree.verdict, 'kept');
  assert.equal(e.worktree.reason, 'not-merged');
});

test('accepted task whose branch is already merged: hint with the command that records it', () => {
  const main = project();
  const w = accepted(main, 'f');
  const tip = h.git(main, 'rev-parse', `feat/f`).trim();
  h.git(main, 'merge', '-q', '--no-ff', '-m', 'merge f', 'feat/f');
  const r = doctor(main);
  const hint = wts(r).find((c) => c.worktree.verdict === 'merged-not-recorded');
  assert.equal(hint.status, 'warn');
  assert.equal(hint.worktree.task, w.task.id);
  assert.equal(hint.worktree.command, `crew task merge ${w.task.id} --note ${tip}`);
  assert.match(hint.detail, /Recording the merge is what lets its worktree be cleaned/);
  assert.match(hint.detail, new RegExp(`crew task merge ${w.task.id} --note ${tip}`));
  assert.equal(r.data.checks.filter((c) => c.name === 'worktrees' && c.status === 'warn').length >= 1, true);
});

test('a worktree no task knows is listed as not recognised, status ok', () => {
  const main = project();
  const wt = `${h.tmpDir('crew-dwt-')}${path.sep}other`;
  h.git(main, 'worktree', 'add', '-q', wt, '-b', 'side/x');
  const r = doctor(main);
  const e = wts(r).find((c) => c.worktree.verdict === 'not-recognised');
  assert.equal(e.status, 'ok');
  assert.equal(e.worktree.branch, 'side/x');
  assert.match(e.detail, /not recognised/);
  assert.equal(wts(r).length, 1);
  assert.match(h.crew(['--lang', 'zh-TW', 'doctor'], main).out, /任務工作樹: 未識別/);
});

test('no worktrees at all: no worktree line, no error', () => {
  const main = project();
  const r = doctor(main);
  assert.equal(r.code, 0, r.err);
  assert.equal(wts(r).length, 0);
});

test('outside a project doctor does not fail on worktrees', () => {
  const dir = h.tmpDir('crew-nonproj-');
  const r = u.crewJson(['doctor'], dir);
  assert.equal(wts(r).length, 0);
});

// The state that doctor must not change.
function snapshot(main, wtDirs) {
  const dirs = [main, ...wtDirs];
  return JSON.stringify([
    h.git(main, 'worktree', 'list', '--porcelain'),
    h.git(main, 'branch', '--list'),
    ...dirs.map((d) => (fs.existsSync(d) ? h.git(d, 'status', '--porcelain') : 'gone')),
  ]);
}
function readonlySetup() {
  const main = project();
  const A = merged(main, 'a');
  const B = merged(main, 'b');
  fs.writeFileSync(path.join(B.wt, 'scratch.txt'), 'x\n');
  const D = worker(main, 'd');
  return { main, dirs: [A.wt, B.wt, D.wt] };
}

test('doctor is read-only: worktrees, branches and status are identical before and after', () => {
  const { main, dirs } = readonlySetup();
  const before = snapshot(main, dirs);
  assert.equal(doctor(main).code, 0);
  assert.equal(h.crew(['doctor'], main).code, 0);
  assert.equal(snapshot(main, dirs), before);
});

test('control: the same comparison differs after crew task clean --apply', () => {
  const { main, dirs } = readonlySetup();
  const before = snapshot(main, dirs);
  assert.equal(h.crew(['task', 'clean', '--apply'], main).code, 0);
  assert.notEqual(snapshot(main, dirs), before);
});

test('survey stops at the time limit: tasks not reached are not-checked and the call returns promptly', () => {
  const worktrees = require('../lib/features/worktrees');
  const main = project();
  const A = merged(main, 'a');
  const B = merged(main, 'b');
  const C = merged(main, 'c');
  const list = [A, B, C].map((w, i) => ({ id: w.task.id, state: 'merged', branch: `feat/${['a', 'b', 'c'][i]}`, worktree: w.wt }));
  let calls = 0;
  const now = () => (++calls <= 2 ? 0 : 1000);   // start + first task are inside the limit, everything after is over it
  const t0 = Date.now();
  const s = worktrees.survey({ path: main }, list, main, {}, { limitMs: 10, now });
  assert.ok(Date.now() - t0 < 5000);
  assert.equal(s.rows.length, 3);
  assert.notEqual(s.rows[0].reason, 'not-checked');
  assert.equal(s.rows[1].reason, 'not-checked');
  assert.equal(s.rows[2].reason, 'not-checked');
  assert.equal(s.rows[1].removable, false);
});
