'use strict';

// Known AI engines and their detection (used by `crew doctor`; step n3 reuses detect()).
// A template is one object per engine.
//   command  executable looked up on PATH
//   login    arguments of the login-state command (exit 0 = logged in), or null when none is known
//   worker   opt-in worker template; candidate is an inactive probe recipe, never proposed
//   review   the engine definition (same fields as engines.<name> in the global config) that works as reviewer and refuter
//   verified true when `review` was run on a real machine; `note` says why not otherwise
// Templates are never merged into the global config: they are for detection and proposals only.
// Nothing here prints or writes any config.
const { spawn, spawnSync } = require('child_process');
const execx = require('../core/exec');
const redact = require('../core/redact');

const KNOWN = {
  codex: {
    command: 'codex',
    login: ['login', 'status'],
    review: { command: 'codex', args: ['exec', '-s', 'read-only', '--skip-git-repo-check', '-'] },
    verified: true,
  },
  gemini: {
    workerNote: 'wf.doctor.workerGemini',
    // Inactive candidates are deliberately excluded from proposalFor.
    candidate: {
      args: ['--approval-mode', 'auto_edit', '--sandbox', '{model_args}', '-o', 'json', '-p', 'Follow the instructions on stdin.'],
      model_args: ['-m', '{model}'], prompt: 'stdin', result: 'stdout', result_path: 'response',
    },
    command: 'gemini',
    login: null,
    review: { command: 'gemini', args: ['--approval-mode', 'plan', '--skip-trust', '-o', 'json', '-p', 'Follow the instructions given on stdin.'], prompt: 'stdin', result: 'stdout', result_path: 'response' },
    verified: false,
    note: 'not verified: worker isolation and review output have not been confirmed',
  },
  grok: {
    worker: {
      args: ['--permission-mode', 'dontAsk', '--tools', 'Read,Edit,Write', '--allow', 'Write(./**)', '--allow', 'Edit(./**)',
        '--no-subagents', '{model_args}', '{effort_args}', '--output-format', 'json', '--prompt-file', '{prompt_file}'],
      model_args: ['--model', '{model}'], effort_args: ['--reasoning-effort', '{effort}'],
      prompt: 'file', result: 'stdout', result_path: 'text',
    },
    tiers: {
      light: { model: 'grok-4.7-build-fast', effort: 'low' },
      standard: { model: 'grok-4.7', effort: 'low' },
      deep: { model: 'grok-4.7', effort: 'medium' },
      max: { model: 'grok-4.7', effort: 'high' },
    },
    command: 'grok',
    login: null,
    review: { command: 'grok', args: ['--permission-mode', 'plan', '--max-turns', '80', '--reasoning-effort', 'low', '--output-format', 'json', '--prompt-file', '{prompt_file}'], prompt: 'file', result: 'stdout', result_path: 'text' },
    verified: true,
  },
  agy: {
    command: 'agy', login: null,
    workerNote: 'wf.doctor.workerAgy',
    review: { command: 'agy', args: ['--mode', 'plan', '--sandbox', '--output-format', 'json', '-p', 'Read {prompt_file} and follow its instructions.'], prompt: 'file', result_path: 'response' },
    verified: false,
    note: 'Review mode unverified. Worker disabled: --sandbox allowed edits outside the worktree.',
    candidate: {
      args: ['--mode', 'accept-edits', '--sandbox', '{model_args}', '{effort_args}', '--output-format', 'json', '--json-schema', '{schema_file}', '-p', 'Read {prompt_file} and follow its instructions.'],
      model_args: ['--model', '{model}'], effort_args: ['--effort', '{effort}'],
      prompt: 'file', result: 'stdout', result_path: 'structured_output',
    },
  },
};

const DEFAULT_LIMIT_MS = 5000;
const VERSION_MAX = 120;
const OUT_CAP = 64 * 1024;

// Test aid, not a user setting (not in the docs or the config schema): CREWGATE_ENGINE_PROBE=off in the environment
// given to detect() resolves commands on PATH as before but starts no process; version and login are then reported
// as not checked, with the reason 'probe-off'. The test helper sets it, so the tests never start a real codex/gemini/grok.
function probeOff(env) {
  return !!env && env.CREWGATE_ENGINE_PROBE === 'off';
}

// Limit per call: option, else CREWGATE_ENGINE_PROBE_MS (tests), else 5 seconds.
function limitMs(opts) {
  const n = Number(opts && opts.timeoutMs != null ? opts.timeoutMs : process.env.CREWGATE_ENGINE_PROBE_MS);
  return n > 0 ? n : DEFAULT_LIMIT_MS;
}

// Runs a program without a shell and without a window, stdin closed, ending after `ms`.
// -> { status, stdout, stderr, timedOut, error }; never rejects.
function runLimited(file, args, { env, cwd, ms }) {
  return new Promise((resolve) => {
    const plan = execx.spawnPlan(file, args, { platform: process.platform });
    let out = '';
    let err = '';
    let done = false;
    let child;
    const finish = (r) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ status: null, stdout: out, stderr: err, timedOut: false, error: null, ...r });
    };
    const timer = setTimeout(() => {
      if (child && child.pid) {
        // a .cmd wrapper runs the tool as a child of cmd.exe: end the whole tree, by pid
        if (process.platform === 'win32') {
          try { spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true, stdio: 'ignore', timeout: 3000 }); } catch { /* best effort */ }
        } else {
          try { child.kill('SIGKILL'); } catch { /* already gone */ }
        }
        try { child.stdout.destroy(); child.stderr.destroy(); } catch { /* ignore */ }
      }
      finish({ timedOut: true });
    }, ms);
    try {
      child = spawn(plan.file, plan.args, { ...plan.options, env, cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      return finish({ error: e });
    }
    child.stdout.on('data', (d) => { if (out.length < OUT_CAP) out += d.toString('utf8'); });
    child.stderr.on('data', (d) => { if (err.length < OUT_CAP) err += d.toString('utf8'); });
    child.on('error', (e) => finish({ error: e }));
    child.on('close', (code) => finish({ status: code }));
  });
}

function firstLine(text) {
  for (const l of String(text || '').split(/\r?\n/)) {
    const t = l.trim();
    if (t) return t;
  }
  return '';
}

// Windows: no .exe/.cmd/.bat/.com but a same-named .ps1 on PATH
function ps1Only(command, env, cwd) {
  if (process.platform !== 'win32') return null;
  return execx.resolveCommand(command, { env: { ...env, PATHEXT: '.PS1' }, cwd });
}

async function probe(name, command, template, file, env, cwd, ms, noLogin) {
  const res = { version: '', versionReason: '', login: 'not-checked', reason: '' };
  const v = await runLimited(file, ['--version'], { env, cwd, ms });
  if (v.timedOut) res.versionReason = 'timed-out';
  else if (v.error) res.versionReason = 'start-failed';
  else {
    const line = firstLine(v.stdout) || firstLine(v.stderr);
    if (line) res.version = redact.clean(line, VERSION_MAX);
    else res.versionReason = 'no-output';
  }
  if (noLogin) return res; // the login command touches an account: only `crew doctor` runs it
  if (name === 'gemini') {
    res.reason = 'gemini-' + require('../core/gemini').authHint(env);
    return res;
  }
  if (!template || !template.login) {
    res.reason = 'no-login-command';
    return res;
  }
  const l = await runLimited(file, template.login, { env, cwd, ms });
  if (l.timedOut) res.reason = 'timed-out';
  else if (l.error) res.reason = 'start-failed';
  else res.login = l.status === 0 ? 'logged-in' : 'not-logged-in';
  return res;
}

// engines: the global config's engines object ({ name: { command, args } }).
// -> [{ name, kind, command, file, version, versionReason, login, reason }]
//   kind: 'configured' | 'configured-missing' | 'unconfigured' | 'not-installed'
//   noLogin: true skips the login command (login stays 'not-checked', reason '')
//   login: 'logged-in' | 'not-logged-in' | 'not-checked' (reason says why); reason on a missing engine: 'powershell-only' or ''
async function detect({ cwd, env, engines, timeoutMs, noLogin } = {}) {
  const e = env || process.env;
  const dir = cwd || process.cwd();
  const ms = limitMs({ timeoutMs });
  const configured = engines && typeof engines === 'object' ? engines : {};
  const names = [...Object.keys(configured), ...Object.keys(KNOWN).filter((k) => !(k in configured))];
  return Promise.all(names.map(async (name) => {
    const isConf = name in configured;
    const eng = configured[name];
    const template = Object.prototype.hasOwnProperty.call(KNOWN, name) ? KNOWN[name] : null;
    const command = isConf ? (eng && typeof eng.command === 'string' ? eng.command : '') : template.command;
    const file = execx.resolveCommand(command, { env: e, cwd: dir });
    const base = { name, command, file: file || '', version: '', versionReason: '', login: 'not-checked', reason: '' };
    if (!file) {
      const ps = command ? ps1Only(command, e, dir) : null;
      return { ...base, kind: isConf ? 'configured-missing' : 'not-installed', ...(ps ? { reason: 'powershell-only', file: ps } : {}) };
    }
    if (probeOff(e)) return { ...base, kind: isConf ? 'configured' : 'unconfigured', versionReason: 'probe-off', reason: 'probe-off' };
    return { ...base, kind: isConf ? 'configured' : 'unconfigured', ...(await probe(name, command, template, file, e, dir, ms, !!noLogin)) };
  }));
}

// Propose a review definition and only a tested worker. Include prompt/result/result_path
// only where they differ from the defaults (stdin, stdout, none). -> object, or null for an unknown name.
function proposalFor(name) {
  if (!Object.prototype.hasOwnProperty.call(KNOWN, name)) return null;
  const r = KNOWN[name].review;
  const entry = { command: r.command, args: [...(r.args || [])] };
  if (r.prompt && r.prompt !== 'stdin') entry.prompt = r.prompt;
  if (r.result && r.result !== 'stdout') entry.result = r.result;
  if (r.result_path) entry.result_path = r.result_path;
  if (KNOWN[name].worker) Object.assign(entry, { worker: KNOWN[name].worker, tiers: KNOWN[name].tiers });
  return entry;
}

module.exports = { KNOWN, detect, proposalFor, runLimited, DEFAULT_LIMIT_MS };
