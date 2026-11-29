'use strict';

// Runs an external review engine (Codex CLI and the like) for a reviewer or refuter prompt. Shared by the task review
// (commands/review.js) and the plan review (commands/plan.js). The prompt goes in on stdin, the engine is read-only
// by its configured args, and it has 15 minutes. Engine output is untrusted: callers sanitize what comes back.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const execx = require('../core/exec');
const config = require('../core/config');
const json = require('../core/json');
const events = require('../core/events');
const { CrewError } = require('../core/errors');
const { clean } = require('../core/redact');
const rv = require('./review');
const def = require('./enginedef');

const TIMEOUT_MS = 15 * 60 * 1000;
const RESULT_FILE_MAX = 16 * 1024 * 1024;

// A fallback reason is one short line: the last non-empty stderr line when there is stderr, whitespace collapsed.
function oneLine(text) {
  const lines = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return clean((lines.length ? lines[lines.length - 1] : '').replace(/\s+/g, ' '), 200);
}

// The reason of a failed engine run: the message of a JSON error on stderr, else the last stderr line that has a letter
// or digit (a lone brace is no reason), else the exit code.
function failReason(r) {
  const err = String(r.stderr || '').trim();
  let msg = '';
  let json = false;
  if (err) {
    const starts = [0];
    for (let i = err.indexOf('\n{'); i >= 0; i = err.indexOf('\n{', i + 1)) starts.push(i + 1);
    for (const s of starts) {
      let o = null;
      try { o = JSON.parse(err.slice(s)); } catch { continue; }
      if (!o || typeof o !== 'object' || Array.isArray(o)) continue;
      const m = [o.error && o.error.message, o.message, o.error].find((x) => typeof x === 'string' && x.trim());
      if (m) { msg = m.replace(/\s+/g, ' ').trim().slice(0, 160); json = true; break; }
    }
    if (!msg) {
      const lines = err.split(/\r?\n/).map((l) => l.trim()).filter((l) => /[\p{L}\p{N}]/u.test(l));
      if (lines.length) msg = lines[lines.length - 1].replace(/\s+/g, ' ');
    }
  }
  const hasStatus = r.status !== null && r.status !== undefined;
  if (r.error && r.error.message) {
    if (!msg) return oneLine(r.error.message);
    // The engine said why before its stdin closed: its message first, the process error in short form after it.
    const short = String(r.error.code || String(r.error.message).trim().split(/\s+/).pop()).slice(0, 40);
    const suffix = hasStatus ? ` (exit ${r.status}; ${short})` : ` (spawn error: ${short})`;
    return oneLine(clean(msg, 200 - suffix.length).replace(/\s+/g, ' ') + suffix);
  }
  if (json) return oneLine(msg + (hasStatus ? ` (exit ${r.status})` : ''));
  return msg ? oneLine(msg) : oneLine(`exit ${r.status}`);
}

// Throws when `name` is not an engine of the global config; call it before anything is written.
function check(name) {
  const e = config.globalEngines()[name];
  if (!e || !e.command) throw new CrewError('wf.review.noEngine', { name });
  def.readReview(name, e);
}

// The result file is read only from the path Crewgate chose: a regular file (not a link), at most RESULT_FILE_MAX bytes.
function readResultFile(file) {
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.size > RESULT_FILE_MAX) return null;
    return fs.readFileSync(file, 'utf8');
  } catch { return null; }
}

// Turns the raw output into a list: -> { list } | { text } (the text to keep) + { reason }.
function parseOutput(raw, resultPath) {
  if (!resultPath) return { list: rv.extractJsonArray(raw), reason: 'no JSON array in the engine output' };
  let wrapper;
  try { wrapper = JSON.parse(String(raw).trim()); } catch { return { list: null, reason: `engine output is not JSON (result_path "${resultPath}")` }; }
  const v = def.pickPath(wrapper, resultPath);
  if (Array.isArray(v)) return { list: v, reason: '' };
  if (typeof v !== 'string') return { list: null, reason: `field "${resultPath}" is missing or not a string in the engine output` };
  return { list: rv.extractJsonArray(v), reason: `no JSON array in field "${resultPath}" of the engine output` };
}

// -> { list } on success, or { fail: { key, vars, reason } } when the engine could not give an array.
// A missing engine name in the global config is a setup error and still throws.
// `input` may be a function: the prompt is built after the engine is known to exist.
// `engineTxt` (a path): where the stdout is kept when it holds no JSON array.
function run({ cwd, name, input, engineTxt }) {
  const eng = config.globalEngines()[name];
  if (!eng || !eng.command) throw new CrewError('wf.review.noEngine', { name });
  const d = def.readReview(name, eng);
  const file = execx.resolveCommand(eng.command, { cwd });
  if (!file) {
    return { fail: { key: 'wf.review.engineNotFound', vars: { name, command: eng.command }, reason: oneLine(`command "${eng.command}" was not found on PATH`) } };
  }
  let tmp = '';
  try {
    const values = { cwd };
    let prompt = typeof input === 'function' ? input() : input;
    if (d.prompt === 'file' || d.result === 'file') {
      tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'crewgate-engine-'));
      values.prompt_file = path.join(tmp, 'prompt.txt');
      values.result_file = path.join(tmp, 'result.txt');
    }
    if (d.prompt === 'file') {
      fs.writeFileSync(values.prompt_file, String(prompt), { mode: 0o600 });
      prompt = '';
    }
    const plan = execx.spawnPlan(file, d.args.map((el) => def.substitute(el, values)));
    const r = spawnSync(plan.file, plan.args, {
      input: prompt, cwd, encoding: 'utf8', timeout: TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024, windowsHide: true, ...plan.options,
    });
    if (r.error || r.status !== 0) {
      const detail = failReason(r);
      return { fail: { key: 'wf.review.engineFailed', vars: { name, detail }, reason: detail } };
    }
    const raw = d.result === 'file' ? readResultFile(values.result_file) : r.stdout;
    const out = raw === null ? { list: null, reason: 'the engine left no readable result file' } : parseOutput(raw, d.resultPath);
    if (!out.list) {
      if (engineTxt) json.saveRaw(engineTxt, clean(raw === null ? r.stdout : raw, 20000));
      return { fail: { key: 'wf.review.noJson', vars: { name, file: engineTxt || '' }, reason: out.reason } };
    }
    return { list: out.list };
  } finally {
    if (tmp) { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ } }
  }
}

const fallbackOf = (cfg, role) => (((cfg.roles || {})[role] || {}).fallback === 'none' ? 'none' : 'claude');

// A failed run: throw the old error (fallback "none") or record the fallback and return { engine, reason }.
function onFail(projectId, cfg, { role, name, fail, round, scope, task }) {
  if (fallbackOf(cfg, role) === 'none') throw new CrewError(fail.key, fail.vars);
  const data = { role, engine: name, reason: fail.reason, round, scope };
  events.append(projectId, { type: 'review.engine_fallback', src: 'cli', ...(task ? { task } : {}), data });
  return { engine: name, reason: fail.reason };
}

module.exports = { check, run, onFail, fallbackOf, failReason };
