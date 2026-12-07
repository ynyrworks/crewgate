'use strict';

// Shell-call windows: when each shell command of the Claude Code process ran, and for which agent. The leftovers check
// uses them to tell which worker started a process that is still running (a process created during one agent's command
// is that agent's). Recording is on only while a crew worker of this Claude Code process may run: the dispatch hook
// touches a marker file, and a marker older than ACTIVE_MS counts as off. One line per hook call, appended; nothing is
// spawned. Loaded by scripts/crew-hook.js before the rest of crewgate, so it requires only node built-ins.
const fs = require('fs');
const os = require('os');
const path = require('path');

const ACTIVE_MS = 12 * 3600 * 1000;
const MAX_BYTES = 512 * 1024;
const SHELL_TOOLS = new Set(['Bash', 'PowerShell']);

// Same resolution as core/paths.home(), without loading it: CREWGATE_HOME, AGENT_CREW_HOME, else ~/.crewgate (or the legacy folder).
function home() {
  const env = process.env.CREWGATE_HOME || process.env.AGENT_CREW_HOME || '';
  if (env) return path.resolve(env);
  const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
  const fresh = path.join(os.homedir(), '.crewgate');
  const old = path.join(os.homedir(), '.agent-crew');
  return !isDir(fresh) && isDir(old) ? old : fresh;
}

const dir = () => path.join(home(), 'runtime');
const file = (claudePid) => path.join(dir(), `shellwin-${claudePid}.jsonl`);
const marker = (claudePid) => path.join(dir(), `shellwin-${claudePid}.on`);

// Dispatch of a worker: recording on (and the log cut to its newer half when it grew past MAX_BYTES).
function arm(claudePid) {
  try {
    fs.mkdirSync(dir(), { recursive: true });
    fs.writeFileSync(marker(claudePid), String(Date.now()));
    const f = file(claudePid);
    let size = 0;
    try { size = fs.statSync(f).size; } catch { /* none yet */ }
    if (size > MAX_BYTES) {
      const text = fs.readFileSync(f, 'utf8');
      const cut = text.indexOf('\n', text.length - Math.floor(MAX_BYTES / 2));
      fs.writeFileSync(f, cut >= 0 ? text.slice(cut + 1) : '');
    }
    return true;
  } catch { return false; }
}

function active(claudePid) {
  try { return Date.now() - fs.statSync(marker(claudePid)).mtimeMs < ACTIVE_MS; } catch { return false; }
}

// PreToolUse ('s') or PostToolUse ('e') of a shell tool. Never throws. -> true when a line was written.
function note(event, payload, claudePid = process.ppid) {
  try {
    if (!payload || !SHELL_TOOLS.has(payload.tool_name)) return false;
    const kind = event === 'pre-tool-use' ? 's' : event === 'post-tool-use' ? 'e' : '';
    if (!kind || !active(claudePid)) return false;
    const line = { a: typeof payload.agent_id === 'string' ? payload.agent_id.slice(0, 80) : '', e: kind, u: String(payload.tool_use_id || '').slice(0, 80), t: Date.now() };
    fs.appendFileSync(file(claudePid), `${JSON.stringify(line)}\n`);
    return true;
  } catch { return false; }
}

// -> [{ agent, start, end }] (end Infinity while the call has not ended) or null when nothing was recorded.
function windows(claudePid, deps = {}) {
  let text;
  try { text = deps.text !== undefined ? deps.text : fs.readFileSync(file(claudePid), 'utf8'); } catch { return null; }
  const byUse = new Map();
  const out = [];
  for (const raw of String(text).split('\n')) {
    let l;
    try { l = JSON.parse(raw); } catch { continue; }
    if (!l || typeof l.t !== 'number') continue;
    if (l.e === 's') {
      const w = { agent: String(l.a || ''), start: l.t, end: Infinity };
      out.push(w);
      if (l.u) byUse.set(l.u, w);
    } else if (l.e === 'e' && l.u && byUse.has(l.u)) {
      byUse.get(l.u).end = l.t;
    }
  }
  return out.length ? out : null;
}

module.exports = { arm, active, note, windows, file, marker, SHELL_TOOLS };
