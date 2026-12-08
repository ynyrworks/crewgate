'use strict';
// Engine cooldown: an engine that fails with a usage, quota or rate limit cools until its reset time and the role's next
// roster engine is used; once the time has passed the engine is used again.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./helpers');
const u = require('./workflow-util');

h.setupHome();
const paths = require('../lib/core/paths');
const events = require('../lib/core/events');
const project = require('../lib/core/project');
const cd = require('../lib/core/cooldown');

test.beforeEach(() => fs.rmSync(cd.file(), { force: true }));

const NOW = Date.parse('2026-12-08T10:00:00Z');
const H = 3600 * 1000;

test('isLimit: usage, quota and rate limits; not other failures', () => {
  for (const t of ['Error: usage limit reached', 'Rate limit exceeded', 'HTTP 429 Too Many Requests', 'insufficient_quota', 'RESOURCE_EXHAUSTED: quota', "You've hit your usage limit", 'You exceeded your current quota']) assert.ok(cd.isLimit(t), t);
  for (const t of ['segmentation fault', 'command not found', 'exit 1', 'Error: invalid model', 'listening on port 4290']) assert.ok(!cd.isLimit(t), t);
});

test('resetAt: reads "in 3h 20m", Retry-After seconds, an ISO time and "at 3:05 PM"; nothing named gives the default', () => {
  assert.equal(cd.resetAt('Rate limit. Please try again in 3h 20m.', NOW), NOW + 3 * H + 20 * 60000);
  assert.equal(cd.resetAt("You've hit your usage limit. Try again in 4 days 3 hours.", NOW), NOW + 99 * H);
  assert.equal(cd.resetAt('429; retry after 90 seconds', NOW), NOW + 90000);
  assert.equal(cd.resetAt('HTTP 429\nRetry-After: 120', NOW), NOW + 120000);
  assert.equal(cd.resetAt('quota exceeded, resets at 2026-12-08T13:30:00Z', NOW), Date.parse('2026-12-08T13:30:00Z'));
  const at = new Date(cd.resetAt('usage limit reached, try again at 3:05 PM', NOW));
  assert.deepEqual([at.getHours(), at.getMinutes()], [15, 5]);
  assert.ok(at.getTime() > NOW && at.getTime() <= NOW + 24 * H);
  assert.equal(cd.resetAt('usage limit reached', NOW), null);
  assert.deepEqual(cd.untilOf('usage limit reached', NOW), { until: NOW + cd.DEFAULT_MS, named: false });
  // kept between 1 minute and 7 days
  assert.equal(cd.untilOf('rate limit, retry after 1 seconds', NOW).until, NOW + 60000);
  assert.equal(cd.untilOf('rate limit, try again in 30 days', NOW).until, NOW + 7 * 24 * H);
});

test('mark, cooling and recovery: cooling until the time, back after it', () => {
  const u1 = cd.mark('codex', 'usage limit, try again in 2 hours', NOW);
  assert.deepEqual(u1, { until: NOW + 2 * H, named: true });
  assert.ok(cd.cooling('codex', NOW + H));
  assert.ok(!cd.cooling('codex', NOW + 2 * H + 1));
  assert.ok(!cd.cooling('grok', NOW));
  assert.deepEqual(Object.keys(cd.list(NOW)), ['codex']);
});

// --- through `crew review run`: engines a then b on the reviewer roster
const FAKE = [
  "const fs = require('fs');",
  "let i = ''; process.stdin.on('data', (d) => { i += d; });",
  "process.stdin.on('end', () => {",
  "  const [count, mode] = process.argv.slice(2);",
  "  fs.appendFileSync(count, 'x');",
  "  if (mode === 'limit') { process.stderr.write('Error: rate limit exceeded.\\nPlease try again in 2h.\\n'); process.exit(1); }",
  "  if (mode === 'crash') { process.stderr.write('Error: internal error'); process.exit(1); }",
  "  console.log('[]');",
  "});",
].join('\n');

function setup(modeA, modeB = 'ok', roles = { reviewer: { engines: ['a', 'b'] } }) {
  const scratch = h.tmpDir();
  const script = u.writeFile(scratch, 'fake.js', FAKE);
  const ca = path.join(scratch, 'a.count');
  const cb = path.join(scratch, 'b.count');
  fs.mkdirSync(path.dirname(paths.configFile()), { recursive: true });
  fs.writeFileSync(paths.configFile(), JSON.stringify({ version: 1, engines: { a: { command: process.execPath, args: [script, ca, modeA] }, b: { command: process.execPath, args: [script, cb, modeB] } }, roles }));
  const repo = u.initRepo();
  const base = h.git(repo, 'rev-parse', '--abbrev-ref', 'HEAD');
  h.git(repo, 'add', '.');
  h.git(repo, 'commit', '-q', '-m', 'init');
  h.git(repo, 'checkout', '-q', '-b', 'feat/c');
  u.writeFile(repo, 'src/x.js', 'module.exports = 3;\n');
  h.git(repo, 'add', '.');
  h.git(repo, 'commit', '-q', '-m', 'w');
  h.git(repo, 'checkout', '-q', base);
  u.patchCfg(repo, (c) => { for (const k of ['reviewer', 'refuter']) delete c.roles[k].engine; });
  const t = u.createTask(repo, { branch: 'feat/c' });
  const pid = project.findByCwd(repo).id;
  const runs = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').length : 0);
  return { repo, t, a: () => runs(ca), b: () => runs(cb), ev: (type) => events.read(pid).filter((e) => e.type === type) };
}

test('a usage limit cools the engine until the named reset and the next roster engine answers; later rounds skip it; after the reset it is used again', () => {
  const s = setup('limit');
  const before = Date.now();
  const r = u.crewJson(['review', 'run', s.t.id], s.repo);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.data.engine, 'b');
  assert.equal(r.data.cooled[0].engine, 'a');
  assert.ok(Math.abs(r.data.cooled[0].until - (before + 2 * H)) < 60000, String(r.data.cooled[0].until - before));
  assert.deepEqual([s.a(), s.b()], [1, 1]);
  const ev = s.ev('engine.cooldown');
  assert.equal(ev.length, 1);
  assert.deepEqual([ev[0].data.engine, ev[0].data.role, ev[0].data.named], ['a', 'reviewer', true]);
  // the next round: a is still cooling, so it is not run at all
  const r2 = h.crew(['review', 'run', s.t.id, '--round', '2'], s.repo);
  assert.equal(r2.code, 0, r2.err);
  assert.deepEqual([s.a(), s.b()], [1, 2]);
  assert.match(r2.out, /Engine a is cooling after a usage limit until/);
  // `crew roles` shows it: the reviewer is on b for now, and a says until when
  const ro = u.crewJson(['roles'], s.repo);
  assert.equal(ro.data.roles.find((x) => x.role === 'reviewer').engine, 'b');
  assert.ok(ro.data.engines.find((e) => e.name === 'a').cooling_until > Date.now());
  assert.match(h.crew(['roles'], s.repo).out, /a: defined, command found; usage limit, not used until/);
  // the reset time has passed: a is asked again
  const all = JSON.parse(fs.readFileSync(cd.file(), 'utf8'));
  all.a.until = Date.now() - 1000;
  fs.writeFileSync(cd.file(), JSON.stringify(all));
  const r3 = u.crewJson(['review', 'run', s.t.id, '--round', '3'], s.repo);
  assert.equal(r3.code, 0, r3.err);
  assert.equal(s.a(), 2);
});

test('a failure that is not a limit does not cool and does not move to the next engine (old fallback)', () => {
  const s = setup('crash');
  const r = u.crewJson(['review', 'run', s.t.id], s.repo);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.data.engine, 'a');
  assert.equal(r.data.fallback.engine, 'a');
  assert.equal(s.b(), 0);
  assert.ok(!fs.existsSync(cd.file()) || !cd.cooling('a'));
});

test('every roster engine at its limit: the Claude subagent, with one line per cooled engine', () => {
  const s = setup('limit', 'limit');
  const r = h.crew(['review', 'run', s.t.id], s.repo);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Engine b failed \(Please try again in 2h\.\); using the Claude subagent instead\./);
  assert.match(r.out, /Engine a is at its usage limit: not used until/);
  assert.match(r.out, /Engine b is at its usage limit: not used until/);
  assert.deepEqual([s.a(), s.b()], [1, 1]);
});

test('--engine names one engine: it runs even while cooling', () => {
  const s = setup('ok');
  cd.mark('a', 'usage limit, try again in 5 hours');
  const r = u.crewJson(['review', 'run', s.t.id, '--engine', 'a'], s.repo);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.data.engine, 'a');
  assert.equal(s.a(), 1);
});
