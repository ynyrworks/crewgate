'use strict';

// Engine cooldown: an external engine that answered with a usage, quota or rate limit is not asked again until its limit
// resets. The time comes from the engine's own message when it says one ("try again in 3h 20m", "retry after 90 seconds",
// "resets at 2026-12-08T10:00:00Z", "try again at 3:05 PM"), else DEFAULT_MS. While an engine cools, the role uses the next
// engine of its roster (roster.pick); once the time has passed the engine is used again, with nothing to clear.
// State: ~/.crewgate/engine-cooldown.json { <engine>: { until, since, reason } } (times in ms). All machines' projects share it,
// as they share the engines' accounts.
const fs = require('fs');
const path = require('path');
const paths = require('./paths');

const DEFAULT_MS = 30 * 60 * 1000;
const MIN_MS = 60 * 1000;
const MAX_MS = 7 * 24 * 3600 * 1000;

const LIMIT_RE = /\b(usage[ _-]?limit|rate[ _-]?limit(?:ed)?|quota|insufficient_quota|too many requests|resource[ _-]?exhausted|limit (?:reached|exceeded)|exceeded your (?:current )?(?:quota|limit)|out of credits?|credit balance is too low)\b|\b429\b/i;

// true when the text reads as a usage, quota or rate limit (not any failure).
const isLimit = (text) => LIMIT_RE.test(String(text || ''));

const UNIT = { d: 86400, day: 86400, days: 86400, h: 3600, hr: 3600, hrs: 3600, hour: 3600, hours: 3600, m: 60, min: 60, mins: 60, minute: 60, minutes: 60, s: 1, sec: 1, secs: 1, second: 1, seconds: 1 };

// "3h 20m", "4 days 3 hours", "45 seconds", "1.5 hours" -> seconds, or null.
function durationOf(text) {
  const re = /(\d+(?:\.\d+)?)\s*(days?|d|hours?|hrs?|hr|h|minutes?|mins?|min|m|seconds?|secs?|sec|s)\b/gi;
  let total = 0;
  let hit = false;
  for (const m of String(text).matchAll(re)) { total += parseFloat(m[1]) * UNIT[m[2].toLowerCase()]; hit = true; }
  return hit ? total : null;
}

// The reset time an engine's message names, or null. now: ms.
function resetAt(text, now = Date.now()) {
  const s = String(text || '');
  // "try again in 3h 20m", "retry in 45 seconds", "resets in 2 hours", "wait 10 minutes"
  let m = s.match(/(?:again|retry|resets?|available|wait)\s+(?:in|after)?\s*((?:\d+(?:\.\d+)?\s*[a-z]+[\s,]*(?:and\s+)?){1,4})/i);
  if (m) { const sec = durationOf(m[1]); if (sec) return now + sec * 1000; }
  // "retry-after: 120", "Retry after 120", "retry_after_seconds=120" (a bare number is seconds)
  m = s.match(/retry[ _-]?after(?:[ _-]?seconds)?["']?\s*[:=]?\s*(\d+(?:\.\d+)?)(?!\s*[a-z:\d])/i);
  if (m) return now + parseFloat(m[1]) * 1000;
  // an ISO time after reset/until/at
  m = s.match(/(?:reset|until|after|at)\D{0,20}(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)/i);
  if (m) { const t = Date.parse(m[1].replace(' ', 'T')); if (Number.isFinite(t)) return t; }
  // "try again at 3:05 PM" / "at 15:05": the next time it is that local time
  m = s.match(/(?:again|resets?|available)\s+at\s+(\d{1,2}):(\d{2})\s*([ap]\.?m\.?)?/i);
  if (m) {
    let h = parseInt(m[1], 10) % (m[3] ? 12 : 24);
    if (m[3] && /^p/i.test(m[3])) h += 12;
    const d = new Date(now);
    d.setHours(h, parseInt(m[2], 10), 0, 0);
    if (d.getTime() <= now) d.setDate(d.getDate() + 1);
    return d.getTime();
  }
  return null;
}

// How long to cool: the named reset time when it is sane (kept between 1 minute and 7 days from now), else DEFAULT_MS.
function untilOf(text, now = Date.now()) {
  const t = resetAt(text, now);
  if (t === null || !Number.isFinite(t)) return { until: now + DEFAULT_MS, named: false };
  return { until: Math.min(Math.max(t, now + MIN_MS), now + MAX_MS), named: true };
}

const file = () => path.join(paths.home(), 'engine-cooldown.json');

function readAll() {
  try {
    const o = JSON.parse(fs.readFileSync(file(), 'utf8'));
    return o && typeof o === 'object' && !Array.isArray(o) ? o : {};
  } catch { return {}; }
}

function writeAll(o) {
  try {
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    const tmp = `${file()}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(o, null, 2));
    fs.renameSync(tmp, file());
    return true;
  } catch { return false; }
}

// Marks `name` cooling. -> { until, named }
function mark(name, text, now = Date.now()) {
  const u = untilOf(text, now);
  const all = readAll();
  all[name] = { until: u.until, since: now, reason: String(text || '').replace(/\s+/g, ' ').trim().slice(0, 200) };
  writeAll(all);
  return u;
}

// The cooling entry of `name`, or null (a passed time counts as not cooling: the engine is back).
function entry(name, now = Date.now()) {
  const e = readAll()[name];
  return e && Number.isFinite(e.until) && e.until > now ? e : null;
}

const cooling = (name, now = Date.now()) => entry(name, now) !== null;

// Every engine still cooling -> { name: entry }
function list(now = Date.now()) {
  const out = {};
  for (const [k, e] of Object.entries(readAll())) if (e && Number.isFinite(e.until) && e.until > now) out[k] = e;
  return out;
}

module.exports = { isLimit, resetAt, durationOf, untilOf, mark, entry, cooling, list, file, DEFAULT_MS };
