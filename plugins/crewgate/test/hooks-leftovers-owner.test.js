'use strict';

// Leftovers are traced to the worker whose shell command made them (shell-call windows + process creation times), so a
// process another worker or the orchestrator started no longer warns about this worker, and this worker's own still does.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const h = require('./helpers');
const L = require('../lib/hooks/leftovers');
const W = require('../lib/hooks/shellwin');

h.setupHome();

const CLAUDE = 100;
const row = (pid, ppid, name, created) => ({ pid, ppid, name, ...(created ? { created } : {}) });
const base = [row(100, 1, 'claude.exe', 1), row(200, 100, 'bash.exe', 50), row(300, 100, 'node.exe', 60)];
const rec = (extra) => ({ id: 'tu-1', task: 't-1', worker: true, ts: 1000, snap: { pids: [100, 200, 300], ts: 1000 }, ...extra });
const other = { id: 'tu-2', task: 't-2', worker: true, stopped: false, ts: 1100, snap: { pids: [100, 200, 300], ts: 1100 } };
// worker A ran commands 2000-3000 and 10000-11000; worker B 5000-5500; the orchestrator 7000-7500 (windows stay over 1 s apart: the end slack)
const WINDOWS = [
  { agent: 'A', start: 2000, end: 3000 }, { agent: 'B', start: 5000, end: 5500 }, { agent: '', start: 7000, end: 7500 },
  { agent: 'A', start: 10000, end: 11000 },
];
const chk = (rows, deps) => L.check('p', rec(), [other], { list: () => rows, claudePid: CLAUDE, selfPid: 999, roots: [], agentId: 'A', windows: WINDOWS, ...deps });

test('another worker\'s leftover does not warn about this worker; the orchestrator\'s neither', () => {
  // B's command left a node whose parent shell is gone; the orchestrator left a sleep under its live shell
  const rows = [...base, row(400, 7777, 'node.exe', 5200), row(500, 100, 'bash.exe', 7100), row(501, 500, 'sleep.exe', 7200)];
  const r = chk(rows);
  assert.strictEqual(r.count, 0);
  assert.strictEqual(r.attributed, true);
  assert.strictEqual(r.others, 3);
});

test('this worker\'s own leftover still warns: an orphan made in its window, and a live child of its background shell', () => {
  const rows = [...base, row(400, 7777, 'node.exe', 2500), row(600, 100, 'bash.exe', 10100), row(601, 600, 'python.exe', 15000)];
  const r = chk(rows);
  assert.strictEqual(r.count, 3);
  assert.deepStrictEqual(r.programs, { 'node.exe': 1, 'bash.exe': 1, 'python.exe': 1 });
});

test('a process made while two agents ran commands is unclear, not a warning', () => {
  const both = [...WINDOWS, { agent: 'B', start: 2400, end: 2600 }];
  const r = chk([...base, row(400, 7777, 'node.exe', 2500)], { windows: both });
  assert.deepStrictEqual([r.count, r.unclear, r.others], [0, 1, 0]);
});

test('control: without the windows the same other-worker leftover is counted against this worker', () => {
  const rows = [...base, row(400, 7777, 'node.exe', 5200)];
  const r = chk(rows, { windows: null, agentId: undefined });
  assert.strictEqual(r.count, 1);
  assert.notStrictEqual(r.attributed, true);
});

test('no window of this agent, or a missing creation time, falls back to the old count', () => {
  assert.notStrictEqual(chk([...base, row(400, 7777, 'node.exe', 2500)], { agentId: 'Z' }).attributed, true);
  assert.notStrictEqual(chk([...base, row(400, 7777, 'node.exe')]).attributed, true);
});

test('parsers read the creation time (Windows ms, ps etime) and still read the old shapes', () => {
  assert.deepStrictEqual(L.parseWin('12,4,1700000000000,node.exe\r\n13,4,0,System\r\n14,4,a b.exe\r\n'), [
    row(12, 4, 'node.exe', 1700000000000), row(13, 4, 'System'), row(14, 4, 'a b.exe')]);
  assert.deepStrictEqual(L.parsePosix('  22     1   01:05 /usr/bin/node\n 23 1 2-03:00:00 my prog\n 24 1 sh\n', 1000000), [
    row(22, 1, 'node', 1000000 - 65000), row(23, 1, 'my prog', 1000000 - (2 * 24 + 3) * 3600000), row(24, 1, 'sh')]);
  assert.strictEqual(L.etimeSeconds('10:00'), 600);
  assert.strictEqual(L.etimeSeconds('x'), null);
});

test('shellwin: notes are written only while armed, and pair start and end by tool_use_id', () => {
  const pid = 424242;
  const p = (extra) => ({ tool_name: 'Bash', tool_use_id: 'u1', agent_id: 'A', ...extra });
  assert.strictEqual(W.note('pre-tool-use', p(), pid), false);
  assert.ok(W.arm(pid));
  assert.strictEqual(W.note('pre-tool-use', p(), pid), true);
  assert.strictEqual(W.note('post-tool-use', p(), pid), true);
  assert.strictEqual(W.note('pre-tool-use', p({ tool_name: 'Read' }), pid), false);
  W.note('pre-tool-use', p({ tool_use_id: 'u2', agent_id: undefined }), pid);
  const w = W.windows(pid);
  assert.strictEqual(w.length, 2);
  assert.strictEqual(w[0].agent, 'A');
  assert.ok(Number.isFinite(w[0].end) && w[0].end >= w[0].start);
  assert.deepStrictEqual([w[1].agent, w[1].end], ['', Infinity]);
});

test('hook entry: a shell PreToolUse and PostToolUse each write a line while armed (fast path included)', () => {
  const script = path.join(__dirname, '..', 'scripts', 'crew-hook.js');
  const run = (event, payload) => spawnSync(process.execPath, [script, event], { input: JSON.stringify(payload), encoding: 'utf8', windowsHide: true, env: process.env, timeout: 30000 });
  // the hook's parent is this test process: arm for it
  W.arm(process.pid);
  const before = fs.existsSync(W.file(process.pid)) ? fs.readFileSync(W.file(process.pid), 'utf8').split('\n').filter(Boolean).length : 0;
  const pay = { tool_name: 'Bash', tool_use_id: 'hook-u1', agent_id: 'ag-x', tool_input: { command: 'ls' }, session_id: 's', cwd: process.cwd() };
  assert.strictEqual(run('pre-tool-use', pay).status, 0);
  assert.strictEqual(run('post-tool-use', pay).status, 0);
  const lines = fs.readFileSync(W.file(process.pid), 'utf8').split('\n').filter(Boolean).slice(before).map((l) => JSON.parse(l));
  assert.deepStrictEqual(lines.map((l) => [l.a, l.e, l.u]), [['ag-x', 's', 'hook-u1'], ['ag-x', 'e', 'hook-u1']]);
});

test('real listing on this machine carries a creation time for this process', () => {
  const rows = L.list({}, 20000);
  assert.ok(rows, 'listing failed');
  const me = rows.find((r) => r.pid === process.pid);
  assert.ok(me && Number.isFinite(me.created), JSON.stringify(me));
  assert.ok(Math.abs(me.created - (Date.now() - process.uptime() * 1000)) < 5000, `${me.created} vs start ${Date.now() - process.uptime() * 1000}`);
});
