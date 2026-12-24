# CLAUDE.md — Aleph Development Brief

Aleph is a block-based tool for thought and an open knowledge network. This file is
how to build it, and every session follows it without exception. It stays at 200
lines or fewer (`scripts/quality/start-budget.test.ts`), and a rule joins it only with
the check that holds it, or a line saying why none can be written (since 2026-12-13).

## The documents

- `docs/spec.md` is the original _what_, the app as built at its last refresh: what
  is built, the roadmap, the plans and the backlog are current. A divergence is a bug
  only when the behaviour is worse. Update the spec in the commit that changes what
  it describes; never justify a change by "the spec says so".
- `docs/roadmap.md` is _in what order and why_: five phases, worked in order (local
  single player, a mobile companion, publishing and the first public release,
  multiplayer, the Aleph Federation Network). A stage's rationale is written next to
  it: never reorder silently. Answer a phase's or stage's "Decide first" before
  writing its code.
- The backlog, the issues of `macedotavares/aleph-backlog`, is _what's open_.
- `docs/engine.md` is how the engine works, area by area, with each area's rules and
  the tests that hold them. An area's new rule goes there, not here.

**Where the docs live.** `docs/` is a checkout of the private repository
`macedotavares/aleph-docs` (its root holds a `docs/` folder), laid over aleph's own
`docs/` and ignored by aleph's git, except the paths aleph tracks itself (`quality/`,
`formats/`, `dependencies.md`, `repo-map.md`, `copy-audit.md`). One copy: pull before
editing a doc, commit and push it to aleph-docs, never to aleph. On the Mac its git dir
is `~/Documents/claude/aleph-docs.git`: `git --git-dir=$HOME/Documents/claude/aleph-docs.git pull`.
The identity is the personal noreply address. No check holds this: it depends on each
machine's checkout.

**A stage** is one PR, planned in `docs/plans/<stage>.md` before code. The commit
that ships it marks it `(✅ shipped <date>)` in the roadmap, moves its write-up to
`docs/archive/roadmap-shipped.md` and writes into `docs/engine.md` what it changed in
the engine; its items are ticked right after. A stage sets no version and no tag: a
release's own commit raises `package.json`'s version (`docs/plans/test-releases.md`).
`docs/archive/` is frozen history, never current guidance.

## The backlog

How an item is written, filed, queued, worked and closed is `docs/backlog.md`: read
it before filing, ticking or changing the queue. "What's next?" runs its Next up:
`pnpm backlog:check` in `packages/desktop`, the Inbox (`pnpm backlog` reads it),
Waiting on you, then the first row of the Next up issue. A question for the user
lives only on its issue. The commit that ships an item ends with `Closes
macedotavares/aleph-backlog#<n>`, and its `Status:` comment follows the push. A
state is a checkbox, a label or the issue's state, never an emoji checkmark.

## The session board

Issue 1215 of the backlog's repository: the Mac's sessions and the cloud's tell each
other there what they're on, as issues labelled `note`. A hook shows the open notes as
a session starts and works: say in your first reply what each holds. Post at once: a
`working` note, with `in-progress` on the item, before work another session could
start; a caution at a trap; a hand-off when you stop or push what the other machine
must act on; a reply when you act on a note. Its rules: the issue, `docs/backlog.md`.

## Before you change X, read Y

| Before you…                                                                                                                     | Read or run                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| change saving, loading, a reload, devices in step, History, kept lists, searches, the Graph, the semantic index or row gestures | that area's section in `docs/engine.md`                                                     |
| touch block rendering                                                                                                           | `docs/architecture-audit.md` (rule §10's ledger)                                            |
| add a visual primitive, or any UI                                                                                               | `docs/design-system.md`; the plan lists the UI's states and the motion each takes           |
| add a read or write path, a background job, or work per row or per write                                                        | `docs/efficiency-audit.md`; measure with `pnpm efficiency`                                  |
| add a lint rule, a suppression or a dependency                                                                                  | `docs/quality/gates.md`; a dependency gets its line in `docs/dependencies.md` in its commit |
| write a helper, a formatter, a path function or a parser                                                                        | `pnpm find-similar <words>`, the area in `docs/repo-map.md`                                 |
| add a file to a code folder                                                                                                     | its three-line `README.md` (`pnpm check:readmes`)                                           |
| split, move or rename code                                                                                                      | grep its callers, and the test files                                                        |
| delete, loosen or repeat a test                                                                                                 | the tests its area names in `docs/engine.md`, and `pnpm test:inventory`                     |
| run a test, build the app, or touch the app the user has open                                                                   | `docs/testing.md`                                                                           |
| write a string a person reads                                                                                                   | `docs/voice-and-words.md`, with the UX copy skill it names                                  |
| build a feature                                                                                                                 | its spec section, as background, and its plan                                               |

## The gates

The gates in `docs/quality/gates.md` (ESLint's frozen suppressions, knip,
dependency-cruiser, jscpd, the ratchet, the commit hook and the hooks in
`.claude/settings.json`) hold the numbers of `docs/code-health-audit.md`. **No number
a gate holds may rise: a commit that raises one starts with `ratchet:`**, the
user's call, its routine cases delegated to the gates session started with
`ALEPH_GATES_OVERRIDE` (gates.md, The override). Other sessions leave a gate's
configuration, its frozen lists and the baseline alone (the hooks refuse it), and
never skip the commit hooks: a gate in the way gets fixed.

## Repository structure

`packages/`: `desktop` (the Electron app: `electron/main` holds SQLite, org sync,
services and IPC; `electron/preload` is the renderer's one bridge; `src` is React;
`e2e` the Playwright specs), `org` (the Org parser and serializer, the format
contract), `api` (the published graph's instance server), `shared` (types, constants,
utilities), `identity` (keys, device statements and the recovery sheet's words),
`export` (Markdown and Word writers), `embeddings` (the embedders behind
the semantic index), `mobile` (the iPhone companion app, Swift), `emacs` (a workspace
read in Emacs, Elisp). New capabilities are new packages; nothing is bolted onto existing ones.

## Where the truth lives

The workspace is a folder of `.org` files: the record of what the user made,
readable and editable without Aleph; a folder holding `home.org` is a workspace. A
Loro document beside it records how edits from the user's computers combine and holds
nothing the files and their `.aleph/` copies can't. The SQLite index and everything
else is derived: a load of the files must rebuild it. Anything the user makes must
reach the files; until the computer that writes them lands an edit, it lives in that
computer's log. A shared node (phase 4) will be the one exception: its own document
is its record, and each member's files hold a projection. The stores and how they
agree: `docs/engine.md`, Where the truth lives.

- **What a load can't rebuild** (graph positions, image widths, settings) is kept
  in the index with a copy in the folder's hidden `.aleph/`, reconciled at every open.
- **Views.** A view the user configures (a search's query, a sort, filter or group,
  a trail) is a block in the file. Transient view state (collapse, scroll, window)
  stays out of it. The Library's view is the exception: it lives in the settings.
- **The folder syncs.** Never put a `.git`, a lock file or a live database in it.
- **Headings are the hierarchy**; an `:ID:` is a block's stable address. Rows go in a
  day, never straight under the Calendar, a year or a month (`docs/engine.md`).
- **The file's four rules** (`docs/engine.md`): 1, every block heading carries a
  property drawer, its `:ID:` from `newBlockId`; 2, a placement line (one link) stays
  bare; 3, one heading per `:ID:` across the folder, links elsewhere; 4, the file
  outlives the app: what leaves it unreadable in plain Emacs needs a reason in its plan.

## Two layers, kept apart

The **private graph** is the org files and their index: no server, no auth. The
**published graph** is instance-hosted, through the instance's API, with a key pair. The
UI never conflates them: local operations go through the local data service, remote ones
through the instance's API, and components and hooks never know which layer they talk to.

## Architectural rules

Non-negotiable, even for speed or convenience.

1. **Components never touch data.** Local data goes through the local data service,
   remote through the instance's API. Business logic lives in `api/services/` or
   `desktop/electron/main/services/`, never in components, hooks or routers.
2. **One responsibility per file.** Routers route; services hold the logic, local or
   remote; `desktop/src/services/` is the renderer's data service and undo history;
   components render and call hooks; hooks fetch and hold state.
3. **Shared types first.** A feature across packages defines its types in
   `packages/shared/` first, then the service, then the hook and the component.
4. **No hardcoded environment values** in the published layer: URLs, ports, keys and
   secrets come from environment variables through one config module, each in
   `.env.example` with a description. `.env` is never committed.
5. **A published block is signed.** It carries its `author`'s key, the device's key, the
   statement that vouches for the device and the device's `sig` over its canonical JSON
   (`docs/formats/signed-block.md`); the instance checks them all before storing it.
6. **Migrations are forward-only**, at the end of `db/migrations/index.ts` after the
   baseline (`db/schema.ts`). Never edit one or change the database by hand.
7. **Rendering is decoupled from querying.** A new view type is a new renderer.
8. **AI goes through a provider-agnostic interface**, never a vendor's API directly.
9. **No server-side in-memory shared state.** Background jobs are queueable and retriable.
10. **Decorate, don't duplicate.** Every block has one rendering primitive
    (`OutlineItem`); what a context adds is a decoration on it, keyed off the block's
    kind. Reaching for a parallel component is a refactor signal, not a shortcut: a
    genuine exception is written in its commit. In practice:
    `docs/architecture-audit.md`, Rule §10 in practice.
11. **Outside writes wait for approval.** Content from anyone or anything but the
    user (an AI provider, another author's change) reaches the graph only as a
    change the user approves. Aleph's upkeep of the user's own edits stays automatic.
    A Claude Code session the user directs is the user's own hand, and so is a
    connection the user turns on (the MCP and the API): each write an undo step,
    kept by History.
12. **What Aleph makes, you can rename.** Every tag, field and value Aleph makes for
    a feature keeps working under any name the user gives it, with no step between:
    Aleph finds it by its role (`:ALEPH_ROLE:`). How: `docs/engine.md`, Names Aleph
    relies on.

Before code: read the table above, decide whether the work is local or published,
define shared types first, and stop and ask when a task is ambiguous or could be
built in ways with different architectural consequences. Remove every trace of a
feature you remove: types, routes, services, hooks, components, migration references.

**Critical paths that must have tests:** block promotion and demotion, version
creation and pruning, orphan detachment on trash, embed edit propagation,
publishing and unpublishing, block signing and verification, handle resolution,
device approval and removal, identity recovery, the org files' sync into the index,
related blocks' ranking, and every route of the instance's API that writes. `scripts/quality/critical-paths.test.ts` names the test
files of each built path and fails when code for an unbuilt one appears in `packages/api`.

## Tests and builds

`docs/testing.md` is the routine every session and subagent follows: read it before
running a test, building the app or touching the app the user has open. Three rules
carry the most weight:

- A change lands with the tests that hold it: a bug with one that fails before the
  fix, behaviour the user sees with an e2e spec.
- Unit tests: only the files a change touches, `pnpm test:guarded <files>` in
  `packages/desktop`, never plain `pnpm test`. The full suite once a stage, unasked.
- Never package into `release/` while the user's Aleph runs: e2e runs against a build
  in your scratchpad (`E2E_APP`), with `env -u ELECTRON_RUN_AS_NODE`.

## Your notes stay out of the repo

Never put names, places or text from the user's notes into the repository: docs,
tests, fixtures, comments, commit messages. Invent examples (the user's rule,
2026-11-23). The repository is public (2026-12-18). `pnpm private-scan --workspace
<folder>` lists any match and runs before every push; no CI check can hold it, since
it reads the user's workspace.
