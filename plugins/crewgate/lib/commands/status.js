'use strict';

// `crew status [--all]`: one read-only line per project (tasks per state, plans in progress, task worktrees left on disk).
// Nothing is written and no git command changes anything; every git call carries its own time limit.
const fs = require('fs');
const path = require('path');
const { parse } = require('../core/args');
const { UsageError } = require('../core/errors');
const project = require('../core/project');
const tasks = require('../core/tasks');
const plans = require('../core/plans');
const common = require('../features/common');

const DEFAULT_LIMIT_MS = 5000;
const GIT_CAP_MS = 3000;
const SPEC = { positionals: [], options: { '--all': { dest: 'all', flag: true }, '--timeout': { dest: 'timeout' } } };

function limitFrom(opt, env) {
  const raw = opt !== undefined ? opt : env.CREWGATE_STATUS_TIMEOUT;
  if (raw === undefined || raw === '') return DEFAULT_LIMIT_MS;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) throw new UsageError('status.badTimeout', { value: raw });
  return Math.round(n * 1000);
}

function reason(err) { return String((err && err.message) || err).split(/\r?\n/)[0]; }

// -> one project's row. `end` is when this project's share of the time runs out.
function inspect(p, end, now) {
  const row = { id: p.id, name: p.name, path: p.path, tasks: {}, plans_open: 0, worktrees_left: 0 };
  const late = () => now() >= end;
  try {
    let isDir = false;
    try { isDir = fs.statSync(p.path).isDirectory(); } catch { /* missing */ }
    if (!isDir) return { ...row, error: 'folder missing' };
    if (late()) return { ...row, error: 'time limit', unchecked: true };
    const ms = Math.max(100, Math.min(GIT_CAP_MS, end - now()));
    if (common.git(['--no-optional-locks', 'rev-parse', '--git-dir'], p.path, ms) === null) return { ...row, error: 'not a git repository' };
    const list = tasks.list(p.id);
    for (const t of list) row.tasks[t.state] = (row.tasks[t.state] || 0) + 1;
    for (const t of list) {
      if (t.worktree && fs.existsSync(path.resolve(p.path, String(t.worktree)))) row.worktrees_left += 1;
    }
    for (const slug of plans.slugs(p.path)) {
      const st = plans.stateOf(p.path, p.id, slug);
      if (st === 'draft' || st === 'final') row.plans_open += 1;
    }
    return row;
  } catch (err) {
    return { ...row, error: reason(err) };
  }
}

// opts: { projects, now, limitMs } -> { projects, totals, elapsed_ms, timed_out }
function collect(opts) {
  const o = opts || {};
  const now = o.now || Date.now;
  const limitMs = o.limitMs === undefined ? DEFAULT_LIMIT_MS : o.limitMs;
  const start = now();
  const deadline = start + limitMs;
  const list = o.projects || [];
  let timedOut = false;
  const rows = list.map((p, i) => {
    const t = now();
    if (t >= deadline) { timedOut = true; return { id: p.id, name: p.name, path: p.path, tasks: {}, plans_open: 0, worktrees_left: 0, error: 'time limit', unchecked: true }; }
    const row = inspect(p, t + Math.max(1, Math.floor((deadline - t) / (list.length - i))), now);
    if (row.unchecked) timedOut = true;
    return row;
  });
  const totals = { projects: rows.length, tasks: {}, plans_open: 0, worktrees_left: 0, unreadable: 0, not_checked: 0 };
  for (const r of rows) {
    if (r.unchecked) totals.not_checked += 1;
    else if (r.error) totals.unreadable += 1;
    for (const [s, n] of Object.entries(r.tasks)) totals.tasks[s] = (totals.tasks[s] || 0) + n;
    totals.plans_open += r.plans_open;
    totals.worktrees_left += r.worktrees_left;
  }
  return { projects: rows, totals, elapsed_ms: Math.max(0, now() - start), timed_out: timedOut };
}

const countsText = (m) => Object.entries(m).map(([s, n]) => `${s} ${n}`).join(', ');

function line(ctx, r) {
  if (r.unchecked) return ctx.t('status.notChecked', { name: r.name, path: r.path });
  if (r.error) return ctx.t('status.unreadable', { name: r.name, path: r.path, reason: r.error });
  return ctx.t('status.line', { name: r.name, path: r.path, tasks: countsText(r.tasks) || ctx.t('status.noTasks'), plans: r.plans_open, worktrees: r.worktrees_left });
}

function run(argv, ctx) {
  const a = parse(argv, SPEC);
  const limitMs = limitFrom(a.timeout, process.env);
  const list = a.all ? project.list() : [ctx.project()].filter(Boolean);
  if (!a.all && !list.length) {
    ctx.emit({ projects: [], totals: { projects: 0 }, elapsed_ms: 0, timed_out: false }, ctx.t('status.none'));
    return 0;
  }
  const res = collect({ projects: list, limitMs });
  const lines = res.projects.map((r) => line(ctx, r));
  if (a.all) {
    const t = res.totals;
    lines.push(ctx.t('status.totals', { projects: t.projects, tasks: countsText(t.tasks) || ctx.t('status.noTasks'), plans: t.plans_open, worktrees: t.worktrees_left, ms: res.elapsed_ms }));
  }
  const data = { projects: res.projects.map(({ unchecked, ...r }) => (unchecked ? { ...r, error: 'time limit' } : r)), totals: res.totals, elapsed_ms: res.elapsed_ms, timed_out: res.timed_out };
  ctx.emit(data, lines);
  return 0;
}

module.exports = {
  name: 'status',
  requiresAction: false,
  summary: { en: 'One line per project: tasks per state, plans in progress, worktrees left', 'zh-TW': '每個專案一行：各狀態任務數、進行中的計畫、殘留的 worktree' },
  usage: {
    en: '  crew status [--all] [--timeout SECONDS] [--json]   (read-only; --all lists every registered project, default limit 5 seconds)',
    'zh-TW': '  crew status [--all] [--timeout 秒數] [--json]   （唯讀；--all 列出所有已登記專案，預設時限 5 秒）',
  },
  run,
  collect,
};
