'use strict';
// The prompt an external engine gets for a task review or refute says first that everything is in the message, so a
// CLI with read-only tools (grok in plan mode) answers instead of checking the diff file by file.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./helpers');
const u = require('./workflow-util');

h.setupHome();
const paths = require('../lib/core/paths');

const FINDING = u.finding('f1', { line: 1, symbol: 'x', snippet: 'module.exports = 1 + 1;', evidence: ['src/x.js:1'] });
// Saves its stdin per role and answers with one finding (reviewer) or one verdict (refuter).
const FAKE = [
  "const fs = require('fs');",
  "let input = '';",
  "process.stdin.on('data', (d) => { input += d; });",
  "process.stdin.on('end', () => {",
  "  const [dir] = process.argv.slice(2);",
  "  const refuter = /You are the crew refuter/.test(input);",
  "  fs.writeFileSync(dir + (refuter ? '/ref.txt' : '/rev.txt'), input);",
  "  console.log(JSON.stringify(refuter ? [{ id: 'f1', verdict: 'upheld', evidence: 'src/x.js:1 yes' }]",
  `    : ${JSON.stringify([FINDING])}));`,
  "});",
].join('\n');

test('task review and refute prompts for an external engine start with the inline-only line', () => {
  const scratch = h.tmpDir();
  const script = u.writeFile(scratch, 'fake.js', FAKE);
  fs.mkdirSync(path.dirname(paths.configFile()), { recursive: true });
  fs.writeFileSync(paths.configFile(), JSON.stringify({ version: 1, engines: { fake: { command: process.execPath, args: [script, scratch] } } }));
  const repo = u.initRepo();
  const base = h.git(repo, 'rev-parse', '--abbrev-ref', 'HEAD');
  h.git(repo, 'add', '.');
  h.git(repo, 'commit', '-q', '-m', 'crew init');
  h.git(repo, 'checkout', '-q', '-b', 'feat/i');
  u.writeFile(repo, 'src/x.js', 'module.exports = 1 + 1;\n');
  h.git(repo, 'add', '.');
  h.git(repo, 'commit', '-q', '-m', 'work');
  h.git(repo, 'checkout', '-q', base);
  u.patchCfg(repo, (c) => {
    c.roles.reviewer = { engine: 'fake', model: 'inherit', agent: 'crew-reviewer', fallback: 'none' };
    c.roles.refuter = { engine: 'fake', model: 'inherit', agent: 'crew-refuter', fallback: 'none' };
  });
  const t = u.createTask(repo, { branch: 'feat/i' });
  const r = u.crewJson(['review', 'run', t.id], repo);
  assert.equal(r.code, 0, r.err);
  const f = u.crewJson(['review', 'filter', t.id], repo);
  assert.equal(f.code, 0, f.err);
  const first = (name) => fs.readFileSync(path.join(scratch, name), 'utf8').split('\n')[0];
  for (const name of ['rev.txt', 'ref.txt']) {
    assert.match(first(name), /^Everything you need is in this message: do not read files, search or run commands\./, name);
  }
  assert.match(fs.readFileSync(path.join(scratch, 'rev.txt'), 'utf8'), /module\.exports = 1 \+ 1/);
});
