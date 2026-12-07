#!/usr/bin/env node
'use strict';

// Single hook entry point: node crew-hook.js <event>
// Contract: read all of stdin, never throw, print exactly one JSON object ({} when there is
// nothing to say), exit 0. The handler runs in a worker thread so that a hard timer in the
// main thread can answer `{}` even if the handler is stuck in synchronous work (git, locks).
const path = require('path');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');

const EVENTS = ['session-start', 'user-prompt-submit', 'pre-tool-use', 'post-tool-use', 'subagent-start',
  'subagent-stop', 'stop', 'pre-compact', 'session-end'];
const MAX_STDIN = 64 * 1024 * 1024;
const { guardMs } = require('../lib/hooks/timeouts');
const { bashNoop } = require('../lib/hooks/prefilter');

function normEvent(x) {
  const s = String(x || '').replace(/([a-z])([A-Z])/g, '$1-$2').replace(/_/g, '-').toLowerCase();
  return EVENTS.includes(s) ? s : null;
}

function main() {
  const event = normEvent(process.argv[2]);
  let done = false;
  let worker = null;
  const finish = (text) => {
    if (done) return;
    done = true;
    let out = '{}';
    try { if (typeof text === 'string' && JSON.parse(text) && typeof JSON.parse(text) === 'object') out = text; } catch { /* keep {} */ }
    process.stdout.on('error', () => process.exit(0));
    process.stdout.write(`${out}\n`, () => process.exit(0));
  };
  if (!event) return finish('{}');
  // A failure that answers {} is written to <home>/hook-errors.jsonl (never throws), so it is not silent.
  const fail = (kind, msg) => {
    if (done) return;
    try { require('../lib/core/hooklog').log(event, kind, msg); } catch { /* logging must not break the hook */ }
    finish('{}');
  };

  // Keep lock waits short: a hook must not hold up the session.
  if (!process.env.CREWGATE_LOCK_WAIT_MS) process.env.CREWGATE_LOCK_WAIT_MS = '500';
  const guard = Number(process.env.CREWGATE_HOOK_GUARD_MS) || guardMs(event);
  setTimeout(() => fail('guard', `no answer within ${guard} ms`), guard).unref();

  const chunks = [];
  let size = 0;
  let over = false;
  let started = false;
  const start = () => {
    if (started) return;
    started = true;
    if (over) return fail('error', 'stdin larger than the limit');
    // Fast path: PreToolUse for a Bash command that is not a push / merge / PR has nothing to do. Answer here,
    // before the worker thread and the rest of crewgate are loaded (every Bash call passes through this hook).
    if (event === 'pre-tool-use' || event === 'post-tool-use') {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        const payload = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
        // when each shell command ran and for which agent, so a leftover process can be traced to its worker (shellwin.js)
        require('../lib/hooks/shellwin').note(event, payload);
        if (event === 'pre-tool-use' && bashNoop(payload)) return finish('{}');
      } catch { /* not JSON or unusual: take the normal path */ }
    }
    try {
      worker = new Worker(__filename, { workerData: { event, input: Buffer.concat(chunks).toString('utf8') } });
      worker.on('message', (m) => finish(m));
      worker.on('error', (e) => fail('error', e && e.message));
      worker.on('exit', (code) => fail('worker_exit', `worker exited (code ${code}) without an answer`));
    } catch (e) { fail('error', e && e.message); }
  };
  if (process.stdin.isTTY) return start();
  process.stdin.on('data', (c) => { size += c.length; if (size <= MAX_STDIN) chunks.push(c); else over = true; });
  process.stdin.on('end', start);
  process.stdin.on('error', start);
}

function work() {
  let out = '{}';
  try {
    const { event, input } = workerData;
    if (EVENTS.includes(event)) {
      if (process.env.CREWGATE_TEST === '1' && process.env.CREWGATE_HOOK_TEST_SLEEP_MS) { // test-only: simulates a stuck handler
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(process.env.CREWGATE_HOOK_TEST_SLEEP_MS) || 0);
      }
      if (process.env.CREWGATE_TEST === '1' && process.env.CREWGATE_HOOK_TEST_THROW) throw new Error(process.env.CREWGATE_HOOK_TEST_THROW); // test-only
      let payload = {};
      try {
        const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
        const parsed = text.trim() ? JSON.parse(text) : {};
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) payload = parsed;
      } catch { /* malformed JSON: treat as empty */ }
      require(path.join(__dirname, '..', 'lib', 'hooks', 'common.js')).setEvent(event);
      const mod = require(path.join(__dirname, '..', 'lib', 'hooks', `${event}.js`));
      const r = mod.run(payload);
      if (r && typeof r === 'object') out = JSON.stringify(r);
    }
  } catch (e) { /* any internal error: {} */
    try { require('../lib/core/hooklog').log(workerData.event, 'error', e && e.message); } catch { /* ignore */ }
  }
  parentPort.postMessage(out);
}

if (isMainThread) main(); else work();
