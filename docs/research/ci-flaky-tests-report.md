# CI flaky tests on Windows: what was changed and what the runs show

Date: 2026-11-27. Plan: `ci-flaky-tests`. Branch: `rc/0.21`. Only tests, the test runner and CI were changed; no product code.

## Summary

- Windows CI failed now and then on tests that passed on a rerun. None of the failures examined was a product bug.
- Five changes were made (ports, parallel files on old Node, time limits, git helper diagnostics, a traced rerun for a silent git failure) and one workflow was added to run the whole suite many times on Windows.
- **The changes are not proven on CI.** The unchanged code ran 40 Windows jobs without one failure, so a green run of the changed code does not show that anything was fixed. What supports each change is the analysis of its cause and its own control test, listed below.
- One failure appeared on the changed code (1 of 20 jobs in the first run, none in the second): a `git add` in a test fixture exited 1 with no error text. Its cause is unknown. The helper now traces and reruns such a command once and leaves a line in the log.

## Background

All three systems run the same tests (1265 at 0.27.0, 1290 now). A Windows job takes about 11 to 15 minutes, Linux about 3 to 4, macOS about 5 to 7. Windows runners also vary a lot: one job was measured about five times slower than usual (937 of 1265 tests after 41 minutes, 126 tests at 10 s or more instead of 2). Fixed time limits and anything that races are therefore hit on Windows first.

## Failures examined

| Failure | Where | What the log showed | Cause |
|---|---|---|---|
| Port already in use (twice, both Node 18) | tests that pick a free port, close it, and hand the number to a board or `crew` process | the port was taken between the pick and the use | shown by the code path; on Node 18 the runner did not limit parallel files |
| `git init -q failed:` with an empty message, 33 ms | fixture of a `subagent.stop` test | nothing: the helper printed only stderr | unknown at the time; see "The silent git failure" |
| "stuck-handler test knob is ignored" | `hooks-contract.test.js` | hook took 4711 ms against a 3500 ms limit; usually about 500 ms; the knob was not active | likely a slow runner; which step was slow is not known |
| "holder killed first" timed out at 30 s | `hooks-sessionjob.test.js` | no `session.job` event within 30 s; usually 3.2 s; the whole job was slow | likely a slow start of the PowerShell holder; not shown |
| `latency` bound of 1000 ms | `hooks-contract.test.js` | 1563 ms on the slow job | fixed bound on a slow machine |

"Likely" means it fits the evidence and was not reproduced.

## Changes

| Step | Change | Own evidence |
|---|---|---|
| n1 | `.github/workflows/repeat.yml`: runs the full `npm test` N times on Windows (default 10 each on Node 18 and 20, 30 minutes per job, at most 20 runs and 3 Node versions); starts on a push to `repeat/**` or by hand | a test of the workflow file |
| n3 | `test/port-helpers.js` `withFreePort`: a test that hands a port to another process picks again when that process reports the port taken (only on that evidence, at most 4 attempts) | a control test that holds the picked port on purpose |
| n4 | `scripts/run-tests.js`: on a Node without `--test-concurrency` the script starts the files itself, the same number at once as on a newer Node; prints `test runner: N files at once (...)` | unit tests of the pool; the limit test fails with the limit removed |
| n6 | git helper reports error, status and signal, and restarts git once only when it could not be started; latency bound relative to starting a bare `node`; knob test no longer depends on a 500 ms margin; `until()` waits 90 s and says what it waited for | each changed file run five times; controls per the task |
| n8 | git helper: a command that ran, failed and printed no `fatal:` or `error:` line is run once more with `GIT_TRACE=1`; a line `[git-helper] silent failure of ...` is written either way | four tests with an injected spawn; two fail with the rerun removed |

## Runs

| Code | Commit | Workflow run | Windows jobs | Failed |
|---|---|---|---|---|
| Baseline (unchanged tests + n1) | 7690bcd | Repeat 45932205088, attempt 1 | 20 | 0 |
| Baseline | 7690bcd | Repeat 45932205088, attempt 2 | 20 | 0 |
| Changed (n1 to n6) | 06059c6 | Repeat 45956617524 | 20 | 1 |
| Changed (n1 to n6) | 06059c6 | CI 45956617512 | 3 (of 9 jobs) | 0 |
| Changed (n1 to n8) | fa46c3c | Repeat 46002245490 | 20 | 0 |
| Changed (n1 to n8) | fa46c3c | CI 46002245513 | 3 (of 9 jobs) | 0 |

In the last two runs every Node 18 job (13 in all, 10 of them on Windows) printed `test runner: 2 files at once (pool)`, so the pool of n4 ran on a real Node 18; the other 16 jobs used the flag.

No baseline job reproduced any of the failures above. More baseline runs were not made: the plan set a limit of twice the default.

## The silent git failure

Repeat 45956617524, job "repeat (node 20, run 7)", `hooks-stability.test.js:272`, in the fixture:

```
git add . failed (error=none status=1 signal=null tries=1): warning: in the working copy of 'a.txt', LF will be replaced by CRLF the next time Git touches it
```

Git started, ran for about 100 ms and exited 1 with only a warning. This line exists because of n6; before it the same kind of failure showed an empty message, which is probably what the `git init` failure above was. The earlier guess for that failure, "git could not be started", does not fit: here it started. Why git exits 1 without an error is not known. n8 will show git's own trace the next time it happens.

The run with n8 (29 jobs, 23 on Windows) has no `silent failure of` line in its logs: the failure did not happen again, so the rerun of n8 has not been used on CI yet.

## Not verified

- That any change removes a failure on GitHub's Windows runners (the baseline did not fail).
- The real port collision and the real silent git failure: both were only produced with stand-ins in tests.
- Why one runner was five times slower.
- An `ENOENT` on a pid file seen once on the developer's machine in `hooks-sessionjob-windows.test.js` (outside the changed files).
- Some git commands of test fixtures are not safe to run twice if the first attempt partly succeeded (`commit`, `merge --no-ff`, `checkout -b`, `worktree add -b`, `tag`). After a silent failure the rerun would then fail with a real git error that shows both attempts; no data is at risk, but the test would still fail.

## Found on the way, not part of this plan

- On the developer's idle Windows machine four holder tests of `hooks-sessionjob.test.js` take 41 to 44 s each and one 76 s, against 2 to 5 s on CI. The cause is in or around `plugins/crewgate/scripts/session-job.ps1` (product code) and was not examined.
- A full test run can leave a `board serve` process behind.
