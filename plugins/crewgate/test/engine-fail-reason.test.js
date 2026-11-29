'use strict';
// The one-line reason of a failed engine says why: a JSON error on stderr gives its message, a lone brace is never the reason.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./helpers');
const u = require('./workflow-util');

h.setupHome();
const paths = require('../lib/core/paths');
const engine = require('../lib/features/engine');

// argv: the stderr text (JSON string in a file) and the exit code.
const FAKE = [
  "const fs = require('fs');",
  "process.stdin.resume();",
  "process.stdin.on('end', () => {",
  "  const [file, code] = process.argv.slice(2);",
  "  process.stderr.write(fs.readFileSync(file, 'utf8'));",
  "  process.exit(Number(code));",
  "});",
].join('\n');

function failWith(stderr, code = 41) {
  const scratch = h.tmpDir();
  const script = u.writeFile(scratch, 'fake-engine.js', FAKE);
  const errFile = u.writeFile(scratch, 'err.txt', stderr);
  fs.mkdirSync(path.dirname(paths.configFile()), { recursive: true });
  fs.writeFileSync(paths.configFile(), JSON.stringify({ version: 1, engines: { fake: { command: process.execPath, args: [script, errFile, String(code)] } } }));
  const r = engine.run({ cwd: scratch, name: 'fake', input: 'prompt' });
  assert.ok(r.fail, 'the engine failed');
  assert.equal(r.fail.key, 'wf.review.engineFailed');
  assert.equal(r.fail.reason, r.fail.vars.detail);
  return r.fail.reason;
}

test('a pretty-printed JSON error on stderr gives its message and the exit code', () => {
  const obj = { session_id: 'abc', error: { type: 'Error', message: 'When using Gemini API, you must specify the GEMINI_API_KEY environment variable.', code: 41 } };
  const reason = failWith(JSON.stringify(obj, null, 2) + '\n');
  assert.equal(reason, 'When using Gemini API, you must specify the GEMINI_API_KEY environment variable. (exit 41)');
});

test('a JSON error after plain text lines still gives its message', () => {
  const reason = failWith('warming up\n' + JSON.stringify({ error: { message: 'quota gone' } }, null, 2) + '\n', 3);
  assert.equal(reason, 'quota gone (exit 3)');
});

test('plain stderr gives its last line', () => {
  assert.equal(failWith('first line\nError: usage limit reached\n', 1), 'Error: usage limit reached');
});

test('stderr ending in a lone brace gives the last text line', () => {
  assert.equal(failWith('Error: something broke\nat frame\n}\n', 1), 'at frame');
});

test('empty stderr gives the exit code', () => {
  assert.equal(failWith('', 7), 'exit 7');
});
