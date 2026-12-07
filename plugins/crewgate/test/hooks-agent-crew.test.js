'use strict';

// A crew subagent never runs the orchestrator's crew commands: it cannot dispatch or cancel a task, accept, merge, answer
// a gate, change a plan, finalize a review, promote a lesson or set a project up. The rule was only written in the agent
// files before; here a hook enforces it. Its own commands (task report, slot run, review submit, reads) still pass.
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./hooks-helpers');
const limits = require('../lib/hooks/agentlimits');
const { bashNoop } = require('../lib/hooks/prefilter');

const ROLES = ['crew-worker', 'crew-reviewer', 'crew-refuter', 'crew-investigator'];
const CLI = 'node "C:\\Users\\me\\.crewgate\\bin\\crew.js"';

const DENIED = [
  'task create --title x --brief-file b.md', 'task send-back t-1 --note x', 'task accept t-1', 'task merge t-1 --note abc',
  'task cancel t-1', 'task run t-1 --engine codex', 'task clean --apply',
  'gate ask merge --task t-1 --detail x', 'gate answer g-1 yes --quote "ok"',
  'plan new p --title T --goal G', 'plan add p "step"', 'plan finalize p --gate g-1', 'plan accept p n1', 'plan drift p --answer add',
  'plan edit p n1 "x"', 'plan link p n1 t-1', 'plan review run p', 'plan review finalize p',
  'review run t-1', 'review filter t-1', 'review finalize t-1', 'review dismiss t-1 f1 --reason x', 'review keep t-1 f1 --reason x',
  'review followup t-1 f1 --done-when x',
  'lesson promote k --rule x', 'lesson retire k', 'handoff create --title x --body-file b.md', 'handoff accept h-1',
  'release record 1.0.0', 'init --force', 'update apply',
];

const ALLOWED = [
  'task report t-1 --report-file r.md --packet-file p.md', 'task show t-1', 'task list', 'task clean',
  'slot run -- npm test', 'review submit t-1 --round 1', 'review submit t-1 --round 1 --kind refutations', 'review show t-1',
  'plan review submit p --round 1', 'plan list', 'plan show p', 'lesson find cache --paths "src/**"', 'lesson add --key k --text x --kind send-back',
  'task --help', 'gate answer --help', 'plan help',
];

test('every crew role is denied the orchestrator\'s crew commands, whatever path the CLI has', () => {
  for (const type of ROLES) {
    for (const c of DENIED) {
      for (const cli of [CLI, 'node /home/me/.crewgate/bin/crew.js', 'crew', 'crew.cmd', 'node crew.js']) {
        const hit = limits.scan(`${cli} ${c}`, type);
        assert.ok(hit && hit.crew, `${type}: ${cli} ${c}`);
      }
    }
  }
});

test('a crew role keeps its own crew commands and reads', () => {
  for (const type of ROLES) {
    for (const c of ALLOWED) assert.equal(limits.scan(`${CLI} ${c}`, type), null, `${type}: ${c}`);
  }
});

test('found behind a wrapper, a chain, a variable or a timeout', () => {
  for (const c of [`cd /r && ${CLI} task accept t-1`, `bash -c '${CLI} gate answer g-1 yes'`, `powershell -Command "crew plan finalize p"`,
    `FOO=1 ${CLI} task create --title x --brief-file b`, `timeout 60 ${CLI} task send-back t-1 --note x`,
    `${CLI} task report t-1 --report-file r.md; ${CLI} task accept t-1`]) {
    assert.ok(limits.scan(c, 'crew-worker'), c);
  }
});

test('the orchestrator and other subagents are not limited; a crew word inside text is not a command', () => {
  assert.equal(limits.limited('general-purpose'), false);
  assert.equal(limits.limited(''), false);
  for (const c of ['echo "crew task accept t-1"', 'grep -n "task accept" lib/commands/task.js', 'git commit -m "crew task create"',
    'node scripts/run-tests.js task accept', 'node -e "console.log(1)"']) {
    assert.equal(limits.scan(c, 'crew-worker'), null, c);
  }
});

test('prefilter: a subagent\'s bare crew call leaves the fast path', () => {
  assert.equal(bashNoop({ tool_name: 'Bash', tool_input: { command: 'crew task accept t-1' }, agent_id: 'a' }), false);
  assert.equal(bashNoop({ tool_name: 'Bash', tool_input: { command: 'crew task accept t-1' } }), true);
});

test('hook: a worker that tries to accept its own task is denied and the event names the command, not its arguments', () => {
  const f = H.fixture();
  H.start(f);
  const r = H.runHook('pre-tool-use', H.base(f, {
    tool_name: 'Bash', tool_use_id: 'tu-9', agent_id: 'ag-9', agent_type: 'crewgate:crew-worker',
    tool_input: { command: `${CLI} task accept t-20990101-secret` },
  }), { cwd: f.repo });
  const out = r.json && r.json.hookSpecificOutput;
  assert.equal(out && out.permissionDecision, 'deny', r.out);
  assert.match(out.permissionDecisionReason, /crew task accept/);
  assert.match(out.permissionDecisionReason, /orchestrator/);
  const ev = H.evs(f, 'agent.limit');
  assert.equal(ev.length, 1);
  assert.equal(ev[0].data.command, 'crew task accept');
  assert.ok(!JSON.stringify(ev[0]).includes('secret'));
});

test('hook: the same call from the main session (the orchestrator) is not denied by this check', () => {
  const f = H.fixture();
  H.start(f);
  const r = H.runHook('pre-tool-use', H.base(f, { tool_name: 'Bash', tool_use_id: 'tu-8', tool_input: { command: `${CLI} task accept t-1` } }), { cwd: f.repo });
  const out = r.json && r.json.hookSpecificOutput;
  assert.notEqual(out && out.permissionDecision, 'deny', r.out);
});
