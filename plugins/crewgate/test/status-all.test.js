'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./helpers');
const u = require('./workflow-util');

const home = h.setupHome();
const paths = require('../lib/core/paths');
const status = require('../lib/commands/status');

function repo() {
  const main = u.initRepo();
  h.git(main, 'add', '-A');
  h.git(main, 'commit', '-q', '-m', 'crew files');
  return main;
}
function worker(main, name) {
  const wt = `${h.tmpDir('crew-sa-')}${path.sep}wt`;
  h.git(main, 'worktree', 'add', '-q', wt, '-b', `feat/${name}`);
  return { wt, task: u.createTask(main, { branch: `feat/${name}`, worktree: wt }) };
}
const all = (cwd, extra = []) => u.crewJson(['status', '--all', ...extra], cwd);
const byPath = (r, p) => r.data.projects.find((x) => x.path === p);

// Project A: 2 created tasks (one with a worktree on disk) + 1 returned-or-reported task, 1 draft plan.
// Project B: 1 created task whose worktree folder is gone, 0 plans.
const A = repo();
const B = repo();
const wa = worker(A, 'a1');
u.createTask(A, { title: 'Second' });
assert.equal(h.crew(['plan', 'new', 'p1', '--title', 'T', '--goal', 'G'], A).code, 0);
const wb = worker(B, 'b1');
h.git(B, 'worktree', 'remove', '--force', wb.wt);

function snapshot(main, id) {
  const listing = [];
  const walk = (d) => {
    for (const n of fs.readdirSync(d).sort()) {
      const f = path.join(d, n);
      const s = fs.lstatSync(f);
      listing.push(`${path.relative(home, f)} ${s.size} ${s.mtimeMs}`);
      if (s.isDirectory()) walk(f);
    }
  };
  walk(paths.projectDir(id));
  return {
    wt: h.git(main, 'worktree', 'list', '--porcelain'), br: h.git(main, 'branch', '--list'),
    st: h.git(main, 'status', '--porcelain'), listing,
  };
}

test('counts tasks per state, plans in progress and worktrees left for each project', () => {
  const r = all(A);
  assert.equal(r.code, 0, r.err);
  const a = byPath(r, A);
  const b = byPath(r, B);
  assert.deepEqual(a.tasks, { created: 2 });
  assert.equal(a.plans_open, 1);
  assert.equal(a.worktrees_left, 1);
  assert.deepEqual(b.tasks, { created: 1 });
  assert.equal(b.plans_open, 0);
  assert.equal(b.worktrees_left, 0, 'a worktree folder that is gone is not counted');
  assert.equal(r.data.totals.worktrees_left, 1);
  assert.equal(r.data.totals.plans_open, 1);
  assert.equal(r.data.timed_out, false);
  assert.ok(fs.existsSync(wa.wt));
});

test('text output: one line per project and a totals line; without --all only the current project', () => {
  const r = h.crew(['status', '--all'], A);
  const lines = r.out.split(/\r?\n/);
  assert.equal(lines.length, 3);
  assert.match(lines.find((l) => l.includes(A)), /created 2.*plans in progress: 1.*worktrees left: 1/);
  assert.match(lines[2], /^Total: 2 projects/);
  const one = h.crew(['status'], A);
  assert.equal(one.out.split(/\r?\n/).length, 1);
  assert.ok(one.out.includes(A) && !one.out.includes(B));
  const none = h.crew(['status'], h.tmpDir('crew-sa-none-'));
  assert.equal(none.code, 0);
  assert.match(none.out, /Not inside a registered project/);
});

test('read-only: git state and the project data folders are identical before and after', () => {
  const ids = [A, B].map((p) => byPath(all(A), p).id);
  const before = [snapshot(A, ids[0]), snapshot(B, ids[1])];
  assert.equal(h.crew(['status', '--all'], A).code, 0);
  assert.deepEqual([snapshot(A, ids[0]), snapshot(B, ids[1])], before);
});

test('a project whose folder was deleted is unreadable; the others still print', () => {
  const gone = repo();
  const gid = byPath(all(A), gone).id;
  fs.rmSync(gone, { recursive: true, force: true });
  const r = all(A);
  assert.equal(r.code, 0, r.err);
  const g = r.data.projects.find((x) => x.id === gid);
  assert.match(g.error, /folder missing/);
  assert.equal(byPath(r, A).tasks.created, 2);
  const t = h.crew(['status', '--all'], A);
  assert.match(t.out.split(/\r?\n/).find((l) => l.includes(gone)), /unreadable: folder missing/);
});

test('a folder that is no longer a git repository is unreadable', () => {
  const x = repo();
  fs.rmSync(path.join(x, '.git'), { recursive: true, force: true });
  const r = all(A);
  assert.match(byPath(r, x).error, /not a git repository/);
});

test('time limit: with the limit reached the remaining projects say not checked', () => {
  const projects = require('../lib/core/project').list();
  assert.ok(projects.length >= 2);
  let t = 0;
  const clock = () => { t += 1000; return t; };
  const res = status.collect({ projects, limitMs: 1500, now: clock });
  assert.equal(res.timed_out, true);
  assert.ok(res.projects.some((p) => p.unchecked), 'some project is not checked');
  assert.equal(res.totals.not_checked, res.projects.filter((p) => p.unchecked).length);
  // control: with the limit switched off every project is checked
  t = 0;
  const off = status.collect({ projects, limitMs: 1e12, now: clock });
  assert.equal(off.timed_out, false);
  assert.ok(off.projects.every((p) => !p.unchecked));
});

test('--timeout 0 checks nothing and exits 0; a bad value is a usage error', () => {
  const r = all(A, ['--timeout', '0']);
  assert.equal(r.code, 0);
  assert.equal(r.data.timed_out, true);
  assert.ok(r.data.projects.every((p) => p.error === 'time limit'));
  assert.match(h.crew(['status', '--all', '--timeout', 'x'], A).err, /seconds/);
  assert.equal(h.crew(['status', '--all', '--timeout', 'x'], A).code, 2);
  const text = h.crew(['status', '--all', '--timeout', '0'], A).out;
  assert.match(text, /not checked: time limit/);
});

test('crew --help lists status and zh-TW usage exists', () => {
  assert.match(h.crew(['--help', '--all'], A).out, /^\s*status\s/m);
  assert.match(h.crew(['status', '--help', '--lang', 'zh-TW'], A).out, /唯讀/);
});
