'use strict';

const fs = require('fs');
const { parse } = require('../core/args');
const { UsageError, CrewError } = require('../core/errors');
const { clean } = require('../core/redact');
const plans = require('../core/plans');
const pr = require('../core/plan-review');
const tasks = require('../core/tasks');
const common = require('../features/common');
const eng = require('../features/engine');
const gates = require('../core/gates');
const drift = require('../core/drift');
const sess = require('../hooks/session');

const SPECS = {
  new: { positionals: [{ name: 'slug' }], options: { '--title': { dest: 'title' }, '--goal': { dest: 'goal' }, '--not-doing': { dest: 'notDoing' }, '--done-when': { dest: 'doneWhen' } } },
  list: { positionals: [], options: {} },
  show: { positionals: [{ name: 'slug' }], options: {} },
  add: {
    positionals: [{ name: 'slug' }, { name: 'text', text: true }],
    options: {
      '--under': { dest: 'under' }, '--task': { dest: 'task' },
      '--origin': { dest: 'origin', choices: plans.ORIGINS, default: 'plan' }, '--proposed': { dest: 'proposed', flag: true },
      '--quote': { dest: 'quote' },
    },
  },
  edit: { positionals: [{ name: 'slug' }, { name: 'node' }, { name: 'text', text: true }], options: {} },
  clarify: {
    positionals: [{ name: 'slug' }],
    options: { '--question': { dest: 'question' }, '--answer': { dest: 'answer' }, '--by': { dest: 'by', choices: ['user', 'assumed', 'decision'], default: 'user' } },
  },
  link: { positionals: [{ name: 'slug' }, { name: 'node' }, { name: 'task' }], options: {} },
  set: { positionals: [{ name: 'slug' }, { name: 'node' }, { name: 'action', choices: ['open', 'done', 'dropped', 'accept'] }], options: {} },
  part: { positionals: [{ name: 'slug' }, { name: 'part', choices: ['not-doing', 'done-when'] }, { name: 'text', text: true }], options: { '--add': { dest: 'add', flag: true } } },
  finalize: { positionals: [{ name: 'slug' }], options: { '--gate': { dest: 'gate' }, '--quote': { dest: 'quote' } } },
  close: { positionals: [{ name: 'slug' }, { name: 'to', choices: ['done', 'parked'] }], options: { '--gate': { dest: 'gate' }, '--quote': { dest: 'quote' } } },
  reopen: { positionals: [{ name: 'slug' }], options: {} },
  adopt: { positionals: [{ name: 'slug' }], options: {} },
  rm: { positionals: [{ name: 'slug' }, { name: 'node' }], options: {} },
  accept: { positionals: [{ name: 'slug' }, { name: 'node' }], options: {} },
  reject: { positionals: [{ name: 'slug' }, { name: 'node' }], options: { '--note': { dest: 'note' } } },
  drift: {
    positionals: [{ name: 'slug' }],
    options: {
      '--kind': { dest: 'kind', choices: drift.KINDS }, '--detail': { dest: 'detail' },
      '--expected': { dest: 'expected' }, '--found': { dest: 'found' }, '--why': { dest: 'why' },
      '--gate': { dest: 'gate' }, '--answer': { dest: 'answer', choices: drift.ANSWERS }, '--text': { dest: 'text' }, '--quote': { dest: 'quote' },
    },
  },
  'drift-stats': { positionals: [{ name: 'slug', optional: true }], options: {} },
};
const ROUND = { '--round': { dest: 'round', int: true } };
const REVIEW_SPECS = {
  run: { positionals: [{ name: 'slug' }], options: { '--node': { dest: 'node' }, '--force': { dest: 'force', flag: true }, '--engine': { dest: 'engine' } } },
  submit: {
    positionals: [{ name: 'slug' }],
    options: { '--kind': { dest: 'kind', choices: ['findings', 'refutations'], default: 'findings' }, '--file': { dest: 'file' }, '--json': { dest: 'jsonText' }, ...ROUND },
    rest: 'extra',
  },
  filter: { positionals: [{ name: 'slug' }], options: ROUND },
  finalize: { positionals: [{ name: 'slug' }], options: { '--refutations-file': { dest: 'refFile' }, ...ROUND } },
  show: { positionals: [{ name: 'slug' }], options: ROUND },
};

// `plan set ... accept` on a node a plan review proposed does the full accept; a plain [?] node keeps the old behaviour.
function isReviewProposal(root, slug, ref) {
  const doc = plans.readCapped(root, slug);
  if (!doc) return false;
  try { return !!plans.proposalMeta(plans.find(doc, ref)); } catch { return false; }
}

// A task id must exist before a node links to it.
function checkTask(projectId, id) {
  tasks.load(projectId, id);
  return id;
}

// Tree as text lines: "  n2  [x] text  (done, t-...)", with "(2/3 67%)" on parents.
function treeLines(ctx, nodes) {
  const out = [];
  const walk = (list) => {
    for (const n of list) {
      const bits = [ctx.t(`plan.state.${n.state}`)];
      if (n.children.length && n.state !== 'dropped' && n.state !== 'proposed') bits.push(`${n.done}/${n.total} ${n.pct}%`);
      if (n.task) bits.push(`${n.task.id}${n.task.missing ? ` ${ctx.t('plan.unknownTask')}` : ` ${n.task.state}`}`);
      if (n.origin !== 'plan') bits.push(ctx.t('plan.originBit', { origin: n.origin }));
      if (n.proposal) bits.push([n.proposal.action, n.proposal.kind].filter(Boolean).join(' '));
      if (n.proposal && n.proposal.uncertain) bits.push(ctx.t('plan.review.uncertain'));
      out.push(`${'  '.repeat(n.depth - 1)}${n.id}  [${n.box}] ${n.text}  (${bits.join(', ')})`);
      walk(n.children);
    }
  };
  walk(nodes);
  return out;
}

// ---------------------------------------------------------------- plan review
const brief = (f) => `${f.id} [${f.kind}] ${f.node || '-'} ${f.proposal && f.proposal.action}  ${clean((f.proposal && f.proposal.text) || '', 140)}`;

function reviewRun(argv, ctx) {
  const sub = argv[0];
  if (!Object.prototype.hasOwnProperty.call(REVIEW_SPECS, sub)) throw new UsageError('plan.review.usage');
  const a = parse(argv.slice(1), REVIEW_SPECS[sub]);
  const proj = ctx.requireProject();
  const root = ctx.workTree();
  plans.checkSlug(a.slug);
  const cfg = ctx.config().config;
  if (sub === 'run') {
    const engine = a.engine || require('../core/roster').engineOf(cfg, 'reviewer');
    require('./review').noteOverride(ctx, cfg, 'reviewer', a.engine, proj.id);
    if (engine !== 'claude') eng.check(engine);
    const r = pr.start(root, proj.id, cfg, a.slug, { node: a.node, force: !!a.force });
    let fallback = null;
    if (engine !== 'claude') {
      const dir = pr.dirOf(proj.id, a.slug);
      const packet = fs.readFileSync(r.packet_path, 'utf8');
      const max = pr.limits(cfg).max_proposals_per_round * 2;
      const res = eng.runChain({
        cfg, role: 'reviewer', projectId: proj.id, explicit: a.engine, scope: 'plan', round: r.round,
        cwd: proj.path, input: pr.engineReviewerPrompt({ slug: a.slug, round: r.round, packet, scope: r.scope, max }),
        engineTxt: pr.roundFile(dir, r.round, 'engine.txt'),
      });
      if (res.list) {
        const saved = pr.submit(proj.id, a.slug, { kind: 'findings', round: r.round, list: res.list });
        ctx.emit({ ...r, engine: res.engine, count: saved.count, raw_path: saved.file, prompt: undefined, ...(res.cooled.length ? { cooled: res.cooled } : {}) }, [
          ...eng.cooledLines(ctx.t, res.cooled),
          ctx.t('wf.review.engineDone', { name: res.engine, n: saved.count, path: saved.file }),
          ctx.t('plan.review.thenFilter', { slug: a.slug }),
        ]);
        return 0;
      }
      fallback = eng.onFail(proj.id, cfg, { role: 'reviewer', name: res.engine, fail: res.fail || { key: 'wf.review.engineFailed', vars: { name: engine }, reason: 'roster' }, round: r.round, scope: 'plan' });
      if (res.cooled.length) fallback.cooled = res.cooled;
    }
    ctx.emit(fallback ? { ...r, engine, fallback } : r, [
      ...(fallback ? [ctx.t('wf.review.engineFallback', { name: fallback.engine, reason: fallback.reason }), ...eng.cooledLines(ctx.t, fallback.cooled)] : []),
      ctx.t('plan.review.dispatch', { agent: r.subagent_type, model: r.model, round: r.round, slug: a.slug }),
      ctx.t('plan.review.rawAt', { path: r.raw_path }),
      '--- prompt ---', r.prompt, '--- end ---',
      ctx.t('plan.review.thenFilter', { slug: a.slug }),
    ]);
  } else if (sub === 'submit') {
    const text = pr.submitText(ctx, a);
    if (!text.trim()) throw new CrewError('wf.review.emptyInput');
    const data = common.parseJsonText(text, a.kind);
    const list = Array.isArray(data) ? data : (data && Array.isArray(data.findings) ? data.findings : null);
    if (!list) throw new CrewError('wf.review.notArray', { what: a.kind });
    const r = pr.submit(proj.id, a.slug, { kind: a.kind, round: a.round, list });
    ctx.emit(r, ctx.t('wf.review.submitted', { n: r.count, kind: a.kind, round: r.round }));
  } else if (sub === 'filter') {
    const r = pr.filter(root, proj.id, cfg, a.slug, a.round);
    const L = [ctx.t('plan.review.filtered', { round: r.round, total: r.total, kept: r.kept.length, dropped: r.dropped.length })];
    if (r.dropped.length) L.push(ctx.t('wf.review.droppedBy', { reasons: Object.entries(r.reasons).map(([k, v]) => `${k} ${v}`).join(', ') }));
    for (const d of r.dropped.filter((x) => x.reason !== 'duplicate')) L.push(ctx.t('plan.review.droppedEntry', { id: (d.finding && d.finding.id) || '?', reason: d.reason, detail: d.detail }));
    for (const f of r.kept) L.push(`  ${brief(f)}`);
    let fallback = null;
    const engine = require('../core/roster').engineOf(cfg, 'refuter');
    if (r.refuter && engine !== 'claude') {
      const dir = pr.dirOf(proj.id, a.slug);
      const packet = fs.readFileSync(pr.roundFile(dir, r.round, 'packet.md'), 'utf8');
      const res = eng.runChain({
        cfg, role: 'refuter', projectId: proj.id, scope: 'plan', round: r.round,
        cwd: proj.path, input: pr.engineRefuterPrompt({ slug: a.slug, round: r.round, packet, kept: r.kept }),
        engineTxt: pr.roundFile(dir, r.round, 'engine.txt'),
      });
      if (res.list) {
        L.push(...eng.cooledLines(ctx.t, res.cooled));
        const saved = pr.submit(proj.id, a.slug, { kind: 'refutations', round: r.round, list: res.list });
        L.push(ctx.t('wf.review.engineRefDone', { name: res.engine, n: saved.count, path: saved.file }), ctx.t('plan.review.thenFinalize', { slug: a.slug }));
        ctx.emit({ round: r.round, total: r.total, kept: r.kept, dropped: r.dropped, refuter: { engine: res.engine, count: saved.count, refutations_path: saved.file } }, L);
        return 0;
      }
      fallback = eng.onFail(proj.id, cfg, { role: 'refuter', name: res.engine, fail: res.fail || { key: 'wf.review.engineFailed', vars: { name: engine }, reason: 'roster' }, round: r.round, scope: 'plan' });
      L.push(ctx.t('wf.review.engineFallback', { name: fallback.engine, reason: fallback.reason }), ...eng.cooledLines(ctx.t, res.cooled));
    }
    if (r.refuter) L.push(ctx.t('wf.review.refuteNext', { agent: r.refuter.subagent_type, model: r.refuter.model }), '--- prompt ---', r.refuter.prompt, '--- end ---');
    else L.push(ctx.t('plan.review.nothingToRefute', { slug: a.slug }));
    ctx.emit({ round: r.round, total: r.total, kept: r.kept, dropped: r.dropped, refuter: r.refuter && fallback ? { ...r.refuter, fallback } : r.refuter, ...(fallback ? { fallback } : {}) }, L);
  } else if (sub === 'finalize') {
    let refutations;
    if (a.refFile) {
      const data = common.parseJsonText(common.readText(a.refFile, 'refutations'), 'refutations');
      refutations = Array.isArray(data) ? data : data && data.findings;
      if (!Array.isArray(refutations)) throw new CrewError('wf.review.notArray', { what: 'refutations' });
    }
    const r = pr.finalize(root, proj.id, cfg, a.slug, { round: a.round, refutations });
    const L = [ctx.t('plan.review.finalized', { round: r.round, n: r.created.length, refuted: r.refuted, cut: r.cut })];
    for (const p of r.problems) L.push(ctx.t('wf.review.problem', { text: p }));
    for (const c of r.created) {
      const f = r.findings.find((x) => x.id === c.id);
      L.push(`  ${c.node_id} [${f.kind}] ${c.action}${c.for ? ` on ${c.for}` : ''}  ${clean(c.text, 140)} (${c.uncertain ? ctx.t('plan.review.uncertain') : f.verdict}, ${c.origin})`);
      if (c.deep) L.push(ctx.t('plan.review.deepNote', { id: c.node_id, under: c.under || '-', max: plans.MAX_DEPTH }));
    }
    if (r.created.length) L.push(ctx.t('plan.review.decide', { slug: a.slug }));
    ctx.emit({ round: r.round, findings: r.findings, refuted: r.refuted, cut: r.cut, problems: r.problems, created: r.created }, L);
  } else {
    const rd = a.round || pr.latestRound(pr.dirOf(proj.id, a.slug), 'raw.json');
    const row = pr.roundsOf(proj.id, a.slug).find((x) => x.round === rd);
    if (!row) throw new CrewError('wf.review.noRound', { what: 'raw.json' });
    ctx.emit(row, ctx.t('plan.review.roundRow', { ...row }));
  }
  return 0;
}

// The options `crew gate answer` builds from the session: the user-turn check needs the session's prompt times.
function answerOptions(proj, quote) {
  return sess.answerOptions(proj.id, gates.currentSession(), quote);
}

// finalize and close: without --gate they ask the user; with --gate they take the user's reply.
function askOrAnswer(sub, a, proj, root, ctx) {
  const session = gates.currentSession();
  const cfg = ctx.config().config;
  if (sub === 'finalize') {
    if (a.gate) {
      const r = plans.finalizeAnswer(root, proj.id, a.slug, a.gate, answerOptions(proj, a.quote));
      return ctx.emit(r, ctx.t('plan.finalizedOk', { slug: a.slug }));
    }
    const r = plans.finalizeAsk(root, proj.id, cfg, a.slug, { session, t: ctx.t });
    const msg = ctx.t('plan.finalizeAsked', { slug: a.slug, id: r.gate_id }) + (r.assumed ? '\n' + ctx.t('plan.finalizeAssumed', { list: r.assumed.map((l) => `  - ${l}`).join('\n') }) : '');
    return ctx.emit({ ...r, next: msg }, msg);
  }
  if (a.gate) {
    const r = plans.closeAnswer(root, proj.id, a.slug, a.gate, answerOptions(proj, a.quote));
    return ctx.emit(r, ctx.t('plan.closedOk', { slug: a.slug, state: r.state }));
  }
  if (a.to === 'done') {
    // every step done or dropped: nothing is being decided, so there is no question
    const d = plans.closeDone(root, proj.id, a.slug);
    if (d) return ctx.emit(d, ctx.t('plan.closedOk', { slug: a.slug, state: d.state }));
  }
  const r = plans.closeAsk(root, proj.id, cfg, a.slug, a.to, { session });
  const msg = ctx.t('plan.closeAsked', { slug: a.slug, id: r.gate_id, to: a.to });
  return ctx.emit({ ...r, next: msg }, msg);
}

// drift: without --gate it asks the user (the plan must be final); with --gate and --answer it takes their reply.
function driftRun(a, proj, root, ctx) {
  if (a.gate) {
    if (!a.answer) throw new UsageError('args.missing', { name: '--answer' });
    if (!a.text) throw new UsageError('args.missing', { name: '--text' });
    const r = drift.answer(root, proj.id, a.slug, a.gate, a.answer, a.text, answerOptions(proj, a.quote));
    return ctx.emit(r, ctx.t('plan.driftAnswered', { slug: a.slug, kind: r.kind, answer: r.answer }));
  }
  if (!a.kind) throw new UsageError('args.missing', { name: '--kind' });
  const r = drift.ask(root, proj.id, ctx.config().config, a.slug, a.kind, a.detail, { session: gates.currentSession(), t: ctx.t, expected: a.expected, found: a.found, why: a.why });
  const L = [ctx.t('plan.driftAsked', { slug: a.slug, kind: r.kind, id: r.gate_id })];
  L.push(`  ${r.parts.labels.expected}: ${r.parts.expected}`, `  ${r.parts.labels.found}: ${r.parts.found}`, `  ${r.parts.labels.why}: ${r.parts.why}`);
  for (const k of drift.ANSWERS) L.push(ctx.t(`plan.driftAnswer.${k}`));
  L.push(ctx.t('plan.driftNext', { slug: a.slug, id: r.gate_id }));
  return ctx.emit({ ...r, answers: drift.ANSWERS }, L);
}

// One line when the last open step of a final plan is done or dropped (or gone): the plan is waiting to be closed.
function completeLine(a, proj, root, ctx) {
  return plans.stateOf(root, proj.id, a.slug) === 'final' && plans.isComplete(root, proj.id, a.slug) ? [ctx.t('plan.complete', { slug: a.slug })] : [];
}

// A step added to a final plan raises the drift question first (plan.enforce); see drift.stepCheck.
function stepCheck(a, proj, root, ctx, kind) {
  return drift.stepCheck(root, proj.id, ctx.config().config, a.slug, { session: gates.currentSession(), kind });
}

function driftStats(a, proj, ctx) {
  const r = drift.stats(proj.id, a.slug);
  const L = [];
  for (const p of r.plans) {
    L.push(ctx.t('plan.driftStatsPlan', { slug: p.slug, asked: p.asked }));
    L.push(ctx.t('plan.driftStatsAnswers', { list: drift.ANSWERS.map((k) => `${k} ${p.answers[k]}`).join(', ') }));
    L.push(ctx.t('plan.driftStatsKinds', { list: drift.KINDS.map((k) => `${k} ${p.by_kind[k].asked}/${p.by_kind[k].answered}`).join(', ') }));
  }
  if (!r.plans.length) L.push(ctx.t('plan.driftStatsNone'));
  L.push(ctx.t('plan.driftStatsOutside', { n: r.outside_plan }));
  return ctx.emit(r, L);
}

function run(argv, ctx) {
  const sub = argv[0];
  if (sub === 'review') return reviewRun(argv.slice(1), ctx);
  if (!Object.prototype.hasOwnProperty.call(SPECS, sub)) throw new UsageError('plan.usage');
  const a = parse(argv.slice(1), SPECS[sub]);
  const proj = ctx.requireProject();
  const root = ctx.workTree(); // plans are tracked files: use the work tree like LESSONS.md
  if (a.slug !== undefined) plans.checkSlug(a.slug);
  if (sub === 'drift') {
    driftRun(a, proj, root, ctx);
  } else if (sub === 'drift-stats') {
    driftStats(a, proj, ctx);
  } else if (sub === 'new') {
    if (!a.title) throw new UsageError('args.missing', { name: '--title' });
    const r = plans.create(root, proj.id, a.slug, { title: a.title, goal: a.goal, notDoing: a.notDoing, doneWhen: a.doneWhen });
    const cfg = ctx.config().config.plan || {};
    const L = [ctx.t('plan.created', { slug: r.slug, file: r.file }), ctx.t('plan.settingsNow', { interview: cfg.interview, review: cfg.review, enforce: cfg.enforce })];
    if (cfg.review === 'ask') L.push(ctx.t('plan.reviewAsk'));
    ctx.emit(r, L);
    if (!a.goal || !a.goal.trim()) ctx.err(ctx.t('plan.noGoal'));
  } else if (sub === 'list') {
    const rows = [];
    const states = plans.taskStates(proj.id);
    for (const slug of plans.slugs(root)) {
      const doc = plans.readCapped(root, slug);
      if (!doc) continue;
      const d = plans.derive(doc, states);
      rows.push({ slug, title: d.title, ...d.summary, state: plans.stateOf(root, proj.id, slug) });
    }
    ctx.emit(rows, rows.length
      ? rows.map((r) => `${r.slug}  ${r.pct}% (${r.done}/${r.total})  ${r.title}  [${r.state}]`)
      : [ctx.t('plan.empty')]);
  } else if (sub === 'show') {
    const doc = plans.readCapped(root, a.slug);
    if (!doc) throw new CrewError('plan.notFound', { slug: a.slug });
    const d = plans.derive(doc, plans.taskStates(proj.id));
    const info = plans.stateInfo(root, proj.id, a.slug);
    ctx.emit({ slug: a.slug, ...d, state: info.state, file_state: info.file_state, record_state: info.record_state, state_conflict: info.conflict }, [
      ctx.t('plan.head', { slug: a.slug, title: d.title, pct: d.summary.pct, done: d.summary.done, total: d.summary.total }),
      ctx.t('plan.stateLine', { state: info.state }),
      ...(info.conflict ? [ctx.t('plan.stateConflict', { file: info.file_state, record: info.record_state })] : []),
      ...(d.goal ? [d.goal] : []),
      ...(d.not_doing ? [ctx.t('plan.notDoingLine', { text: d.not_doing })] : []),
      ...(d.done_when ? [ctx.t('plan.doneWhenLine', { text: d.done_when })] : []),
      ...treeLines(ctx, d.nodes),
      ...(d.clarified.length ? [ctx.t('plan.clarifiedHead'), ...d.clarified.map((l) => `  ${l}`)] : []),
      ...(d.duplicates.length ? [ctx.t('plan.dupIds', { ids: d.duplicates.join(', ') })] : []),
      ...(d.truncated ? [ctx.t('plan.truncated')] : []),
    ]);
  } else if (sub === 'add') {
    if (a.task) checkTask(proj.id, a.task);
    if (!a.proposed) {
      // splitting an approved step, or acting on the user's own words from this turn, is not drift
      const ex = drift.exemptAdd(root, proj.id, ctx.config().config, a.slug, { text: a.text, under: a.under, task: a.task, origin: a.origin, quote: a.quote }, { session: gates.currentSession(), answerOpts: answerOptions(proj, a.quote) });
      if (ex) return ctx.emit({ slug: a.slug, ...ex.added, drift: ex.how }, [ctx.t(ex.how === 'split' ? 'plan.splitAdded' : 'plan.instructionAdded', { id: ex.added.id, slug: a.slug, node: a.under }), ...completeLine(a, proj, root, ctx)]);
    }
    const chk = a.proposed ? null : stepCheck(a, proj, root, ctx);
    const r = plans.addTo(root, proj.id, a.slug, { text: a.text, under: a.under, task: a.task, origin: a.origin, proposed: !!a.proposed });
    drift.approveStep(root, proj.id, a.slug, chk);
    ctx.emit({ slug: a.slug, ...r }, [ctx.t('plan.added', { id: r.id, slug: a.slug }), ...(chk && chk.warn ? [ctx.t('plan.driftUnasked', { slug: a.slug })] : [])]);
  } else if (sub === 'edit') {
    const r = plans.editText(root, proj.id, a.slug, a.node, a.text, () => stepCheck(a, proj, root, ctx, 'changed-text'));
    drift.approveStep(root, proj.id, a.slug, r.chk);
    ctx.emit({ slug: a.slug, id: r.id }, [ctx.t('plan.edited', { id: r.id, slug: a.slug }), ...(r.chk && r.chk.warn ? [ctx.t('plan.driftEditUnasked', { slug: a.slug })] : [])]);
  } else if (sub === 'clarify') {
    const r = plans.clarify(root, proj.id, a.slug, { question: a.question, answer: a.answer, by: a.by });
    ctx.emit(r, ctx.t('plan.clarified', { slug: a.slug }));
  } else if (sub === 'part') {
    const r = plans.setPart(root, proj.id, a.slug, a.part, a.text, { add: !!a.add });
    ctx.emit(r, [ctx.t(a.add ? 'plan.partAdded' : 'plan.partSet', { slug: a.slug, part: a.part }), ...(r.replaced.length ? [ctx.t('plan.partReplaced', { text: r.replaced.join(' | ') })] : [])]);
  } else if (sub === 'finalize' || sub === 'close') {
    askOrAnswer(sub, a, proj, root, ctx);
  } else if (sub === 'reopen') {
    const r = plans.reopen(root, proj.id, a.slug);
    ctx.emit(r, ctx.t('plan.reopenedOk', { slug: a.slug }));
  } else if (sub === 'adopt') {
    const r = plans.adopt(root, proj.id, a.slug);
    ctx.emit(r, ctx.t('plan.adoptedOk', { slug: a.slug }));
  } else if (sub === 'link') {
    const r = plans.linkTo(root, proj.id, a.slug, a.node, checkTask(proj.id, a.task));
    ctx.emit({ slug: a.slug, ...r }, ctx.t('plan.linked', { id: r.id, task: r.task }));
  } else if (sub === 'accept' || (sub === 'set' && a.action === 'accept' && isReviewProposal(root, a.slug, a.node))) {
    const chk = stepCheck(a, proj, root, ctx);
    const r = pr.accept(root, proj.id, ctx.config().config, a.slug, a.node);
    drift.approveStep(root, proj.id, a.slug, chk);
    const L = [ctx.t(r.removed ? `plan.review.accepted.${r.action}` : 'plan.review.accepted.add', { id: r.id, target: r.target })];
    if (r.growth) {
      L.push(ctx.t('plan.review.growth', { slug: a.slug, count: r.growth.count, limit: r.growth.limit }));
      if (r.growth.need) L.push(ctx.t('plan.review.growthNeed', { need: r.growth.need }));
    }
    if (chk && chk.warn) L.push(ctx.t('plan.driftUnasked', { slug: a.slug }));
    ctx.emit({ slug: a.slug, ...r }, L);
  } else if (sub === 'reject') {
    const r = pr.reject(root, proj.id, a.slug, a.node, a.note);
    ctx.emit({ slug: a.slug, ...r }, ctx.t('plan.review.rejected', { id: r.id }));
  } else if (sub === 'set') {
    const chk = a.action === 'accept' ? stepCheck(a, proj, root, ctx) : null; // a plain [?] step becomes a real step
    const r = plans.setState(root, proj.id, a.slug, a.node, a.action);
    drift.approveStep(root, proj.id, a.slug, chk);
    ctx.emit({ slug: a.slug, ...r }, [ctx.t('plan.changed', { id: r.id, state: ctx.t(`plan.state.${r.state}`) }), ...(chk && chk.warn ? [ctx.t('plan.driftUnasked', { slug: a.slug })] : []), ...completeLine(a, proj, root, ctx)]);
  } else {
    const r = plans.removeFrom(root, proj.id, a.slug, a.node);
    ctx.emit({ slug: a.slug, ...r, removed: true }, [ctx.t('plan.removed', { id: r.id }), ...completeLine(a, proj, root, ctx)]);
  }
  return 0;
}

module.exports = {
  name: 'plan',
  summary: { en: 'Plan trees with progress from linked tasks', 'zh-TW': '計畫樹，進度由連結的任務算出' },
  usage: {
    en: [
      '  crew plan new SLUG --title "..." [--goal "..."] [--not-doing "..."] [--done-when "..."]   (starts as a draft)',
      '  crew plan list [--json]',
      '  crew plan show SLUG [--json]',
      '  crew plan part SLUG not-doing|done-when "text" [--add]   (sets the ## Not doing or ## Done when section before the steps; line breaks stay as lines; --add appends)',
      '  crew plan finalize SLUG   (asks the user; show them the plan, end your turn)   |   crew plan finalize SLUG --gate ID   (after their reply)',
      '  crew plan close SLUG done|parked [--gate ID]   (done needs no question when every step is done or dropped)   |   crew plan reopen SLUG   |   crew plan adopt SLUG   (a legacy plan becomes a draft)',
      '  crew plan add SLUG "text" [--under NODE] [--task TASK] [--origin plan|user|review|refute|implementation|send-back] [--proposed] [--quote "the words of the user"]   (on a final plan: --under an approved open step is a split, --origin user --quote "words from this turn" is the user instruction; both need no drift question)',
      '  crew plan edit SLUG NODE "new text"   (changes the text of one step; on a final plan it asks first, see plan drift --kind changed-text)',
      '  crew plan clarify SLUG --question "..." --answer "..." [--by user|assumed|decision]   (keeps a settled question under ## Clarified)',
      '  crew plan drift SLUG --kind new-step|changed-text|unlinked-task|out-of-scope [--detail "..."] [--expected "..."] [--found "..."] [--why "..."]   (asks the user how to treat work that left a final plan; end your turn)',
      '  crew plan drift SLUG --gate ID --answer add|goal|new|drop|defer --text "..."   (after their reply)   |   crew plan drift-stats [SLUG] [--json]',
      '  crew plan link SLUG NODE TASK',
      '  crew plan set SLUG NODE open|done|dropped|accept',
      '  crew plan rm SLUG NODE   (a leaf only)',
      '  crew plan review run SLUG [--node NODE] [--force] [--engine claude|<name>]   (a reviewer criticises the plan; prints the reviewer prompt)',
      '  crew plan review submit SLUG [--kind findings|refutations] [--round N] [--file F | --json <array>]   (JSON on stdin without --file or --json)',
      '  crew plan review filter SLUG [--round N]   (drops bad, unknown and repeated findings; prints the refuter prompt)',
      '  crew plan review finalize SLUG [--refutations-file F] [--round N]   (survivors become proposed [?] nodes)',
      '  crew plan review show SLUG [--round N]',
      '  crew plan accept SLUG NODE   |   crew plan reject SLUG NODE [--note "why"]   (decide a proposed node)',
      '  (plans live in .crew/plans/SLUG.md; NODE is an id such as n2, or Lnn for a hand-written line without an id)',
    ].join('\n'),
    'zh-TW': [
      '  crew plan new SLUG --title "..." [--goal "..."] [--not-doing "..."] [--done-when "..."]   （一開始是草稿）',
      '  crew plan list [--json]',
      '  crew plan show SLUG [--json]',
      '  crew plan part SLUG not-doing|done-when "文字" [--add]   （設定步驟之前的 ## Not doing 或 ## Done when 區段；換行保留成多行；--add 是附加）',
      '  crew plan finalize SLUG   （詢問使用者；把計畫給他看，結束這一輪）   |   crew plan finalize SLUG --gate ID   （他回覆之後）',
      '  crew plan close SLUG done|parked [--gate ID]   （每個步驟都完成或捨棄時，done 不必詢問）   |   crew plan reopen SLUG   |   crew plan adopt SLUG   （舊計畫變成草稿）',
      '  crew plan add SLUG "文字" [--under NODE] [--task TASK] [--origin plan|user|review|refute|implementation|send-back] [--proposed] [--quote "使用者的原話"]   （已定案的計畫上：--under 一個已核准的未完成步驟是拆分，--origin user --quote "這一輪的原話" 是使用者的指令；兩者都不必問偏離）',
      '  crew plan edit SLUG NODE "新文字"   （改一個步驟的文字；已定案的計畫會先詢問，見 plan drift --kind changed-text）',
      '  crew plan clarify SLUG --question "..." --answer "..." [--by user|assumed|decision]   （把釐清的問題記在 ## Clarified 下）',
      '  crew plan drift SLUG --kind new-step|changed-text|unlinked-task|out-of-scope [--detail "..."] [--expected "..."] [--found "..."] [--why "..."]   （工作偏離已定案的計畫時詢問使用者；結束這一輪）',
      '  crew plan drift SLUG --gate ID --answer add|goal|new|drop|defer --text "..."   （他回覆之後）   |   crew plan drift-stats [SLUG] [--json]',
      '  crew plan link SLUG NODE TASK',
      '  crew plan set SLUG NODE open|done|dropped|accept',
      '  crew plan rm SLUG NODE   （只能刪葉節點）',
      '  crew plan review run SLUG [--node NODE] [--force] [--engine claude|<名稱>]   （審查者批評計畫；印出審查者提示）',
      '  crew plan review submit SLUG [--kind findings|refutations] [--round N] [--file F | --json <array>]   （沒給 --file 或 --json 就從標準輸入讀 JSON）',
      '  crew plan review filter SLUG [--round N]   （濾掉格式不對、找不到節點、重複的發現；印出反駁者提示）',
      '  crew plan review finalize SLUG [--refutations-file F] [--round N]   （留下的發現變成提議中 [?] 節點）',
      '  crew plan review show SLUG [--round N]',
      '  crew plan accept SLUG NODE   |   crew plan reject SLUG NODE [--note "原因"]   （決定提議節點）',
      '  （計畫放在 .crew/plans/SLUG.md；NODE 是 id（如 n2），沒有 id 的手寫行用 Lnn）',
    ].join('\n'),
  },
  run,
  treeLines,
};
