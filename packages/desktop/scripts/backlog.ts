#!/usr/bin/env -S npx tsx
// The workspace's tool from outside (docs/plans/backlog-in-aleph.md, Working
// the backlog; since 2026-12-02 the backlog's items are GitHub issues,
// docs/plans/backlog-in-issues.md, and this reads and changes what stays in
// the workspace: the Inbox under 🔘 Aleph › ✅ Tasks, the website's CMS,
// and whatever a session you direct writes). A change loads the workspace's folder of
// org files (EA12a, docs/plans/ea12-the-folder-of-org-files.md) into a
// throwaway index, makes the change through Aleph's own services, renders
// the files with Aleph's serializer, checks the result, and writes the files
// it changed, each by a rename, so every heading is written as Aleph writes
// it. A running Aleph reloads them (LR1), and History keeps the version
// before. The trash file, `.aleph/trash.org`, loads and writes with them
// (EA4): what the change puts in the trash is written there first, so that
// reload lists it in the Trash.
//
//   pnpm backlog show [<ref>] [--depth N]   the rows under ✅ Tasks (or <ref>), with ids, tags, fields and notes
//   pnpm backlog apply <ops.json | json>    a batch of changes, written once
//   pnpm backlog apply … --dry-run          the same, with the file left as it is
//   pnpm backlog watch                      a line on stdout for each row that lands in the Inbox
//
// `--workspace <folder>` names another workspace (default: `ALEPH_WORKSPACE`).
//
// A ref is a block id or a unique start of one (8 characters or more), a
// list (`tasks`, `inbox`), or `$name`, a row an earlier `add` in the
// same batch named.
//
// The ops, as a JSON array:
//   { "op": "add", "parent": ref, "text": "…", "note"?: "…", "tags"?: ["bug"],
//     "fields"?: { "Plan": "docs/plans/x.md" }, "at"?: at, "as"?: "name", "created"?: when,
//     "query"?: { "filter": … }, "view"?: { "sort": …, "showPath": true } }   a query makes it a search node
//   { "op": "move", "id": ref, "from"?: ref, "to": ref, "at"?: at }
//   { "op": "text", "id": ref, "text": "…" }
//   { "op": "note", "id": ref, "note": "…" }                 ("" clears it)
//   { "op": "query", "id": ref, "query": { "filter": … } }    a search node's query, replaced whole
//   { "op": "tag" | "untag", "id": ref, "tag": "…" }
//   { "op": "field", "id": ref, "field": "Commit", "value": "…" }   adds a value; a single field's replaces it;
//                                                                     refused by a field whose values are nodes, which takes a `ref`
//   { "op": "field", "id": ref, "field": "iniciativa", "ref": ref }  a value that is a node, by its ref
//   { "op": "unfield", "id": ref, "field": "Waits for" }      every value of the field goes
//   { "op": "tick", "id": ref, "on"?: when } | { "op": "untick", "id": ref }
//   { "op": "remove", "id": ref, "from"?: ref }              its place under `from`; the row goes with its last place
//   { "op": "trash", "id": ref }                             the row to the trash, every place of it with it
//   { "op": "define", "tag": "backlog", "field": "App", "type"?: "free", "multi"?: true,
//     "options"?: ["Desktop", "Phone"] }                     a new field on the tag; options make its values fixed
//   { "op": "definition", "field": "criada", "multi"?: false, "partOf"?: true }  a field's settings changed, as its settings rows change them
//   { "op": "made-with-at", "id": ref, "parent": ref }        the node's row under `parent` becomes one made with @,
//                                                            written `[[ref:…]]`, and the Library files the node as
//                                                            its rule says (docs/plans/exact-clones.md, revised 2026-11-19)
//   { "op": "link-lone-mentions", "withRows"?: true, "ids"?: [ref] }  every row made with @ whose node is in no other place becomes
//                                                            a row of its own holding a link to it (exact-clones.md, decision 9);
//                                                            a node with rows under it only with `withRows`, its rows moving under the link;
//                                                            `ids` names the nodes, the others left (a clone left alone stays the node)
// where `at` is "first", "last" (the default) or { "after": ref }. `from`
// names which place a row placed twice (a tagged row's home is the Library)
// moves or leaves; a row with one place outside the Library needs none.
// In an add's `fields`, a value is text or { "ref": ref }, as in `field`.
// `when` is a local time, "2026-10-18" or "2026-10-18 09:00", for a row
// that records work from before: `created` is the row's `:CREATED:`, and
// `on` the tick's `CLOSED:`; each is its `:UPDATED:` too.

import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, watch, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { joinFolder, namedByLayout, scanSections } from '@aleph/org'
import { openMemoryDatabase } from '../electron/main/db/index.js'
import { loadFiles } from '../electron/main/org-sync/load-files.js'
import { renderFolder } from '../electron/main/org-sync/sync.js'
import { listWholeFolder, readOrgTexts, writeOrgFiles } from '../electron/main/workspace-folder.js'
import type { Ctx } from '../electron/main/services/context.js'
import { FAVORITES_BLOCK_ID, LIBRARY_BLOCK_ID, present, type WorkspaceOp } from '@aleph/shared'
import { applyOp, resolveRef } from '../electron/main/services/workspace-ops.js'
import { isFileable, reconcileLibraryFiling } from '../electron/main/services/library-filing.js'
import { batchPlaceCounts } from '../electron/main/services/clone-rule.js'
import { reifyPlacementToWrapper } from '../electron/main/services/clones.js'
import { movePlacement } from '../electron/main/services/placement-edits.js'
import { renderTrash } from '../electron/main/org-sync/trash-render.js'
import { TRASH_FILE } from '../electron/main/workspace-trash.js'
import { homeTimeZone } from '../electron/main/workspace-settings.js'
import { readIndexZone } from '../electron/main/org-file-state.js'
import { flag } from './flags.js'
import { statement } from '../electron/main/db/statements.js'

// ✅ Tasks and the lists that stay under it (Next Up, Open and Parked left on
// 2026-12-02, with the items, for the issues).
const LISTS: Record<string, string> = {
  tasks: '9a99e57e-be58-443d-833d-34a8e7797c65',
  inbox: 'a746a7ed-07b6-4df3-82f1-7330e0503689',
}

type Db = Ctx['db']

// --- the files --------------------------------------------------------------------

/**
 * The folder's org files, by their paths in it, and the trash file's text, as
 * the workspace holds them; with the home zone their times read in
 * (docs/plans/home-time-zone.md).
 */
interface Files {
  org: ReadonlyMap<string, string>
  trash: string
  zone: string
}

const load = (db: Db, files: Files) => {
  loadFiles(db, joinFolder(files.org).text, { zone: files.zone, trash: files.trash })
}

/** The files as Aleph writes the index. */
function render(db: Db): Files {
  const { files, written } = renderFolder(db)
  return { org: files, trash: renderTrash(db, written).text, zone: readIndexZone(db) }
}

/** The org files whose text `b` changed from `a`: a text for each written, null for each gone. */
function changes(a: Files, b: Files): Map<string, string | null> {
  const out = new Map<string, string | null>()
  for (const [path, text] of b.org) if (a.org.get(path) !== text) out.set(path, text)
  for (const path of a.org.keys()) if (!b.org.has(path)) out.set(path, null)
  return out
}

const same = (a: Files, b: Files) => a.trash === b.trash && changes(a, b).size === 0

/** The workspace in `folder`: the org files a load reads, and the trash file. */
export function readFiles(folder: string): Files {
  const org = readOrgTexts(folder, [...listWholeFolder(folder).keys()].filter(namedByLayout))
  return { org, trash: readTrash(folder), zone: homeTimeZone(folder) }
}

/** A throwaway index of the two files, held in memory and handed to `job`: no file exists to leave behind. */
export function withIndex<T>(files: Files, job: (ctx: Ctx) => T): T {
  const db = openMemoryDatabase()
  try {
    load(db, files)
    return job({ db, requestOrgSync: () => {} })
  } finally {
    db.close()
  }
}

/**
 * Remove the staging folders of a write that was killed before its `finally`: a
 * `pnpm backlog apply` stopped partway leaves its `aleph-backlog-write-*` folder, and
 * nothing else would. One older than an hour is no run's still going.
 */
export function sweepStaging(root: string = tmpdir(), now: number = Date.now()): void {
  for (const name of readdirSync(root)) {
    if (!name.startsWith('aleph-backlog-')) continue
    try {
      const path = join(root, name)
      if (now - statSync(path).mtimeMs > 60 * 60 * 1000) rmSync(path, { recursive: true, force: true })
    } catch {
      // why: gone already, or not ours to remove; the sweep is a courtesy
    }
  }
}

/** The trash file in `folder`, empty when there is none. */
function readTrash(folder: string): string {
  try {
    return readFileSync(join(folder, '.aleph', TRASH_FILE), 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return ''
    throw e
  }
}

/** Write `text` to `path` by a rename, as Aleph writes its files. */
function writeByRename(path: string, text: string): void {
  const tmp = `${path}.backlog-${randomUUID()}`
  writeFileSync(tmp, text)
  renameSync(tmp, path)
}

// --- refs and places --------------------------------------------------------------

/** The two files with the ops made, checked; throws when a check fails. */
export function applyOps(before: Files, ops: WorkspaceOp[]): { files: Files; log: string[] } {
  // A full render of a file Aleph didn't write would rewrite headings the
  // ops never touch: refused, so a change writes only what it says.
  const canonical = withIndex(before, (ctx) => same(render(ctx.db), before))
  if (!canonical) throw new Error('the files are not as Aleph writes them (an edit made outside it?): let Aleph save them, then run again')
  const log: string[] = []
  const built = withIndex(before, (ctx) => {
    const named = new Map<string, string>()
    ctx.db.transaction(() => {
      for (const op of ops) {
        log.push(isMadeWithAt(op) ? madeWithAt(ctx, op, named) : isLinkLoneMentions(op) ? linkLoneMentions(ctx, op, named) : applyOp(ctx, op, named, LISTS))
      }
    })()
    return render(ctx.db)
  })
  // The services keep a field's value as text; a load makes each a node of
  // its own, as the file holds them. The text a load gives is the one written,
  // and a save of it must write it back unchanged.
  const files = withIndex(built, (ctx) => render(ctx.db))
  if (!withIndex(files, (ctx) => same(render(ctx.db), files))) throw new Error('a save of the result would change it: nothing written')
  return { files, log }
}

// --- a row made with @ ------------------------------------------------------------------

interface MadeWithAt {
  op: 'made-with-at'
  id: string
  parent: string
}

const isMadeWithAt = (op: unknown): op is MadeWithAt => (op as { op?: string }).op === 'made-with-at'

/**
 * The node's row under `parent` becomes one made with @ (`is_reference`), as
 * the build of 2026-11-19 (4632af90) left none: the four nodes it took out
 * of the Library come back by it, filed as the rule files a node whose only
 * row was made with @ (docs/plans/exact-clones.md, revised 2026-11-19).
 */
function madeWithAt(ctx: Ctx, op: MadeWithAt, named: Map<string, string>): string {
  const id = resolveRef(ctx.db, op.id, named, LISTS)
  const parent = resolveRef(ctx.db, op.parent, named, LISTS)
  const changed = ctx.db.prepare('UPDATE placements SET is_reference = 1 WHERE block_id = ? AND parent_id = ?').run(id, parent).changes
  if (changed !== 1) throw new Error(`no row of ${id} under ${parent}`)
  reconcileLibraryFiling(ctx, id)
  return `made with @: ${id} under ${parent}`
}

// --- rows made with @ that are links ----------------------------------------------------

interface LinkLoneMentions {
  op: 'link-lone-mentions'
  withRows?: boolean
  /** The nodes to turn, the others left: a clone left alone by a delete stays the node (your answer of 2026-11-19). */
  ids?: string[]
}

const isLinkLoneMentions = (op: unknown): op is LinkLoneMentions => (op as { op?: string }).op === 'link-lone-mentions'

/** The text of a node a lone mention may turn, or null when the node is left as it is. */
function loneMentionText(ctx: Ctx, blockId: string, only: Set<string> | null, places: number | undefined): string | null {
  if (only !== null && !only.has(blockId)) return null
  if (places !== 1 || !isFileable(ctx.db, blockId)) return null
  const text = statement(ctx.db, 'SELECT content FROM blocks WHERE id = ?', { pluck: true }).get(blockId) as string
  // A row whose node is a link already: a link row as it is.
  if (/^\[\[id:[^\]]+\](\[[^\]]*\])?\]$/.test(text.trim())) return null
  return text
}

/** A node's rows moved under its link row, in order; one line each for the report. */
function moveUnderLink(ctx: Ctx, nodeId: string, linkId: string): string[] {
  const moved: string[] = []
  const children = statement(
    ctx.db,
    `SELECT p.id, p.position, b.content FROM placements p JOIN blocks b ON b.id = p.block_id
            WHERE p.parent_id = ? AND p.block_id NOT IN (SELECT block_id FROM trash) ORDER BY p.position`,
  ).all(nodeId) as Array<{ id: string; position: string; content: string }>
  for (const child of children) {
    movePlacement(ctx, child.id, linkId, child.position)
    moved.push(`    moved under the link: ${child.content.slice(0, 80)}`)
  }
  return moved
}

/**
 * Every row made with @ (`[[ref:…]]`) whose node the Library files and has no
 * other place becomes a row of its own holding a link to it, `[[id:X][label]]`,
 * at the same place: a link to a node in no other place is a link, and the
 * window and the load keep it one from 2026-11-19 (docs/plans/exact-clones.md,
 * decision 9). The rows made before are turned once, by this. The node keeps
 * its Library entry, its rows and its note; the link row is a row you typed.
 * A node with rows under it is left as it is unless `withRows` says so;
 * then its rows move under the link, in their order, as a Tab under a link
 * typed today puts them (your pick of 2026-11-19: the day reads as it did,
 * and the node's own page lists the link under References).
 */
function linkLoneMentions(ctx: Ctx, op: LinkLoneMentions, named: Map<string, string>): string {
  const only = op.ids === undefined ? null : new Set(op.ids.map((ref) => resolveRef(ctx.db, ref, named, LISTS)))
  const rows = ctx.db
    .prepare(
      `SELECT p.id, p.block_id FROM placements p
        WHERE p.is_reference = 1 AND p.parent_id IS NOT NULL AND p.parent_id NOT IN (?, ?)
          AND p.parent_id NOT IN (SELECT block_id FROM trash) AND p.block_id NOT IN (SELECT block_id FROM trash)
        ORDER BY p.rowid`,
    )
    .all(LIBRARY_BLOCK_ID, FAVORITES_BLOCK_ID) as Array<{ id: string; block_id: string }>
  const counts = batchPlaceCounts(
    ctx,
    rows.map((r) => r.block_id),
  )
  const rowsUnder = ctx.db.prepare('SELECT COUNT(*) FROM placements WHERE parent_id = ? AND block_id NOT IN (SELECT block_id FROM trash)').pluck()
  const made: string[] = []
  const left: string[] = []
  for (const row of rows) {
    const text = loneMentionText(ctx, row.block_id, only, counts.get(row.block_id)?.places)
    if (text === null) continue
    const under = rowsUnder.get(row.block_id) as number
    if (under > 0 && op.withRows !== true) {
      left.push(`${row.block_id} ${text} (${under} rows under it)`)
      continue
    }
    const link = reifyPlacementToWrapper(ctx, row.id)
    statement(ctx.db, 'UPDATE placements SET is_reference = 0 WHERE id = ?').run(row.id)
    const moved = under > 0 ? moveUnderLink(ctx, row.block_id, link.block.id) : []
    reconcileLibraryFiling(ctx, row.block_id, link.block.id)
    made.push(`${row.block_id} → ${link.block.id} ${link.block.content}${moved.length > 0 ? `\n${moved.join('\n')}` : ''}`)
  }
  const said = [`linked ${made.length}${made.length > 0 ? `:\n  ${made.join('\n  ')}` : ''}`]
  if (left.length > 0) said.push(`left, with rows under the node (withRows to link them):\n  ${left.join('\n  ')}`)
  return said.join('\n')
}

// --- show -------------------------------------------------------------------------------

function fieldsOf(db: Db, blockId: string): string[] {
  const rows = db
    .prepare(
      `SELECT d.content AS name, COALESCE(NULLIF(v.value, ''), r.content) AS value
         FROM block_properties bp
         JOIN blocks d ON d.id = bp.property_id
         JOIN block_property_values v ON v.property_id = bp.id
         LEFT JOIN blocks r ON r.id = v.ref_block_id
        WHERE bp.block_id = ? ORDER BY d.content, v.position`,
    )
    .all(blockId) as Array<{ name: string; value: string }>
  const byName = new Map<string, string[]>()
  for (const r of rows) byName.set(r.name, [...(byName.get(r.name) ?? []), r.value])
  return [...byName].map(([name, values]) => `${name}: ${values.join(', ')}`)
}

export function show(db: Db, rootId: string, depth: number): string[] {
  const out: string[] = []
  const children = db.prepare(
    `SELECT b.id, b.content, b.note, b.task_state AS task, b.kind
       FROM placements p JOIN blocks b ON b.id = p.block_id
      WHERE p.parent_id = ? AND b.id NOT IN (SELECT block_id FROM trash) ORDER BY p.position`,
  )
  const tags = db.prepare('SELECT tag FROM block_tags WHERE block_id = ? ORDER BY created_at').pluck()
  // The shortest start of an id, 8 characters or more, that names it alone:
  // a UUIDv7 starts with its time (EA12c), so rows made in one minute share
  // their first 8.
  const sharing = db.prepare('SELECT COUNT(*) FROM blocks WHERE id LIKE ?').pluck()
  const short = (id: string) => {
    let n = 8
    while (n < id.length && (sharing.get(`${id.slice(0, n)}%`) as number) > 1) n++
    return id.slice(0, n)
  }
  const walk = (parent: string, level: number) => {
    for (const r of children.all(parent) as Array<{ id: string; content: string; note: string; task: string | null; kind: string | null }>) {
      const box = r.task === 'done' ? '[x] ' : r.task === 'todo' ? '[ ] ' : ''
      const tagged = (tags.all(r.id) as string[]).map((t) => ` #${t}`).join('')
      const kind = r.kind === 'search' ? ' (search)' : ''
      const pad = '  '.repeat(level)
      out.push(`${pad}${short(r.id)} ${box}${r.content}${tagged}${kind}`)
      for (const f of fieldsOf(db, r.id)) out.push(`${pad}         · ${f}`)
      if (r.note !== '') out.push(`${pad}         ‣ ${r.note}`)
      if (level + 1 < depth) walk(r.id, level + 1)
    }
  }
  walk(rootId, 0)
  return out
}

// --- watch ------------------------------------------------------------------------------

/** The Inbox's rows in `text`, by id, with their headings' text. */
function inboxRows(text: string): Map<string, string> {
  const sections = scanSections(text)
  const rows = new Map<string, string>()
  for (const id of sections.byId.get(present(LISTS.inbox))?.children ?? []) {
    rows.set(id, (sections.byId.get(id)?.own.split('\n')[0] ?? '').trim())
  }
  return rows
}

function watchInbox(folder: string): void {
  const text = () => joinFolder(readFiles(folder).org).text
  let seen = new Set(inboxRows(text()).keys())
  console.error(`watching the Inbox of ${folder}: ${seen.size} rows there now`)
  let timer: NodeJS.Timeout | null = null
  // The folder and the layout's folders in it, since Aleph and this tool
  // write each file by a rename.
  watch(folder, { recursive: true }, (_event, name) => {
    if (name !== null && !namedByLayout(name)) return
    if (timer !== null) clearTimeout(timer)
    timer = setTimeout(() => {
      let rows: Map<string, string>
      try {
        rows = inboxRows(text())
      } catch (err) {
        console.error(`inbox: unreadable, ${err instanceof Error ? err.message : String(err)}`)
        return
      }
      for (const [id, text] of rows) if (!seen.has(id)) console.log(`inbox: ${id} ${text}`)
      seen = new Set(rows.keys())
    }, 500)
  })
}

// --- running it -------------------------------------------------------------------------

function readOps(source: string): WorkspaceOp[] {
  const json = source.trimStart().startsWith('[') ? source : readFileSync(resolve(source), 'utf8')
  const ops = JSON.parse(json) as unknown
  if (!Array.isArray(ops)) throw new Error('the ops are a JSON array')
  return ops as WorkspaceOp[]
}

function main(): void {
  const given = flag('workspace') ?? process.env['ALEPH_WORKSPACE']
  if (!given) {
    console.error('name the workspace: --workspace <folder>, or set ALEPH_WORKSPACE')
    process.exit(1)
  }
  const folder = resolve(given.replace(/^~/, homedir()))
  const valued = new Set(['--workspace', '--depth'])
  const [command, operand] = process.argv.slice(2).filter((a, i, all) => !a.startsWith('--') && !valued.has(all[i - 1] ?? ''))
  if (command === 'show') {
    const depth = Number(flag('depth') ?? 2)
    withIndex(readFiles(folder), (ctx) => {
      const root = resolveRef(ctx.db, operand ?? 'tasks', new Map(), LISTS)
      for (const line of show(ctx.db, root, depth)) console.log(line)
    })
  } else if (command === 'apply') {
    if (operand === undefined) throw new Error('apply takes the ops: a JSON file or a JSON array')
    const before = readFiles(folder)
    const { files, log } = applyOps(before, readOps(operand))
    for (const line of log) console.log(line)
    if (process.argv.includes('--dry-run')) {
      console.log('dry run: nothing written')
      return
    }
    if (!same(readFiles(folder), before)) {
      throw new Error(`a file in ${folder}, or its trash file, changed while the tool ran: nothing written, run it again`)
    }
    // The trash file first: a running Aleph reloads at the org files'
    // write, and finds the rows there to list.
    if (files.trash !== before.trash) {
      mkdirSync(join(folder, '.aleph'), { recursive: true })
      writeByRename(join(folder, '.aleph', TRASH_FILE), files.trash)
    }
    // The org files it changed, each by a rename, several behind a list.
    sweepStaging()
    const staging = mkdtempSync(join(tmpdir(), 'aleph-backlog-write-'))
    try {
      const written = changes(before, files)
      writeOrgFiles(folder, staging, written)
      console.log(`written: ${[...written.keys()].join(', ') || 'nothing'}`)
    } finally {
      rmSync(staging, { recursive: true, force: true })
    }
  } else if (command === 'watch') {
    watchInbox(folder)
  } else {
    console.error('pnpm backlog show [<ref>] [--depth N] | apply <ops> [--dry-run] | watch   (see scripts/backlog.ts)')
    process.exitCode = 1
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  try {
    main()
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e))
    process.exitCode = 1
  }
}
