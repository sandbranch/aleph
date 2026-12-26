# The gates

The commands that pass or fail on Aleph's own rules, built in stage CH1
(`docs/plans/code-health.md`). Each gate freezes what was already there on
the day it went in and fails on anything new. This file says what each gate
runs, where its configuration is, and how to keep it. The numbers are
CH0's baseline (`docs/code-health-audit.md`) read against what each gate
reports on its first run.

## Lint

```
pnpm lint            # eslint packages
pnpm lint:prune      # lowers eslint-suppressions.json after violations were fixed
```

- Configuration: `eslint.config.mjs` at the root. ESLint 10, flat config,
  typescript-eslint's `strictTypeChecked` and `stylisticTypeChecked` through
  the project service, then the core limits, a cherry-picked list of
  sonarjs and unicorn rules, `react-hooks`, `no-unsanitized`,
  `eslint-comments`, the vitest rules for tests, and Aleph's own rules.
- One option is tuned from the preset (2026-12-08): `restrict-template-expressions`
  allows a number in a template, since it prints its decimal text. A nullish
  value, a boolean, `any`, `never` and a regex stay banned, as each can print a
  missing value into a path, a query or a file.
- The project service reads the nearest `tsconfig.json` of each file. The
  desktop package has a program for each folder: `src` (the renderer),
  `electron` (the main process, which `tsconfig.node.json` also names),
  `e2e`, `audit`, `scripts` and `test-support`, each a small `tsconfig.json`
  beside the code that extends the package's. Those for `e2e` and `audit`
  had no program before: nothing type-checked them. Since 2026-12-03 (#1272)
  `pnpm typecheck` and the commit hook run `tsc` over both, at zero errors.
  `packages/shared/scripts` has a program as well.
- Rules for Aleph's own risks: `scripts/quality/eslint-rules` (no SQL built
  from a template or a concatenation, no `shell.openExternal` outside
  `openUrl` in `electron/main/workspace.ts`, no `dangerouslySetInnerHTML`, no
  `.prepare()` in a loop, a `catch` that rethrows, logs with `console.error`
  or `console.warn`, or carries a `why:` comment). Each is a rule of its own,
  so the suppressions count it apart.
- **Frozen.** `eslint-suppressions.json` holds every violation the gate found
  on its first run, by file and rule with a count. ESLint reports a file's
  violations of a rule once their count passes the frozen one. Fixing
  violations leaves the file's entry too high: `pnpm lint:prune` lowers it,
  and the lowered file is committed.
- **The memory the run needs.** The type-aware run reads 1,600 files in one
  process and peaks near 5 GB. `pnpm lint` raises Node's heap to 8 GB; a
  plain `eslint` run stops at the default ceiling.
- **Held by a test.** `scripts/quality/eslint-rules/aleph-rules.test.ts`
  lints seeded violations (`fixtures/`, one `// seed: <rule>` line above the
  line each rule must report) with the real config. It fails when a rule
  stops reporting, is switched off or is no longer an error. Run it with
  `pnpm test:guarded ../../scripts/quality/eslint-rules/aleph-rules.test.ts`
  in `packages/desktop`. The fixtures hold violations on purpose: leave them
  as they are, and keep a formatter off them, since a seed names the line
  below it.
- Tests and the harnesses that run the app (`e2e`, `audit`, `test-support`,
  `*.test.ts`) are exempt from the function length and complexity limits,
  from `no-console` and from the rules for SQL, `catch` and `openExternal`.
  Scripts under `scripts/` may log.

## Dead code

```
pnpm knip
```

- Configuration: `knip.json` at the root, a workspace map for the root's
  own scripts (`scripts/quality`), the desktop package (the end-to-end
  specs, the audit harness, scripts and test helpers are entries; the
  `electron-vite`, `vitest` and `playwright` plugins read the main process,
  the preload, the renderer and the tests from their own configs), the
  shared package (`soffice` is the formula oracle's binary). The phone
  engine's `entry.ts` and its `ports/*.ts` are desktop entries too
  (backlog #2033): only esbuild reaches them, from a path string in
  `scripts/phone-engine.ts` and through the aliases that put a port in place
  of `fs`, `better-sqlite3` and the other Node modules in the phone's bundle,
  so knip sees no import of them. The lint fixtures are ignored: they hold
  unused exports on purpose.
- `graphology-layout-forceatlas2` is ignored in the desktop workspace: the
  Graph audit's harness (`audit/graph`) has its own `package.json` and its
  own install, and a worker of it imports the package.
- Four more desktop dependencies are ignored, each loaded by a name knip cannot
  see (2026-12-08): `onnxruntime-node` and `@huggingface/tokenizers` are bundled
  as externals by `@aleph/embeddings` and unpacked from the asar;
  `@mozilla/readability` is read through `createRequire` in `keep-page.ts`;
  `emojibase-data` feeds the emoji build plugin.
- **Each kind of issue has a severity in `rules`.** A kind whose count is zero is
  `error`: a new finding fails the run. A kind whose count is not zero is
  `warn` and is printed, and CH3 clears it. When a kind reaches zero it is
  switched to `error` in the same commit. Counts today (2026-12-02): 2 unused
  files, 188 unused exports, 42 unused types, 5 unused dependencies, 3 unused
  devDependencies, 1 duplicate export. Every other kind is at zero and an
  error.
- **Counts in the baseline.** `docs/quality/baseline.json` holds the count of
  each kind (measure 6, `pnpm quality:baseline`). `scripts/quality/knip-gate.test.ts`
  holds three facts: the severities agree with the counts, a run of knip on the
  repo passes and finds no more of any kind than the baseline holds, and knip
  with these severities fails on a seeded error kind (a dependency nothing
  lists) and passes on a seeded warn kind (an export nothing uses). Run it with
  `pnpm test:guarded ../../scripts/quality/knip-gate.test.ts` in
  `packages/desktop`. Knip has no baseline file of its own (6.50.0): its
  `--max-issues` counts all kinds together, so a count for each kind is kept
  here, and the ratchet fails when a regenerated baseline holds a higher one (The ratchet, below).
- **The commit hook makes the same comparison** (`scripts/quality/hooks/knip-check.mjs`, since 2026-12-03, backlog #1258): knip's live count of each kind against the baseline, any kind above it fails the commit. Knip's own exit code passes a rise in a `warn` kind, which let two unused exports through every hook on 2026-12-02.
- A dependency knip calls unused may be loaded by a name it cannot see (a
  worker's `import()`, a binary a script runs). Check before removing one.

## Architecture

```
pnpm depcruise       # depcruise packages --ignore-known
```

- Configuration: `.dependency-cruiser.cjs` at the root. Rules, each an
  error: **rule 1 and 2, the desktop package.** The renderer (`src`) and the
  main process (`electron`) import each other never (the preload bridge is the
  one door), the preload imports no main-process file and no renderer file,
  a component imports no data service (`src/services`) and no `lib/ipc.ts`, a
  hook imports no component, the renderer data service imports no component
  and no hook, and the main process's services import nothing from the IPC
  registry. **Rule 2, the server:** a router never imports the database
  folder, a service never imports a router. **Rule 3 and the package
  direction `shared <- org <- desktop and api`:** shared imports no package, org
  imports shared alone, embeddings imports no app package, the server and the
  client never import each other. Shipped code never
  imports a test or a test helper, and an import cycle is a violation.
- Only shipped files answer to the layering: tests, the harnesses (`e2e`,
  `audit`, `test-support`) and the helpers they share may reach across it.
- **Frozen.** `.dependency-cruiser-known-violations.json` lists the 251
  breaches the gate found on its first run (162 cycle edges, 71 components
  importing the data service, 12 components importing the IPC bridge, 6 hooks
  importing a component). `--ignore-known` hides them and fails on any other.
  Delete an entry when its import goes: `pnpm depcruise --no-ignore-known`
  shows what is still listed. The baseline runs without `--ignore-known`,
  so its counts include them.
- **Held by a test.** `scripts/quality/depcruise-gate.test.ts` cruises a small
  project written for the test, with one breach of every rule and one cycle,
  and holds that the repo's config reports each on the file it was seeded
  in, reports nothing on the imports the layering allows, and fails the run. It also holds that the
  repo passes with the known violations ignored, and that the known list
  holds no more of a rule than the baseline counts. Run it with
  `pnpm test:guarded ../../scripts/quality/depcruise-gate.test.ts` in
  `packages/desktop`.

## Duplication

```
pnpm jscpd           # jscpd --baseline .jscpd-baseline.json --fail-on-new-clones
```

- Configuration: `.jscpd.json` at the root. TypeScript and TSX under
  `packages`, 50 tokens and 5 lines at least. Tests, the harnesses
  (`e2e`, `audit`, `test-support`, `test`), fixtures, declaration files and
  the generated icon file (`fluent-icons.ts`) are ignored. jscpd resolves the
  config's `path` from the config's own folder.
- **Two limits, both from today's tree.** The threshold is today's
  duplication, 0.72% of source lines (1,236 of 172,133, 116 clones): the run
  fails above it. `.jscpd-baseline.json` lists the 57 fingerprints of today's
  clones: the run also fails on a clone with a fingerprint it does not hold,
  so a new clone fails while the percentage still sits under the threshold
  (the threshold alone leaves room as clean code is added). `jscpd --baseline
  .jscpd-baseline.json --update-baseline` drops the entries of clones that
  have gone; commit it with the change that removed them. A threshold that has
  fallen is lowered by hand, in a commit of its own; the ratchet fails when it rises (below).
- **Tuning.** `--min-tokens` was compared on the baseline run (2026-12-02):
  40 tokens finds 190 clones (1.09%), 50 finds 116 (0.72%), 70 finds 41 (0.33%),
  100 finds 13 (0.15%). Of the 116 at 50, 65 are 5 to 9 lines: the size of a
  helper written again, which the gate is for. At 70 those are gone; at 40
  the extra 77 are mostly slices of functions already counted. So 50, which
  is also what CH0 measured.
- The run takes 0.2 s.
- **Held by a test.** `scripts/quality/jscpd-gate.test.ts`: the repo passes, a
  file copied whole fails the threshold and the baseline, the same copy among
  tests, generated files and fixtures raises nothing, and the fingerprint
  count matches the baseline's count of source clones. Run it with
  `pnpm test:guarded ../../scripts/quality/jscpd-gate.test.ts` in
  `packages/desktop`.

## The ratchet

```
pnpm check:ratchet                      # the working tree against HEAD
pnpm check:ratchet --staged             # the staged files against HEAD
pnpm check:ratchet --message-file <f>   # as --staged, and the commit-message rule on the text in <f>
pnpm check:ratchet --skip-rises         # the counters and the file sizes alone
pnpm check:ratchet --only <files...>    # answers for those files alone (the Stop gate passes one session's edited files)
pnpm check:ratchet --tighten            # lowers the ceilings to what the tree holds (never raises one)
pnpm check:ratchet --scoreboard         # prints the numbers and writes nothing
```

The command is `scripts/quality/ratchet.ts`, the rules are functions of data in
`scripts/quality/ratchet-lib.ts`, and `scripts/quality/ratchet.test.ts` holds
each one, and runs the command in a throwaway repository where each rule is
seen to fail on a seeded violation. It reads the working tree with the
TypeScript API (about 2 s for 1,600 files). Four checks, each failing the run
(exit 1; exit 2 when the command could not run):

1. **Counters.** `as any`, `as unknown as`, `<any>`, `@ts-ignore`,
   `@ts-nocheck`, `eslint-disable`, an `eslint-disable` or `@ts-` directive with
   no reason written, skipped and focused tests, TODO and FIXME are counted in
   every file under `packages/` (new files that git has not seen yet included)
   by package and kind (source, test, tooling), and compared with the ceilings in
   `docs/quality/ratchet.json`. A package and kind the file does not list has a
   ceiling of zero. `@ts-expect-error` is not counted: it is the form the lint
   rules ask for.
2. **File sizes.** Each file over the limit of 1,000 lines has a ceiling in
   `docs/quality/file-size-ceilings.json`, its length on the day it went in
   (35 files, 2026-12-02). A file may not pass its ceiling, and a file with no
   ceiling may not pass the limit. This closes the gap the lint gate leaves:
   ESLint freezes a file's `max-lines` at a count of one, so a frozen file can
   still grow there. Lines are counted as `max-lines` counts them.
3. **Against the last commit.** The numbers each gate keeps in a committed file
   are compared with HEAD's copy of the same file: none may rise.
   `docs/quality/baseline.json` (twenty debts: files and functions over their
   sizes, complexity, type coverage, the counters, lint violations by rule,
   clones, dead-code findings by kind, architecture violations by rule, cycles,
   install scripts, semgrep findings by severity, skips, focused tests, TODO and
   FIXME), the ratchet's own two files, `eslint-suppressions.json`, the
   duplication threshold and the clone list, the architecture's known
   violations, knip's severities, `.gitleaksignore`, and the two lists of the supply
   chain below (an advisory or a dependency newly excused). A file HEAD does not
   hold has nothing to rise from. The suppressions follow the rule of the plan's
   CH3: a rule's total may not rise anywhere, and a file that stood in the last
   commit may not gain violations of a rule it did not have. A file new to the
   commit may hold violations, as long as no rule's total rose, so a split of
   a large file keeps its count.
4. **The marker.** A commit that raises a number starts with `ratchet:` (or
   `ratchet(area):`). With `--message-file` (the commit-msg hook) a rise passes
   when the message starts so and the command lists each one; without the marker
   the commit is refused. Without a message (a run at `Stop`, by hand) any rise
   against HEAD fails, since only a commit can carry the marker.

**Keeping a gain.** A number that fell leaves its ceiling too high, and the next
commit could spend the difference. `pnpm check:ratchet --tighten` lowers every
ceiling to what the tree holds, drops a file that went under the limit, and
never raises one. Run it after work that removed a counted thing and commit the
two files. ESLint's suppressions have `pnpm lint:prune` for the same, and the
baseline is rewritten by `pnpm quality:baseline` (it needs the tools outside the
repo, about 90 s).

**What it leaves out.** A violation can move inside its file with no count
changing (the plan accepts this). The counters read the working tree, so a
partly staged file is counted whole. A file with a ceiling that is renamed or split
needs its ceiling moved to the new name, which the check reads as a raise: that
commit starts with `ratchet:`.

## The commit hook

```
pnpm hooks:install     # lefthook install: writes the git hooks (pnpm install does it too)
pnpm format:fix <files>   # prettier --write on the files named
```

`lefthook.yml` at the root. `pnpm install` runs lefthook's postinstall, which
writes `pre-commit` and `commit-msg` into `.git/hooks`. A git worktree shares
that folder, so the hooks stand for every checkout of the repo that holds a
`lefthook.yml` and the packages' `node_modules`.

**On a commit** (`pre-commit`), these jobs run side by side, each only when the
staged files include one it reads:

| Job | What it runs | Files |
| --- | --- | --- |
| `eslint` | `scripts/quality/hooks/lint-files.mjs`: ESLint with `--pass-on-unpruned-suppressions` on the staged TypeScript files | `packages/**/*.{ts,tsx}` |
| `prettier` | `scripts/quality/hooks/format-check.mjs`: see Formatting below | `*.{ts,tsx,mjs}` |
| `typecheck` | `scripts/quality/hooks/typecheck-changed.mjs`: `tsc --noEmit` for each program a staged file is in (desktop's renderer, main process, `e2e` and `audit`, org, shared, api, embeddings, identity, export); a change in shared or org also checks desktop and api, and a change in identity or export checks desktop's main process | `packages/**/*.{ts,tsx}` |
| `knip` | `hooks/knip-check.mjs`: knip whole, its counts against the baseline | TypeScript, any `package.json`, `knip.json` |
| `depcruise` | `pnpm exec depcruise packages --ignore-known`, the whole repo | TypeScript and the two architecture files |
| `jscpd` | `pnpm exec jscpd --baseline .jscpd-baseline.json --fail-on-new-clones`, the whole repo (0.6 s; a clone's other half sits in a file the commit did not touch, so a changed-files run would miss it) | TypeScript and the two duplication files |
| `dependencies` | `pnpm check:dependencies`: the notes on dependencies and the lockfile's hosts and hashes (Supply chain, below), 0.3 s | any `package.json`, the lockfile, the notes |
| `style-tests` | `pnpm --dir packages/desktop test:guarded src/styles`: the style tests, which read the stylesheets from disk (test audit RB3; 2 s) | a stylesheet under `packages/desktop/src` |
| `gitleaks` | `scripts/quality/hooks/gitleaks.mjs --staged`: a secrets scan of the staged changes | every commit |
| `ratchet` | `pnpm check:ratchet --staged --skip-rises`: the counters and the file sizes | every commit |

**On the message** (`commit-msg`): `pnpm check:ratchet --message-file {1}`. A
number that rose since HEAD passes only when the message starts with
`ratchet:`. The message is not known at `pre-commit`, which is why the rises are
judged here.

**The budget is 30 seconds, and the hook uses 4 to 17.** Measured 2026-12-02 on
the tree of the commit that added it, under the measuring lock, the jobs of a
commit of 1, 5, 20, 50, 100 and 200 staged TypeScript files: 4.4, 6.8, 11.0,
12.6, 15.1 and 16.8 s wall time. The longest job is ESLint on the changed files
(2.4 s for one file, 10.2 s for a hundred in a run of its own), then the type
check (4 to 7 s). What does not fit is the whole lint (43.7 s cold), which
runs at Stop and in `pnpm lint`, and the tests, which no hook runs.

**Formatting.** The code was not written with Prettier: with `.prettierrc.json`
(no semicolons, single quotes, 160 columns, trailing commas, parenthesised arrow
parameters, the best of the settings tried) 514 of 1,599 TypeScript files
already match it, and no setting reaches half. So `format-check.mjs` rewrites
nothing and judges each file by its own history: a file that does not match
Prettier's output now, and did not at HEAD, is left as it is; a file that
matched at HEAD, or that HEAD does not hold, must match. A new file is
formatted from the start, and a formatted file stays so. The failure names the
fix, `pnpm exec prettier --write <file>`, which a session runs on a file it
wrote and never on one it did not. `.prettierignore` leaves out the lint
fixtures (a seed names the line below it), the generated icon file and the
lockfile.

**Secrets.** gitleaks is a Go binary that no npm package ships: `brew install
gitleaks`, or a directory named by `QUALITY_TOOLS` with `bin/gitleaks` in it.
A machine without it prints a warning and the job passes, so a missing tool
never stops a commit it cannot check. The cloud's `cloud-build.sh` installs it and osv-scanner at pinned versions
(`docs/testing.md`, In the cloud). `.gitleaksignore` holds the seven
findings of a scan of the whole history (2026-12-02), each a keyboard shortcut
or a checksum the `generic-api-key` rule took for a key
(`docs/quality/security-findings.md`). The ratchet fails on a line added to it
without a `ratchet:` commit.

**Skipping.** `git commit --no-verify` and `LEFTHOOK=0` skip every job. A person
may use either, in their own terminal; a Claude Code session may not (the
Claude Code hooks refuse them there).

**Held by a test.** `scripts/quality/hooks.test.ts` runs the scripts in
throwaway repositories (the format rule's four cases, a seeded token refused and
a machine without gitleaks passing, nothing to check for files no job covers)
and names each job of `lefthook.yml`. `ratchet.test.ts` holds the
message rule. Run both with `pnpm test:guarded
../../scripts/quality/hooks.test.ts ../../scripts/quality/ratchet.test.ts` in
`packages/desktop`. A seeded violation of each job was also staged in a working
tree and the hook run on it (the commit message of this step lists them).

## The Claude Code hooks

`.claude/settings.json` is committed, with the scripts it runs in
`.claude/hooks/` (`.gitignore` ignores the rest of `.claude/`: local settings,
scratch and worktrees). Three events, checked on 2026-12-02 against the hooks
reference of code.claude.com (the research and the plan had written them from
memory; the names held, and what differed is below).

| Event | Matcher | Script | What it does |
| --- | --- | --- | --- |
| `PreToolUse` | `Edit\|Write\|MultiEdit\|NotebookEdit\|Bash` | `pre-tool-use.mjs` | refuses what would loosen a gate |
| `PostToolUse` | `Edit\|Write\|MultiEdit` | `post-edit.mjs` | ESLint, the Prettier check and the size ceiling on the file just written; adds the file's path to the session's list of edited files (since 2026-12-07, for the Stop gate) |
| `SessionStart`, `UserPromptSubmit`, `PreToolUse` (Bash, only a `git push`), `PostToolUse` (every tool, at most every 45 s) | `startup\|resume\|clear\|compact` for the first, none or `Bash` or `*` for the rest | `session-board.mjs` | not a gate: puts the session board's open notes in front of the session, all of them at its start and the new or changed ones after, plus the latest unit-test run on main when it is red, at a session's start and at a prompt when it changed (since 2026-12-06, so the board's read-before-each-task rule no longer depends on a session remembering it), and the Inbox's rows the session has not seen. Those come from a copy every session shares, `inbox.json` in its state folder, which a background run of the script refreshes when it is older than 30 seconds, one run at a time. The hook never waits on the read, which loads the workspace in 6 to 10 s on a busy Mac (since 2026-12-24) |
| `Stop` | none | `stop-gate.mjs` | the ratchet (with `--only` the files this session edited, since 2026-12-07: their sizes against their ceilings, and the counter rows they raised against HEAD, so another session's file or counter rise is left to that session; and with `--skip-rises`, since 2026-12-06: a rise is judged at the commit, by its message, and an uncommitted one in a shared tree stopped sessions that had not made it) and the commit hook's checks on the files this session edited that changed since HEAD (since 2026-12-07; a session that edited none through the tools holds nothing); keeps the session going until they pass |

**The per-session list (since 2026-12-07).** `post-edit.mjs` appends each edited
path, relative to the repository, to `aleph-stop-edited-<key>.txt` in the state
folder of the Stop gate (`ALEPH_STOP_STATE_DIR`, the system's temporary folder
by default). The key is the first 16 characters of the SHA-1 of the session id
and the repository folder, the key of the gate's own state file, and both come
from `.claude/hooks/io.mjs`. The Stop gate intersects the files changed since
HEAD with that list and runs its checks on the result. Another session's
uncommitted work in the same tree no longer fails this session's Stop.
A sub-agent's edits (the hook payload carries `agent_id`) stay out of the list: the
session that briefed it does not answer for them, and the agent's own checks do.

**The contract, as the reference states it.** A hook is `{"type": "command",
"command": …, "timeout": <seconds>}` inside a matcher group; a matcher of letters,
digits, `_`, `|` and spaces is an exact tool name or a list of names, and
anything else is a regular expression. `$CLAUDE_PROJECT_DIR` is the folder the
session started in. The input is one JSON object on stdin with `session_id`,
`cwd`, `hook_event_name`, and for the tool events `tool_name`, `tool_input`
(`file_path` is absolute for Edit and Write; `command` for Bash) and, after a
tool, `tool_response`; `Stop` adds `stop_hook_active` and
`last_assistant_message`. Exit 0 is success and reads a JSON object on stdout;
exit 2 blocks (a `PreToolUse` call is refused with stderr as the reason; on
`Stop` the session continues with stderr as the reason; on `PostToolUse` the tool
has run and stderr goes to the model); any other exit is a notice to the person
and the action goes on. `PreToolUse` denies with
`hookSpecificOutput.permissionDecision: "deny"` and
`permissionDecisionReason` (the reason is shown to the model); `Stop` blocks
with `{"decision": "block", "reason": …}`. The default timeout of a command is
600 s. Differences from the research's notes:

- `Stop` does not run for a subagent: `SubagentStop` is its own event. The
  backlog's executors are subagents, so the Stop gate does not bind them; the
  `PreToolUse` and `PostToolUse` hooks do (they run for a subagent's tool calls).
- After eight continuations in a row Claude Code ends the turn by itself
  (`CLAUDE_CODE_STOP_HOOK_BLOCK_CAP` changes the number).
- A hook in a project's settings file runs only after the person accepts the
  folder's trust dialog, and always in a `-p` or SDK session, which treats the
  folder as trusted.
- `PostToolUse` exit 2 is the documented way to hand findings to the model.

**`PreToolUse`: what a session may not do.** The rules are in
`.claude/hooks/gate-lib.mjs`.

- Edit or write a protected file: the configurations of the gates
  (`eslint.config.mjs`, `knip.json`, `.dependency-cruiser.cjs`, `.jscpd.json`,
  `.prettierrc.json`, `.prettierignore`, `lefthook.yml`, `.gitleaksignore`), what they
  freeze (`eslint-suppressions.json`, `.dependency-cruiser-known-violations.json`,
  `.jscpd-baseline.json`), the numbers (`docs/quality/baseline.json`,
  `ratchet.json`, `file-size-ceilings.json`, `advisories-known.json`,
  `dependencies-known.json`, `packages/desktop/audit/budgets.json`), the ratchet
  and the supply-chain checks (`scripts/quality/ratchet.ts`, `ratchet-lib.ts`,
  `supply-chain-lib.ts`, `audit-deps.ts`, `check-dependencies.ts`), and the folders
  `scripts/quality/eslint-rules/`, `scripts/quality/hooks/`, `.claude/hooks/`,
  `.github/workflows/` and `.git/hooks/`, and any `settings.json` or
  `settings.local.json` of a `.claude` folder, the person's own included, since the
  override variable could be set in one. The tools that write numbers stay open:
  `pnpm quality:baseline`, `pnpm check:ratchet --tighten`, `pnpm lint:prune`,
  `pnpm audit:deps --tighten` and `pnpm test:budgets --set` write their files
  themselves and may lower them.
- Run a shell command that skips the commit hooks (`--no-verify`, `git commit -n`,
  `LEFTHOOK=0`, `HUSKY=0`, `LEFTHOOK_EXCLUDE`, `git -c core.hooksPath=…`,
  `git config core.hooksPath`, `lefthook uninstall`), freezes new violations
  (`eslint --suppress-all`, `--suppress-rule`), writes a protected file (a
  redirect, `tee`, `sed -i`, `perl -i`, `mv`, `cp`, `rm`, `git checkout <rev> --
  <file>`, `git restore` and the like, read by words and quotes), or makes a
  commit whose message starts with `ratchet:`. A command is split into words
  the way a session writes one; an interpreter that writes a file
  (`node -e`, a script) is out of its reach, and the ratchet and the commit hook
  are the backstop.

**The override.** A change to a protected file goes through the user, who
delegated the routine ones on 2026-12-07: the gates session (started with the
override) makes these changes (moved code on known edges, a count
that stays or falls, a ceiling raise equal to the import lines a repoint adds) and the `ratchet:` commit for
them, and a sub-agent hands such a change to it, because the permission check
refuses a sub-agent's write to a gate file. Anything that worsens the code
still goes to the user. The user
allows it for one session by starting Claude Code with
`ALEPH_GATES_OVERRIDE=<reason> claude` (the variable is read from the
environment Claude Code started with, so a session cannot set it: a command's
own `export` reaches only that command, and the settings files are protected).
With it set, protected files may be edited and a `ratchet:` commit made. It
never lets the commit hooks be skipped: `--no-verify` and `LEFTHOOK=0` are
refused whatever the variable says, and a person who needs either runs the git
command in their own terminal. A raise of a number the ratchet holds is a
commit that starts with `ratchet:`, made after the user said so.

**Reaching the gates session.** A session the hooks refuse hands the change to
the gates session, with the diff and the reason. The gates session keeps a
`working` note open on the board while it runs, which gives the name it runs
under (Gates, since 2026-12-26), and `SendMessage` reaches it by that name.
The refusal of a protected file and of a `ratchet:` commit both say so
(`gate-lib.mjs`), so a refused session finds it without asking the user. When
no gates session is running, the refused session tells the user, who starts one.

**What reaches the user** (the user's word, 2026-12-23). The user's approval is
needed only for a change that weakens a protection. The gates session decides
every other change to a protected file itself, whoever asks for it: it reads
the diff in full, without the asking session's explanation, and commits it
when it finds that the change weakens nothing, saying why in the commit
message. A change weakens a protection when it does any of these:

- in a workflow, changes a trigger, a permission, the use of a secret, or a
  step that runs a contributor's code;
- loosens a lint rule, a suppression, a check or a hook, or widens what the
  hooks allow;
- raises a ceiling, a baseline or a number the ratchet holds, beyond the
  routine cases above.

Such a change goes to the user with a brief that names what it weakens. The
reason: the user can't check a gate change on their
own, so an approval asked for every change becomes a formality, and the one
change that matters gets the same quick yes. Two changes of 2026-12-23 show
the line. The PR checks workflow (5e42f0f50) runs a contributor's code, so it
went to the user. The Mac check's icon flag (e22ee38b9) weakens nothing, and
under this rule the gates session commits it alone. The rule changes no
mechanism: a write to a protected file still needs the override, so the gates
session runs with it.

A new test step or job in a pull-request workflow that already runs
contributors' code is the gates session's to decide, as long as the workflow
keeps its trigger, its permissions and its secrets (the user's word,
2026-12-25). Such a step gives a contributor's code no reach that the
workflow's other steps don't already give it. A new workflow, and a change to
a trigger, a permission or a secret, still go to the user. The unit
workflow's `instance-image` job (N3, 4e7f5ba02) was the last of these steps to
go to the user, and his yes of the same day drew this line.

**`PostToolUse`: what remains.** After an edit to a TypeScript file under
`packages/`, ESLint (the frozen violations stay silent) and the Prettier check
run on that file, and the file's length is held against its ceiling. A clean
file prints nothing. Findings come back with exit 2 and the model reads them as
the tool's result. The hook rewrites nothing: a file changed under the
session makes its next edit fail. It took 1.5 to 3.3 s on a file of 1,800 lines
and on two small ones (2026-12-02), and is cut off after 45 s with a notice.

**`Stop`: the gate.** When a session is about to end, the hook finds the files
the working tree changed since HEAD (new ones included) and runs, side by side,
the jobs of `lefthook.yml` under the same names (the ESLint, Prettier, type-check
scripts on the changed files; knip, dependency-cruiser and jscpd whole, only when
the repo has their configuration; `gitleaks.mjs --working`) and `pnpm
check:ratchet` against HEAD, so a number loosened and not committed fails it. On
a failure it returns `{"decision": "block", "reason": …}` with each failing
check's output, and the session goes on to fix it. It lets a session end, and
says so in a `systemMessage`, when:

1. the budget of 50 s runs out (a check is cut off and named as not run; the
   hook's own `timeout` is 75 s);
2. a check cannot run (a tool is not installed, the ratchet's files are missing);
3. the hook itself fails (an exception, an unwritable state folder);
4. the same failure came back three times in a row (`ALEPH_STOP_MAX_TRIES`): the
   session ends with it still failing, and the message says which checks.

A tree that passed and has not changed since (the state is a hash of HEAD and of
each changed file's size and time, kept in the temp folder by session) is not
checked again, so a session that ends a turn on an unchanged tree pays nothing.
A real run against a seeded violation (an `any`, an `as unknown as` and an
unformatted new file in `packages/org/src`) took 6.0 s and returned the three
findings as the reason.

**Held by a test.** `scripts/quality/claude-hooks.test.ts` runs each script with
the JSON Claude Code sends: the settings file's wiring, a denial for each protected
file and for 26 shell commands, 19 more that must pass, the override and what it
does not open, the `PostToolUse` findings (a seeded `any`, an unformatted new
file, a file over its ceiling, a cut-off run), and the `Stop` gate in a throwaway
repository (a seeded violation blocks and names its check, a loosening that is
not committed blocks, a clean tree passes, the third repeat, the budget, and a
failing hook each let the session end). Run it with `pnpm test:guarded
../../scripts/quality/claude-hooks.test.ts` in `packages/desktop`.

## Supply chain

```
pnpm check:dependencies    # the notes on dependencies, and the lockfile's hosts and hashes (0.3 s)
pnpm audit:deps            # pnpm audit against the list of known advisories (4.6 s, needs the network)
pnpm audit:osv             # osv-scanner against its list (2.2 s, needs the network and the binary)
```

The rules are functions of data in `scripts/quality/supply-chain-lib.ts`, the
commands are `check-dependencies.ts` and `audit-deps.ts`, and
`scripts/quality/supply-chain.test.ts` holds each rule with made-up input and
runs `check-dependencies` in a throwaway repository.

**A new dependency gets a line.** `pnpm check:dependencies` fails when a
`package.json` declares a dependency with no line in `docs/dependencies.md`
(unless it is on the frozen list of what each package held when the notes began,
`docs/quality/dependencies-known.json`, 80 names written on 2026-12-02); when a
line has no reason (25 characters at least), no word on its install script, or
a version that is not the declared one; when a line names a dependency nothing
declares any more; and when a line says `none` for a package whose installed copy
runs a script at install (read from its `package.json` in `node_modules`, where
the package is installed). A line says what the package is, where it sits, why
it earns its place, and whether it has an install script: the three things worth
a look in a new name are a name new to the registry, a lookalike of a known one
and an install script. The commit hook runs it (the `dependencies` job). A name
added to the frozen list is a commit that starts with `ratchet:`.

**The lockfile.** The same command reads `pnpm-lock.yaml`: every package has a
sha512 hash, a package that names a tarball names one at `registry.npmjs.org`
over https, none is fetched from git or a folder, and no direct dependency
points outside the registry (1,273 packages, all pass). This is lockfile-lint's
job, written for pnpm: lockfile-lint 5.1.1 reads npm and yarn lockfiles and has
no parser for pnpm's (`Unable to find relevant lockfile parser for type "pnpm"`),
so it is not a dependency.

**Known vulnerabilities.** `pnpm audit:deps` and `pnpm audit:osv` run a tool over
the lockfile and compare the advisories it reports with
`docs/quality/advisories-known.json`, the ones reported the day the gate went in
(2026-12-02): 95 from `pnpm audit` and 86 from osv-scanner 2.7.1. A new advisory
fails the run (exit 1), and the fix is the upgrade of what carries it. An
advisory the tool no longer reports is named, and `--tighten` takes it off the
list. A tool or a network that cannot be reached is exit 2, which is no pass.
Neither runs in the commit hook: the advisory service moves on its own, so a
commit would fail for a day's news. They run on demand and at a stage's end.
The ratchet fails on an id added to the list without a `ratchet:` commit.

The two tools see different things: `pnpm audit` reads the npm registry's
advisories, osv-scanner reads OSV.dev's, which include Electron's own (four on
the shipped 44.3.0 on 2026-12-02: a high one on certificate handling, a
moderate one on pointer-lock permissions, and two low ones on the GPU's frame
geometry), which `pnpm audit` does not list.
Of the 95 advisories `pnpm audit` reports, 14 are in production dependencies
(1 critical, 6 high, 5 moderate and 2 low) and none of those is in the desktop
app, as CH0 found; 17 appeared after CH0's baseline of 2026-12-01 (all in `tar`,
under electron-builder, a development tool), which is why the list starts from
the day of the gate and not from the baseline.
osv-scanner is not an npm package: `brew install osv-scanner`, or its binary under
`bin/` in the directory `QUALITY_TOOLS` names.

## The packaged app

`packages/desktop/e2e/packaged-app.spec.ts` reads what the build the user runs
holds, in four tests (6 s with the build), run like any spec against a build
kept in the scratchpad (`docs/testing.md`, The user's Aleph):

1. every window runs with Node integration off, context isolation and the sandbox
   on, web security on, no webview tag and no insecure content;
2. the page has no `require`, `module`, `process`, `ipcRenderer`, `global` or
   `Buffer`;
3. the page's Content-Security-Policy: `default-src` and `script-src` are
   `'self'` alone, `object-src`, `base-uri` and `form-action` are `'none'`, no
   directive names a wildcard, an `http:` source, `'unsafe-eval'`, or
   (outside `style-src`) `'unsafe-inline'`, `frame-src` names the two video
   hosts, and `connect-src` names no source beyond the three it needs, with no
   websocket (security finding S8);
4. the app loads from its `app.asar`, and each fuse of the binary (read back with
   `@electron/fuses`) is in the state the app wants or in the state it held on
   2026-12-02, so none is weaker than it was. Today seven of the eight fuses are at
   the weaker state (security finding S4: `RunAsNode`, `EnableNodeOptionsEnvironmentVariable`,
   `EnableNodeCliInspectArguments` and `GrantFileProtocolExtraPrivileges` on,
   `EnableCookieEncryption`, `EnableEmbeddedAsarIntegrityValidation` and
   `OnlyLoadAppFromAsar` off) and the run prints which. When the fix of S4 turns one, the spec fails once, naming it:
   its `today` is set to its `wanted` state in the same commit, and the fuse
   cannot go back. A fuse the library does not know (the build's wire has a ninth)
   is not read.

A seeded violation of each was run on a copy of the build: a fuse turned on that
the app wants off passed the table's check and failed once the table was set as it
will read after S4, and a fuse turned to the wanted state failed with the
instruction to record it. Not in this spec: the Developer ID and the hardened
runtime (R1), and the navigation guard (`foreign-pages.spec.ts` holds S1).

## Finding what exists

```
pnpm find-similar debounce                      # by name: words of a function's name, any case
pnpm find-similar "(path: string): string"      # by signature: the same parameter and return types
pnpm find-similar --like packages/org/src/merge.ts:drawerId   # built like this one
pnpm find-similar --duplicates                  # every body standing in more than one place
```

This is a search, not a gate: it passes and fails nothing. A session cannot hold
files of 3,000 lines, so it writes a helper that is already there, and the
duplication gate cannot see it when the copy has other names. It reads the
functions each `.ts` and `.tsx` file under `packages/` declares at its top level
(the tests left out unless `--tests` is given), tracked or new, and takes about
two seconds. Nothing is cached, so it cannot go stale.

- Each function is kept with its name, its signature as types alone and two
  hashes of its body. The first renames the function's own name, its parameters,
  its variables and its type parameters to numbers: the same function under other
  names has the same hash. The second blanks every name and literal: a body built
  the same way with other values has the same hash. A body under 30 tokens is too
  small to count (`--min-size`).
- Its first run (2026-12-02) found nine bodies standing in more than one place,
  among them `headingLevel` in three files of `@aleph/org`, `calendarOrder` and
  `dateOrder` (the same body under two names, in `calendar-blocks.ts` and
  `trash.ts`) and `parseGeo` in `place-pins.ts` and `places.ts`. They are the
  cleanup's first list of merges (CH3 step 3).
- **The repo map** (`pnpm repo-map`, `docs/repo-map.md`, since 2026-12-08). The top
  exported symbols of each area (shared 50, org 40, desktop renderer 60, desktop
  main process 60, api and embeddings 15 each), ranked by the number of
  source files that import them, tests left out, through barrels too. It is read
  with the TypeScript parser, with no type checker, so it takes about 2 s and gives
  the same bytes on an unchanged tree. It is at most 30,000 bytes, about 7,500
  tokens. `pnpm repo-map --staged` reads the git index and is what the commit hook
  runs, so another session's uncommitted files never enter a commit's map;
  `--check` fails when the file is stale and writes nothing. A symbol used only as
  a default import or a dynamic `import()` shows fewer files, and `.astro` files
  are not read. `pnpm find-similar` answers signatures. Held by
  `scripts/quality/repo-map.test.ts`.
- **A README in each code folder** (`pnpm check:readmes`, since 2026-12-08). A
  folder under a package's `src` or under `packages/desktop/electron/main` that
  holds a source file (`.ts`, `.tsx`, `.astro`, `.mjs`; tests, declaration files,
  generated files, corpus and fixtures do not count) holds a README of five lines:
  its heading, a blank line, then `Purpose:`, `Exports:` and `Must not import:`.
  The third line names folders or workspace packages in backticks, or `none.`.
  `docs/quality/readme-rules.json` is generated from those lines
  (`pnpm check:readmes --write`); dependency-cruiser turns each entry into a
  forbidden import for the folder and its sub-folders. A folder with none, a
  malformed one, a target that does not exist and a stale rules file each fail the
  check. Held by `scripts/quality/check-readmes.test.ts`.
- **Codebase-Memory's command line.** The code graph is a local binary that company
  policy lets Claude run from Bash and refuses as an MCP server. Use it before a
  split or a move, to ask who calls a function. `CBM_CACHE_DIR` defaults to
  `~/.cache/codebase-memory-mcp`; `B=~/.local/share/codebase-memory-mcp/codebase-memory-mcp`.
  `$B cli --quiet index_repository '{"repo_path":"<absolute path to the repo>"}'`
  takes about 6 s (run it again when the tree changed).
  `$B cli --quiet trace_path '{"project":"<the repo path with each / replaced by - and the leading one dropped>","function_name":"<qualified name>","direction":"inbound","depth":1}'`
  lists callers; an ambiguous name returns suggestions, so give the qualified one.
  `$B cli --quiet get_architecture '{"project":"…","aspects":["cycles"]}'` shows
  cycles. The tools below were each run on 2026-12-09 (`project` is the same
  hyphenated name, `list_projects` prints it):
  - `search_code {"project","pattern"}`: grep ranked by the graph. Each hit is the
    function around it, with its caller and callee counts. Use it before writing a
    helper, beside `pnpm find-similar`, and to find every use of a name.
  - `search_graph {"project","label"}`: nodes by label (Function, Method, Route,
    Channel, Type…) or name. The graph holds 20 labels and 27 edge types:
    CALLS, USAGE, IMPORTS, WRITES (who writes a table or a field), TESTS_FILE (the
    tests that cover a file), FILE_CHANGES_WITH (files that change together in git),
    SIMILAR_TO and SEMANTICALLY_RELATED (near copies), MENTIONS (docs that name code).
  - `detect_changes {"project"}`: from the uncommitted diff and the commits ahead
    of `origin/main`, the symbols changed and everything that reaches them. Run it
    before a commit that edits shared code, to see what the change touches, and name
    the tests to run from it. The output is large: ask for less with its limits.
  - `get_code_snippet {"project","qualified_name"}`: one function's source with its
    edges, without opening the file.
  - `query_graph {"project","query"}`: Cypher over the graph, for a question the
    tools above do not answer (its dialect is partial: read an error as a syntax
    hint and simplify).
  - `get_graph_schema {"project"}`: the labels and edge types, with counts.
  - `get_architecture {"project","aspects":[…]}`: cycles and the layout.
  Reach for it before a change to a shared function (who calls it, who writes the
  field), before a rename or a move, when planning a step that edits many files,
  when picking which tests to run, and when an item says "find where". A planner or
  an executor's brief names it for these. It reads syntax only, so links through re-exports can be missed, and it
  leaves the test files out: grep them (`grep -rn "<name>" packages --include='*.test.ts*'`).
  A cloud session has no binary: it uses the repo map, `pnpm find-similar` and grep.
- **The scoreboard and the reminder** (Claude Code hooks, since 2026-12-08).
  `.claude/hooks/session-scoreboard.mjs` runs `pnpm check:ratchet --scoreboard` at
  `SessionStart` (about 2.3 s) and puts the table in the session.
  `.claude/hooks/new-file-reminder.mjs` runs before a `Write` that creates a `.ts`
  or `.tsx` file in a `lib/`, `utils/` or `services/` folder under `packages/` and
  tells the session to search first. It never refuses, and a file made through a
  shell command is out of its reach. Both are silent when they cannot run. The
  commit hook runs two more jobs for this stage: `readmes` (`pnpm check:readmes`)
  and `repo-map` (`pnpm repo-map --staged`, which stages the map). Held by
  `scripts/quality/context-hooks.test.ts`.
- **The start budget** (since 2026-12-13, `docs/plans/lighter-process.md`, items 6
  and 11). `CLAUDE.md` stays at 200 lines or fewer, and what a session reads at its
  start, `CLAUDE.md` with what the SessionStart hooks print, at 12,000 tokens or
  fewer (four characters a token). `pnpm check:start` runs the hooks and prints the
  count; `scripts/quality/start-budget.test.ts` holds the lines, and the tokens
  with an allowance of 3,000 for the hooks. A rule joins `CLAUDE.md` only with the
  check that holds it, or a line saying why none can be written. The scoreboard
  hook (`session-scoreboard.mjs`) prints CLAUDE.md's lines and tokens at each start
  (the whole count runs every start hook, the scoreboard among them, so it stays in
  `pnpm check:start`), and a `start` job in `lefthook.yml` runs `pnpm check:start`
  on a change to `CLAUDE.md` (backlog #1606).
- **Work in progress reaches GitHub** (a Claude Code hook, since 2026-12-13,
  `docs/plans/lighter-process.md`, item 3). `.claude/hooks/wip-reminder.mjs` runs
  after every tool in a cloud session (`CLAUDE_CODE_REMOTE`), at most once a
  minute: on a `claude/` branch whose checkout has held changed files or commits on
  no remote for 20 minutes, it tells the session to commit and push, at most once
  every 20 minutes. A cloud session with two repositories starts above their
  checkouts; the environment's setup script writes that folder's
  `.claude/settings.json` from this repository's, pointing at `aleph/.claude/hooks/`,
  and `findRoot` (`io.mjs`) finds `aleph/` from there (item 4). Held by
  `scripts/quality/context-hooks.test.ts`.
- Held by `scripts/quality/find-similar.test.ts`: a function written again under
  other names, with other locals and another type parameter, has the same body
  hash and is reported by `--like`; a changed operator makes another body; a body
  under the size is no copy; names, signatures and the typed-signature reader each
  have a case.

## What each gate reports today, and how long it takes

Measured 2026-12-02 on 10 cores and 16 GB (darwin arm64), one run at a time
under the measuring lock, on the tree of the commit that added the fourth gate.

| Gate | Command | Frozen today | Wall time |
| --- | --- | --- | --- |
| Lint | `pnpm lint` | 15,738 violations in 1,163 files | 43.7 s full and cold, 4.9 GB peak; 1.5 s with `--cache` and nothing changed; 0.2 to 3 s for one to five files |
| Dead code | `pnpm knip` | 2 unused files, 188 exports, 42 types, 5 dependencies, 5 devDependencies, 1 duplicate | 2.2 s |
| Architecture | `pnpm depcruise` | 150 known violations (51 cycle edges) | 2.1 s |
| Duplication | `pnpm jscpd` | 116 clones, 0.72% | 0.6 s |
| Ratchet | `pnpm check:ratchet` | 11 counters, 35 file ceilings | 1.9 s (three runs, under the measuring lock) |
| Commit hook | `lefthook run pre-commit` | the jobs above | 4.4 s for one file, 15.1 s for a hundred, 16.8 s for two hundred |
| Dependency notes and lockfile | `pnpm check:dependencies` | 80 dependencies excused, 18 lines of notes, 1,273 packages | 0.3 s |
| Known advisories | `pnpm audit:deps`, `pnpm audit:osv` | 95 and 86 advisories listed | 4.6 s and 2.2 s, with the network |
| Packaged app | `playwright test e2e/packaged-app.spec.ts` | 4 tests, 7 of 8 fuses at today's state | 6 s with a build in the scratchpad |

The four together take about 49 s, 90% of it the full lint. The commit hook
lints the changed files and runs knip, dependency-cruiser and jscpd whole, in parallel with the type check, the format check, the secrets scan and the ratchet.

**A lint run over some files can differ from a run over all of them.** The
type-aware rules read types across files, and TypeScript's order of checking
changes some of them. `no-misused-promises` in
`packages/desktop/src/components/OutlineItem.tsx` reports 20 violations in the
full run (the count frozen), 16 when the file is linted alone, 21 when the
`components` and `hooks` folders are linted together. A partial run can miss a
violation, and can fail on a file whose frozen count it passes by one. So the
full run is the authority: a hook that lints changed files for speed passes
`--pass-on-unpruned-suppressions` (a smaller count than the frozen one is no
failure) and leaves the verdict to the full run at `Stop` and in the ratchet.
