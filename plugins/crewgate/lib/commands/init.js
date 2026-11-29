'use strict';

const { parse } = require('../core/args');
const project = require('../core/project');
const { init } = require('../features/init');
const config = require('../core/config');
const codexinit = require('../features/codexinit');
const knownEngines = require('../features/knownengines');
const json = require('../core/json');
const { isDeepStrictEqual } = require('util');
const { CrewError } = require('../core/errors');

const SPEC = {
  positionals: [],
  options: { '--lang': { dest: 'lang', choices: ['en', 'zh-TW'] }, '--force': { dest: 'force', flag: true },
    '--reset-review-files': { dest: 'resetReviewFiles', flag: true },
    '--engine': { dest: 'engine', choices: ['claude', 'codex'] },
    '--add-engine': { dest: 'addEngine' },
  },
};

// crew init --add-engine <name>: writes engines.<name> (the template's review definition) into the global config. Only this.
async function addEngine(name, ctx) {
  const known = Object.keys(knownEngines.KNOWN);
  const entry = knownEngines.proposalFor(name);
  if (!entry) throw new CrewError('wf.init.engineUnknown', { name, known: known.join(', ') });
  const file = config.loadGlobal().file;
  const raw = json.readJson(file, {}).data;
  const have = raw.engines && typeof raw.engines === 'object' ? raw.engines[name] : undefined;
  const show = (o) => JSON.stringify(o, null, 2);
  if (have === undefined && name === 'codex') {
    ctx.emit({ engine: name, status: 'default', file }, ctx.t('wf.init.engineDefault', { name }));
    return 0;
  }
  if (have !== undefined) {
    if (isDeepStrictEqual(have, entry)) {
      ctx.emit({ engine: name, status: 'identical', file, entry }, ctx.t('wf.init.engineIdentical', { name, file }));
      return 0;
    }
    ctx.emit({ engine: name, status: 'kept', file, existing: have, proposed: entry },
      [ctx.t('wf.init.engineDiffers', { name, file }), ctx.t('wf.init.engineExisting'), show(have), ctx.t('wf.init.engineProposed'), show(entry), ctx.t('wf.init.engineKept')]);
    return 1;
  }
  const found = (await knownEngines.detect({ cwd: ctx.cwd, env: process.env, engines: config.globalEngines(), noLogin: true })).find((x) => x.name === name);
  if (!found || !found.file || found.kind !== 'unconfigured') {
    const command = knownEngines.KNOWN[name].command;
    if (found && found.reason === 'powershell-only') throw new CrewError('wf.init.enginePs1Only', { name, command, file: found.file });
    throw new CrewError('wf.init.engineNotFound', { name, command });
  }
  config.saveGlobal({ engines: { [name]: entry } });
  ctx.emit({ engine: name, status: 'added', file, entry },
    [ctx.t('wf.init.engineAdded', { name, file }), show(entry), ctx.t('wf.init.engineUse', { name })]);
  return 0;
}

// Found on PATH and not configured: what would be added. Nothing is written; login commands are never run.
async function proposals(root) {
  const found = await knownEngines.detect({ cwd: root, env: process.env, engines: config.globalEngines(), noLogin: true });
  return found.filter((x) => x.kind === 'unconfigured').map((x) => {
    const t = knownEngines.KNOWN[x.name];
    return { name: x.name, file: x.file, entry: knownEngines.proposalFor(x.name), verified: !!t.verified, note: t.verified ? '' : (t.note || ''), command: `crew init --add-engine ${x.name}` };
  });
}

async function run(argv, ctx) {
  // --lang is also a global option, so the dispatcher hands it over as ctx.langOption
  const a = parse(argv, SPEC);
  if (a.addEngine !== undefined) return addEngine(a.addEngine, ctx);
  // repo files go to the work tree the user is in (a linked worktree gets its own copy); the
  // project identity still maps to the main checkout (project.add inside init() does that)
  const root = project.detectWorkTree(ctx.cwd) || ctx.cwd;
  const res = init(root, { lang: a.lang || ctx.langOption, force: a.force, resetReviewFiles: a.resetReviewFiles, fallbackLang: ctx.lang });
  // Codex (experimental): asked for with --engine codex, or detected from an existing .codex folder
  const codexRan = a.engine === 'codex' || (a.engine !== 'claude' && codexinit.detectCodex(root));
  if (codexRan) {
    res.files.push(...codexinit.codexInit(root, config.load(root).config, { force: a.force }));
  }
  try { require('../core/clishim').write(); } catch { /* scripts lose a convenience; init goes on */ }
  const L = [ctx.t(res.created ? 'wf.init.registered' : 'wf.init.alreadyRegistered', { id: res.project.id, name: res.project.name })];
  for (const f of res.files) {
    L.push(`  ${ctx.t(`wf.init.${f.action}`)}  ${f.file}${f.backup ? `  (${ctx.t('wf.init.backup', { file: f.backup })})` : ''}`);
  }
  if (res.files.some((f) => f.action === 'kept')) L.push(ctx.t('wf.init.keptHint'));
  if (res.checks.written) L.push(ctx.t('wf.init.checksChosen', { checks: res.checks.detected.join(', ') }));
  else if (!res.checks.kept) L.push(ctx.t('wf.init.checksNone'));
  try {
    const lim = config.load(root).config.limits;
    if (lim && lim.session_cleanup === 'on') L.push(ctx.t('wf.cleanupOn'));
  } catch { /* an unreadable config is doctor's business */ }
  L.push(ctx.t('wf.init.agentsPrecedence'));
  L.push(ctx.t('wf.init.next'));
  let proposed = [];
  try { proposed = await proposals(root); } catch { /* engine detection is a convenience; init goes on */ }
  if (proposed.length) {
    res.engines_proposed = proposed;
    const gfile = config.loadGlobal().file;
    for (const p of proposed) {
      L.push('', ctx.t('wf.init.engineFound', { name: p.name, file: p.file, config: gfile }));
      L.push(JSON.stringify(p.entry, null, 2).split('\n').map((l) => `  ${l}`).join('\n'));
      if (p.note) L.push(ctx.t('wf.init.engineNote', { note: p.note }));
      L.push(ctx.t('wf.init.engineAddWith', { command: p.command }));
    }
    L.push(ctx.t('wf.init.engineNothingWritten'));
  }
  if (codexRan) {
    // the three things only a person can do; Crewgate lists them and does none of them
    res.manual_steps = [1, 2, 3].map((n) => ctx.t(`wf.init.codexManual${n}`));
    L.push('', ctx.t('wf.init.codexManualTitle'), ...res.manual_steps.map((s, i) => `  ${i + 1}. ${s}`));
  }
  ctx.emit(res, L);
  return 0;
}

module.exports = {
  name: 'init',
  summary: { en: 'Set up crewgate in this project', 'zh-TW': '在此專案設定 crewgate' },
  usage: {
    en: '  crew init [--lang en|zh-TW] [--force] [--reset-review-files] [--engine claude|codex]\n  crew init --add-engine <name>',
    'zh-TW': '  crew init [--lang en|zh-TW] [--force] [--reset-review-files] [--engine claude|codex]\n  crew init --add-engine <name>',
  },
  requiresAction: false,
  run,
};
