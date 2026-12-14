# Changelog

## 0.30.1 — 2026-12-14

### Fixed

- Gemini workers configured by the user can reuse local Google sign-in. Doctor reports local authentication hints, and tier routing skips workers missing authentication.
- Corrected the v0.30.0 release record to reflect the merged PR and published tag.

## 0.30.0 — 2026-12-14

### Added

- Opt-in worker tiers with model and reasoning effort, cooldown-aware routing, automatic promotion after failure or two send-backs, and task, board, roles and doctor output.
- Grok Build as an optional edit-only worker via explicit engine installation. Worker definitions support stdin, JSON stdout wrappers and optional effort arguments. AGY and Gemini worker candidates stay disabled pending isolation and authentication checks.

## 0.29.0 — 2026-12-08

One roster of engines for every role (`crew roles`), reviews on Codex by default when it is set up, an engine at its usage limit cools down and the next one takes over, and roles enforced by code instead of words. Plan and reasons: `docs/research/team-roles-plan.md`.

### Changed

- Reviews follow the intended split by default (PR #1, written for 0.25.0 and merged now): the reviewer and refuter roles use the `codex` engine when the global config file itself defines `engines.codex` and its command is found; otherwise they stay on `claude` (sonnet) and `crew doctor` says why. An engine a project names in `roles.reviewer.engine` or `roles.refuter.engine` always wins, `claude` included. `crew init` no longer writes `engine` for these two roles. When an external reviewer answers, `crew review run` also filters, refutes and finalizes the round; `--refuter-engine claude|<name>` on `run` and `filter` picks the refuter for one round. `crew doctor` has a **Review roles** line and says when a role is pinned to `claude` by an older `crew init`.
- One roster for every role: the global config (`~/.crewgate/config.json`) has a `roles` table (engine or an ordered `engines` list, model, agent, fallback), and every project follows it. A project's `roles` in `.claude/crew.json` still works and now overrides single fields only (before, a project's roles were the whole table). Per field the last layer wins: built-in default, the review default (codex when set up), global, project. `config.load` builds `roles` from `lib/core/roster.js`, so every place that reads `cfg.roles` reads the roster; `crew review run`, `crew plan review` and the refuter ask `roster.engineOf`. New read-only `crew roles` (and `--json`) shows each role's engines in order, model, agent and fallback with where each value comes from, and every engine with whether it is defined, found and used (an engine on no role, such as an unset Gemini, shows as not used). A single engine keeps the old shape (`engine` only); a role no layer gives an engine keeps none, as before.
- An engine at its usage limit cools down and the role moves to the next engine on its roster. When an external reviewer or refuter fails with a usage, quota or rate limit (`usage limit`, `rate limit`, `quota`, `429`, `too many requests` and the like, only on a failed exit), the engine is marked cooling in `~/.crewgate/engine-cooldown.json` until the reset time its message names ("try again in 3h 20m", "Retry-After: 120", an ISO time, "try again at 3:05 PM"; kept between 1 minute and 7 days), or 30 minutes when it names none, an `engine.cooldown` event is recorded, and the next engine of the role's `engines` list is asked in the same command. Later rounds skip a cooling engine; once the time has passed it is used again with nothing to clear. When every engine of the list cools, the role falls back to the Claude subagent as before (with `fallback: none` the original error stops the command). `--engine` names one engine and runs it even while cooling. Task review (run, filter) and plan review (run, filter) all do this; `crew roles` shows which engine cools until when.
- The owner's habit of changing a role's engine becomes a proposal, never a change. Each `crew review run --engine`, `--refuter-engine` or `crew plan review run --engine` that differs from the roster is noted (`~/.crewgate/role-prefs.json`); when a role's last 3 changes all name one engine, a plain-language proposal is printed ("You changed the reviewer to b the last 3 times. Make b the default for the reviewer?"), listed by `crew roles` and in the session-start block. Only `crew roles accept <role> <engine> --quote "<the owner's words>"` writes the global roster, and only when the words are in the owner's prompt of this turn (the same check as a plan instruction); the event `roles.accepted` keeps the quote. `crew roles decline` drops a proposal until 3 newer changes. A crew subagent is denied both.
- The leftover-process warning counts only what this worker started. While a worker runs, each shell command's start and end are noted per agent, and a leftover is matched to the command during which it was created; processes from another worker or the orchestrator no longer warn (before: 67 of 111 tasks were warned, 75 of 136 checks with other work running). A process made while two agents ran commands is counted as unclear, not as a warning.
- A crew subagent (worker, reviewer, refuter, investigator) is denied the crew commands only the orchestrator runs: creating, sending back, accepting, merging, cancelling or running a task, asking or answering a gate, changing a plan, the review steps around a reviewer, promoting a lesson, handoffs, release records and setup. Its own calls (`task report`, `slot run`, `review submit`, `lesson add` and `find`, reads) still pass. A denial is recorded as `agent.limit` with `crew <group> <action>`.
- The prompt an external engine (codex, grok, gemini) gets for a task review or refute starts with one line: everything is in the message, do not read files, search or run commands. With grok the same line took a review from 45 turns and about 11 minutes to one turn (task `t-20261129-wq48`). Plan review prompts are unchanged.
- An accepted investigation task no longer counts as open at session start: it has no branch to merge, so `accepted` is where it ends.
- The crew skill: a report to the user says what was done, what is left and what the user must decide, and does not pass on a worker's hedging.

### Not verified / known limits

- The inline-only line was not rerun with the real grok or codex CLI after the change; the measurement is from the investigation, with the same line added by hand.
- The crew-command check reads the command line only, like the other agent limits: a script that calls the CLI is not seen. Codex workers started by `crew task run` are not covered.

## 0.28.0 — 2026-11-30

Other AI engines (gemini, grok) can be added as reviewer or refuter with less setup, `crew doctor` lists task worktrees, and `crew status --all` shows every registered project in one list.

### Added

- Other AI engines:
  - `crew doctor` lists the known engines (`codex`, `gemini`, `grok`) with the command, the file it resolved to, the version and the login state. The login state is checked only by `crew doctor`, only `codex` has a login command, and each check ends after 5 seconds.
  - `crew init` shows an entry for each known engine it finds on `PATH` that is not yet in the global config, and writes nothing. `crew init --add-engine <name>` writes the entry under `engines` in the global config. It writes nothing when the command is not on `PATH`, and it keeps an existing entry that differs (it prints both).
  - An engine is one entry of data in the global config: `engines.<name>` with `command`, `args` (placeholders `{cwd}`, `{prompt_file}`, `{result_file}`), `prompt` (`stdin` or `file`), `result` (`stdout` or `file`) and `result_path`. Reviewer templates for `gemini` and `grok` are built in.
  - `engines.<name>.worker` describes how `crew task run --engine <name>` starts an engine as a worker (`args`, `model_args`, `prompt`, `result`).
  - `crew init --engine codex` ends with a list of the three manual steps only a person can do (trust the hooks in `/hooks`, approve the `crew` commands or widen the sandbox, trust the hooks again after a plugin update changes a command). `crew doctor` has a Codex hooks line in a project with a `.codex` folder.
- Cross-project:
  - `crew doctor` lists each task worktree: removable, or kept with the reason, `accepted` but the branch already merged (with the `crew task merge <id> --note <commit>` that records it), or not recognised. It removes nothing.
  - `crew status [--all] [--timeout SECONDS] [--json]`: read-only, one line per project (tasks per state, plans in progress, task worktrees left on disk); `--all` covers every registered project and adds a total. Limit 5 seconds (`--timeout`, `CREWGATE_STATUS_TIMEOUT`); "unreadable" and "not checked" are named. It does not run at session start.
- Tests and CI (test changes only, no change to what a user runs):
  - The `Repeat` workflow runs the whole suite many times on Windows (starts on a push to `repeat/**` or by hand).
  - `scripts/run-tests.js` limits the files it runs at once on a Node without `--test-concurrency` (older than 20.10) and prints `test runner: N files at once (...)`.
  - Port handling, time limits and git fixture diagnostics of some tests changed to fit slow machines (`docs/research/ci-flaky-tests-report.md`). The tests no longer start the real engines.

### Changed

- The arguments `crew task run --engine codex` passes to Codex now come from the engine definition (`engines.codex.worker`). The built-in default equals what was run before.
- When an engine fails, the message says why: the message the engine printed (a JSON error on stderr, or its last stderr line), else the exit code, also when the engine closed its input early.
- The grok reviewer template asks for low reasoning effort (`--reasoning-effort low`) and a turn limit of 80.

### Upgrade

- No step is needed. No generated file (agent copies, `.claude/crew.json`, `.crew/` files, Codex agent files) and no default project setting changed since 0.27.0, so `crew init --force` is not required.
- The update writes nothing to the global config. An engine entry is written only by `crew init --add-engine <name>` or by hand.

### Not verified / known limits

- The `gemini` template was not run to a finished review on the development machine: the CLI (0.65.0) stopped with exit 41 asking for `GEMINI_API_KEY`. Its output shape and read-only mode are unknown; the entry is a best guess.
- `grok` was run as reviewer only, on Windows only, with one CLI version (1.0.92). With low reasoning effort one real review finished (a 3-line change, 42 seconds, zero findings); larger changes are not measured. Without it, real reviews did not finish three times out of three.
- The grok reviewer may read much of the repository before answering: plan mode still allows read-only search and file reads (one direct run used 45 turns and 49 file reads for a 120-line change).
- New engines work as reviewer and refuter only. Only `codex` has a worker definition.
- The CI test changes are not proven on CI: the unchanged code did not fail in 40 Windows jobs, so a green run does not show that anything was fixed. One failure (a `git add` in a fixture exiting 1 without an error) appeared once on changed code and its cause is unknown.
- `crew doctor` cannot tell whether a recorded hook came from Codex or Claude; its Codex hooks line says "cannot tell".
- `crew status --all` was run on one machine.

## 0.27.0 — 2026-11-27

Task worktrees are cleaned up after a merge, lessons are kept in the main checkout, and two worker rules were tightened after a pressure test of the prompts.

### Added

- `crew task clean [--apply] [--json]`: lists the worktrees of merged and cancelled tasks with their size and why each stays or can go; `--apply` removes the ones that can.
- The setting `worktree.remove_on_merge` (default `true`).
- Two session-start lines: finished tasks whose worktree is still on disk, and accepted tasks whose branch is already merged.

### Changed

- `crew task merge` removes the task's clean worktree after a confirmed merge and keeps the branch. It says why when it keeps the worktree.
- Lessons are kept in the main checkout from every command (`lesson add/list/suggest/find`, the takeover and dismissal lessons, the session-start count). Lessons left in a worktree are copied to the main checkout before it is removed.
- Worker rules: a brief cannot waive the full test suite, and a skipped run is the first line of "Tests run" (`Full suite: NOT RUN`). No scripts fed to an interpreter on standard input. A command that timed out or went to the background is checked and stopped by pid before reporting.

### Fixed

- The reason shown when git status of a worktree cannot be read.

### Upgrade

- After updating the plugin, run `crew init --force` in each project. It backs up and rewrites the worker file (`.claude/agents`) with the new rules, and rewrites `.claude/crew.json` keeping your values while adding the new `worktree.remove_on_merge` setting at its default (`true`).
- Worktrees left over from earlier merges are not removed by the update. `crew task clean` lists them; `crew task clean --apply` removes the ones that can go.

### Not verified / known limits

- The worker rule changes were not shown to change behaviour (`docs/research/skill-pressure-test-report.md`: the rerun could not use the real agent type).
- Squash and rebase merges are not recognised as merged: those worktrees are only listed.
- The size walk and `status-failed` ran on Windows only.
- A failed removal after lessons were adopted leaves the worktree without its untracked lessons file (the lessons are in the main checkout).
- The worktree cleanup was tried for real in throwaway projects on Windows against 0.26.2 (`docs/research/worktree-cleanup-trial.md`); adopting an untracked lessons file, a removal that git refuses and the size limit have unit tests only.

## 0.26.3 — 2026-11-22

Documentation and plugin description only. No command, hook, skill or agent file changed, and there is no behaviour change.

### Changed

- The README (English and Traditional Chinese) and the two diagrams of the guide now match 0.25 and 0.26. Corrections:
  - The README diagram said a medium job gets "up to 5 questions"; that was wrong since 0.25 (no cap).
  - It said you approve the merge and the push; since 0.25 an approved plan covers local merges, and a push asks every time.
  - The "Stopped by code" table and the Settings table gained the 0.25 and 0.26 checks and settings.
  - The guide said a dismissed finding is not reported again; that was wrong since 0.26 (`--scope once` is the default).
  - The guide's diagrams now show the review rule at accept and the investigator.
- The plugin description shown when installing now matches the first line of the README.

### Upgrade

Nothing to run.

### Not verified / known limits

- `docs/DESIGN.md`, `examples/todo-cli/WALKTHROUGH.md` and the board screenshots in `docs/images` were not checked against 0.23 to 0.26 and may be out of date.
- Everything listed as not verified for 0.26.0 to 0.26.2 still stands.

## 0.26.2 — 2026-11-20

Fixes the macOS closed-pipe case that 0.26.1 did not fix.

0.26.1 did not fix the macOS case. The code macOS returns is `ENOTCONN`, observed in CI after 0.26.1 was released (run 44658213969, macos-latest, Node 22). The three codes 0.26.1 added (`EPROTOTYPE`, `ECONNRESET`, `ERR_STREAM_DESTROYED`) were guesses from reading and have not been observed. A macOS user of 0.26.0 or 0.26.1 could see, now and then, when the reader closes the output early (as in `crew ... | head -1`), a stack trace on stderr and exit 1, also for a command that succeeded. Linux and Windows were not affected.

### Fixed

- `lib/core/stream-guard.js` now also ignores `ENOTCONN` (a write to the socket pair of a spawned child's stdout after the reader destroyed its end). The list stays explicit; every other stream error still surfaces. The comments in the file say which codes were observed and which were not.
- The closed-pipe test "a closed pipe on stdout ends crew without a stack trace and with exit 0" now runs the child with `CREWGATE_TEST=1` and `CREWGATE_STREAM_ERROR_LOG`, and every assertion prints the exit code, the stderr read and the recorded stream error codes. What it requires is unchanged.

### Not verified / known limits

- Whether `ENOTCONN` is the only code macOS returns is not known. The fix is confirmed only by repeated CI runs on macOS; if the test fails again, its message carries the recorded codes.

## 0.26.1 — 2026-11-20

Fixes one macOS-only case of the closed-pipe handling added in 0.26.0.

On macOS, a failing `crew` command whose output pipes were closed by the reader before the command wrote its error could exit 1 instead of its own code (2 for a usage error). It was never reported as success. Linux and Windows were not affected.

### Fixed

- `bin/crew.js` ignored only `EPIPE` on stdout and stderr; any other stream error was rethrown and ended the process with exit 1. The handler now lives in `lib/core/stream-guard.js` and ignores an explicit list of codes that mean "the reader is gone": `EPIPE`, `EPROTOTYPE` and `ECONNRESET` (what macOS can return for a write to a socket whose peer is being torn down) and `ERR_STREAM_DESTROYED` (also when it arrives before any other code). Every other stream error still surfaces.
- With `CREWGATE_TEST=1` and `CREWGATE_STREAM_ERROR_LOG=<file>`, the handler appends the code of each stream error it sees to that file. Only tests use it; the closed-pipe test prints the file when it fails.

### Not verified / known limits

- The error code macOS really returns was not observed before the fix. The fix covers the likely codes; whether it is the whole story is confirmed only by CI on macOS (if the test fails again, its message carries the recorded codes).
- The commit released as 0.26.0 failed CI on macOS twice after the release (runs 44558121301 on Node 20 and 44558141097 on Node 18), in the test "a closed pipe never turns a failure into success", although its release record says all nine jobs were green; that was true for the run it names (44549361300).

## 0.26.0 — 2026-11-19

The review rule is now enforced by `crew task accept` instead of only being written in the skill, and the review pipeline, briefs, lessons and CLI stumbles found in the usage data of 0.25 are fixed. Real-run checks for this version were only half done, because the Claude Code CLI on the test machine was not logged in (see "Not verified / known limits").

### New

- `crew task accept` enforces the review rule (`review.enforce`, default `block`). A task that was sent back after its last finalized review round, with no later finalized round, is refused. A task with no finalized round at all is refused too. Both pass when the change is small (`review.small_fix_lines`, default 20 lines, added plus removed) or, for a task with no round, only documentation (`review.docs_globs`, default `*.md`, `*.txt`, `docs/**`), and you give `--read-by-orchestrator "<what was read>"`. The accept event records which rule applied (`review_rule`). `remind` accepts, prints the same message as a warning and records `review.rule_unmet`; `off` does nothing.
- Scoped re-review: `crew review run <task> --since-last-round` reviews only the diff since the previous round started, lists the earlier findings, and asks for a verdict ("addressed" or "not addressed") on each, plus new problems in the fix only. The verdicts are stored per round and shown by `crew review show`. When the earlier round has no recorded start, it reviews the full diff and says so in one line.
- Review pipeline: every reviewer and refuter prompt and agent file carries three tool rules (open files with the Read tool, one command per Bash call, `git -C <path>`). Findings and verdicts can be saved three ways: on stdin, `--file`, or `--json '<array>'` (also for `crew plan review submit`); if saving is refused, the subagent ends with the JSON array as its whole final message and you save that message. `crew review keep <task> <finding-id> --reason "..."` puts a finding the filter dropped back among the kept ones. A finding kept after the refuter answered sets the old verdicts aside, so the refuter judges the updated list. `crew review finalize` with no refutations saved names the command to save them.
- `crew review dismiss` uses `--scope once` when none is given, and says so; `--scope always` keeps it dismissed for later tasks. A round whose every kept finding is dismissed counts as decided at accept, with no finalize or `--skip-refuter` (`closed_by: dismissals`).
- Investigation tasks: `crew task create --role investigate` makes a read-only task for one question. The new `crew-investigator` agent reads, searches and runs commands, changes no project file, makes no commit (and uses no `git stash`), stops after three failed hypotheses, and reports with the sections Answer, Evidence, Ruled out and Still unknown. `crew task accept` takes it with no scope check and no review rule, and refuses it if its branch or worktree has changes. `crew task run` refuses it.
- Briefs: Machine impact has a line `Visible to the user:` (`nothing`, or windows, notifications, sound, reboot or shutdown prompts, changes to real drivers, services, registry or system settings); `crew task create` warns when it is missing. Worker rules now say that checks must never show a window, play a sound, send a notification, ask for a reboot or touch real system settings, and that `git stash` is not used (the stash list is shared by every worktree).
- `crew task send-back` prints the complete re-dispatch prompt, followed by `Send-back round <n> of <max>: <your note>`. `crew task show <id> --prompt` prints a task's dispatch prompt at any time.
- Scope check: the tip of the task's branch is recorded at the first dispatch and used first at accept, also for a task accepted after its branch was merged while HEAD is ahead of main. This fixes the 0.25 limit. A recorded start that the branch was reset or rebased past is not used; a note says the older guess applied.
- Lessons: SessionStart adds one line with the number of lessons ready to show you. `crew lesson find <words...> [--paths <glob>...] [--limit N]` brings back the recorded lessons that match the work at hand. `crew lesson suggest` adds a hint to a candidate that reads as mechanical (a command, file pattern, option or banned call): offer an automatic check before a rule.
- CLI: `crew <group> help` and `crew help <group>` print what `--help` prints. Output piped to `head` or `tail` no longer crashes `crew`, and a closed pipe never turns a failure into success (an unknown option still exits 2). Free-text values that start with "-" are accepted in `plan part|add|edit`, `log add`, `need add`, `work set` and `mr set`; a real unknown option still errors.
- `scripts/collect-usage-data.js` copies one machine's Crewgate data for before/after comparison, and `--stats` prints the numbers the plan compares ([docs/GUIDE.md](docs/GUIDE.md), "Comparing usage before and after a change"). The collected folders (`crewgate-data-*`) are git-ignored.

### Changed

- The drift stop messages for an out-of-scope file at accept, a changed plan text at accept and a changed plan text at task start now have the three labelled parts (expected, found, why it matters). This finishes what 0.25 did for the drift question.
- Skill text: the exact `review dismiss` argument form, every dispatch and re-dispatch is a new Agent call with the printed prompt, lessons are shown at a pause and searched before a brief, and a bounded number of own tool rounds on one failing check before an investigation task.

### Upgrade

- Run `crew init --force` in each project to refresh the agent copies (it backs up the old files first). This version changes the agent files: new worker rules, the three tool rules for the reviewer and refuter, and the new `crew-investigator`. Copies in `.claude/agents` take priority over the plugin's own agents, so in a project set up earlier most of the new rules do not apply until the copies are refreshed. Until then `crew doctor` warns: "agent copies differ from what this plugin version would generate: <files>. The cause can be an older plugin version or a local edit. Copies in .claude/agents take priority over the plugin's own agents; run `crew init --force` to refresh them (the old files are backed up first)."
- Open a new session after updating the plugin; the new hooks (the lesson line at session start) load only in a new session.
- Accepting changes. A task accepted after a send-back with no later round, or with no review at all, is now refused unless it is small or documentation only and you say what you read (`--read-by-orchestrator`). For the old behaviour set `review.enforce` to `remind` (accept with a warning) or `off` in `.claude/crew.json`.
- Tasks in flight when a project upgrades have review rounds with no recorded start: a fix after a send-back then needs a normal full-diff round. A task dispatched by an older version has no recorded scope start and uses the 0.25 rule.

### Not verified / known limits

- Real-run checks for this version were only half done: the Claude Code CLI on the test machine was not logged in, so no model ran ([PLUGIN-FACTS.md](docs/PLUGIN-FACTS.md), "Real-run checks for 0.26"). Not seen in a real run: whether a real reviewer or refuter subagent gets through its first commands with the new prompts and saves its own findings; the verdicts of a scoped re-review with a real reviewer; a real investigator being linked to its task and denied `git commit` by the hook.
- Confirmed in real runs of the CLI (same section): the review rule's refusals and the `--read-by-orchestrator` path, and the lesson line at session start. A fix over 20 lines (the `--since-last-round` message) was not run.
- The question-widget reply of 0.25 is still not verified.
- A refuter verdict written as a synonym of "upheld" (for example "confirmed") is treated as a bad entry and the finding stays uncertain.
- The board shows the investigator as its own role; the board itself was not changed and this was not checked.
- `crew lesson find --paths` was confirmed by tests only; the lessons of the projects it was tried on rarely name files.
- The scope start is recorded at the first dispatch; a task dispatched by an older version has none and uses the 0.25 rule.
- Tasks in flight when a project upgrades have review rounds with no recorded start: a fix after a send-back then needs a full round.
- The usage statistics were not rerun after real use of this version, so there is no before/after table yet.

## 0.25.0 — 2026-11-19

Your own words now count as approval, an approved plan covers its local merges, and the plan questions stop where nothing has really drifted. This comes from the usage data of two machines (462 tasks, 108 session transcripts): the merge gate was answered yes 259 of 275 times, 34 gate answers were refused although you had spoken, and 78 pushes or merges had no recorded approval.

### New

- A user's own instruction counts as approval. `crew gate answer`, `crew plan finalize|close|drift --gate` and `crew task accept --gate` take `--quote "your words"`; the quote must be in your message of this turn, or the answer is refused. An answer in the question widget counts as a reply.
- An approved plan covers the local merges of its accepted tasks (`gates.plan_covers_merge`, default `true`), only while the plan has its approval record and is unchanged. Push, PR, remote hosts, installs and downloads still ask every time.
- One yes covers one action and belongs to its task (a yes with no task covers any). An unused yes stays valid past 30 minutes while it is the latest for its gate and task, up to 12 hours.
- A merge or push written in the same command as a crew call that records an approval is denied, because a refused answer could not stop it.
- SessionStart tells the model to reply in the configured language when that language is not English, and after a compact or a resume it adds a role card: you are the orchestrator and do not write product code, reload the playbook, the parallel worker limit, every task is reviewed and worker prompts are the printed ones, gates are asked and answered after the user's reply, and end each message by saying what you wait for. Open tasks and plans are in the state block that SessionStart always prints, not in the card. Hooks read the language from the project's `crew.json`; only when the project has none do they use the global config's language (default English).
- Skills: the plan skill interviews along a decision tree until no decision is assumed silently, with no cap on questions, in plain chat text, and a builder read-through before you approve. The crew skill has a language rule for every message, a closing status line ("waiting for you: ..." or "not needed, continuing when the task returns"), keeps going after a merge, and has a review rule for fixes after a send-back.

### Changed

- Plans: one reply approves the plan and confirms the assumed answers. Splitting a step under an approved open step and a quoted user instruction are not drift. Rejecting or removing a proposal no longer voids an approval. A finished plan closes without a gate and no longer blocks tasks that are not linked to it. The drift question has three labelled parts (expected, found, why it matters).
- The scope check at `crew task accept` judges only the task's own commits: recorded accept tips, merged branches, and plain reasons instead of "no branch range".
- Merges in a scratch worktree that a command steps into are ignored by the gate. The session's own work tree is always gated.

### Upgrade

- Nothing to run. Set `gates.plan_covers_merge` to `false` to ask for each local merge as before.
- The new text kept for `--quote` is up to 4000 characters of your prompt, redacted. It is in the session file only and is removed with it.

### Not verified / known limits

- The question-widget reply was not seen in a real run. No headless run produced the tool or its payload, so the payload shape the hook reads is unconfirmed ([PLUGIN-FACTS.md](docs/PLUGIN-FACTS.md), "Real-run checks for 0.25").
- Confirmed in real `claude -p` runs (same section): the role card on resume and compact, `--quote` accepted and refused, the plan-covered merge, the chained-command denial, and the push reminder.
- The review rule for fixes after a send-back is a rule in the skill. The CLI does not enforce it yet (planned for 0.26).
- Scope check: a task accepted after its branch was merged, with HEAD ahead of main, can still count other tasks' files. Planned for 0.26: record the base at dispatch.
- The other drift stop messages (scope, unlinked task, hook) do not have the three-part form yet.
- The first 200 characters of a prompt, redacted, are stored in the `session.end` event as before this version. The text kept for `--quote` is in the session file only.
- `hooks-sessionjob` "holder: the session ends…" times out in a full local `npm test` on this machine, on this version and on 0.24.0 alike. Alone the file passes.

## 0.24.0 — 2026-11-06

Commands and the plan flow are easier to start with, and Codex can now review and refute with Claude as the fallback.

### New

- `crew --help` lists the 7 everyday groups first (init, doctor, plan, task, review, gate, board). The rest are named on one "Other groups" line, and `crew --help --all` shows them all. No command was removed.
- `crew plan edit SLUG NODE "new text"` changes one step's text. On a draft it just edits. On a final plan it is refused until you answer the drift question (`plan drift --kind changed-text`), and then the approved text is updated.
- Codex can run the refuter as well as the reviewer, for task review and plan review: set `roles.reviewer.engine` and `roles.refuter.engine` to an engine from the global config, such as `codex`.
- When an engine fails (a usage limit, out of tokens, a timeout, or no JSON in its output), the review goes on with the Claude subagent on sonnet. The reason is printed on one line and recorded as `review.engine_fallback`. `roles.*.fallback: "none"` keeps the old error.

### Changed

- `plan.interview: off`: the model's own assumptions no longer block `crew plan finalize`. They are listed, and your one approval confirms them all.
- The board's one-click update first checks that git can be found. When it cannot, it says why and shows the commands to run by hand.
- Skill text: a small fix you ask for is always one crew task, with `--outside-plan "<reason>"` when a final plan exists. Each question asks one thing. `plan.review: ask` is followed, and an unattended run skips the question and says so.

### Upgrade

- Nothing to run. Projects that want Codex reviews set the two `roles.*.engine` keys in `.claude/crew.json`; the default stays Claude on sonnet.
- An external review engine that fails no longer stops `crew review run`; it falls back to Claude. Set `roles.reviewer.fallback` or `roles.refuter.fallback` to `none` for the old behaviour.

### Known issues

- Codex review and the fallback were tested with a stand-in engine only, not with the real Codex CLI or a real usage limit.
- With `fallback: "none"` and a failing engine, a plan review round is still used up.
- The issues from real use of 0.23 are not in this release; they move to the next one.

## 0.23.0 — 2026-11-02

When work leaves a plan you approved, crewgate stops and asks what you want to do with it. This is released for trying on real plans: whether the questions help or get in the way is still to be judged.

### New

- The drift question: one question with five answers. `add` puts it in this plan, and your answer counts as the approval. `goal` changes the goal. `new` starts a new draft plan. `drop` writes it under "Not doing". `defer` makes it a to-do item. The answer is written into the plan file, and it needs your reply.
- It asks only where code can tell: a new step on a final plan, a final plan whose text no longer matches what you approved, a task with no plan while a plan is final, and files outside a task's `--allow` and `--deny` at `crew task accept`.
- The same kind of question is asked once between two of your messages.
- `crew task create --outside-plan "reason"` is the light way out for a small fix unrelated to the plan. It needs no reply, and each use is counted and shown.
- `crew task accept --widen "reason"` accepts files outside the scope of a task with no plan, after you agree.
- `crew plan drift-stats` prints how many questions each plan had, the share of each answer and the `--outside-plan` count. The project page lists the same record.
- A detailed flow and architecture diagram in [docs/GUIDE.md](docs/GUIDE.md). The README diagram stays short and now shows the drift question.

### Fixed

From a 102-run test of `/crewgate:plan` ([report](docs/research/plan-skill-test-report.md)):

- `crew plan part` keeps line breaks, says what it replaced and takes `--add`.
- Option values may start with a dash. Global words and `--known=...` are not read as values.
- `crew plan new` prints the plan settings, and the skill text was corrected.
- The release record shows answers given with `--by decision`.

### Upgrade

- Run `crew init --force` in each project to refresh the agent copies.
- `plan.enforce` applies: `off` asks nothing. Legacy, draft, done and parked plans are not asked about.

### Known issues

- Whether the questions help or get in the way is not judged yet. Real use starts with this version. The plan stays open until that is done.
- Work that stays inside the allowed files but goes in the wrong direction is not caught, on purpose: no model judges meaning, and no hook matches keywords.
- With no final plan there is nothing to drift from.
- `--outside-plan` is the model's own judgement. It is recorded, not checked.
- Under `claude -p --resume` the resumed prompt counts as a user reply. Automation can answer a question that way, so it is not proof that a person replied.
- A task's scope check reads what the task's branch changed. A git failure never blocks: it is printed and recorded.

## 0.22.0 — 2026-11-01

Crewgate's purpose is now: delegate work to AI subagents, and be sure it does what you want.

### New

- `/crewgate:plan`: finds out what you want before work starts. It sizes the job first: a small fix gets no questions and no plan, medium work gets at most 5 questions, large work gets as many rounds as the decisions need. Each question comes with a recommended answer. Plain words reach it, such as "write a plan for X" or 「幫我寫一個 X 的計劃」, though that is the model's call and not a guarantee.
- Plans have states: draft, final, done, parked. A new plan is a draft and needs a goal, what it leaves out, what done means, and steps. Only your reply can make it final, and an edit after you were asked needs a new reply.
- A worker cannot start on a task linked to a draft plan: `crew task run`, an Agent dispatch and a `SendMessage` that wakes a worker are all denied.
- Three settings, also on the board's Settings page: `plan.interview`, `plan.enforce`, `plan.review`. The project page shows each plan's state, and a change to these settings is recorded and shown, even when made by hand.

### Changed

- A new README: short, from the user's side, with a new Mermaid diagram. The detail moved to [docs/GUIDE.md](docs/GUIDE.md). The purpose in [docs/DESIGN.md](docs/DESIGN.md) widened, and the 3D non-goal now allows optional add-ons only.

### Upgrade

- Plans you already have become legacy. They keep working, nothing blocks them and their files do not change. `crew plan adopt <slug>` brings one under the new flow.
- For automation with no one to reply, set `plan.enforce` to `remind`, because a draft cannot become final there.
- Run `crew init --force` in each project to refresh the agent copies. It keeps your values, and it writes the new settings into `.claude/crew.json` at their defaults, so a later change of default will not reach that project.

### Known issues

- If the model never creates a plan and dispatches directly, the draft check does not apply. Drift questions arrive in 0.23.
- Nothing checks whether the questions were good, or whether the plan caught what you wanted.
- The model can edit the plan file and config file. A hand-made `final` is overruled by a record kept outside the repo, on the machine that made the plan. On another machine the file decides.

## 0.21.2 — 2026-11-01

### Fixed

- The description of `limits.session_cleanup` says only what was measured. Under `claude -p` cleanup found nothing to stop. When the desktop app quits, everything from the session ends at once, so cleanup stops nothing and records nothing.
- `CREWGATE_LEFTOVERS_LIST_MS`, a setting for tests, can no longer push a process listing past the hook's time budget.

### Changed

- The last fixes of three 0.21 tasks had a second review. Two of those findings are fixed in this version. The other two were dismissed: they affect only the probe that runs on CI.

## 0.21.1 — 2026-11-01

### Fixed

- 0.21.0's new default of `off` for session cleanup did not reach projects set up with 0.20.1. Its `crew init` wrote `limits.session_cleanup: "on"` into `.claude/crew.json`, and `crew init --force` keeps existing values, so those projects still stop processes at session end. `crew doctor` now warns when the value is `on`, and `crew init` prints the same advice. Nothing changes the value by itself, because it may be your choice.

### Upgrade

- If you ran `crew init` on 0.20.1, run `crew doctor` in that project. To turn cleanup off, set `limits.session_cleanup` to `off` in `.claude/crew.json`. It applies from a new session.

## 0.21.0 — 2026-11-01

### Fixed

- Session cleanup no longer stops anything by default. `limits.session_cleanup` defaults to `off`: at exit it lists and records what is left (`found`, `kept`, `would_stop`). Only an explicit `on` stops processes. Correction: a project set up with 0.20.1 has that explicit `on`; see 0.21.1. Cleanup is proven with stand-ins only, and every real run so far found nothing to stop. Correction: those runs were `claude -p`. On a desktop-app quit the holder ends with the app and records nothing.
- `crew gate answer <id> yes` is refused when a session is known and no user message came after the ask, with a `gate.refused` event. Before, the yes was stored and marked as not from a user turn, and the push it was for still ran. A `no` is always accepted.
- Slot test: it read the slot file before its content was written, and failed once on macOS CI. Only the test changed.

### New

- Briefs have a sixth section, Machine impact: what runs, how many processes, for how long. Review has a `machine-impact` category.
- A worker dispatch, or a `SendMessage` that wakes a stopped worker, is denied when the whole machine is above `limits.dispatch_max_cpu` (default 85, 100 turns it off). It takes a 200 ms sample, and a second one when the first is over, and records `dispatch.load`.
- A worker's leftovers are found when it stops, recorded as `task.leftovers` and shown as a warning in `crew task show`. It reports only and stops nothing.
- `crew slot run`: one machine-wide slot for full test runs and other heavy commands, shared across worktrees and projects. A dead holder frees its slot, and after a maximum wait (600 s by default) the command runs anyway. This repository's `npm test` uses it.
- `crew release check` reads CI through `gh` and exits 0 only when every job of the commit succeeded. It blocks nothing.
- `crew review filter` prints the findings it dropped, and `crew review show` lists the reasons.
- Windows CI watches for windows opened by a session start, with a deliberate window as a control.
- `posix-load.test.js` reports what macOS and Linux can do about load in the CI log. Results and a decision per option are in [docs/DESIGN.md](docs/DESIGN.md). Nothing new is built for those platforms in this version.
- A postmortem of the machine-load incident ([docs/postmortems/2026-10-31-machine-load.md](docs/postmortems/2026-10-31-machine-load.md)) and an evaluation of running workers off the machine ([docs/research/worker-isolation.md](docs/research/worker-isolation.md)).

### Changed

- Agent templates, `REVIEW.md` and `crew.json` changed. `crew doctor` flags old project copies; run `crew init --force` in each project to update them.

### Known issues

- Why six processes survived the desktop-app quit in the incident is not known. It has not been reproduced.
- macOS and Linux have no CPU cap and no cleanup. The probe measured no loaded machine and no user's desktop.
- The causes of two earlier Windows CI failures are still not established: the holder test and `hooks-stability` "keeps quiet about the merge". Both passed on every job of this version's candidate runs.

## 0.20.1 — 2026-11-01

### Fixed

- A shell loop of background copies is allowed up to `max(2, cores / 2)`. On a machine with few cores, two copies were denied, which failed every macOS CI job for 0.20.0.
- The session job holder records `session.job.error` with `reason=uncaught` when it dies from an error nothing caught. The check for a reused pid allows 1000 ms between the clocks. In a real session Claude Code starts well before its hook, so only tests came close.
- The holder test and the merge test in `hooks-stability` print their evidence when they fail.

### Known issues

- 0.20.0 was tagged with failing CI and has no GitHub release. Everything it adds is in this version.
- The causes of two Windows CI failures are not established: the holder test (most likely the stand-in's start time) and `hooks-stability` "keeps quiet about the merge". See [docs/ROADMAP.md](docs/ROADMAP.md).

## 0.20.0 — 2026-10-31

### Fixed

- A crew session no longer takes over the machine. Measured on 32 threads: one `npm test` peaked at 97% CPU and 57 node processes, and everything an agent started had the same priority as the user's apps. In real use a worker's load test made the machine unusable, and six of its processes outlived the app by about two hours.
  - `scripts/run-tests.js` runs `max(2, cores / 4)` test files at once (`CREW_TEST_CONCURRENCY` overrides it) at below-normal priority: about 40% CPU at peak, about 90 s instead of 58 s.
  - SessionStart lowers the Claude Code process to below normal in a registered project, and children inherit it (`limits.process_priority`). With one core saturated, a normal-priority probe's worst delay went from 378.9 ms to 2.5 ms.
  - Windows only: a holder started with `wscript` puts the session in a Job Object with a CPU hard cap (`limits.session_cpu_percent`, default 60) and, when Claude Code exits, stops background leftovers (`limits.session_cleanup`). The board and programs with a visible window are kept. It fails closed, and it never uses kill-on-close.
  - Workers run related tests while working and the full suite once at the end. The orchestrator runs the full suite at merge. A load test needs a process count and a time limit.
- HD Office: idle characters no longer overlap each other, seated characters or furniture. Their spots come from `standSpots`, a pure function, instead of a fixed list.
- `board-autostart` test: a board that comes up late no longer fails it (up to 60 s, with the delay recorded), and a real failure prints the wait, the lock, `board.json` and `board.log`.
- The Settings page shows `account.expected` when it is not set, and saving it empty removes the key.

### New

- A hook enforces limits on crew agents, where a command can be recognised. Reviewers and refuters cannot change a working tree or history with git. Workers, reviewers and refuters cannot kill by image name or start an inline unbounded loop or stress tool, or a shell loop of more background copies than half the cores. Each denial records `agent.limit`, with no arguments.
- A worker dispatch over `limits.max_parallel_workers` is denied instead of warned about (`limits.parallel_enforce`: `block`, or `warn`), counting workers actually running. Resuming a stopped worker with `SendMessage` counts, read from the documented field. Tasks left behind by a quit app do not block.
- `crew task accept` notes when a task was sent back after its last finalized review round (`review_gap.kind: not_re_reviewed`), by the same rule as `crew release record`.
- The History page shows a session's account.

### Changed

- Agent templates: workers stop only their own processes by pid, repeat new tests that depend on time or files, and check for leftovers. Reviewers and refuters never change a working tree. Changing templates makes `crew doctor` flag project copies.

### Known issues

The open list is in [docs/ROADMAP.md](docs/ROADMAP.md), and what was checked for this version is in [docs/releases/0.20.0.md](docs/releases/0.20.0.md).

### Upgrade notes

- Going over `max_parallel_workers` is now denied. Lower priority and a CPU cap are on by default in registered projects. See the settings above to turn each off.
- Run `crew init --force` in each project to update agent copies.

## 0.19.0 — 2026-10-31

### New

- `crew release record <version> [--from REF] [--to REF] [--plan SLUG] [--conclusion-file F] [--dir D] [--lang en|zh-TW] [--force]` writes one Markdown record per version, for committing: the plan and its assumptions, each task's returns and review results, the gate approvals, and the orchestrator's conclusion, which is kept when it runs again. A task returned after its last finalized review round is flagged as not re-reviewed. Text is redacted, email addresses are masked, the home directory becomes `~`, and reports, briefs and session ids are left out. New config key `release.record_dir` (default `.crew/releases`).
- The project page shows what events already know. With no merge requests, the card becomes "Recent merges", listing merged tasks and pushes. With no log lines, the log shows the task activity. Empty work and validation cards fold into one line, and validation is never filled automatically. Cards with data look as before.
- HD view of the Office page, in the optional `crewgate-office` plugin: one room per project, shown one at a time with tabs (a room with a session waiting for you is marked), as a lit diorama in the style of HD-2D games. Six AI-generated characters with standing, walking, raised-hand and typing frames, AI-generated furniture, real-time sunlight with window shapes on the floor, shadows, flickering lanterns, bloom and a miniature-like blur. A room shows up to 8 characters, those waiting first; the rest are in the list below. It draws at most 30 frames a second, stops when the tab is hidden, and draws one still frame with `prefers-reduced-motion`. three.js is loaded only when this view is shown.
- The pixel view stays the default; the HD view is a test version (`Test version`) that you switch on with a button on the Office page, and the choice is remembered in the browser. Without WebGL the page uses it; when the frame rate measured in the first seconds averages under 20, or the HD view cannot load, the page switches to it, remembers that and says why. The add-on adds about 2 MB.

### Changed

- The `crew` skill says what only the orchestrator can record: the user's decisions and their reasons with `crew log add`, and items that outlive one task with `crew work set`. It also gains a release record step. These are instructions to the model, not checks.
- `office_api` is now 2: the board also serves the assets an add-on lists in `office.json`, and passes `store` and `refresh` to its page. A 0.15 add-on with a newer board, or the other way round, is not loaded and shows the update commands. One-click update handles both.
- "Drawn by code with no external assets" now applies to the pixel view only. Where the HD art comes from and its limits are in `plugins/crewgate-office/ART.md`.

### Known issues

The open list is in [docs/ROADMAP.md](docs/ROADMAP.md), and what was checked for this version is in [docs/releases/0.19.0.md](docs/releases/0.19.0.md).

### Upgrade notes

- The board and the add-on must both be 0.19.0, because `office_api` is now 2. Agent copies are unchanged, so no `crew init --force` is needed.

## 0.18.1 — 2026-10-31

### Fixed

- After a one-click update the page shows the result and the offer to clean old versions. When the new board answered before the old one left, the status poll never failed, so the page missed the restart and showed the old "update available" banner for up to a minute. Seen clicking the button for 0.17.0 to 0.18.0. The page running an update is the old version's, so this shows from the update after 0.18.1.

## 0.18.0 — 2026-10-31

### Behaviour changes

- **Codex now denies gated commands before they run.** A detected push, PR or merge under a `never` gate is denied, and so is one under an `ask` gate with no valid approval when `gates.enforce` is `block` or `confirm`. Measured with Codex CLI 0.164: a hook's `deny` stops the command, while `ask` fails open and the command runs. So Codex is never sent `ask`, and `confirm` there denies with text on how to record an approval. `remind` is unchanged, and a Codex that ignores `deny` still gets the after-the-fact `gate.missing`.

### New

- Sessions show their Claude account. SessionStart records a short account id and the plan on `session.start`, from `CLAUDE_CODE_ACCOUNT_UUID` and `oauthAccount` in `~/.claude.json`. The email and organization stay in `~/.crewgate/accounts.json`, are never written to events, and are hidden in the board's private mode. The Sessions page, the session page and `crew doctor` show the account.
- `account.expected` in `crew.json` names the account a project should run under: an email address, organization name or account UUID. A session under another account gets a line in its brief, an `account.mismatch` event and a need. It never blocks.
- A running board stamps `alive` in `board.json` once a minute. A board killed outright now reports when it was last alive in `board.log`, `crew board status` (`--json`: `last_alive`) and `crew doctor`.

### Checked

- `gates.enforce: confirm` in an interactive bypass-permissions session (2.1.308): the push waited at the permission prompt until a person allowed it.
- `gates.push: never` in a real `codex exec` run (0.164, hooks in `.codex/hooks.json`): the push did not run.
- A sandboxed Codex worker still cannot commit in a worktree (0.164), so `crew task run` keeps committing for it.
- `board-autostart` passed 25 further repeats, 10 of them under load. The failure seen once has not come back, so the 0.15.1 fix stays unconfirmed.

### Known issues

The open list is in [docs/ROADMAP.md](docs/ROADMAP.md).

### Upgrade notes

- `hooks/codex-hooks.json` gained a Bash entry for PreToolUse, so Codex asks you to re-approve the hooks in `/hooks`. `hooks/hooks.json` is unchanged.
- A Codex project with `gates.enforce` set to `confirm` is now denied until an approval is recorded, where it used to be reminded afterwards.

## 0.17.0 — 2026-10-31

### New

- `crew doctor` warns when a project's `.claude/agents/crew-*.md` copies differ from what the running plugin generates, whether from an older version or a local edit. These copies take priority over the plugin's agents, so a project could keep old instructions after an upgrade. `crew init --force` refreshes them and backs up first.
- `crew doctor` checks `~/.crewgate/bin/crew.js` and warns when it is missing or points at a plugin version that was removed.

### Changed

- Worker instructions: every changed line must trace to the brief, and a problem outside it goes in the report. Reviewer instructions: a change the brief does not call for, or a clearly overbuilt solution, is a finding. Existing projects get these with `crew init --force`; `crew doctor` flags their copies until then.
- `crew init` also writes `~/.crewgate/bin/crew.js`, so a project's scripts work before the first session.

### Fixed

- The doctor's gates line names a project's own gates and their modes; it used to say "ask gates: -" when only those were set to ask.
- A background-task notification no longer counts as a user message. It used to satisfy `gates.require_user_turn`, so a worker finishing between `crew gate ask` and `crew gate answer` looked like the user had replied. Notifications also no longer inflate prompt counts or appear as prompts on the board.
- The board's overview counts running sessions without subagents, so it matches the Sessions page. The project page's session panel is titled "Sessions", since it also lists idle and ended ones.
- The test suite passes when the checkout is itself a crew project.

## 0.16.0 — 2026-10-31

### New

- `crew plan clarify <slug> --question "..." --answer "..." [--by user|assumed]` keeps a settled question under `## Clarified` at the end of the plan. `plan show` and the board's plan page list these, and a plan review treats them as settled. They were instructions in the skill only, and `plan show` did not show them.
- `crew lesson score` shows, for each promoted rule, the lessons under its key before and after it was promoted, per day: too early, no repeats, fewer repeats or not helping. It counts recorded lessons only, so a correction nobody recorded is not seen.
- A project can add its own gates: any other lowercase key under `gates` in `crew.json` set to `auto`, `ask` or `never`, such as `"release": "ask"`, works with `crew gate ask`. The hooks do not detect what such a gate is about.
- A session in a crewgate project writes `~/.crewgate/bin/crew.js`, which runs the plugin version that last started a session, so a project's own scripts need no version folder in their path.

### Changed

- `crew task accept` refuses a task whose latest review round has findings that never went through the refuter and `crew review finalize`. It used to accept and print a note, and real runs skipped the refuter in 3 of 6 rounds with findings. `--skip-refuter "reason"` accepts anyway and records the reason in the event. A task with no review round still gets only a note.
- The `crew` skill's description names Crewgate, so asking for it by name finds the skill.
- `gates.enforce: confirm` is now checked in real `claude -p` runs: a gated push did not run in `default`, `dontAsk` or `bypassPermissions` mode. An interactive session in bypass-permissions mode is still not verified.

### Fixed

- Text after a later heading in a plan with no steps yet no longer counts as its goal.

## 0.15.1 — 2026-10-31

### New

- Plan tree step 3: `crew review followup <task> <finding-id> --done-when "..." [--text "..."] [--plan SLUG] [--round N]` proposes work a code review found but the task will not fix. Only a finding of a finalized round qualifies. It becomes a `[?]` step next to the task's plan step, or at the top of `--plan SLUG` for work that does not serve the goal: it does not count until accepted, an accepted one counts towards `plan.large_growth`, and asking again for the same finding changes nothing, so a rejected one does not come back. The command prints the plan's goal, and the plan page shows which task it came from. Nothing is added by itself: the skill tells the orchestrator when to use it.

### Fixed

- The detached autostart check gives a running board 2 s to answer instead of 300 ms, so a busy machine does not take it for a dead one and start another (which exits because the port is taken). This is also the likely cause of an occasional `board-autostart` test failure; the failure could not be reproduced on demand, so that part is unconfirmed.

## 0.15.0 — 2026-10-30

### Behaviour changes

- **A gate set to `never` now really blocks.** In every `gates.enforce` mode, Claude Code denies a detected push, PR or merge with that gate before it runs, and an approval cannot lift it. Before, `never` only reminded in the default mode. Check your `.claude/crew.json`: to keep being asked instead, set the gate to `ask`. Codex has no pre-run check, so a `never` gate that ran there is recorded as `gate.missing` and reported afterwards.
- **The Office page is now an optional add-on.** The pixel-art Office moved out of the main plugin into a separate plugin, `crewgate-office`. After upgrading, the Office tab is gone until you run `/plugin install crewgate-office@crewgate`; nothing else changes. The Settings page shows the command.

### New

- `plugins/crewgate-office`, listed in the marketplace with the same version as the plugin. The board finds it in the folder next to the plugin or in the Claude and Codex caches, reads what it may load from `office.json` and serves only those files at `/addon/office/`. `GET /api/addons` reports `missing`, `outdated` or `ok`. An add-on with another `office_api` is not loaded; its tab shows the update commands. No restart is needed: reload the page. Installing through Codex is experimental and unverified.
- One-click update also runs `claude plugin update crewgate-office@crewgate` when the add-on is installed (a failure there does not fail the plugin update), and `crew update cleanup` also removes the add-on's old versions.
- Plans guard the goal. `crew plan new` without `--goal` warns on stderr and still creates the plan. Plan review has a new first-ranked kind, `off-goal`, for a step that does not serve the goal. The skill now tells the orchestrator to give a goal, to raise a step that does not serve it instead of folding it in, and to clarify before a plan of about 3 steps or more, keeping the answers under `## Clarified` in the plan file. These are instructions to the model, not checks.
- `crew task accept` notes when a task had no finalized review (JSON: `review_gap`).

### Improved

- Gate detection covers the PowerShell tool and commands wrapped in `bash -c`, `powershell -Command`, `cmd /c`, `eval`, `iex`, `npx` and inline git aliases. Under `enforce: block`, a failed approval lookup denies instead of letting the command through. The docs say plainly that gates are best effort, not a security boundary: scripts, configured aliases and other tools are not seen.
- `crew update check` always asks GitHub and says when its answer is stale; `crew doctor` shows the date of its update answer.

### Fixed

- A long `claude plugin list` no longer hides crewgate behind the output limit, which made one-click update think it was not installed.

### Upgrade notes

- `hooks/hooks.json` gained `PowerShell` entries for PreToolUse and PostToolUse; start a new session for them to apply. `hooks/codex-hooks.json` is unchanged, so Codex needs no `/hooks` re-approval.
- A project with its own copies of `crew-reviewer` in `.claude/agents/` still works: the kinds come from the prompt that `crew plan review run` prints.

## 0.14.0 — 2026-10-30

### New

- Plans (step 1 of 3). A plan is a tree of steps kept as Markdown in the repo, `.crew/plans/<slug>.md`: `- [ ] text <!-- id:n1 task:<task-id> added:YYYY-MM-DD origin:plan -->`, boxes `[ ]` open, `[x]` done, `[~]` dropped, `[?]` proposed (shown, not counted until accepted), at most 3 levels. Leaves link to crewgate tasks and progress is derived from them (a leaf is done when `[x]` or its task is merged or accepted; returned/reviewing show as in review, dispatched as in progress, cancelled as needs attention; dropped and proposed nodes are excluded from the percentage). Every node records its `origin` (`plan`, `user`, `review`, `refute`, `implementation`, `send-back`) and `added` date, so the plan can keep growing and the board can show how it grew. The parser is tolerant (hand-written lines, tabs, 2-4 space indents, unknown comment keys, bad lines never throw) and a CLI write keeps the text and order and only assigns missing ids.
- `crew plan new|list|show|add|link|set|rm` (`--json` on the reads), `crew task create ... --plan SLUG:NODE` (checked before the task exists), `crew doctor` warns about nodes nested deeper than 3 levels. Events `plan.created`, `plan.node_added` (with origin), `plan.node_changed`; they carry ids, not node text. The design leaves room for the next steps (a plan review that proposes `[?]` nodes, follow-ups from code review) but builds neither.
- Board: `GET /api/project/<id>/plans` and `GET /api/project/<id>/plan/<slug>` (tree with derived state, linked task state, origin and added date; read from the file on every request, capped at 256 KiB and 500 nodes with `truncated`), a **Plans** card on the project page (also as `plans` in `GET /api/project/<id>`) and the plan page `#/p/<project>/plan/<slug>`: collapsible tree, status chip with symbol and colour, percentage on parents, linked task and its state, origin badge, added date and a **Show growth** toggle that highlights nodes added in the last 7 days and lists additions by day and origin. It refreshes with the board polling, works at 375 px, in both themes and both languages; private mode shows ids and states only.
- Plan review (step 2 of 3). `crew plan review run|submit|filter|finalize|show <slug>` mirrors the code review pipeline for a plan: a reviewer (`crew-reviewer`, read-only) criticises it (`missing-step | wrong-order | too-big | risk | vague-done | redundant`, each with a proposal `add | split | change | drop` and a required `done_when`), the filter drops malformed findings, findings about unknown steps and repeats of rejected proposals, a refuter (`crew-refuter`) marks each `upheld | refuted | uncertain` and may give a `better` wording, and the survivors become proposed `[?]` nodes under their step (`origin:review`, or `origin:refute` with a better wording; metadata `round kind action done_when for`, uncertain ones marked; claim, evidence and verdicts stay in the round files). `crew plan accept <slug> <node>` and `crew plan reject <slug> <node> --note T` decide them (`plan set ... accept` keeps working); accepted `change` and `drop` edit the target and remove the proposal. `--node` limits a round to a subtree. New config `plan.max_proposals_per_round` (5), `plan.max_rounds` (3, `--force` overrides), `plan.large_growth` (5 accepted proposals since the last `large_task` approval: gate hint and a need, no block); proposals nest at most 3 levels. Events `plan.review_started`, `plan.review_finalized`, `plan.proposal_accepted`, `plan.proposal_rejected` (ids and counts only). Board: `GET .../plan/<slug>` adds `proposals`, `rounds` and `show_text`; the plan page lists pending proposals first (target, kind, action, done when, claim, evidence, verdict, copyable accept/reject commands; claim and evidence follow `board.show_text`, private mode hides all text), shows proposals dashed in the tree and the round history under Show growth; the project card shows the pending count.

### Improved

- CLI events (`task.*`, `work.set`, `lesson.added`, `log.added`, ...) now carry the session id of the shell that ran the command (`CLAUDE_CODE_SESSION_ID`, then `CLAUDE_SESSION_ID`) when the caller gave none; hook events keep their own. Dedupe ids are unchanged. `currentSession()` moved to `lib/core/sessionid.js` (still exported from `gates.js`).
- CLI errors say what was wrong: a bad flag or action prints the problem (`Unknown option: --note`, an unknown action) followed by that group's usage lines, in en and zh-TW; exit codes are unchanged. New `crew --version` and `crew version` (with `--json`) print the plugin version.
- The board says why it stopped. `board serve` appends one timestamped line to `board.log` on SIGTERM, SIGINT, SIGHUP, an uncaught exception, an unhandled rejection and every exit (SIGHUP now shuts down cleanly instead of killing the process). A process killed outright logs nothing, so `crew board status` (also `--json`: `stale`, `pid`, `started`) and `crew doctor` (even when something else answers on the port) report a state file that points at a dead pid ("the board stopped without logging a reason; pid N, started T"), and the next `board start` / status notes the vanished board in `board.log` before removing the file.
- New global config key `board.autostart` (boolean, default `false`; `docs/CONFIG.md` regenerated). When true, the SessionStart hook starts the board if its state file has no live pid: a synchronous check, then a detached spawn it does not wait for, on the configured port without searching (a board already there makes the new one exit). Two sessions starting together spawn one board (an exclusive `board.starting` lock, expired after 30 s, removed by the board once it listens). A project with `board.enabled: false` is skipped; errors never reach the hook. `crew doctor` shows the setting. A live pid in the state file is not trusted (Windows reuses pids): the hook spawns a detached internal `crew board ensure`, which asks the board to answer within 300 ms and starts one when nothing does, so the hook itself never waits. A manual `crew board start` takes the same `board.starting` lock; when an autostart holds it, it waits up to 8 s and reports that board instead of starting a second one. Limit: a host that kills the whole process tree or job at session end still kills the board; autostart brings it back at the next session.

### Fixed

- The PostToolUse hook no longer counts a merge twice when `crew task merge` already recorded it and the machine is loaded: it reads the work tree root and branch from the .git files instead of spawning two git processes that could time out (a timeout was read as "not recorded").

### Upgrade notes

- The bundled `crew-reviewer` and `crew-refuter` agents gained a "Plan review mode" section. A project with its own copies in `.claude/agents/` keeps the old text (project copies take precedence), so plan review needs `crew init --force` there, or the section added by hand.
- New config keys `plan.max_proposals_per_round`, `plan.max_rounds` and `plan.large_growth` (the `plan.*` group), and the global key `board.autostart` (default `false`, so the board is not started by the SessionStart hook unless you turn it on).
- `hooks/hooks.json` and `hooks/codex-hooks.json` are unchanged since v0.13.0 (`git diff v0.13.0 -- plugins/crewgate/hooks` is empty), so Codex needs no `/hooks` re-approval.

## 0.13.0 — 2026-10-30

### New

- History view. The Sessions page lists only transcripts touched in the last 24 hours; the new **History** page (`#/history`) looks back up to 90 days with the same statistics (duration, prompts, tool calls, subagents, tokens, estimated cost; subagents are folded into their parent). Pick a range (1 / 7 / 30 / 90 days) and a project, see sessions grouped by day with day totals, and press Load more; every row opens the usual session page with its timeline (`#/s/<id>` now also works for sessions older than 24 hours, `GET /api/session/<id>` adds `history: true` for them). New `GET /api/history?days=N&before=<ms>&project=<id|->&limit=N&tz=<minutes>`: `days` 1-90 (default 7), a page is 50 sessions (`limit` up to 100), newest first, with `sessions`, `day_totals`, `next` (an opaque cursor `<ms>-<id>` to pass as `before`, or null; a bare millisecond number is still accepted) and `truncated`. Work per request is bounded: the directory walk follows the known layouts only (Claude `projects/<dir>/<id>.jsonl` and `<id>/subagents/agent-*.jsonl`, Codex `YYYY/MM/DD/`, skipping date folders outside the range) and every directory open and entry read is charged to a budget of 40,000, then `truncated: true` (one `stat` per listed file, nothing read), the head and tail of at most 300 candidates are read, and statistics use the existing incremental cache with its byte budget, so rows whose transcript is not fully counted are `partial` and fill in on the next request. Text snippets follow `board.show_text`, the full path never leaves the server, and private mode hides the folder and branch as elsewhere.

Gate enforcement and the user-turn rule.

- `gates.enforce` (`remind` | `confirm` | `block`, default `remind`). `remind` is today's behaviour (PostToolUse records `gate.missing` and reminds). `confirm`: a new PreToolUse(Bash) hook finds a push / PR / merge under an `ask` gate without a valid approval and answers `permissionDecision: "ask"` with the command, project and gate, so Claude Code asks the user; if the command then runs, PostToolUse records `gate.confirmed` (`via: "permission-prompt"`) instead of `gate.missing`. `block`: the same check answers `deny` with instructions (`gate ask` -> ask the user -> `gate answer`). New events `gate.prompted`, `gate.blocked`, `gate.confirmed`. The target project of `cd` / `git -C` decides the mode; an unregistered target is never enforced. Codex payloads (`turn_id`) stay on `remind`, and the Bash PreToolUse entry is only in `hooks.json`, not `codex-hooks.json`, because Codex `ask` support is unverified. Behaviour in bypass-permissions mode is unverified too; the hook records the `permission_mode` it saw.
- `gates.require_user_turn` (boolean, default `true`). A hand-recorded approval counts only when a user message of the session that asked arrived between its `gate ask` and its `gate answer yes`. It is judged once, when `crew gate answer` records the answer, and stored on the `gate.answered` event (`data.user_turn`, `data.ask_session`); the ask is found by id with no time cutoff, the answering session must equal the asking session (one session known: a prompt of the known session; neither known, as with the Codex CLI: a prompt of any session of the project, recorded as `data.user_turn: "project"`, which is weaker), and `UserPromptSubmit` keeps the times (ms, no text) of the last 20 prompts. `crew gate answer` warns when the verdict is false. `false` restores the old rule. This changes existing behaviour for `remind` as well: an ask and answer in one turn no longer silences the reminder. A `gate.answered` recorded before this version has no verdict and is not valid while `require_user_turn` is true (ask again, or set it to `false`).
- `crew doctor` shows the enforce mode, the user-turn rule and the Codex fallback.
- Office view redrawn (pixel art v3, all drawn in code, original art, no new assets). Per-region outlines (hair, skin, shirt, trousers, wood, plants) with a lit upper-left edge, hue-shifted three-tone ramps and a new 32-colour palette, a night ramp with lamp pools and string lights for dark mode; a lit room with window light shafts, dithered floor and contact shadows, two-tone drop shadows, a wall with shelf, picture, clock, cork board with the project name (private mode aliases it) and a door; desks with a front, monitors with bezel, stand, glow and code-pattern screens; 2x3-eye faces with blush and pose-dependent mouths; 15 fps loop, torso-only idle bob, seeded 2.5-5 s blinks, typing frames with screen flicker, y-sorted drawing of everything, and a devicePixelRatio-correct backing store at an integer scale. Role marks and engine shirt colours keep their meaning (new colours).
- Office behaviour follows the work: reading shows a document, searching a magnifier, editing types fast, running commands shows a terminal with a progress bar and a watching face, web calls a globe, waiting a `!` and a face turned to you. Errands (skipped under reduced motion): a finished subagent walks to its parent with a paper, a reviewer goes to look at the reviewed worker's screen, a refuter stands next to the reviewer with `?` bubbles, an orchestrator hands a paper to a new subagent. Lifecycle: finished sessions walk out of the door; sessions idle for 90 s rest in a lounge (sofa, coffee machine, plant) and walk back when active. Roles look different (orchestrator headset and lanyard, reviewer glasses, refuter crossed arms and a red pen) and each session gets a seeded hair style, hair colour, skin tone and accessory. The result of a command (pass or fail) is not in the data the office receives, so there is no celebration or slump.
- Search box on the timeline page: filters the loaded steps (tool name, target, prompt snippet, crewgate event type, task id) as you type, case-insensitive, all words must match, with a match count. In private mode only names and kinds are searched. It searches loaded steps only; load older steps to search further back.

### Improved

- Board layout: capped lists and wide screens. Lists and tables inside cards (needs, tasks, sessions, work, log, merge requests, validation, handoffs, lessons, gates, hooks, events, subagents, the day groups on History, the model table on Usage, the project list on Overview) now have a capped height and scroll inside the card, with a shadow where more content is hidden, a count in the title ("12 items") and a focusable, named scroll area for the keyboard; short cards keep their natural height, the session timeline takes the height of the window, and scroll positions survive a refresh. Below 720 px wide nothing is capped (the page scrolls). `main` is now fluid up to 2400 px with side padding that grows with the screen, grids gain columns (4 at 1920 px, 5 at 2560 px and up), and the session and history lists become a multi-column card grid from 1600 px; table headers stay visible while scrolling. Long output in the update banner scrolls inside the banner.
- Speed: PreToolUse(Bash) answers `{}` for any command without push / merge / create from `scripts/crew-hook.js` before the worker thread and any other module are loaded (`lib/hooks/prefilter.js`): about 112 ms against 116 ms for a bare `node -e ""` on Windows (it was 183 ms with the full handler). PreToolUse resolves the project from the current directory like PostToolUse (a shell that moved to another registered repository is enforced by that repository's config).
- Tool durations across the page edge: a call opened on an older page now gets its duration, failure flag and subagent link from a forward look-ahead past the page edge (at most 512 KiB, stops when every open call is answered). The answer gains an additive field `ahead` (bytes read forward).
- crewgate events older than the board's recent event tail now show: the API reads the project's `events.jsonl` backwards for the time window of the page (at most 4 MiB), filtered by session.
- Docs: `docs/DESIGN.md` §8.1 (steps per mode, pros and cons, limits, recommended settings), README gates section (en, zh-TW), skill and gate references, `docs/CONFIG.md` regenerated.
- Internal: the target-project resolution and approval check shared by PreToolUse and PostToolUse moved to `lib/hooks/gatecheck.js`.

### Fixed

- The CLI read the session id from `CLAUDE_SESSION_ID`, which Claude Code does not set (it exports `CLAUDE_CODE_SESSION_ID`, equal to the hook payload `session_id`), so every `gate.asked` / `gate.answered` recorded so far has no session. `crew gate ask` / `answer` now use `CLAUDE_CODE_SESSION_ID`, then `CLAUDE_SESSION_ID`. Older gate events stay session-less (they still count under the old rule when `require_user_turn` is `false`).
- Git events and gates follow the repo a command targets. PostToolUse(Bash) used the project of the session cwd for `git.push` / `git.merge` events and the push / open_pr / merge gate check, so `cd <other repo> && git push` or `git -C <other repo> push` was recorded (and reminded) against the wrong project. The `cd` / `pushd` words before the command and `git -C` are now resolved from the session cwd (Git-Bash `/c/work/x` paths on Windows included) and the owning registered project is used for the events, `gate.missing` and the approval lookup; one command line can touch several projects. A directory outside every registered project records nothing (it is never registered), and a dynamic directory (`cd "$DIR"`, `$(...)`, `cd -`, `cd ~`) falls back to the session project as before.

Stability fixes from a day of real local use (3 projects, about 490 events).

- Redirects are not words. `git push origin main 2>&1 | tail -2` recorded a bogus `2>` ref (76% of hook push / merge events): the command tokenizer treated the `&` of `2>&1` as an operator. Redirect operators and their targets (`2>&1`, `>&2`, `&>f`, `>f`, `>>f`, `<f`, `2>/dev/null`) are now dropped before refs and branches are read.
- Heredoc bodies are not commands (`#` comments are skipped, a quoted delimiter is matched literally, and a heredoc without a terminator line is scanned, never swallowed). Text inside `cat > f <<'EOF' ... EOF` (also `<<-`, quoted or unquoted delimiters, several heredocs on one line) produced fake `git.merge` / `git.push` events and false `gate.missing`; the bodies are skipped up to the delimiter line.
- Hook failures are no longer silent. A handler error, a worker crash and a guard expiry append one line `{ts, event, kind: error|guard|worker_exit, msg, version}` to `<home>/hook-errors.jsonl` (message redacted and cut to 300 characters, a file over 1 MiB is renamed to `hook-errors.1.jsonl` and a fresh one started, logging never throws). `crew doctor` shows the counts of the last 24 hours and 7 days by event and kind (`hook_errors` in `--json`).
- `subagent.stop` `last` no longer takes mid-run text such as "Now build.": the transcript fallback accepts only the final assistant entry (no tool call in it, no tool result after it); otherwise `last_src` is `transcript_partial` and `last` is empty. The event also records `had_transcript_path` and `had_last_message` (booleans) for diagnosis.
- Codex no longer records `session.start` / `session.end` twice: the dedupe keys use the session id, the source and the session file's start time instead of counters that change between the two calls.
- A merge is recorded once. When `crew task merge` has recorded a `git.merge` in the last minute for the same set of branches into the same branch of the same work tree, the PostToolUse hook does not record it again (the CLI record, which now carries `target` and `root`, is kept; a merge into another branch or work tree, or of more branches, is still recorded; the gate check is unchanged).
- A `subagent.stop` with no `subagent.start` and no task link (the compaction / summary agent) gets `orphan: true`, so counts of real subagents are not inflated. Existing fields are unchanged.
- `board.log` lines carry an ISO timestamp.

### Upgrade notes

- `hooks/hooks.json` gains one `PreToolUse` entry with matcher `Bash` (no existing command string changes). Claude Code picks it up when the plugin updates. `hooks/codex-hooks.json` is unchanged, so Codex needs no `/hooks` re-approval, and Codex stays on `remind`.
- `gates.require_user_turn` is on by default and also changes `remind`: an ask and an answer in one turn no longer silences the reminder. A `gate.answered` recorded before this version has no verdict and is not valid while it is `true` (ask again, or set it to `false`).
- Gate events recorded before the session-id fix have no session and stay valid only under the old rule (`gates.require_user_turn: false`).

## 0.12.1 — 2026-10-29

Fixes from the first real one-click update (0.11.0 to 0.12.0 on Windows), where the Claude Code plugin updated but Codex was silently skipped.

- Codex is found on Windows even when it is not on PATH. Resolution order: `engines.codex.command` of the global config (an explicit path), `codex` on PATH / PATHEXT, then on Windows `powershell.exe -NoProfile -NonInteractive -Command "(Get-AppxPackage -Name OpenAI.Codex | Select-Object -First 1).InstallLocation"` (fixed command, 10 s limit, stdin closed) and `<InstallLocation>\app\resources\codex.exe`, and only last the `WindowsApps` listing, which a normal user cannot enumerate (now wrapped so a denied listing is harmless).
- Nothing is skipped silently any more. When the Codex plugin is installed (`[plugins."crewgate@crewgate"]` in `config.toml`) or the Claude plugin is installed but its CLI cannot be found, the result has a `manual` entry with the exact command (for example `codex plugin marketplace upgrade crewgate`) and the reason "Codex CLI not found on PATH"; the banner shows it with a Copy button, also after the board restarted. The final status per tool is `updated`, `skipped` (not installed), `manual` (CLI not found) or `failed` (`results` in `GET /api/update/status`, one line per tool in `crew update apply`).
- Old plugin versions. An update leaves the previous version folders in `~/.claude/plugins/cache/crewgate/crewgate/` (and the Codex twin), because open sessions may still use their hooks. The banner now says how many there are and how much space they use, and offers **Remove old versions** (`POST /api/update/cleanup`, token protected, no parameters; `GET` lists them). `crew update cleanup [--dry-run]` does the same in a terminal. Only folders named like a version and strictly older than the newest one are removed; the newest, the folder the running code lives in, links and anything outside the two cache folders are never touched, and a folder in use (EBUSY / EPERM on Windows) is reported and kept. Nothing is removed automatically.
- Hook commands are unchanged since 0.12.0 (`hooks.json` and the Codex hook file are byte for byte the same), so Codex does not need `/hooks` re-approval for this release.

## 0.12.0 — 2026-10-29

Highlights: the experimental office view, session statistics and the activity timeline, and fixes from an analysis of real use (gate commands and reminders, hooks-last-seen, merge records, `via`, agent name normalisation, work item updates, default checks detection, flaky test fixes).

Upgrade notes: hook command strings did not change since 0.11.0 (only `hooks/README.md` differs), so Codex does not need `/hooks` re-approval.

Fixes from an analysis of real use (7 tasks, 10 dispatches, 115 events).

- Gates are recorded. New `crew gate ask <gate> --task <id> [--detail T]` (prints a gate id; `auto` answers yes at once, `never` exits 1) and `crew gate answer <gate-id> yes|no [--note T]` write `gate.asked` / `gate.answered`. The PostToolUse(Bash) hook reminds the model (non-blocking) and records `gate.missing` when a `git push`, `gh pr create` / `glab mr create` or merge runs under an `ask` gate with no yes of the last 30 minutes. The skill and `references/lessons-and-gates.md` tell the orchestrator to ask through the CLI first. The project page shows the gate history (asked / answered / no approval).
- Hooks last seen. Hooks note the event they handled in `runtime/hook-seen.json` (one write per event per 60 s). `crew doctor` and the project page list when each hook last fired and warn when SessionStart / Stop / SessionEnd never did (a session that began before the plugin was installed only gets hooks after a restart).
- `git.merge` no longer records an unexpanded shell word such as `$b` as a branch (`branches: []`, `dynamic: true`), and a loop merging three branches now yields three events, counted from git's own output ("Merge made by", "Fast-forward", "Updating a..b"). `crew task merge` is the authoritative merge record: `task.merged` carries the branch and, when git shows it merged into HEAD, a `git.merge` with the real branch and commit is added (no duplicate when a hook event already names the branch).
- `subagent.stop` `last` was empty for task workers: the hook only read `last_assistant_message` as a string. It now accepts content blocks too and falls back to the last assistant text at the end of the subagent transcript; the snippet is redacted and cut to 200 characters, with `last_src` saying where it came from. The board shows it only with `board.show_text`. (The exact payload shape of the failing real runs could not be inspected; the fallback covers an empty or non-string field.)
- `via` on `task.dispatched` (`pre-tool-use`, `subagent-start`, `codex-run`, `cli-report`) and `task.returned` (`cli-report`, `subagent-stop`, `post-tool-use`, `codex-run`); the project page shows it, the merged branches and the agent type next to each event.
- Agent names: events store the bare `agent_type` (`crew-reviewer`) and keep the original in `agent_type_raw`; one shared helper (`lib/core/agents.js`) is used by the hooks and the board. `crew init` explains that project copies in `.claude/agents/` take precedence over the plugin agents.
- `crew work set STREAM "title" state` updates the item with the same title in the stream (trimmed, spaces collapsed, case-insensitive) instead of adding a duplicate. Items have ids (`work list --json`), `--id` targets one (and may rename it), `--new` forces a new item, `work rm` accepts `--id`. Nothing is migrated; `crew doctor` reports duplicate-looking items.
- `crew init` detects the stack and fills an empty `checks` (`npm test`, `go test ./...` + `go vet ./...`, `pytest`, `cargo test`, `dotnet test`, `make test`), prints its choice and never overwrites existing checks; `crew doctor` warns when `checks` is empty.

- Session statistics. Every session card in the Sessions list and in a project shows duration · prompts · tool calls · tokens · estimated cost; a parent shows the totals of itself plus its subagents. Per session (Claude and Codex): duration (first to last record), prompts, tool calls by name, subagents started, tool errors, tokens in / out / cache write / cache read per model, and cost from the global `prices` (model per message). The numbers need more than the 64 KB tail, so each transcript is parsed once and then only its new bytes: aggregates and the byte offset are cached per file in `<home>/cache/sessions/<hash>.json` (counters only, no text; rebuilt after truncation or rotation, a half-written last line waits). Work per request is bounded (8 MB parsed per call across files, newest first); a file still behind is marked `partial` and continues on the next refresh. Statistics are numbers, so `board.show_text` does not gate them.
- Activity timeline. A session card links to `#/s/<id>`: the stats table (own and with subagents), the subagents, and a vertical timeline of the latest 200 steps (prompts, tool calls, subagent start / stop linked to their own page, crewgate events of that session, errors) with times, the gap since the previous step and tool durations. Filter by kind; **Load older steps** pages backwards by byte offsets (never a full-file read). Prompt text, tool targets and subagent types appear only when `board.show_text` is on (same redaction as the live activity) and are removed in private mode. Keyboard accessible, works at 375 px and in both themes, English and Traditional Chinese. New endpoint `GET /api/session/<id>?before=&before_ts=&limit=&kinds=`; session rows gain `stats` and `totals`.
- Tests: the update CLI tests derive the "newer" release from the running version instead of hard-coding `v0.12.0`, so they no longer break when the manifest passes it.
- Office view (experimental): new board page `#/office` draws live sessions as a small pixel-art office on a canvas, at a fine 2x scale with 24x32 chibi characters (big eyes, blush, several hair styles and skin tones picked from the session id), a warm wood-floor room with windows and soft shadows, and idle breathing, blinking, head tilt while thinking and a happy hop when done. One room per project, the orchestrator at the middle desk of its pod with subagents around it, hat = role, shirt colour = engine (no logos). Thinking, tool use (with a file / terminal / search / agent icon), writing, waiting for you, idle and done each have their own animation; about 10 fps, paused in hidden tabs, static with `prefers-reduced-motion`. Hover or tap for a tooltip card, click to open the session (the session page when this build has one, else the sessions list filtered to the project). Seats are stable across refreshes. Honours Private mode and `board.show_text` like the sessions list; a focusable list under the canvas mirrors every character for keyboard and screen-reader use. All sprites are drawn by code (no third-party art, no new dependencies). `scripts/screenshots.js` gained `--only <page>`.

## 0.11.0 — 2026-10-29

- Update notice and one-click update. The board server asks GitHub once a day (global config `updates.check`, default on; off means no request at all) whether a newer release exists and shows a banner on every page: fix / new features / major, release notes, **Update now**, **Skip this version**. **Update now** runs fixed commands only (`claude plugin marketplace update crewgate`, `claude plugin update crewgate@crewgate`, `codex plugin marketplace upgrade crewgate`) for an installed plugin, then restarts the board from the updated code; a development checkout or a machine without the CLIs gets copyable commands. New `crew update check|apply`; `crew doctor` shows the cached latest release. New endpoints `GET /api/update`, `POST /api/update/check`, `POST /api/update/apply`, `GET /api/update/status`.
- The update check is the only outbound request crewgate makes (at most once a day, `updates.check`, on by default). If **Update now** cannot run the commands it falls back to copyable commands, and the board restarts itself from the updated code afterwards. A release whose notes contain `<!-- crewgate:rehook -->` tells the banner that hook commands changed and need re-trusting.
- Upgrading Codex needs only `codex plugin marketplace upgrade crewgate` (verified: it refreshes the installed plugin; no `codex plugin add` needed). README text corrected in both languages.

## 0.10.1 — 2026-10-29

- Board: a finished one-shot run is `done`, not `waiting for you`: `codex exec` rollouts (`session_meta.payload.originator` `codex_exec` / `source` `exec`) and headless Claude runs (`entrypoint` `sdk-*`, e.g. `claude -p`). Interactive sessions whose turn ended still wait. `session.end` events from Codex hooks now end Codex sessions too (the rollout's `session_meta.payload.id` is the hook's `session_id`).
- Screenshots in both READMEs, taken from a fictional demo: `scripts/demo-board.js` serves it, `scripts/screenshots.js` captures it.

Known limitations:

- Headless `claude -p` runs launched from the Claude desktop app report entrypoint `claude-desktop`, so they are only recognised as finished after the idle threshold.

## 0.10.0 — 2026-10-29

Codex support (experimental).

- `crew task run <id> --engine codex [--timeout S] [--model M]`: runs the Codex CLI (global engine `codex`) as a worker in the task's worktree with stdin closed, `--sandbox workspace-write`, `--output-schema` and `-o`. crewgate then commits as the repository user with a `Co-Authored-By: Codex` trailer, files report and packet and returns the task. Bad output, timeout, a non-zero exit or no changes commit nothing, record `task.failed` and a need and keep the task dispatched.
- Codex as orchestrator: `.codex-plugin/plugin.json`, `hooks/codex-hooks.json` (one-string commands, `commandWindows`); hooks understand `collaborationspawn_agent`; `crew init --engine codex` writes `.codex/agents/crew-reviewer.toml`, `crew-refuter.toml` and a marked block in `AGENTS.md`; the skill has a "Running in Codex" section.
- Codex hides the spawn message from hooks, so the dispatch is recorded at SubagentStart from the subagent's rollout file.
- Repo files (config, agents, `.crew/*`, the rules block, `AGENTS.md`) are read and written in the linked work tree you are in; runtime data stays per project id. Review dismiss and lessons follow the work tree.
- Docs: Codex section in both READMEs, DESIGN section 16, measured Codex facts in PLUGIN-FACTS.

Sessions view: who is doing what right now.

- Each session shows its current activity (thinking, running a tool with a short redacted target, writing, waiting for you, idle, done), derived from the tail of the transcript. The tool name is always shown; the target (relative file path, first command words, subagent type, pattern; at most 60 characters) only when `board.show_text` is on.
- Role (orchestrator, worker, reviewer, refuter, other) and crewgate task (id and title) from the project's `events.jsonl`; the API rows gain `activity`, `role`, `task`, `parent`, `branch`, `detached` and `worktree`.
- Subagents are nested under their parent session (collapsible, with a running count). Waiting-for-you sessions sort first and are highlighted; status chips carry a symbol as well as a colour.
- Last prompt, last reply and session title as redacted snippets of at most 160 characters, only with `board.show_text`. The API field `text` is now `last_reply`.
- Git branch and linked-worktree name read from `.git/HEAD` (cached by mtime, no git process).
- Filters by project, state and engine, remembered in the browser. The top-bar switch is now "Private mode": it hides snippets, tool targets, folders, branches, task titles and project names in this browser; it can only hide more than the server sends.
- Codex rollouts show status, last tool, model and (when present) prompt and reply.
- `docs/ROADMAP.md`.

## 0.9.0 — 2026-10-29

First public release. The project was developed as agent-crew and is renamed to crewgate.

Renamed from agent-crew to crewgate (repository `ynyrworks/crewgate`). The skill is now `/crewgate:crew`, plugin agents are `crewgate:crew-worker` etc., the data folder is `~/.crewgate` and the environment variables are `CREWGATE_*`. The CLI command `crew`, `.claude/crew.json`, `.crew/` and the `crew-task:` marker are unchanged.
Compatibility: if `~/.crewgate` is missing but `~/.agent-crew` exists, the old folder is used (the CLI prints a one-time notice); `AGENT_CREW_HOME` is still honoured as a fallback; old `agent-crew:rules` markers are read and rewritten to `crewgate:rules` on the next promote or retire.

Security and correctness fixes from the first review round.

- The dismissed ledger stores a hash of the snippet, never its text; findings files are redacted before they are written.
- Engine definitions are read only from the global config; a project `engines` block is ignored with a warning. `lessons.rules_file` must be inside the project.
- Engines resolve through PATH/PATHEXT without a shell (`.cmd`/`.bat` via cmd.exe with quoted arguments); `crew doctor` reports each engine.
- Stop and SubagentStop show a user notice (`systemMessage`) instead of `additionalContext`, which would keep the turn running.
- Redaction covers suffixed keys, `Authorization: token`, npm, Stripe and Google keys.
- `crew init --force` no longer resets REVIEW.md and LESSONS.md (`--reset-review-files` does, with a backup).
- Smaller fixes: `..name` files inside the project, SessionEnd digest after resume, reserved store keys, Windows browser open, per-event hook guards, lesson rule validation, hygiene test without embedded names.

Portability fixes found by the first CI run (Linux, macOS, Windows on Node 18, 20 and 22).

- Paths are canonicalised (`paths.canonical`: symlinks, junctions and Windows 8.3 short names such as `RUNNER~1`, with a not-yet-existing tail kept) before project roots, project ids, registry lookups and the orchestrator edit guard compare them. Before, a short-name or junction path made the edit guard silently not apply. Project ids of already registered projects do not change.
- Test helpers use canonical temp paths; the subagent/parent watcher test no longer sits on the 3-minute closing boundary, which made it timing-dependent.

- Orchestrator skill `/crewgate:crew` (init, status, wrap-up, handoff) and generic `crew-worker`,
  `crew-reviewer` and `crew-refuter` agents; `crew init` renders project copies of the agents, the config and the
  `.crew/` files.
- Task state machine with five-section briefs (the CLI refuses incomplete ones), capped worker reports,
  send-back limit with orchestrator takeover, and cross-session handoffs.
- Review pipeline: find, deterministic filter (dismissed ledger, inference, confidence, nit cap, downgrades),
  refute, finalize. Codex CLI (or any command that reads a prompt on stdin) can act as the reviewer engine.
- Lessons that become promotion candidates after several days and are written into a marked rules block only on
  an explicit yes.
- Hooks (single `crew-hook.js` entry): dispatch tracking through the `crew-task:` marker, subagent start/stop,
  orchestrator edit guard (`off|warn|block`), big-read reminder, `git push` / `git merge` / PR events, stop
  reminders, session digest with "waiting for you" flags. Silent no-op in unregistered projects.
- Local board (`crew board start|stop|status|serve`): 127.0.0.1 only, Host allow-list, token-protected writes,
  strict CSP; Overview, Project, Sessions, Usage and Settings pages in English and Traditional Chinese. Settings
  forms are generated from the config schema; saves record `config.changed` with source `board`.
- Shared core: atomic JSON store with locking, project detection (a linked worktree maps to its main checkout),
  validated configuration, event log, redaction, i18n.
- Global config keys `board.show_text` and `prices.*.cache_write` / `prices.*.cache_read`; `docs/CONFIG.md` is
  generated from the schema (`node scripts/gen-config-docs.js`).
- Fictional example project `examples/todo-cli` with a full walkthrough, English and Traditional Chinese READMEs.
- Tests: unit, hook, board, scripted end-to-end flow and a repository hygiene scan (names, IP addresses, keys).
- Fixed: board review statistics counted intermediate `kept` and `refutations` files as final findings.
