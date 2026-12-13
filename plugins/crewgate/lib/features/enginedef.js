'use strict';

// Worker definition of an engine (global config, engines.<name>.worker) and the substitution that
// turns it into the argument array handed to the process. Pure: no spawning, no file access, so the
// review path can use the same substitution later.
const { CrewError } = require('../core/errors');

const PLACEHOLDER = /\{([A-Za-z_][A-Za-z0-9_]*)\}/g;
const ARG_NAMES = ['cwd', 'prompt_file', 'schema_file', 'result_file'];
const MODEL_ARG_NAMES = [...ARG_NAMES, 'model'];
// An element that is exactly this stands for the model arguments (nothing when no model is given).
const MODEL_MARKER = '{model_args}';

const isStrArray = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string');

function checkPlaceholders(engine, field, list, allowed) {
  for (const el of list) {
    for (const m of el.matchAll(PLACEHOLDER)) {
      if (!allowed.includes(m[1])) throw new CrewError('wf.worker.unknownPlaceholder', { name: engine, field, placeholder: `{${m[1]}}`, known: allowed.map((x) => `{${x}}`).join(' ') });
    }
  }
}

// readWorker(name, eng) -> { args, modelArgs, prompt, result } or null when the engine has no worker definition.
// Throws CrewError wf.worker.invalid / wf.worker.unknownPlaceholder on a definition that cannot be used.
function readWorker(name, eng) {
  const w = eng && eng.worker;
  if (w === undefined || w === null) return null;
  const bad = (field) => new CrewError('wf.worker.invalid', { name, field });
  if (typeof w !== 'object' || Array.isArray(w)) throw bad('worker');
  if (!isStrArray(w.args) || !w.args.length) throw bad('worker.args');
  const modelArgs = w.model_args === undefined ? [] : w.model_args;
  if (!isStrArray(modelArgs)) throw bad('worker.model_args');
  const effortArgs = w.effort_args === undefined ? [] : w.effort_args;
  if (!isStrArray(effortArgs)) throw bad('worker.effort_args');
  checkPlaceholders(name, 'worker.effort_args', effortArgs, [...ARG_NAMES, 'effort']);
  const resultPath = w.result_path;
  if (resultPath !== undefined && (typeof resultPath !== 'string' || resultPath.split('.').some((x) => !x))) throw bad('worker.result_path');
  const prompt = w.prompt === undefined ? 'file' : w.prompt;
  const result = w.result === undefined ? 'file' : w.result;
  if (!['stdin', 'file'].includes(prompt)) throw bad('worker.prompt');
  if (!['stdout', 'file'].includes(result)) throw bad('worker.result');
  checkPlaceholders(name, 'worker.args', w.args.filter((x) => x !== MODEL_MARKER && x !== '{effort_args}'), ARG_NAMES);
  checkPlaceholders(name, 'worker.model_args', modelArgs, MODEL_ARG_NAMES);
  return { args: w.args.slice(), modelArgs: modelArgs.slice(), effortArgs, resultPath, prompt, result };
}

const REVIEW_ARG_NAMES = ['cwd', 'prompt_file', 'result_file'];

// readReview(name, eng) -> { args, prompt, result, resultPath } for an engine used as reviewer or refuter.
// An engine with only command + args reads as today: prompt on stdin, result on stdout. Checked before anything runs.
// Throws CrewError wf.engine.invalid (names the field) / wf.worker.unknownPlaceholder.
function readReview(name, eng) {
  const bad = (field) => new CrewError('wf.engine.invalid', { name, field });
  const e = eng || {};
  const args = e.args === undefined ? [] : e.args;
  if (!isStrArray(args)) throw bad('args');
  const prompt = e.prompt === undefined ? 'stdin' : e.prompt;
  const result = e.result === undefined ? 'stdout' : e.result;
  if (!['stdin', 'file'].includes(prompt)) throw bad('prompt');
  if (!['stdout', 'file'].includes(result)) throw bad('result');
  const rp = e.result_path;
  if (rp !== undefined && (typeof rp !== 'string' || !rp || rp.split('.').some((x) => !x))) throw bad('result_path');
  checkPlaceholders(name, 'args', args, REVIEW_ARG_NAMES);
  const uses = (ph) => args.some((el) => el.includes(ph));
  if (prompt === 'file' && !uses('{prompt_file}')) throw bad('prompt');
  if (prompt === 'stdin' && uses('{prompt_file}')) throw bad('prompt');
  if (result === 'file' && !uses('{result_file}')) throw bad('result');
  if (result === 'stdout' && uses('{result_file}')) throw bad('result');
  return { args: args.slice(), prompt, result, resultPath: rp };
}

// pickPath(value, 'a.b') -> the value at that dot path of own properties, or undefined.
function pickPath(value, dotPath) {
  let cur = value;
  for (const k of dotPath.split('.')) {
    if (cur === null || typeof cur !== 'object' || !Object.prototype.hasOwnProperty.call(cur, k)) return undefined;
    cur = cur[k];
  }
  return cur;
}

function substitute(el, values) {
  return el.replace(PLACEHOLDER, (all, key) => (key in values ? String(values[key]) : all));
}

// buildArgs(def, values) -> array. values: { cwd, prompt_file, schema_file, result_file, model }.
// Model arguments are inserted (at the {model_args} element, else at the end) only when values.model is non-empty.
function buildArgs(def, values) {
  const out = [];
  const optional = new Map([
    [MODEL_MARKER, values.model ? def.modelArgs : []],
    ['{effort_args}', values.effort ? def.effortArgs || [] : []],
  ]);
  for (const el of def.args) {
    if (optional.has(el)) out.push(...optional.get(el).map((arg) => substitute(arg, values)));
    else out.push(substitute(el, values));
  }
  for (const [marker, args] of optional) {
    if (!def.args.includes(marker)) out.push(...args.map((arg) => substitute(arg, values)));
  }
  return out;
}

module.exports = { readReview, pickPath, substitute, readWorker, buildArgs, MODEL_MARKER, ARG_NAMES, MODEL_ARG_NAMES };
