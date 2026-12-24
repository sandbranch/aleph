#!/usr/bin/env node
// Puts the session board in front of every session, on the Mac and in the
// cloud. The board is the open issues labelled `note` of
// macedotavares/aleph-backlog (CLAUDE.md, The session board): its rule is to
// read it at the start, before each task and before each push, and this hook
// does the reading, so no session has to remember to.
//
// Events (all wired in .claude/settings.json):
//   SessionStart      every open note, so the first reply can say what each holds
//   UserPromptSubmit  the notes new or changed since this session last looked
//   PreToolUse        the same, only for a Bash call that runs `git push`
//   PostToolUse       the same, at most every 45 seconds, so a long run of tool
//                     calls still meets a note posted meanwhile
//
// It also reads the latest finished run of the unit tests on main
// (macedotavares/aleph, unit.yml; backlog #1453): at a session's start, and at a
// prompt when the run changed. A red run prints its id, commit, date and link,
// its failing tests (the job's check-run annotations) and the note that names
// it, or the line that says to take it (docs/testing.md, A red run).
//
// The same hook watches the user's Inbox (the rows he writes in Aleph under
// 🔘 Aleph › ✅ Tasks): a session on the Mac is told of each row it has not
// yet seen, so the Inbox is filed without his asking (docs/backlog.md, Filing).
// The hook names rows from a copy every session shares, <state dir>/inbox.json,
// and a background run of this script (`--read-inbox`) refreshes it when it is
// older than 30 seconds, one run at a time. The read loads the workspace, which
// takes 6 to 10 seconds while the Mac is busy (measured 2026-12-24), so in the
// hook itself it was killed before it finished. The cloud has no workspace, so
// there the read fails and the hook stays silent.
//
// Silent when nothing is new and on any error: a hook that fails never gets in
// a session's way (errors go to <state dir>/error.log). Each session's record
// of what it has seen is <state dir>/<session id>.json, the state dir being
// ~/.claude/cache/session-board.
//
// The call is `gh api` (REST, the one way the cloud allows). On the Mac it uses
// the macedotavares token without switching the machine's active gh account;
// where that account is not there, as in the cloud, the ambient login serves.
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readInput } from './io.mjs'

const REPO = 'macedotavares/aleph-backlog'
const ACCOUNT = 'macedotavares'
const CODE_REPO = 'macedotavares/aleph'
const WORKFLOW = 'unit.yml'
const MAX_FAILURES = 25
const STATE_DIR = process.env.ALEPH_BOARD_STATE_DIR ?? path.join(os.homedir(), '.claude', 'cache', 'session-board')
/** Seconds between two looks, by event. PostToolUse fires on every tool call. */
const THROTTLE = { SessionStart: 0, UserPromptSubmit: 0, PreToolUse: 0, PostToolUse: 45 }
/** Seconds after which the Inbox's copy is refreshed in the background. */
const INBOX_FRESH = 30
/** Seconds after which the copy names no rows: a row filed since may still be in it. */
const INBOX_STALE = 600
/** Seconds a background read may take; a lock older than this and a margin was left by a killed read. */
const INBOX_READ_TIMEOUT = 120
const INBOX_COPY = path.join(STATE_DIR, 'inbox.json')
const INBOX_LOCK = path.join(STATE_DIR, 'inbox.lock')
const READ_INBOX = '--read-inbox'
const SCRIPT = fileURLToPath(import.meta.url)
const ROOT = process.env.CLAUDE_PROJECT_DIR ?? path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..')
const KINDS = new Set(['working', 'handoff', 'caution', 'report', 'ask'])
const PUSH = /\bgit\s+(?:-C\s+\S+\s+)?push\b/
const WEEK_MS = 7 * 86_400_000

const gh = (args, env) => execFileSync('gh', args, { encoding: 'utf8', timeout: 8000, env, stdio: ['ignore', 'pipe', 'ignore'] })

function ghEnv() {
  try {
    const token = gh(['auth', 'token', '--user', ACCOUNT], process.env).trim()
    if (token !== '') return { ...process.env, GH_TOKEN: token }
  } catch {
    // why: no such account here (the cloud); the ambient login is used
  }
  return process.env
}

function fetchNotes(env) {
  const out = gh(['api', '-X', 'GET', `repos/${REPO}/issues`, '-f', 'labels=note', '-f', 'state=open', '-f', 'per_page=100'], env)
  return JSON.parse(out).filter((i) => i.pull_request === undefined)
}

const ghJson = (args, env) => JSON.parse(gh(['api', '-X', 'GET', ...args], env))

/**
 * The latest finished run of the unit tests on main: null when it is green,
 * undefined when it can't be read, else what a session needs to act on it.
 */
function readRedRun(env) {
  try {
    const { workflow_runs: runs } = ghJson(
      [`repos/${CODE_REPO}/actions/workflows/${WORKFLOW}/runs`, '-f', 'branch=main', '-f', 'status=completed', '-f', 'per_page=10'],
      env,
    )
    const run = runs.find((r) => r.event !== 'pull_request' && r.conclusion !== 'cancelled' && r.conclusion !== 'skipped')
    if (run === undefined || run.conclusion === 'success') return null
    const { jobs } = ghJson([`repos/${CODE_REPO}/actions/runs/${run.id}/jobs`], env)
    const job = jobs.find((j) => j.conclusion === 'failure')
    // why: a job stopped before it began (billing, a spending limit) has no steps
    const started = job === undefined || (job.steps ?? []).length > 0
    let failures = []
    if (job !== undefined && started) {
      const notes = ghJson([`repos/${CODE_REPO}/check-runs/${job.id}/annotations`, '-f', 'per_page=100'], env)
      failures = [
        ...new Set(
          notes
            .filter((a) => a.annotation_level === 'failure' && a.path !== '.github')
            .map((a) => `${a.path}:${a.start_line} ${String(a.message).split('\n')[0].slice(0, 200)}`),
        ),
      ]
    }
    return { id: run.id, sha: String(run.head_sha).slice(0, 7), date: String(run.created_at).slice(0, 10), url: run.html_url, started, failures }
  } catch {
    return undefined
  }
}

function redRunText(red, notes) {
  const head = `Red run: the unit tests on main failed, run ${red.id} on ${red.sha} (${red.date}), ${red.url}`
  const taken = notes.find((n) => `${n.title}\n${n.body ?? ''}`.includes(String(red.id)))
  const owner =
    taken === undefined
      ? 'No session has taken it: take it before other work (docs/testing.md, A red run).'
      : `Note #${taken.number} names it: read it before other work (docs/testing.md, A red run).`
  if (!red.started) {
    return `${head}\nThe job never started (a billing or spending-limit stop on the account). Post one for:any note naming it for the user, unless one is open.\n${owner}`
  }
  const shown = red.failures.slice(0, MAX_FAILURES).map((f) => `- ${f}`)
  const more = red.failures.length > MAX_FAILURES ? [`- and ${red.failures.length - MAX_FAILURES} more (the run's annotations)`] : []
  const list = red.failures.length > 0 ? [...shown, ...more].join('\n') : 'No failing test is annotated: read the run.'
  return `${head}\n${list}\n${owner}`
}

function age(iso) {
  const s = (Date.now() - Date.parse(iso)) / 1000
  if (s < 90) return 'just now'
  if (s < 5400) return `${Math.round(s / 60)} min ago`
  if (s < 129_600) return `${Math.round(s / 3600)} h ago`
  return `${Math.round(s / 86_400)} d ago`
}

function line(issue, tag = '') {
  const shown = issue.labels.map((l) => l.name).filter((n) => KINDS.has(n) || n.startsWith('for:'))
  const first = (issue.body ?? '').trim().split('\n')[0]
  const sender = first.startsWith('From:') ? `\n    ${first.slice(0, 240)}` : ''
  const comments = issue.comments > 0 ? `, ${issue.comments} comments` : ''
  return `- ${tag}#${issue.number} [${shown.join(', ') || 'note'}] ${issue.title} (${age(issue.updated_at)}${comments})${sender}`
}

/**
 * The Inbox's rows as `id text` from the shared copy, or null when there is none, it is too old, or the last read
 * failed. A copy older than INBOX_FRESH starts a background read, which the next look sees.
 */
function cachedInbox(now) {
  let copy = null
  try {
    copy = JSON.parse(fs.readFileSync(INBOX_COPY, 'utf8'))
  } catch {
    // why: no read has finished yet, or one is renaming its copy into place this instant
  }
  const age = copy === null ? Infinity : now - copy.read
  if (age > INBOX_FRESH * 1000) startInboxRead(now)
  return copy !== null && age <= INBOX_STALE * 1000 ? copy.rows : null
}

/** Starts a background read unless one holds the lock. The read outlives the hook, which no longer waits for it. */
function startInboxRead(now) {
  const take = () => fs.closeSync(fs.openSync(INBOX_LOCK, 'wx'))
  try {
    take()
  } catch {
    try {
      if (now - fs.statSync(INBOX_LOCK).mtimeMs < (INBOX_READ_TIMEOUT + 30) * 1000) return // why: a read is under way
      fs.rmSync(INBOX_LOCK, { force: true }) // why: a killed read's lock
      take()
    } catch {
      return // why: another hook took the lock first
    }
  }
  spawn(process.execPath, [SCRIPT, READ_INBOX], { detached: true, stdio: 'ignore' }).unref()
}

/** The background read: the Inbox's rows into the shared copy, then the lock freed. */
function readInboxNow() {
  const started = Date.now()
  let rows = null
  try {
    const out = execFileSync('pnpm', ['--dir', path.join(ROOT, 'packages', 'desktop'), '--silent', 'backlog', 'show', 'inbox'], {
      encoding: 'utf8',
      timeout: INBOX_READ_TIMEOUT * 1000,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    rows = {}
    for (const l of out.split('\n')) {
      const m = /^\s*(01[0-9a-f]{6}(?:-[0-9a-f]+)?) (.*)$/.exec(l)
      if (m !== null) rows[m[1]] = m[2].slice(0, 200)
    }
  } catch {
    // why: no workspace here (the cloud), or the tool failed; the copy says the rows are unknown
  }
  try {
    const part = `${INBOX_COPY}.${process.pid}`
    fs.writeFileSync(part, JSON.stringify({ read: started, rows }))
    fs.renameSync(part, INBOX_COPY)
    fs.rmSync(INBOX_LOCK, { force: true })
  } catch {
    // why: the state folder is gone (a test's, removed); nothing is made again, and a lock left is taken back once stale
  }
}

const emit = (event, text) => process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: text } }))

async function main() {
  const data = await readInput()
  const event = data?.hook_event_name
  if (data === null || !(event in THROTTLE)) return
  if (event === 'PreToolUse' && !(data.tool_name === 'Bash' && PUSH.test(data.tool_input?.command ?? ''))) return

  const sid = String(data.session_id ?? '').replace(/[^A-Za-z0-9_-]/g, '') || 'unknown'
  fs.mkdirSync(STATE_DIR, { recursive: true })
  const file = path.join(STATE_DIR, `${sid}.json`)
  let state = null
  if (event !== 'SessionStart' && fs.existsSync(file)) state = JSON.parse(fs.readFileSync(file, 'utf8'))
  const now = Date.now()
  if (state !== null && now - state.checked < THROTTLE[event] * 1000) return

  const env = ghEnv()
  const notes = fetchNotes(env)
  const readsRun = event === 'SessionStart' || event === 'UserPromptSubmit'
  const red = readsRun ? readRedRun(env) : undefined
  const redSeen = red === undefined ? (state?.redSeen ?? null) : (red?.id ?? null)
  const inbox = cachedInbox(now)
  const inboxSeen = inbox === null ? (state?.inboxSeen ?? []) : Object.keys(inbox)
  const inboxNew = inbox === null ? [] : Object.entries(inbox).filter(([id]) => !(state?.inboxSeen ?? []).includes(id))
  fs.writeFileSync(
    file,
    JSON.stringify({
      checked: now,
      inboxSeen,
      redSeen,
      seen: Object.fromEntries(notes.map((i) => [String(i.number), i.updated_at])),
    }),
  )
  if (event === 'SessionStart') {
    for (const name of fs.readdirSync(STATE_DIR)) {
      const p = path.join(STATE_DIR, name)
      if (name.endsWith('.json') && now - fs.statSync(p).mtimeMs > WEEK_MS) fs.rmSync(p) // records of sessions long gone
    }
  }

  const how = `Read a note: gh api repos/${REPO}/issues/<n> (and /comments).`
  const parts = []
  if (state === null) {
    // a session's first look: all of it
    if (notes.length > 0) {
      notes.sort((a, b) => b.updated_at.localeCompare(a.updated_at))
      parts.push(
        `Session board (${REPO}, label note): ${notes.length} open notes. Read each one aimed at you before the first task and say in your first reply what each holds and what you will do. Reply on the board when you act on one. Sessions running on the Mac can also be reached directly with SendMessage (global CLAUDE.md, Working as a team).\n${notes.map((i) => line(i)).join('\n')}\n${how}`,
      )
    }
  } else {
    const fresh = notes.filter((i) => !(String(i.number) in state.seen))
    const changed = notes.filter((i) => String(i.number) in state.seen && state.seen[String(i.number)] !== i.updated_at)
    if (fresh.length + changed.length > 0) {
      const rows = [...fresh.map((i) => line(i, 'NEW ')), ...changed.map((i) => line(i, 'UPDATED '))]
      parts.push(
        `Session board: ${rows.length} note(s) new or changed since your last look. Read the ones aimed at you now and act on them before going on. Two sessions can hold the same files, so a note naming files you are about to touch comes first.\n${rows.join('\n')}\n${how}`,
      )
    }
  }
  if (red && red.id !== state?.redSeen) parts.push(redRunText(red, notes))
  if (inboxNew.length > 0) {
    parts.push(
      `Inbox: ${inboxNew.length} row(s) the user wrote that this session has not seen. File them now, between tasks and without being asked (docs/backlog.md, Filing: re-read the Inbox right before apply, one issue per row, trash the row after). Check each against the Phase 1 exit tests (docs/plans/phase-1-exit.md) and any CRITICAL in his words: such a row goes to the top of Next up. Say in your next reply what was filed and whether any row skipped the list.\n${inboxNew.map(([id, text]) => `- ${id} ${text}`).join('\n')}`,
    )
  }
  if (parts.length > 0) emit(event, parts.join('\n\n'))
}

try {
  if (process.argv[2] === READ_INBOX) readInboxNow()
  else await main()
} catch (e) {
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true })
    fs.appendFileSync(path.join(STATE_DIR, 'error.log'), `${new Date().toISOString()} ${e instanceof Error ? e.message : String(e)}\n`)
  } catch {
    // why: nowhere left to say so, and the session must go on
  }
}
process.exit(0)
