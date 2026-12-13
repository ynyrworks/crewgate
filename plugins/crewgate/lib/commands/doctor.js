'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const config = require('../core/config');
const project = require('../core/project');
const common = require('../features/common');
const execx = require('../core/exec');
const hookseen = require('../core/hookseen');
const store = require('../core/store');
const hooklog = require('../core/hooklog');
const gates = require('../core/gates');
const clishim = require('../core/clishim');
const plans = require('../core/plans');
const account = require('../core/account');
const boardCmd = require('./board');
const initFeature = require('../features/init');
const knownEngines = require('../features/knownengines');
const worktrees = require('../features/worktrees');
const tasks = require('../core/tasks');

// GET http://127.0.0.1:<port>/api/health -> { state: 'running'|'down'|'other', detail }
function probeBoard(port, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/api/health', timeout: timeoutMs, headers: { Accept: 'application/json' } }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { if (body.length < 4096) body += d; });
      res.on('end', () => {
        try {
          const j = JSON.parse(body);
          if (res.statusCode === 200 && j && j.ok === true && j.name === 'crewgate') return resolve({ state: 'running', detail: '' });
        } catch { /* fall through */ }
        resolve({ state: 'other', detail: `HTTP ${res.statusCode}` });
      });
    });
    req.on('timeout', () => { req.destroy(); resolve({ state: 'down', detail: 'timeout' }); });
    req.on('error', (e) => resolve({ state: 'down', detail: e.code || e.message }));
  });
}

async function run(argv, ctx) {
  const checks = [];
  const add = (name, status, detail) => checks.push({ name, status, detail });

  const major = Number(process.versions.node.split('.')[0]);
  add('node', major >= 18 ? 'ok' : 'fail', major >= 18 ? process.versions.node : ctx.t('wf.doctor.nodeOld', { v: process.versions.node }));

  const root = project.detectRoot(ctx.cwd);
  const proj = ctx.project();
  const wtRoot = proj ? ctx.workTree() : (project.detectWorkTree(ctx.cwd) || root);
  let cfg = config.loadGlobal().config;
  let expectedAccount = '';
  let roleConfig = cfg;
  let roleEngines = null;
  if (!root && !proj) {
    add('config', 'warn', ctx.t('wf.doctor.noProject'));
    add('registration', 'warn', ctx.t('wf.doctor.noProject'));
  } else {
    const dir = wtRoot || (proj ? proj.path : root);
    const projDir = proj ? proj.path : root;
    if (projDir && path.resolve(projDir) !== path.resolve(dir)) add('worktree', 'ok', ctx.t('wf.doctor.worktree', { workTree: dir, root: projDir }));
    const loaded = config.loadFor(dir, projDir);
    roleConfig = loaded.config;
    roleEngines = loaded.roleEngines || null;
    if (!loaded.exists) add('config', 'warn', ctx.t('wf.doctor.noConfig', { file: loaded.file }));
    else if (loaded.errors.length) {
      add('config', 'fail', loaded.errors.map((e) => `${path.relative(dir, e.file) || e.file}: ${e.path || '(file)'} - ${e.message}`).join('; '));
    } else if (loaded.warnings.length) {
      add('config', 'warn', loaded.warnings.map((w) => w.message).join('; '));
    } else add('config', 'ok', loaded.file);
    if (loaded.exists && !loaded.errors.length) cfg = { ...cfg, port: loaded.config.board.port, boardEnabled: loaded.config.board.enabled };
    if (loaded.config.account && typeof loaded.config.account.expected === 'string') expectedAccount = loaded.config.account.expected;
    if (loaded.exists && !loaded.errors.length) {
      const empty = !(loaded.config.checks && loaded.config.checks.length);
      add('checks', empty ? 'warn' : 'ok', empty ? ctx.t('wf.doctor.checksEmpty') : loaded.config.checks.join('; '));
    }
    if (loaded.exists && !loaded.errors.length) {
      const enforce = gates.enforceOf(loaded.config);
      const own = gates.gateNames(loaded.config).filter((k) => !gates.GATES.includes(k));
      add('gates', 'ok', ctx.t(`wf.doctor.gates.${enforce}`, { turn: ctx.t(gates.requiresUserTurn(loaded.config) ? 'wf.doctor.gates.turnOn' : 'wf.doctor.gates.turnOff'), ask: ['push', 'open_pr', 'merge'].filter((k) => gates.modeOf(loaded.config, k) === 'ask').join(', ') || '-' })
        + (own.length ? `${ctx.t('wf.doctor.gates.own', { own: own.map((k) => `${k} ${gates.modeOf(loaded.config, k)}`).join(', ') })}` : ''));
    }
    add('registration', proj ? 'ok' : 'warn', proj ? `${proj.id} (${proj.name})` : ctx.t('wf.doctor.notRegistered'));
    const expected = ['.claude/agents/crew-worker.md', '.claude/agents/crew-reviewer.md', '.claude/agents/crew-refuter.md', '.claude/agents/crew-investigator.md', '.crew/REVIEW.md', '.crew/LESSONS.md'];
    const missing = expected.filter((f) => !fs.existsSync(path.join(dir, ...f.split('/'))));
    add('files', missing.length ? 'warn' : 'ok', missing.length ? ctx.t('wf.doctor.filesMissing', { files: missing.join(', ') }) : ctx.t('wf.doctor.filesOk'));
    const shim = clishim.check();
    add('shim', shim.state === 'ok' ? 'ok' : 'warn', shim.state === 'ok' ? shim.target
      : ctx.t(shim.state === 'missing' ? 'wf.doctor.shimMissing' : 'wf.doctor.shimStale', { file: shim.file, target: shim.target }));
    if (loaded.exists && !loaded.errors.length) {
      // a copy that is missing is the files check's business; only copies that exist are compared (line endings ignored)
      const lf = (x) => x.replace(/\r\n?/g, '\n');
      const stale = initFeature.AGENTS.filter((n) => {
        let have;
        try { have = fs.readFileSync(path.join(dir, '.claude', 'agents', `${n}.md`), 'utf8'); } catch { return false; }
        return lf(have) !== lf(initFeature.renderAgent(n, loaded.config));
      }).map((n) => `.claude/agents/${n}.md`);
      if (stale.length) add('agents', 'warn', ctx.t('wf.doctor.agentsStale', { files: stale.join(', ') }));
    }
    if (loaded.exists && !loaded.errors.length && loaded.config.limits && loaded.config.limits.session_cleanup === 'on') add('cleanup', 'warn', ctx.t('wf.cleanupOn'));
    const nPlans = plans.slugs(dir).length;
    if (nPlans) {
      const deep = plans.deepNodes(dir);
      const dups = plans.duplicateNodes(dir);
      const bits = [];
      if (deep.length) bits.push(ctx.t('wf.doctor.plansDeep', { max: plans.MAX_DEPTH, where: deep.slice(0, 5).map((x) => `${x.slug}:${x.line}`).join(', ') }));
      if (dups.length) bits.push(ctx.t('wf.doctor.plansDup', { where: dups.slice(0, 5).map((x) => `${x.slug} (${x.ids.join(', ')})`).join('; ') }));
      add('plans', bits.length ? 'warn' : 'ok', bits.length ? bits.join('; ') : ctx.t('wf.doctor.plansOk', { n: nPlans }));
    }
  }

  let seen = null;
  if (proj) {
    seen = hookseen.read(proj.id);
    const fmt = (r) => `${r.event} ${r.last || ctx.t('wf.doctor.neverSeen')}`;
    const detail = seen.rows.filter((r) => r.last || hookseen.LIFECYCLE.includes(r.event)).map(fmt).join('; ');
    add('hookseen', seen.missing.length ? 'warn' : 'ok', seen.missing.length
      ? `${ctx.t('wf.doctor.hookSeenMissing', { events: seen.missing.join(', ') })} (${detail})` : detail);
    // Codex hooks: only in a project with a .codex folder. The record is keyed by event name alone, so it cannot say which engine fired one.
    if (wtRoot && fs.existsSync(path.join(wtRoot, '.codex'))) {
      const last = seen.rows.map((r) => r.last).filter(Boolean).sort().pop();
      add('codexhooks', 'ok', last ? ctx.t('wf.doctor.codexHooksSome', { last }) : ctx.t('wf.doctor.codexHooksNone'));
    }
    const dups = store.workDuplicates(proj.id);
    if (dups.length) add('work', 'warn', ctx.t('wf.doctor.workDuplicates', { items: dups.map((x) => `${x.stream} / ${x.title} (${x.count})`).join('; ') }));
    // Task worktrees: read-only. Nothing is removed here; `crew task clean --apply` does that.
    {
      const sv = worktrees.survey(proj, tasks.list(proj.id), ctx.cwd, cfg);
      const wt = (status, detail, worktree) => checks.push({ name: 'worktrees', status, detail, worktree });
      for (const r of sv.rows) {
        const verdict = r.removable ? ctx.t('wf.task.cleanCan') : ctx.t(`wf.task.wtWhy.${r.reason}`, { path: r.path, msg: '' });
        wt(r.removable ? 'warn' : 'ok', ctx.t('wf.doctor.wtLine', { id: r.task, state: r.state, path: r.path, verdict }),
          { task: r.task, state: r.state, path: r.path, verdict: r.removable ? 'removable' : 'kept', ...(r.reason ? { reason: r.reason } : {}) });
      }
      const n = sv.rows.filter((r) => r.removable).length;
      if (n) {
        const command = 'crew task clean --apply';
        wt('warn', ctx.t('wf.doctor.wtRemovable', { n, command }), { verdict: 'summary', removable: n, command, removed: false });
      }
      for (const a of sv.accepted) {
        const command = `crew task merge ${a.task} --note ${a.commit}`;
        wt('warn', ctx.t('wf.doctor.wtAccepted', { id: a.task, branch: a.branch || '-', command }), { task: a.task, state: 'accepted', verdict: 'merged-not-recorded', branch: a.branch, command });
      }
      for (const u of sv.unrecognised) {
        wt('ok', ctx.t('wf.doctor.wtUnknown', { path: u.path, branch: u.branch || '-' }), { verdict: 'not-recognised', path: u.path, branch: u.branch });
      }
    }
  }

  const hookErrors = hooklog.counts();
  const fmtBy = (by) => Object.entries(by).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', ');
  add('hookerrors', hookErrors.h24.total ? 'warn' : 'ok', hookErrors.d7.total
    ? ctx.t('wf.doctor.hookErrors', { h24: hookErrors.h24.total, d7: hookErrors.d7.total, by: fmtBy(hookErrors.d7.by), file: hooklog.file() })
    : ctx.t('wf.doctor.hookErrorsNone'));

  const found = await knownEngines.detect({ cwd: ctx.cwd, env: process.env, engines: config.globalEngines() });
  const loginText = (x) => (x.login === 'logged-in' ? ctx.t('wf.doctor.engineLoginOk')
    : x.login === 'not-logged-in' ? ctx.t('wf.doctor.engineLoginNo')
      : ctx.t('wf.doctor.engineLoginUnchecked', { reason: ctx.t(`wf.doctor.engineReason.${x.reason}`) }));
  for (const x of found) {
    const vars = { name: x.name, command: x.command, file: x.file };
    let status = 'ok';
    let detail;
    if (x.kind === 'not-installed' && x.reason !== 'powershell-only') detail = ctx.t('wf.doctor.engineNotInstalled', vars);
    else if (x.reason === 'powershell-only') {
      status = x.kind === 'configured-missing' ? 'warn' : 'ok';
      detail = ctx.t('wf.doctor.engineWrapperOnly', vars);
    } else if (x.kind === 'configured-missing') { status = 'warn'; detail = ctx.t('wf.doctor.engineMissing', vars); }
    else {
      vars.version = x.version || ctx.t('wf.doctor.engineVersionNone', { reason: ctx.t(`wf.doctor.engineReason.${x.versionReason}`) });
      vars.login = loginText(x);
      detail = ctx.t('wf.doctor.engineOk', vars) + (x.kind === 'unconfigured' ? `. ${ctx.t('wf.doctor.engineAddHint', vars)}` : '');
    }
    const template = Object.hasOwn(knownEngines.KNOWN, x.name) && knownEngines.KNOWN[x.name];
    if (template?.workerNote && ['configured', 'unconfigured'].includes(x.kind) && !cfg.engines?.[x.name]?.worker) {
      detail += ' ' + ctx.t(template.workerNote);
    }
    checks.push({ name: 'engine', status, detail, engine: { name: x.name, kind: x.kind, command: x.command, file: x.file, version: x.version, login: x.login, reason: x.reason } });
  }

  // reviewer and refuter: Codex by default when the global config defines a usable codex engine
  const def = config.reviewEngineDefault();
  const roleOf = (r) => (roleEngines && roleEngines[r]) || { engine: def.engine, source: 'default' };
  const roleText = config.REVIEW_ROLES.map((r) => `${r} ${roleOf(r).engine} (${ctx.t(`wf.doctor.roleSource.${roleOf(r).source}`)})`).join(', ');
  const fellBack = def.engine !== 'codex' && config.REVIEW_ROLES.some((r) => roleOf(r).source === 'default');
  const roleNote = def.engine === 'codex'
    ? ctx.t('wf.doctor.rolesCodex', { command: def.command })
    : ctx.t(`wf.doctor.rolesNoCodex.${def.reason}`, { file: config.loadGlobal().file, command: def.command });
  // an older `crew init` wrote engine claude for both roles; that counts as explicit and beats the Codex default
  const pinned = config.REVIEW_ROLES.filter((r) => roleOf(r).source === 'project' && roleOf(r).engine === 'claude');
  const pinNote = pinned.map((r) => ctx.t('wf.doctor.rolePinned', { role: r })).join('; ');
  add('roles', fellBack || (pinned.length && def.engine === 'codex') ? 'warn' : 'ok', `${roleText}; ${roleNote}${pinNote ? `; ${pinNote}` : ''}`);

  const tiers = require('../core/tiers');
  const rows = tiers.table(roleConfig);
  for (const row of rows) add('tiers', row.engine ? 'ok' : 'warn', tiers.line(row));
  const hooksFile = path.join(common.PLUGIN_ROOT, 'hooks', 'hooks.json');
  let hooksOk = false;
  let hooksDetail = ctx.t('wf.doctor.hooksMissing', { file: hooksFile });
  try {
    const h = JSON.parse(fs.readFileSync(hooksFile, 'utf8'));
    hooksOk = !!(h && h.hooks && Object.keys(h.hooks).length);
    hooksDetail = hooksOk ? hooksFile : ctx.t('wf.doctor.hooksEmpty', { file: hooksFile });
  } catch (e) {
    if (e.code !== 'ENOENT') hooksDetail = ctx.t('wf.doctor.hooksBad', { file: hooksFile });
  }
  add('hooks', hooksOk ? 'ok' : 'fail', hooksDetail);

  if (cfg.boardEnabled === false) {
    add('board', 'ok', ctx.t('wf.doctor.boardDisabled'));
  } else {
    const port = cfg.port;
    const b = await probeBoard(port);
    if (b.state === 'running') add('board', 'ok', ctx.t('wf.doctor.boardRunning', { port }));
    else if (b.state === 'down') add('board', 'ok', ctx.t('wf.doctor.boardDown', { port }));
    else add('board', 'warn', ctx.t('wf.doctor.boardOther', { port, detail: b.detail }));
    // board.json naming a dead pid is stale whoever answers on the port: a board that answers there is not the one
    // recorded (another data folder, or one started before the file was lost), so say so instead of claiming it.
    const stale = boardCmd.staleState();
    if (stale) add('board', 'warn', ctx.t('board.stale', boardCmd.staleVars(stale)));
  }
  // The account this shell would start a session under (same sources as the SessionStart hook) and the one the project expects.
  {
    const acct = account.current(process.env);
    const l = acct ? (acct.label || account.label(acct.id)) : null;
    const who = acct ? [l && l.email, l && l.organization, `${acct.id}…`, acct.plan].filter(Boolean).join(' / ') : ctx.t('wf.doctor.accountNone');
    const verdict = expectedAccount ? account.matches(acct, expectedAccount) : true;
    const exp = expectedAccount ? ctx.t('wf.doctor.accountExpected', { expected: expectedAccount }) : ctx.t('wf.doctor.accountNoExpected');
    add('account', verdict === true ? 'ok' : 'warn', ctx.t('wf.doctor.accountLine', { who, expected: exp })
      + (verdict === false ? ` ${ctx.t('wf.doctor.accountMismatch')}` : verdict === null ? ` ${ctx.t('wf.doctor.accountUnknown')}` : ''));
  }
  add('autostart', 'ok', ctx.t(config.loadGlobal().config.board.autostart ? 'wf.doctor.autostartOn' : 'wf.doctor.autostartOff'));

  try {
    const u = require('../core/update-check').checkState({ current: require('../../board/server').pluginVersion() });
    const v = { current: u.current, latest: u.latest, date: String(u.checked_at).slice(0, 10) };
    if (!u.enabled) add('update', 'ok', ctx.t('wf.doctor.updateOff'));
    else if (!u.latest) add('update', 'ok', ctx.t('wf.doctor.updateUnknown', v));
    else add('update', u.kind ? 'warn' : 'ok', ctx.t(u.kind ? 'wf.doctor.updateNewer' : 'wf.doctor.updateCurrent', v));
  } catch { /* the update notice is optional */ }

  const ok = checks.every((c) => c.status !== 'fail');
  const mark = { ok: 'OK  ', warn: 'WARN', fail: 'FAIL' };
  ctx.emit({ ok, checks, ...(rows.length ? { tiers: rows } : {}), hook_errors: hookErrors, ...(seen ? { hook_seen: seen.rows } : {}) }, [
    ...checks.map((c) => `${mark[c.status]}  ${ctx.t(`wf.doctor.name.${c.name}`)}: ${c.detail}`),
    ctx.t(ok ? 'wf.doctor.allOk' : 'wf.doctor.problems'),
  ]);
  return ok ? 0 : 1;
}

module.exports = {
  name: 'doctor',
  summary: { en: 'Check the installation and this project', 'zh-TW': '檢查安裝與此專案的狀態' },
  usage: { en: '  crew doctor', 'zh-TW': '  crew doctor' },
  requiresAction: false,
  run,
  probeBoard,
};
