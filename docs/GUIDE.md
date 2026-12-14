# crewgate guide

[繁體中文](GUIDE.zh-TW.md)

The details behind the [README](../README.md). The README is where to start.

## What you get

**Delegation**
- A six-section brief for every task (goal, scope, must not regress, machine impact, acceptance, context); the CLI refuses an incomplete one.
- One git worktree and branch per task, and a task state machine: `created -> dispatched -> returned -> (reviewing) -> accepted -> merged`, with a limit on send-backs before the orchestrator takes over.
- Workers on Claude subagents, or on the Codex CLI (`crew task run --engine codex`, experimental).

**Review**
- A three-stage pipeline: find (reviewer), filter (deterministic, no model), refute (a skeptic tries to disprove what is left).
- A dismissal ledger: `crew review dismiss` hides that one occurrence (`--scope once`, the default); `--scope always` keeps the pattern dismissed for later tasks.
- A review rule at accept: `crew task accept` refuses a task that was not reviewed, or was sent back and not reviewed again. A small or documentation-only change passes when the orchestrator says what it read (`review.enforce`).

**Safety**
- Approval gates for push, PR, merge, remote hosts, large tasks and installs, set to `auto`, `ask` or `never`. `gates.enforce` picks how a missing approval is handled: `remind`, `confirm` (Claude Code asks you) or `block` (see Gates below). Your own words count as approval when they are quoted (`--quote`), and an approved plan covers the local merges of its accepted tasks (`gates.plan_covers_merge`); a push asks every time.
- An edit guard that warns or blocks when the orchestrator edits code itself, and a reminder when it reads a huge file without a range.
- Secrets, keys and IP addresses are redacted before anything is stored; worker boundaries are written into the agent files.
- Local only: the board binds `127.0.0.1`, no telemetry, no model calls from hooks or the board, one optional update check.

**Visibility**
- A local board with these pages: Overview, Project, Sessions (live Claude and Codex sessions in one tree), a per-session timeline with search, History (up to 90 days), Usage (tokens and estimated cost), Settings (a form generated from the config schema), and an update banner. English and Traditional Chinese. A pixel-art Office page is an [optional add-on](#optional-office-view).
- Dispatches, returns, pushes, merges and session digests are recorded by hooks; you do not log anything by hand.

**Learning**
- Lessons from reviews and send-backs are collected, and become rules in your `CLAUDE.md` only when you approve.

## How it differs from writing rules in CLAUDE.md

Free-text "delegation rules" tend to fail in the same ways: the orchestrator writes code itself and skips
review; the progress board goes stale; briefs lack boundaries; reviewers bury the real findings under nits;
finished background work goes unnoticed; the orchestrator burns its context on big files; and the rules are
forgotten in a long file. crewgate turns each of these into something enforced or recorded: a brief the CLI
will not accept incomplete, edit and big-read guards, state taken from hook events, a filtered review pipeline,
stop reminders for unreviewed or still-running work, and lessons promoted into rules only when you say yes.
The model is still asked to follow the process; crewgate makes it visible when it does not.

Status: experimental parts are labelled where they appear: Codex support and the optional Office add-on. Known issues are listed in the [roadmap](ROADMAP.md). Zero runtime dependencies. Node.js 18 or newer. Works on Windows,
macOS and Linux. The only network request is the board's optional update check (one request a day to GitHub, see
Privacy and safety; turn it off with `updates.check`).

## How it works

```mermaid
flowchart TD
    U["You ask for something"] --> S{"Size, which you can overrule"}
    S -- "Small fix" --> T
    S -- "A question" --> INV["Investigation task: read-only,<br/>the investigator returns a report"]
    INV --> IA["Accepted: no scope check,<br/>no review rule"]
    S -- "Medium or large" --> Q["/crewgate:plan asks what the code cannot answer"]
    Q --> D["Draft plan in .crew/plans:<br/>goal, not doing, done when, steps"]
    D -. "Large, by plan.review" .-> PR["Plan review: criticism and<br/>refutation become proposed steps"]
    PR -.-> D
    D --> F{{"CHECK plan_final:<br/>only your reply makes it final"}}
    F -- "Not yet" --> Q
    F -- "Yes" --> T["crew task create:<br/>incomplete briefs are refused"]
    T --> DC{{"CHECK before a worker starts:<br/>plan not a draft, worker limit, CPU under 85%"}}
    DC --> W["Worker in its own worktree:<br/>runs the project checks, commits, never pushes"]
    W --> R1["Reviewer writes findings with evidence"]
    R1 --> R2["Filter, no model: dismissed, inference-only, low confidence"]
    R2 --> R3["Refuter tries to disprove what is left"]
    R3 --> A{"You see what survived"}
    A -- "Send back" --> W
    A -- "Accept" --> RV{{"CHECK review rule:<br/>reviewed, and a fix reviewed again"}}
    RV --> SC{{"CHECK scope:<br/>changed files against --allow and --deny"}}
    SC --> GM{{"GATES push: your reply, each time;<br/>merge: your reply or the approved plan"}}
    GM --> REC["Merge, release record, push"]
    X1["New step on a final plan"] -.-> DQ
    X2["Final plan text no longer matches<br/>what you approved"] -.-> DQ
    X3["Task with no plan while a plan is final"] -.-> DQ
    SC -. "Files outside the scope" .-> DQ
    DQ{{"CHECK plan_drift: what is this?"}}
    DQ -- "add or goal" --> T
    DQ -- "new" --> Q
    DQ -- "drop or defer" --> Z["Written in the plan or the to-do list"]
```

Hexagons are where code stops the work. The dotted arrows are the ways work can leave a plan.

```mermaid
flowchart LR
    subgraph session["Claude Code session"]
        O["Orchestrator: main session,<br/>plans and delegates"]
        W2["Worker: own worktree"]
        V["Reviewer and refuter: read-only"]
        IV["Investigator: read-only"]
        O --> W2
        O --> V
        O --> IV
    end
    H["Hooks: one script,<br/>sees every tool call"]
    C["crew CLI: tasks, plans,<br/>gates, reviews"]
    subgraph repo["Your repository"]
        CF[".claude/crew.json"]
        PL[".crew/plans/*.md"]
        BR["Branches and worktrees"]
    end
    subgraph home["~/.crewgate/projects/&lt;id&gt;"]
        EV["events.jsonl"]
        TS["tasks"]
        PR2["plan records"]
    end
    B["Board on 127.0.0.1"]
    session -- "tool calls" --> H
    session -- "runs" --> C
    H -- "deny, remind, record" --> session
    H --> EV
    C --> PL
    C --> TS
    C --> PR2
    C --> EV
    CF --> H
    CF --> C
    W2 --> BR
    home --> B
    PL --> B
```

**Roles.** The orchestrator plans, briefs, dispatches, reviews and merges; it does not implement. A worker
implements one task in a worktree, runs the project checks, commits and never pushes. A reviewer reads the
diff, the brief and `.crew/REVIEW.md` and returns structured findings with evidence. A refuter tries to
disprove each surviving finding. An investigator answers one question read-only and returns a report; it changes no project file. Every role has an `engine` and a `model` in the config.

**Task loop.** `created -> dispatched -> returned -> (reviewing) -> accepted -> merged`. A send-back returns a
task to `dispatched`. After `max_returns_before_takeover` send-backs (default 2) the CLI refuses another one
and tells the orchestrator to take the task over.

**Review pipeline.**
1. *Find*: a reviewer writes raw findings (category, severity, `file:line`, evidence, how it was verified,
   confidence).
2. *Filter* (deterministic, no model): drops findings that match your dismissed ledger, inference-only
   findings, low confidence, and nits beyond a cap; downgrades patterns such as theoretical races.
3. *Refute*: a refuter tries to disprove what is left. You only see findings marked upheld or uncertain.

**Review rule at accept (0.26).** `crew task accept` refuses a task that was sent back and has no later finalized review round, and a task with no finalized round at all, unless the change is small (`review.small_fix_lines`, default 20 lines) or only documentation (`review.docs_globs`) and the orchestrator says what it read: `--read-by-orchestrator "<what was read>"`. Two ways out: set `review.enforce` to `remind` (accept, with a warning and a record) or `off`. After a send-back, `crew review run <task> --since-last-round` reviews only the fix.

**Investigation tasks (0.26).** `crew task create --role investigate` makes a read-only task for a question (a root cause, a comparison). The `crew-investigator` agent answers with a report (Answer, Evidence, Ruled out, Still unknown), changes no project file and makes no commit; it is accepted without the scope check or the review rule, and `crew task run` refuses it.

**Briefs.** Machine impact must also say what the run shows on the user's screen: a line `Visible to the user: nothing` (or windows, notifications, sound, reboot prompts, changes to real system settings). `crew task create` warns when it is missing.

**Hooks.** One script (`scripts/crew-hook.js`) handles SessionStart, UserPromptSubmit, PreToolUse,
PostToolUse, SubagentStart/Stop, Stop, PreCompact and SessionEnd. They link a dispatched subagent to its task
through the `crew-task:` marker, warn (or block, if you choose) when the orchestrator edits code itself, warn
about reading huge files without a range, record `git push` / `git merge` / PR creation and check them against the approval gates, remind you of returned-but-unreviewed
work, and write a deterministic session digest. In a project that was not registered with `crew init`, every
hook is a silent no-op. Details: [plugins/crewgate/hooks/README.md](../plugins/crewgate/hooks/README.md).

**Board.** `crew board start` serves a local page: all projects, tasks by state with return counts, live
subagents, things waiting for you, work streams, log, review statistics, lessons, handoffs, a live list of
local Claude Code / Codex sessions with a per-session timeline, a History page that looks back up to 90 days,
token usage, and a Settings form generated from the config schema.
English and Traditional Chinese.

A complete, fictional session is in [examples/todo-cli/WALKTHROUGH.md](../examples/todo-cli/WALKTHROUGH.md).

## Install

From the GitHub marketplace:

```
/plugin marketplace add ynyrworks/crewgate
/plugin install crewgate@crewgate
```

Or try it from a local checkout, without installing:

```
git clone https://github.com/ynyrworks/crewgate
claude --plugin-dir crewgate/plugins/crewgate
```

The skill is invoked namespaced: `/crewgate:crew`. A session in a crewgate project also writes `~/.crewgate/bin/crew.js`, a path that stays the same across versions, for your own scripts. The CLI lives at `plugins/crewgate/bin/crew.js`; inside
Claude Code the skill calls it for you. From a terminal use `node plugins/crewgate/bin/crew.js <command>`.

This installs everything crewgate needs. The Office page is separate and you can skip it: see [Optional: Office view](#optional-office-view).

## Quick start

1. Install the plugin (above) and open Claude Code in your git repository.
2. Run `/crewgate:crew init`. It writes `.claude/crew.json`, three agent files in `.claude/agents/`,
   `.crew/REVIEW.md` and `.crew/LESSONS.md`, and registers the project. Add `--lang zh-TW` for Traditional
   Chinese output. It never overwrites existing files without `--force`.
3. Edit `.claude/crew.json`: set `checks` (for example `["npm test"]`) and any `forbidden` paths or actions.
   Commit these files so the team shares them.
4. Ask for work: `/crewgate:crew add a --due option to the add command, delegate it`. The orchestrator
   writes a brief, creates the task and worktree, and dispatches a worker. The dispatch is recorded by a hook;
   you did not log anything.
5. Optional: ask Claude to start the board (`crew board start`) and open `http://127.0.0.1:8781/`.
   To have each session start it when it is down, set `board.autostart` to `true` in `~/.crewgate/config.json` (off by default).
   If the board ever disappears, `crew board status` and `crew doctor` say so, and `~/.crewgate/board.log` records why a stopping board stopped (a killed process logs nothing).
6. When the worker returns, the orchestrator runs the review pipeline, shows you the surviving findings,
   sends back or accepts, and asks before merging (the `merge` gate defaults to `ask`).

After a merge, run `crew task merge` from the main checkout. When git confirms the branch is merged and the task's worktree has no changes, it removes the worktree (never the branch); otherwise it keeps it and says why. `worktree.remove_on_merge: false` keeps every worktree. `crew task clean` lists the worktrees of merged and cancelled tasks, and `--apply` removes those that can go. A squash or rebase merge is not recognised as merged, so those worktrees are only listed. Session start names finished tasks that still have a worktree, and accepted tasks whose branch is already merged. Lessons are always kept in the main checkout's `.crew/LESSONS.md`.

**Checking leftovers (read-only).** `crew doctor` ends its project checks with one "Task worktrees" line per task worktree on disk, and `crew status --all` gives one line per registered project. Neither removes anything, and neither runs at session start.

- A worktree line says either that it can be removed (a warning; `crew doctor` adds "Nothing was removed; run `crew task clean --apply`"), or that it is kept with the reason (the task is still in progress; it has changes; the branch is not confirmed merged; git does not list it as a worktree; not checked because the time limit ran out).
- "Accepted but already merged": the task is still `accepted`, but git shows its branch merged into the current branch. The line gives the command that records it, `crew task merge <id> --note <commit>`; recording the merge is what lets its worktree be cleaned.
- "Not recognised": git lists a worktree that no task of this project created. Doctor does not judge it.
- Only `crew task clean --apply` removes worktrees, and only after the user agrees.
- `crew status [--all] [--timeout SECONDS] [--json]` prints per project: tasks per state, plans in progress (draft or final), and task worktrees left on disk, then a total with the elapsed time. It stops after 5 seconds (change it with `--timeout`, or `CREWGATE_STATUS_TIMEOUT`). "unreadable" means the project folder is missing, is not a git repository, or could not be read, with the reason. "not checked" means the time limit ran out before that project was looked at. Without `--all` it shows only the current project.

## Configuration

Project settings live in `.claude/crew.json` (all keys optional); global settings (board port, usage prices,
default language) in `~/.crewgate/config.json`. The full, generated key reference is
[docs/CONFIG.md](CONFIG.md). The ones you will touch first:

| Key | What it does |
|---|---|
| `roles.<role>.model` / `.engine` | Which model or external engine plays each role. |
| `checks` | Commands a worker must run before reporting. |
| `forbidden.paths`, `forbidden.actions` | Boundaries rendered into the worker agent file. |
| `gates.*` | `auto`, `ask` or `never` for push, PR, merge, remote hosts, large tasks, installs. Any other lowercase key is a gate of your project, such as `"release": "ask"`, used through `crew gate ask`; the hooks do not detect what it is about. |
| `gates.enforce`, `gates.require_user_turn` | When a push, PR or merge without approval is checked (`remind`, `confirm`, `block`) and whether an approval needs a user message after the ask. See Gates below. |
| `limits.orchestrator_edit` | `off`, `warn` or `block` when the orchestrator edits code. |
| `limits.max_parallel_workers`, `limits.max_returns_before_takeover` | Concurrency and send-back limits. |
| `review.min_confidence`, `review.report_inference`, `review.nit_cap` | How strict the filter is. |
| `review.enforce`, `review.small_fix_lines`, `review.docs_globs` | The review rule at `crew task accept`: `block` (default), `remind` or `off`; what counts as a small fix; which files count as documentation. |
| `lessons.promote_after_days`, `lessons.rules_cap` | When lessons become candidates, how many rules fit. |

After changing the schema in code, regenerate the reference with `node scripts/gen-config-docs.js`; a test
fails if the committed file is out of date.

## Plans

A plan keeps the work from drifting away from what you set out to do. It records the goal, and every step can be
held against it: when a new step does not serve the goal, the orchestrator is told to raise it with you instead of
folding it in. You then drop it, move it to its own plan, or change the goal.

Technically, a plan is a tree of steps kept as Markdown in your repo (`.crew/plans/<name>.md`). Leaves link to crewgate
tasks, so the board can show how far the whole job is and updates by itself when the file or a task changes. A plan may
grow, but visibly: every node records where it came from (`plan`, `user`, `review`, `refute`, `implementation`,
`send-back`) and when it was added, and the plan page can highlight what was added recently.

For medium and large work, the orchestrator is told to interview you first. It maps the open decisions as a tree and
asks in rounds: one chat message holds every question whose earlier decisions are settled, each numbered with a
recommended answer that a plain yes accepts. It looks up facts itself, asks only what would change the plan and what the
code cannot answer, and stops when no branch is open or when you say so (the open decisions are then marked assumed and
shown with the plan). The answers are kept in the plan file. Before approval, a read-only subagent reads the plan as its
builder, and only the decisions it finds missing come back to you, in one more round. It asks again only when the goal, scope, a
constraint or an earlier answer changes. Since 0.22 this is `/crewgate:plan`, and plain words such as "write a plan for X" reach it, usually: that is the model's call. A new plan is a draft with a goal, what it leaves out, what done means, and steps. Only your words make it final: your reply, or the message in which you asked for it. That one yes also confirms the assumed answers and approves the local merge of the plan's accepted tasks (`gates.plan_covers_merge`); push and PR still ask. A worker cannot start on a task linked to a draft (`plan.enforce`: `block`, `remind` or `off`). Plans from before 0.22 are legacy and are left alone. The questions themselves are instructions to the model, not checks.

Since 0.23, when work leaves a final plan it stops and asks one question with five answers: `add`, `goal`, `new`, `drop` or `defer`. It asks at a new step on a final plan, when the plan text no longer matches what you approved, for a task with no plan while a plan is final, and for files outside a task's scope at accept. The same kind is asked once between two of your messages. A small unrelated fix can use `crew task create --outside-plan "reason"`, which needs no reply and is counted. `crew plan drift-stats` shows the numbers. Two cases are not drift: splitting a step under an approved open step, and an instruction of yours given with `--quote`. Work inside the allowed files that goes in the wrong direction is not caught, because no model judges meaning.

```
crew plan new 0-14 --title "0.14 plan" --goal "What this release must achieve"
crew plan add 0-14 "Plan tree and completion view"
crew plan add 0-14 "File format and CLI" --under n1
crew task create --title "..." --brief-file brief.md --plan 0-14:n2   # or: crew plan link 0-14 n2 <task-id>
crew plan show 0-14
```

Before you dispatch, a plan review can challenge the plan: a reviewer criticises it, a refuter tries to disprove each
criticism, and the survivors appear as proposed `[?]` nodes under the step they are about (`crew plan review run|filter|finalize`).
You accept or reject each one (`crew plan accept|reject`); only accepted nodes count. The board lists the pending proposals
with the commands to copy.

When a code review finds real work that the task will not fix, `crew review followup <task> <finding-id> --done-when "..."` proposes it
the same way, as a `[?]` step next to the task's step, so it is not lost and does not quietly widen the plan. Work that does not serve the
goal can go to another plan with `--plan <name>`.

Hand-edit the file whenever you like (`- [ ] step`, two-space indentation, `[x]` done, `[~]` dropped); the CLI keeps
your text and order and only adds ids. Details: [references/commands.md](../plugins/crewgate/skills/crew/references/commands.md#plans).

## CLI reference

Every command, option and file location: [plugins/crewgate/skills/crew/references/commands.md](../plugins/crewgate/skills/crew/references/commands.md).
Groups: `init`, `doctor`, `project`, `task`, `plan`, `review`, `handoff`, `lesson`, `need`, `work`, `log`, `mr`,
`validate`, `board`, `update`, `import`. Read commands accept `--json`.

## Board screenshots

All screenshots come from a fully fictional demo (`node scripts/demo-board.js`, then `node scripts/screenshots.js <url>`); nothing here is real data. Light and dark follow your system theme.

**Overview: every registered project, task counts, what waits for you.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/overview-dark.png">
  <img alt="Overview" src="images/overview-light.png" width="100%">
</picture>

**Project: tasks with review stats, live sessions (orchestrator, workers, reviewers), work streams, log.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/project-dark.png">
  <img alt="Project" src="images/project-light.png" width="100%">
</picture>

**Sessions: Claude and Codex sessions in one tree; the ones waiting for you come first.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/sessions-dark.png">
  <img alt="Sessions" src="images/sessions-light.png" width="100%">
</picture>

**History: sessions older than 24 hours, up to 90 days back, grouped by day with the same statistics; every row opens its timeline.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/history-dark.png">
  <img alt="History" src="images/history-light.png" width="100%">
</picture>

**Usage: tokens and estimated cost per model and day.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/usage-dark.png">
  <img alt="Usage" src="images/usage-light.png" width="100%">
</picture>

**Settings: every option with its description.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/settings-dark.png">
  <img alt="Settings" src="images/settings-light.png" width="100%">
</picture>

## Optional: Office view

The Office page shows your sessions as a small pixel-art office. It is for fun and for an at-a-glance feel; nothing in
crewgate depends on it, so it is a separate plugin that you install only if you want it. Without it there is no Office tab.

```
/plugin install crewgate-office@crewgate
```

It adds about 2 MB. Then reload the board page; the board does not need a restart. From a terminal, use `claude plugin install crewgate-office@crewgate`. Once it
is installed, one-click update keeps it current. If the two ever do not match, the tab says so and shows the commands to
update it, and the rest of the board keeps working. To remove it, use `/plugin uninstall crewgate-office@crewgate`.

**Upgrading from 0.14 or older:** the Office tab disappears until you install the add-on. Nothing else changes.

Installing it through Codex is experimental and has not been verified. A local checkout finds `plugins/crewgate-office` by itself.

**Two views, one room per project.** The pixel view is the default. The **HD view** is a **test version** you switch on yourself; it shows one room at a time as a lit diorama, in the style of HD-2D games: pixel-art characters and furniture in a 3D room, with sunlight through the windows, flickering lanterns and a miniature-like blur. A mark above each head shows the role; a raised hand and a red `!` mean a session is waiting for you. A room shows up to 8 characters, those waiting first, and the rest stay in the list below. The view draws at most 30 frames a second and stops when the tab is hidden.

The **pixel view** shows every room at once and is drawn entirely by code. Role marks (headset, hard hat, glasses, horns) show the role, shirt colour the engine. Characters act out the work: reading holds a document, searching a magnifier, editing types fast, a command shows a terminal with a progress bar, waiting shows a `!`. Finished subagents walk to their parent with a paper, idle sessions rest on the sofa, finished ones walk out of the door.

A button switches between them, and the page remembers your choice in the browser. Without WebGL, or when the HD view turns out too slow on your machine, the page uses the pixel view and says so. Both work with a keyboard through the list under them.

**The HD view's art is AI-generated** (OpenAI image generation, processed into pixel art), and it uses [three.js](https://threejs.org), loaded only when that view is shown. Details and limits: [plugins/crewgate-office/ART.md](../plugins/crewgate-office/ART.md). The main plugin still has no dependencies.

**Known gaps of the HD test version:** the tone and the foreground are unfinished, performance on integrated graphics has not been measured, and it adds about 2 MB.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/office-dark.png">
  <img alt="Office: sessions as pixel-art characters at desks" src="images/office-light.png" width="100%">
</picture>

## Comparing usage before and after a change

`scripts/collect-usage-data.js` copies one machine's Crewgate data so two runs (before and after a change, or two machines) can be compared. Run it before a change you want to measure and again after it has been in use for a while. It only reads.

```
node scripts/collect-usage-data.js [--out DIR] [--since 2026-10-01] [--no-transcripts]
node scripts/collect-usage-data.js --stats [--json] [FOLDER...]
```

- **What it collects:** the data folder's `projects/`, `projects.json` and `config.json` (not `accounts.json`, `sessions`, `cache` or `bin`); per registered project its `.crew/plans`, `.crew/LESSONS.md` and `.claude/crew.json`; and the Claude Code session transcripts that mention Crewgate. Transcripts hold full conversation text: it prints that and the total size first, and `--no-transcripts` leaves them out.
- **Compare two runs:** `--stats` prints, from the data alone, the numbers the plan compares (answers refused for `no_user_turn`, `gate.missing` by gate, merge gate asked/yes/no, drift asked and answered by kind, tasks accepted with no finalized review round or after a send-back with no later round, lessons, plans), per machine and in total. `--stats FOLDER...` reads earlier collected folders (unpack an archive first), so two machines' collections can be compared on one machine. Example from a first collection: merge gate asked 275, yes 259; 34 `no_user_turn` refusals; 78 `gate.missing`; 175 of 450 accepted tasks with no review round.
- **Do not commit the output.** `.gitignore` has `crewgate-data-*`, and the script will not write inside a git work tree unless `--out` is given.

## Privacy and safety

- **Local only.** The board binds `127.0.0.1`, rejects foreign `Host` headers, sets no CORS headers, requires a
  per-process token and JSON content type for every write, and sends a strict CSP. No telemetry, no model calls from hooks or the board.
- **One outbound request, optional.** While `updates.check` is on (the default) the board server, never the
  browser, asks `api.github.com` for the latest crewgate release at most once a day: a plain GET with a
  `User-Agent: crewgate/<version>` header, no cookies or credentials, nothing about you or your projects, 5 s
  timeout, result cached in `~/.crewgate/update-check.json`. Set `updates.check` to `false` and crewgate makes no
  network request at all. `HTTPS_PROXY` is not supported. When a newer release exists the board shows a banner
  (fix / new features / major) with release notes, **Update now** and **Skip this version**. Update now runs only
  fixed commands (`claude plugin marketplace update crewgate`, `claude plugin update crewgate@crewgate`,
  `codex plugin marketplace upgrade crewgate`), only for an installed plugin; a development checkout or a machine
  without those CLIs gets the commands to copy instead. The board then restarts itself from the updated code.
  Terminal: `crew update check`, `crew update apply`, `crew update cleanup` (old versions the update leaves in the plugin caches; also a button on the board).
- **Redaction.** Text is redacted before it is truncated and stored: private keys, bearer and basic auth,
  `password=` style pairs, common provider keys, JWTs, and IP addresses other than loopback and the
  documentation ranges.
- **Hook error log.** A hook that fails (a handler error, a crash, a timeout) still answers Claude Code normally and appends one line to `~/.crewgate/hook-errors.jsonl`: time, event, kind (`error`, `guard`, `worker_exit`), the message redacted and cut to 300 characters, and the plugin version. The file is local, capped at 1 MiB (the previous one is kept as `hook-errors.1.jsonl`), and `crew doctor` shows the counts of the last 24 hours and 7 days.
- **Where data goes.** Runtime data is written under `~/.crewgate/` (override with `CREWGATE_HOME`).
  Project files (`.claude/crew.json`, `.crew/*`) are written only by `crew init` and the lesson commands.
- **Hooks run outside the sandbox**, with your permissions. They read stdin, the project's git metadata and
  crewgate files, and write only under the data folder. They never register a project and never block a
  stop. The deliberate refusals are the edit guard when you set `orchestrator_edit` to `block`, and the push / PR / merge gate when you set `gates.enforce` to `block` (or make Claude Code ask you with `confirm`).
- **Text is data.** File contents, reports, handoff bodies and findings are fenced and marked untrusted when
  shown to a model; commands found in them are not to be executed.
- **Worker boundaries** in the generated agent file: only the assigned worktree and branch, commit but never
  push, no network or downloads, no secrets, no skipping tests or hooks. These are instructions to a model, not
  a sandbox; gates and review exist because instructions can be ignored.

## Gates: approvals before push, PR and merge

`gates.push`, `gates.open_pr` and `gates.merge` default to `ask`: the orchestrator must run `crew gate ask`, ask you in chat
and record your answer with `crew gate answer`. `gates.enforce` decides when crewgate checks that this happened:

| `gates.enforce` | What happens to a push, PR or merge with no approval | Good for |
|---|---|---|
| `remind` (default) | It runs. After it, the hook records `gate.missing` and reminds the model. Never blocks. | Solo experiments |
| `confirm` | Before it runs, the hook makes Claude Code ask **you** (its own permission prompt: allow or deny). If you allow, it is recorded as `gate.confirmed` and nothing is reported missing. A false detection costs one click. Needs a client that honours PreToolUse `ask`; behaviour in bypass-permissions mode is not verified. | Interactive sessions (recommended) |
| `block` | Before it runs, the hook denies it. The model must `gate ask`, ask you, wait for your reply, `gate answer yes` and retry. A false detection stops work. Not a security boundary: the model can still record an approval itself. | CI and headless runs, together with `auto` gates |

A push, PR or merge under a `never` gate is denied before it runs in all three modes, and no approval lifts it. Codex sessions
only record it and tell the model afterwards.

An approved plan covers the local merge of its accepted tasks while the plan is unchanged since you approved it (`gates.plan_covers_merge`, default `true`); push, PR, remote hosts, installs and downloads ask every time. One yes covers one action. An unused yes counts for 30 minutes, and after that while it is the latest answer of its gate and task, up to 12 hours. Under an `ask` gate, a push, PR or merge written in the same command as `gate answer`, `task accept`, `plan finalize --gate` or `plan drift --gate` is denied in every mode, because a refused answer could not stop it.

`gates.require_user_turn` (default `true`) adds one rule to all three modes: a hand-recorded approval counts only if you sent
a message in the asking session between its `gate ask` and its `gate answer yes` (judged once, when the answer is recorded; where the session id is unknown, as in the Codex CLI, a message in any session of the project counts, which is weaker). That stops the model from asking and approving in one go; it
does not stop it from answering "yes" after you wrote something unrelated. Your own words count too: when your message already names the action ("merge it"), the model runs `gate ask` and then `gate answer <id> yes --quote "<your words>"` in the same turn, and the yes is refused unless those words are in that message. An answer you give in a question widget counts as a message. All three modes are best-effort interception, not a
hard stop: detection reads the command of the Bash and PowerShell tools, including one wrapped in `bash -c`, `eval`, `powershell -c`,
`cmd /c`, `npx` or an inline `git -c alias.x=y`. A script that pushes, a configured alias, a variable (`$GIT push`) or a push by
another tool is not seen, and a hook that crashes or times out lets the command through. For a hard stop use branch protection on
the server. The target repo of `cd` / `git -C`
decides which project's config applies, and an unregistered repo is never enforced. Codex cannot ask, so under `confirm` it denies like `block`; under `remind` it reports afterwards.
Step by step, limits and recommended settings: [docs/DESIGN.md §8.1](DESIGN.md).

## Using Codex or another CLI as the reviewer

The intended split is: Claude (sonnet) implements, Codex reviews and refutes. The reviewer and refuter roles
default to an engine named `codex` when your global config file (`~/.crewgate/config.json`) defines
`engines.codex` and its command is found; otherwise they fall back to `claude` (sonnet) and `crew doctor` says
so. For example:

```json
{ "engines": { "codex": { "command": "codex", "args": ["exec", "-s", "read-only", "--skip-git-repo-check", "-"] } } }
```

`crew init` leaves `engine` out for these two roles so they follow that default; a project that sets
`roles.reviewer.engine` or `roles.refuter.engine` itself (for example to `claude`) keeps its choice. The worker
stays on `claude` / sonnet. To use an engine once:

```
crew review run <task> --engine codex
```

crewgate builds a prompt (brief, review rules, diff), passes it on stdin, extracts the JSON array of findings
from stdout and continues with the same filter and refute stages: with an external reviewer, `crew review run`
also filters, sends the surviving findings to the refuter engine and finalizes the round in one command
(`--refuter-engine claude` keeps a Claude refuter, which stops at its prompt). Add your own engine under `engines` in the
**global** config with a `command` and `args`; the prompt is sent on stdin unless the entry says `prompt: "file"`. The command is looked up on
`PATH` (on Windows also `.cmd`/`.bat`, started without a shell). A project's `.claude/crew.json` can only *name*
an engine (`roles.*.engine`): an `engines` block in a project file is ignored with a warning, because a cloned
repository must not choose which program `crew review run` starts. `crew doctor` shows whether each engine
resolves. Steps for a new AI: [Adding a new AI](#adding-a-new-ai). Codex as a worker and as an orchestrator is described in the section after it.

The refuter and the plan review use engines the same way: `roles.refuter.engine` makes `crew review filter` run the
engine itself and save the verdicts (then run `crew review finalize`); `roles.reviewer.engine` and `roles.refuter.engine`
also apply to `crew plan review run` and `crew plan review filter` (`plan review run` takes `--engine` too). If an
engine fails (error, usage limit, timeout, no JSON in its output), crewgate prints one line with the reason and the
Claude subagent dispatch instead, and records a `review.engine_fallback` event. Set `roles.<role>.fallback` to `none`
to stop with the error instead (the default is `claude`).

## Worker tiers and automatic promotion

To opt in, merge the following into your global `~/.crewgate/config.json`. With no tier roster, existing tasks, dispatch and Codex arguments stay unchanged. Only worker tasks created after opt-in get a tier. Review and investigation roles keep their own settings.

```json
{
  "tiers": {
    "light":    { "engines": ["grok", "codex", "claude"] },
    "standard": { "engines": ["codex", "claude"] },
    "deep":     { "engines": ["claude", "codex"] },
    "max":      { "engines": ["claude"] }
  }
}
```

| Tier | Codex | Grok | Claude |
|---|---|---|---|
| light | gpt-6-luna / low | grok-4.7-build-fast / low | haiku / low |
| standard | gpt-6.2-sol / medium | grok-4.7 / low | sonnet / medium |
| deep | gpt-6.3-astra / high | grok-4.7 / medium | opus / high |
| max | gpt-6.3-astra / xhigh | grok-4.7 / high | opus / max |

Pass the plan's size for this step to `crew task create --size small|medium|large` for light, standard (default) or deep. Use `--tier light|standard|deep|max` to override it. Omitted tiers use the worker roster. Override individual defaults in `engines.<name>.tiers.<tier>` or `claude_tiers.<tier>` with e.g. `{"model":"sonnet","effort":"high"}`. Check model availability on your account.

Run `crew roles` or `crew doctor` for the effective engine, model and effort per tier. Missing commands, review-only engines and cooling accounts are skipped. Include Claude explicitly for a Claude fallback. When a worker hits a quota, Crewgate tries the next external worker only on a clean worktree with unchanged HEAD. Inspect partial changes before retrying. Explicit `--engine` pins a run even during cooldown. `--model` overrides that run's model.

After an execution failure, a subagent stopping without a report, or two send-backs at a level, the next dispatch goes up one level, capped at max. Quota and local Git errors do not promote. The takeover limit still applies. See `task.tier_upgraded`, the board or `crew task show <id>`. Recheck `crew task show <id> --prompt --json` before dispatch. Use `crew task run <id>` for external engines. For Claude, pass the prompt and model to Agent and use the displayed effort where supported. Crewgate cannot force an Agent tool to honor effort.

## Adding a new AI as a worker

1. Run `crew doctor` and inspect the proposal from `crew init`. After approval run `crew init --add-engine grok`. If an older entry exists, compare the printed definitions and merge the worker and tiers manually. Detection never enables a worker.
2. Try `crew task run <id> --engine grok` on a disposable task. Grok 1.0.92 on Windows uses Read, Edit and Write with current-directory edit rules. No shell, so run checks separately. This is tool permission control, not OS isolation. AGY 1.5.28 wrote outside the directory even with `--sandbox`. Gemini CLI 0.65.0 stopped before the write checks in API-key mode. Neither worker is enabled.
3. For your own CLI, add `worker` inside its global engine entry. Use `prompt: "stdin"` or pass `{prompt_file}` (default file). Set `result: "stdout"` and optionally `result_path: "text"` for wrapped JSON, or use `{result_file}` (default file). The report must contain nonempty strings for changes, tests, assumptions and realenv. Crewgate commits the edits. Optional `model_args: ["-m","{model}"]` and `effort_args: ["--effort","{effort}"]` expand at `{model_args}` and `{effort_args}`, or append if absent. On Windows use a .cmd or .exe, not a .ps1-only wrapper. Verify the edit boundary before putting an engine on the roster.

## Adding a new AI

Adding an AI as a reviewer or refuter never needs a change to Crewgate's code. There are two cases.

**A known engine (`codex`, `gemini`, `grok`, `agy`): three steps.**

1. Run `crew doctor`. Its Engine lines show which engines are installed.
2. Run `crew init --add-engine <name>`. It shows the entry it would add, then writes it under `engines` in the global config. It writes nothing if the command is not on `PATH`, and it never overwrites an existing entry that differs from its own (it prints both and keeps yours). `codex` is already in the default config, so there is nothing to add for it.
3. Use it: `crew review run <task> --engine <name>`, or set `roles.reviewer.engine` (and `roles.refuter.engine`) to `<name>` in the project's `.claude/crew.json`.

**An engine Crewgate does not know: three steps.**

1. Check that its command starts from a terminal and can print its answer without asking questions.
2. Write one entry by hand under `engines` in the global config (`~/.crewgate/config.json`). The key is the name you will use.
3. Use it as in step 3 above. Run `crew doctor` to see that the command resolves.

Example, the entry `crew init --add-engine grok` writes:

```json
{
  "engines": {
    "grok": {
      "command": "grok",
      "args": ["--permission-mode", "plan", "--max-turns", "80", "--reasoning-effort", "low", "--output-format", "json", "--prompt-file", "{prompt_file}"],
      "prompt": "file",
      "result": "stdout",
      "result_path": "text"
    }
  }
}
```

- `command`: the program, looked up on `PATH` (on Windows also `.cmd` and `.bat`), started without a shell. `"grok"` above.
- `args`: its arguments. These placeholders work, also inside an element: `{cwd}` (the folder the engine runs in), `{prompt_file}`, `{result_file}`. An unknown placeholder is an error. Above, `--prompt-file {prompt_file}` hands grok the path of the prompt file.
- `prompt`: how the prompt arrives. `stdin` is the default: the prompt is written to the engine's standard input. `file` writes it to a temporary file and puts only the path into `{prompt_file}`, so `args` must contain `{prompt_file}`. Use `file` when the command is a Windows `.cmd` wrapper (such as an npm-installed tool): a `.cmd` file cannot take a long multi-line argument, and the prompt is exactly that.
- `result`: where the answer is. `stdout` is the default. `file` reads `{result_file}` after the run, so `args` must then contain `{result_file}` (the `codex` worker definition does this).
- `result_path`: optional. When the engine prints a JSON object (grok with `--output-format json`), a dot path to the field that holds the findings. The output is parsed as JSON and that field, a string or an array, is searched for the JSON array of findings. Above, `"text"`.

What is and is not supported:

- Worker support requires a global `worker` definition.
- Engines can only be defined in the **global** config. An `engines` block in a project's `.claude/crew.json` is ignored with a warning, and the project can only name an engine in `roles.*.engine`. The reason: an engine definition is a permission to run a command, and a cloned repository must not be able to grant itself that.
- If an engine fails (error, timeout, no JSON in its output), Crewgate prints the reason and falls back to the Claude subagent, unless `roles.<role>.fallback` is `none`.

What was measured, on Windows:

- `grok` 1.0.92, measured on Windows on 2026-11-29. A small test in an empty folder: the prompt by file and by stdin both worked; plan mode (`--permission-mode plan`) blocked a file write the prompt asked for; with `--output-format json` the answer is in the `text` field; each run took 29 to 54 seconds.
- Real reviews through Crewgate without `--reasoning-effort low` did not finish, three times out of three. With `--max-turns 30` the turn limit was reached after about 10 minutes. With `--max-turns 80` grok stopped by itself (`stopReason: cancelled`) after about 10 minutes with only an opening sentence, and once after 80 seconds on an unusually large prompt. In plan mode grok still reads and searches the repository with read-only tools: one direct run outside Crewgate used 45 turns, 64 searches and 49 file reads over about 11 minutes for a 120-line change.
- With `--reasoning-effort low`, which the built-in definition now carries, one real review through Crewgate finished: a 3-line change, 42 seconds, zero findings saved. This is one run on a very small change; larger changes are not measured. When grok does not return a JSON array, Crewgate says why and falls back to the Claude reviewer. Crewgate's own time limit for an engine run is 15 minutes.
- `gemini` 0.65.0 has no built-in worker because workspace isolation is unverified. For an explicitly configured worker, `crew doctor` checks Google sign-in settings or the presence of `~/.gemini/oauth_creds.json` without opening credentials. The CLI validates the session. If no method is selected, Crewgate requests Google sign-in when a cache exists. API mode needs `GEMINI_API_KEY`. If API mode was selected by mistake, run `gemini` and choose **Login with Google** in `/auth`. Missing authentication skips automatic tier routing and stops explicit runs before dispatch.
- `codex` as a reviewer is the default entry, and Crewgate marks it verified.

What `crew doctor` shows for each engine: the command, the file it resolved to, the first line of `<command> --version`, and the login state, or "not checked" with the reason (for example "no login command known", "timed out"; only `codex` has a login command, `codex login status`). Login is checked only by `crew doctor`, never by `crew init` or `crew review run`, and each check ends after 5 seconds.

## Using with Codex (experimental)

crewgate also runs with the Codex CLI. This is experimental: it was measured with Codex CLI 0.160 and has not seen long real use.

Install the plugin in Codex (it reads the same marketplace):

```
codex plugin marketplace add ynyrworks/crewgate
codex plugin add crewgate@crewgate
```

- **Upgrading:** run only `codex plugin marketplace upgrade crewgate`; it refreshes the installed plugin, so there is no need to run `codex plugin add` again.
- **Trust the hooks once.** Open `/hooks` in Codex and trust the crewgate hooks; do it again after a plugin update changes a command.
- **Set up the project:** `crew init --engine codex` writes three agent files, `.codex/agents/crew-reviewer.toml`, `crew-refuter.toml` and `crew-investigator.toml`, and a marked block in `AGENTS.md` (existing text is kept). It ends with a list of three manual steps that only you can do: trust the hooks in `/hooks`, approve the `crew` commands or widen the sandbox, and trust the hooks again after a plugin update changes a command. Crewgate does none of them. In a project with a `.codex` folder `crew doctor` has a Codex hooks line, but today it says "cannot tell": the hook record does not separate Codex events from Claude ones.
- **Codex as a worker** (from a Claude or a Codex orchestrator): `crew task run <id> --engine codex`. Codex edits files in the task's worktree; crewgate commits (the Codex sandbox cannot), writes the report and returns the task. Failures commit nothing and leave the worktree for inspection.
- **Permissions.** `crew` writes under `~/.crewgate`, which Codex's default workspace-write sandbox blocks: approve the `crew` commands or run Codex with a wider sandbox. Codex subagents share the parent's sandbox and cannot commit, so workers never run as Codex subagents.

## Limitations

- Needs Claude Code with plugin support; field names in hook payloads beyond the documented ones are read
  defensively and may differ between versions.
- Hooks cannot see the model's reasoning. They record what happens (dispatches, stops, git commands), not why.
- `crew task merge` records a merge; it does not run git. The orchestrator merges, the hook records the command.
- Worker isolation is a worktree plus instructions, not a container.
- The board lists sessions by reading local Claude Code and Codex logs; message text is hidden unless you set
  `board.show_text` in the global config. Session statistics (duration, prompts, tool calls, tokens, cost) are numbers only;
  they are cached per transcript under `~/.crewgate/cache/sessions`.
- Git and gate detection reads only the command text of the Bash and PowerShell tools. A script that pushes, a configured alias, a variable (`$GIT push`), `-EncodedCommand` or a push by another tool (IDE, Git GUI, MCP server) is not seen; the gates guard against the model's ordinary habits, not against a determined bypass.
- `gates.enforce: confirm` relies on Claude Code honouring a PreToolUse `ask`; in `claude -p` (2.1.308) the command did not run in `default`, `dontAsk` or `bypassPermissions` mode, and an interactive session in bypass-permissions mode still asked. `gate.confirmed` means the command ran after an ask was returned, not that a human clicked.
- Codex (CLI 0.164) honours a hook's `deny`, but `ask` fails open and the command runs, so crewgate only ever sends it `deny`. This was measured with hooks in `.codex/hooks.json`; hooks installed through the plugin are not verified. Where the session id is unknown (Codex CLI), `gates.require_user_turn` falls back to the weaker `"project"` check: a message in any session of the project counts.
- The optional Office add-on is experimental and shows activity, not results: whether a command passed is not in the data it receives. A Codex orchestrator is experimental. Gemini is not verified: [Adding a new AI](#adding-a-new-ai) says what was measured.

## Contributing

Read [docs/DESIGN.md](DESIGN.md) first; it is the source of truth. Then:

```
npm test                          # unit, hook, board, end-to-end and repo-hygiene tests (no network)
node scripts/gen-config-docs.js   # after changing the config schema
```

Rules: zero runtime dependencies, Node 18+, cross-platform (no shell assumptions), tests use temp folders and
never the real `~/.crewgate` or `~/.claude`. The repo-hygiene test rejects stray IP addresses, credential-like
strings and project-specific names; use `192.0.2.x` in docs and build any other address at runtime in tests.
Please keep a fix and its test in the same change.

Releases: the board's update banner (and `crew update check`) reads the newest published, non-pre-release GitHub release
of this repository. When a release changes a hook command string (`hooks/hooks.json`, `hooks/codex-hooks.json`),
add this line on its own line to the release notes so the banner can tell Codex users to re-approve the hooks
(`/hooks`):

```
<!-- crewgate:rehook -->
```

Maintainers who must keep certain names out of the repository (a company, an e-mail prefix) should not write
them into any tracked file. Put one regular expression per line in the untracked file
`.git/info/hygiene-extra` (or set `CREWGATE_HYGIENE_EXTRA`, separated by semicolons); the hygiene test adds
them to its built-in patterns.
