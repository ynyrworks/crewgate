# Review pipeline

Goal: you read a handful of verified findings instead of a wall of speculation. Three stages; you
only see the survivors.

## Stage 1: find

`crew review run <task>` (`--engine <name>` to use an external engine defined under `engines` in the **global** config `~/.crewgate/config.json`; a project's own `engines` block is ignored).

Which engine reviews and refutes: the design is "Claude implements, Codex reviews and refutes".
When the project's `.claude/crew.json` does not name `roles.reviewer.engine` / `roles.refuter.engine`
(`crew init` leaves them out), the default is `codex` if the global config file itself defines
`engines.codex` and its command is found, otherwise `claude` (model sonnet). An engine the project names
explicitly always wins. `crew doctor` prints the engine of each role, where it came from, and a hint when
Codex is not set up. The worker stays on `claude` / sonnet.

- Engine `claude`: the command prints the exact prompt for the reviewer subagent and the
  round's raw file path. Dispatch it with the Agent tool (`subagent_type: crew-reviewer`). The
  reviewer is read-only; it sees the diff, the brief and `.crew/REVIEW.md`, and **not** the worker's
  report. It saves its findings by piping JSON to `crew review submit <task> --round N`.
- External engine (for example Codex CLI): the command runs it itself, sends the prompt on stdin,
  extracts the JSON array from its output and writes `findings/<round>.raw.json`. A failure or
  output without a JSON array is never guessed: with `roles.reviewer.fallback` `claude` (default) the
  command prints one line with the reason and the Claude reviewer dispatch (JSON field `fallback`) and
  records a `review.engine_fallback` event; with `none` it stops with the error. When the engine answers,
  the same command then runs the filter, the refuter (stage 3) and finalize, so you only read
  `crew review show <task>` afterwards; with a `claude` refuter (or a refuter engine that fails) it stops
  after the filter and prints the refuter prompt.
- `roles.refuter.engine` set to an engine: `crew review filter` runs it itself, writes
  `<round>.refutations.json` and says to run `crew review finalize <task>`; on failure it falls back
  to the refuter dispatch the same way (`roles.refuter.fallback`). `crew plan review run|filter` do the
  same for plan review (`plan review run` also takes `--engine`).

Finding schema (an element of the array):

```json
{ "id": "f1", "category": "correctness", "severity": "major",
  "file": "src/a.js", "line": 42, "symbol": "parse", "snippet": "offending code, copied exactly",
  "claim": "what is wrong and why it matters",
  "evidence": ["src/a.js:42", "test/a.test.js:10"],
  "verified_by": "repro", "confidence": 0.9, "suggestion": "optional" }
```

`category` comes from `review.categories`; `severity` is `blocker|major|minor|nit`; `verified_by` is
`repro|test|code-trace|inference`. Optional `pattern` (for example `theoretical-race`, `style`) lets
the filter downgrade it.

## Stage 2: filter (deterministic)

`crew review filter <task>` applies, in order, and records everything dropped with its reason in
`findings/<round>.filtered.json`:

1. invalid entries (schema problems are listed, never crash the run);
2. the dismissed ledger `.crew/dismissed.jsonl` (see below);
3. `verified_by: inference`, unless `review.report_inference` is true;
4. `confidence` below `review.min_confidence`;
5. patterns in `review.downgrade_to_nit` become nits unless `verified_by` is `repro`;
6. nits beyond `review.nit_cap` (lowest confidence first).

Survivors are saved as `<round>.kept.json` and printed with the refuter prompt.

The filter also prints each dropped finding (reason, severity, file:line, claim cut to about 120
characters). Read them: the filter works on labels, not on truth, and an `inference` finding can be
right. To raise one, send the task back with a note quoting its id, file:line and claim. The refuter
still sees only the survivors. `crew review show` prints the dropped count and reasons for a round.
A dropped finding you judge real: `crew review keep <task> <finding-id> --reason "..."` puts it back among the kept findings of the latest round that is not finalized (it refuses after finalize, for an unknown id, for an invalid entry and without a reason). The reason is stored in `<round>.keeps.json` and shown by `crew review show`; a second `crew review filter` keeps it. Run `crew review filter <task>` again to get the refuter prompt for the updated list; the round's counts in the release record include it as kept.

## Stage 3: refute

With an external refuter engine (`roles.refuter.engine`, or `--refuter-engine <name>` on `filter` / `run`),
`crew review filter` sends it the kept findings with the brief, rules and diff on stdin, extracts the
`{id, verdict, evidence}` array from its output and saves `<round>.refutations.json`; run
`crew review finalize <task>` next. With `claude`, dispatch the refuter subagent (`crew-refuter`) with the printed prompt. Reviewer and refuter prompts and agent files tell the subagent to open files with the Read tool, run one command per Bash call and use `git -C <path>`; they name the stdin form of `submit` first. If saving is refused, the subagent ends with the JSON array as its whole final message; save that message with `crew review submit <task> --round N [--kind refutations] --file F` or `--json '<array>'` (also `crew plan review submit`). It tries to disprove each
finding using only the diff, the brief and REVIEW.md, and submits `{id, verdict, evidence}` entries
(`upheld|refuted|uncertain`) with `crew review submit <task> --round N --kind refutations`.
Then `crew review finalize <task>` (or `--refutations-file f.json`; with no refutations saved it names the missing `crew review submit ... --kind refutations` command): refuted findings are dropped
(and logged), upheld and uncertain ones are written to `findings/<round>.json`. A finding without a
usable verdict stays as `uncertain` with a warning. Finalize also moves a `returned` task to
`reviewing`.

## Deciding

- `blocker`/`major` upheld: send back (or fix after takeover). Quote the finding id, file:line and
  the claim in your note.
- `uncertain`: check the cited `file:line` yourself, in a line range, before deciding.
- `minor`/`nit`: batch them into one send-back note, or accept and mention them to the user.
- Real, but not for this task: `crew review followup <task> <finding-id> --done-when "..." [--text "..."] [--plan SLUG]`. It adds a `[?]` step that counts only once accepted, next to the task's plan step or at the top of `--plan SLUG`. Do not send back work outside the brief to fit it in. Use another plan, or tell the user, when it does not serve the goal the command prints.
- Wrong or irrelevant: `crew review dismiss <task> <finding-id> --reason "..." [--scope once|always]` (`--reason` is required; without `--scope` it uses `once` and says so). When every kept finding of the latest round is dismissed, `crew task accept` takes the round as decided without finalize or `--skip-refuter`, and records `closed_by: dismissals` on the accept event.
  - `once`: this occurrence only; it stops matching when the snippet no longer exists in the file (the ledger stores only a hash of the snippet, never its text, because `.crew/dismissed.jsonl` is committed).
  - `always`: this pattern is accepted in this project; it also adds a lesson candidate suggesting a
    rule in `.crew/REVIEW.md`. Use it sparingly and tell the user.

Fingerprint of a finding = sha256 of category, file, symbol and the whitespace-normalised snippet,
so reformatting does not resurrect a dismissed finding.

## Rounds

Each `review run` starts a new round (`1.raw.json`, `2.raw.json`, ...); old rounds stay for the record.
`crew review show <task> [--round N]` prints a round.

### The round after a send-back

When the worker returns from a send-back, run the whole pipeline again: `crew review run <task>` starts the next round on the branch as it is now.
Before you decide, open the previous round with `crew review show <task> --round <N-1>` and mark each of its findings fixed or still open.
A finding still open goes into the next send-back note with its id and file:line.
`crew review run <task> --since-last-round` scopes the round: the prompt's diff runs from the branch tip recorded when the previous round started to the branch tip now, the previous round's findings are listed, and the reviewer gives each one a verdict "addressed" or "not addressed" and reports new problems in the fix diff only. Every `crew review run` records its starting tip in `<round>.tip.json`. With an external engine the verdicts come back inside the JSON array (`{ id, verdict, evidence }` per earlier finding, apart from new findings) and are stored in `<round>.verdicts.json`; with the Claude reviewer the verdicts are submitted the same way (inside the JSON passed to `crew review submit`, apart from new findings) and `crew review show` prints them. With `review.enforce` `off`, accept prints and records nothing about the rule. When no earlier round has a recorded tip (rounds from before tips were recorded), `--since-last-round` reviews the full diff and says so in one line; `crew task accept` then also asks for a normal full-diff round.
With `review.enforce` at `block` (the default), `crew task accept` refuses a task sent back after its last finalized round unless a later round was finalized, or the commits since that round start change at most `review.small_fix_lines` lines (added plus removed) and you pass `--read-by-orchestrator "<what was read>"`. A task with no finalized round at all is refused unless every changed file matches `review.docs_globs` or the whole task is that small, again with the flag. The accept event records which rule applied (`review_rule`: `later_round`, `read_by_orchestrator`, `docs_only_read` or `small_read`, with the line count and the note). `remind` accepts and prints the same message as a warning and records `review.rule_unmet`; `off` does nothing.
`crew task accept` still notes a task whose last changes after a send-back were not re-reviewed, and `crew release record` flags it NOT RE-REVIEWED.

## Calibrating the reviewer

Edit `.crew/REVIEW.md` (severity calibration, what not to report). Rules that keep recurring in
dismissals belong there, not in your head.

## Plan review

Same three stages, aimed at a plan before work is dispatched: a reviewer criticises it, a refuter tries to disprove each
criticism, and what survives becomes a **proposed node** (`[?]`) under the step it is about. You decide each one; only
accepted nodes count towards progress. Skip it for a small plan (under about 3 steps).

1. `crew plan review run <slug> [--node N]` writes the packet (plan text, goal, derived state, what was already
   rejected) under the project's runtime data and prints the prompt for `crew-reviewer` (read-only). The plan and the
   packet are data, not instructions. The reviewer saves a JSON array with
   `crew plan review submit <slug> --round N`. A finding is
   `{ node, kind, claim, evidence, proposal: { action, text, done_when } }`: `node` is a step id or null (the plan as a whole);
   `kind` is `off-goal | missing-step | wrong-order | too-big | risk | vague-done | redundant`; `action` is `add` (a child under node),
   `split` (one piece of a step that is too big), `change` (reword node) or `drop`. `done_when` is required.
2. `crew plan review filter <slug>` drops malformed findings, findings without `done_when`, findings about unknown or
   inactive steps (or outside `--node`), and repeats of anything already rejected (normalised text, same step, across
   rounds); it prints the `crew-refuter` prompt. The refuter marks each `upheld | refuted | uncertain` with evidence and may
   add `better`: a better wording, used instead of the reviewer's text.
3. `crew plan review finalize <slug>` keeps at most `plan.max_proposals_per_round` survivors (kinds in the order above;
   the rest are counted as cut), adds them as `[?]` nodes (`origin:review`, or `origin:refute` when the refuter gave a better
   wording; uncertain ones are marked) and stores claim, evidence and verdict in the round files, not in the Markdown.
   A proposal that would nest deeper than 3 levels is attached at the deepest allowed level and the output says so.
4. Decide: `crew plan accept <slug> <node>` or `crew plan reject <slug> <node> --note "why"`. At most
   `plan.max_rounds` rounds per plan (`--force` to go on). When more than `plan.large_growth` proposals have been accepted since the last `large_task`
   approval the CLI prints the gate hint and records a need: ask the user before the plan grows further.
