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
  const prompt = w.prompt === undefined ? 'file' : w.prompt;
  const result = w.result === undefined ? 'file' : w.result;
  if (!['stdin', 'file'].includes(prompt)) throw bad('worker.prompt');
  if (!['stdout', 'file'].includes(result)) throw bad('worker.result');
  checkPlaceholders(name, 'worker.args', w.args.filter((x) => x !== MODEL_MARKER), ARG_NAMES);
  checkPlaceholders(name, 'worker.model_args', modelArgs, MODEL_ARG_NAMES);
  return { args: w.args.slice(), modelArgs: modelArgs.slice(), prompt, result };
}

function substitute(el, values) {
  return el.replace(PLACEHOLDER, (all, key) => (key in values ? String(values[key]) : all));
}

// buildArgs(def, values) -> array. values: { cwd, prompt_file, schema_file, result_file, model }.
// Model arguments are inserted (at the {model_args} element, else at the end) only when values.model is non-empty.
function buildArgs(def, values) {
  const model = values.model || '';
  const out = [];
  let placed = false;
  const addModel = () => { if (model) for (const m of def.modelArgs) out.push(substitute(m, values)); placed = true; };
  for (const el of def.args) {
    if (el === MODEL_MARKER) addModel();
    else out.push(substitute(el, values));
  }
  if (!placed) addModel();
  return out;
}

module.exports = { readWorker, buildArgs, MODEL_MARKER, ARG_NAMES, MODEL_ARG_NAMES };
