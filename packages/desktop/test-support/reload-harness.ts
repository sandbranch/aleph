// The harness of the reload's walks (split of reload.test.ts, docs/plans/split-reload.md, step 8): the corpus, the seeded generator, the edits as an
// editor outside Aleph makes them, the load and the save of a text, the runner that drives a plan through its steps, and the case a reload by file
// is compared in. `reload-plan.test.ts` holds the walks by heading and in steps, `reload-files.test.ts` the walk by file and
// `reload-parts.test.ts` the reads in part and by window; each builds its comparison from these.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { openDatabase } from '../electron/main/db/index.js'
import { loadFiles } from '../electron/main/org-sync/load-files.js'
import { reloadByFiles, reloadByFilesLong, type FilesReload, type FilesReloaded, type Turn } from '../electron/main/org-sync/reload-files.js'
import { textsInPart } from '../electron/main/org-sync/reload-parts.js'
import type { ReloadPlan, Reloaded, WorkspaceTexts } from '../electron/main/org-sync/reload-types.js'
import { renderFolder, renderWorkspace } from '../electron/main/org-sync/sync.js'
import { joinFolder, splitText } from '@aleph/org'
import { hostTimeZone, present } from '@aleph/shared'
import { corpusText, graphDiff, graphOf } from '../electron/main/org-sync/test-support.js'
import { renderTrash } from '../electron/main/org-sync/trash-render.js'
import { syncTagTemplate } from '../electron/main/services/tag-blocks.js'
import { behindNote, type BehindEntry } from '../electron/main/services/labels-behind.js'
import { listRowsApart } from './list-rows.js'

export const NOW = Date.UTC(2026, 9, 28, 12)
export const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gu
const ANCHOR = '00000000-0000-0000-0000-0000000000'

export const corpus: WorkspaceTexts = {
  text: corpusText(),
  trash: readFileSync(join(import.meta.dirname, '..', 'electron', 'main', 'org-sync', 'corpus', 'trash.org'), 'utf8'),
}

/** A seeded generator, so a failing case can be run again. */
export function rng(seed: number): () => number {
  let x = seed * 2654435761 + 1
  return () => {
    x = (x ^ (x << 13)) >>> 0
    x = (x ^ (x >>> 17)) >>> 0
    x = (x ^ (x << 5)) >>> 0
    return x / 4294967296
  }
}

// ---------------------------------------------------------------------------
// Edits to the text, as an editor outside Aleph makes them
// ---------------------------------------------------------------------------

interface Heading {
  /** Its line. */
  at: number
  /** The line after its subtree. */
  end: number
  level: number
  id: string | null
  /** Its title, the stars and the tags left out. */
  title: string
  tags: string[]
}

const DRAWER_ID = /^:ID:\s+(\S+)\s*$/u

export function headings(lines: readonly string[]): Heading[] {
  const out: Heading[] = []
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\*+) (.*)$/u.exec(present(lines[i]))
    if (m === null) continue
    let id: string | null = null
    if (lines[i + 1] === ':PROPERTIES:' || /^(SCHEDULED|DEADLINE|CLOSED):/u.test(lines[i + 1] ?? '')) {
      for (let j = i + 1; j < lines.length && !/^\*+ /u.test(present(lines[j])) && lines[j] !== ':END:'; j++) {
        const d = DRAWER_ID.exec(present(lines[j]))
        if (d) id = present(d[1])
      }
    }
    const t = present(/^(.*?)(?:\s+:([\w@#%:]+):)?\s*$/u.exec(present(m[2])))
    out.push({ at: i, end: lines.length, level: present(m[1]).length, id, title: present(t[1]), tags: t[2] ? t[2].split(':').filter(Boolean) : [] })
  }
  for (let i = 0; i < out.length; i++) {
    const next = out.slice(i + 1).find((h) => h.level <= present(out[i]).level)
    present(out[i]).end = next?.at ?? lines.length
  }
  return out
}

/** An edit to the org file's lines, and to the trash file's, which another writer's trash and restore change. */
type Edit = (lines: string[], pick: <T>(xs: readonly T[]) => T, n: number, trash: string[]) => string | null

const isAnchor = (h: Heading) => h.id?.startsWith(ANCHOR) === true
const below = (lines: string[], root: string) => {
  const hs = headings(lines)
  const r = hs.find((h) => h.id === root)
  return r === undefined ? [] : hs.filter((h) => h.at > r.at && h.at < r.end)
}
export const HOME = '00000000-0000-0000-0000-000000000008'
const TAGS = '00000000-0000-0000-0000-000000000004'
export const PROPERTIES = '00000000-0000-0000-0000-000000000005'
export const LIBRARY = '00000000-0000-0000-0000-000000000002'
export const CALENDAR = '00000000-0000-0000-0000-000000000003'
// The corpus's trail, Lunch with Ana → Ana, and its "mentions" row.
const TRAIL = 'd641b38f-5e2f-47dc-aafc-32c2c6a12c2f'
const TRAIL_MENTIONS = '30322c70-0bdf-4027-b182-3a8aac6b63f2'

export const headingLine = (h: Heading, title: string, tags: string[]) => `${'*'.repeat(h.level)} ${title}${tags.length > 0 ? `  :${tags.join(':')}:` : ''}`

/** Rows a page holds: under Home, the Library and the calendar's days. */
export const rows = (lines: string[]) =>
  [...below(lines, HOME), ...below(lines, LIBRARY), ...below(lines, CALENDAR).filter((h) => h.level > 5)].filter((h) => !isAnchor(h))

export const EDITS: Record<string, Edit> = {
  retitle(lines, pick, n) {
    const h = pick(headings(lines).filter((h) => h.id !== null && !isAnchor(h)))
    lines[h.at] = headingLine(h, `${h.title} edited ${n}`, h.tags)
    return `retitle ${String(h.id)}`
  },
  addSibling(lines, pick, n) {
    const h = pick(rows(lines))
    const withId = n % 2 === 0
    const text = [
      `${'*'.repeat(h.level)} Added ${n}`,
      ...(withId ? [':PROPERTIES:', `:ID: 33333333-0000-4000-a000-${String(n).padStart(12, '0')}`, ':END:'] : []),
    ]
    lines.splice(h.end, 0, ...text)
    return `add after ${h.title}${withId ? ' with an id' : ''}`
  },
  dayTwice(lines, pick, n) {
    // A day typed again after its month's days, holding a row, and at every other seed a note and a tag of its own (backlog #1635).
    const hs = headings(lines)
    const month = pick(below(lines, CALENDAR).filter((h) => h.level === 4 && /^\d{4}-\d{2} /u.test(h.title)))
    const day = pick(hs.filter((h) => h.at > month.at && h.at < month.end && h.level === 5 && /^\d{4}-\d{2}-\d{2} /u.test(h.title)))
    const own = n % 2 === 0
    lines.splice(
      month.end,
      0,
      headingLine(day, day.title, own ? ['twice'] : []),
      ...(own ? [`Typed again ${n}`] : []),
      `****** Row ${n} of the day typed twice`,
    )
    return `type ${day.title} again`
  },
  addChild(lines, pick, n) {
    const h = pick(rows(lines).filter((h) => h.id !== null))
    let at = h.at + 1
    while (at < lines.length && !/^\*+ /u.test(present(lines[at]))) at++
    lines.splice(at, 0, `${'*'.repeat(h.level + 1)} Child ${n}`)
    return `add under ${h.title}`
  },
  remove(lines, pick) {
    const h = pick(rows(lines))
    lines.splice(h.at, h.end - h.at)
    return `remove ${h.title}`
  },
  move(lines, pick) {
    const hs = rows(lines)
    const h = pick(hs)
    const target = pick(hs.filter((t) => t.at < h.at || t.at >= h.end))
    const cut = lines.slice(h.at, h.end).map((l) => (/^\*+ /u.test(l) ? l.replace(/^\*+/u, (s) => '*'.repeat(s.length - h.level + target.level + 1)) : l))
    // Into the target, as its last child; the lines after it shift once it goes.
    const at = target.end
    if (at > h.at) {
      lines.splice(at, 0, ...cut)
      lines.splice(h.at, h.end - h.at)
    } else {
      lines.splice(h.at, h.end - h.at)
      lines.splice(at, 0, ...cut)
    }
    return `move ${h.title} under ${target.title}`
  },
  copy(lines, pick) {
    const h = pick(rows(lines).filter((h) => h.id !== null))
    lines.splice(h.end, 0, ...lines.slice(h.at, h.end))
    return `copy ${h.title} with its ids`
  },
  copyElsewhere(lines, pick) {
    // Pasted with its ids under another row, in Home, a page or a day: in another file, often.
    const hs = rows(lines)
    const h = pick(hs.filter((h) => h.id !== null))
    const target = pick(hs.filter((t) => t.id !== null && (t.at < h.at || t.at >= h.end)))
    copyUnder(lines, h, target)
    return `copy ${h.title} with its ids under ${target.title}`
  },
  tag(lines, pick) {
    const h = pick(rows(lines).filter((h) => h.id !== null))
    const tag = pick(['task', 'event', 'snippet', 'brand_new'])
    if (h.tags.includes(tag)) return null
    lines[h.at] = headingLine(h, h.title, [...h.tags, tag])
    return `tag ${h.title} #${tag}`
  },
  untag(lines, pick) {
    const h = pick(rows(lines).filter((h) => h.tags.length > 0))
    lines[h.at] = headingLine(h, h.title, h.tags.slice(1))
    return `untag ${h.title}`
  },
  value(lines, pick, n) {
    const h = pick(rows(lines).filter((h) => h.id !== null && lines[h.at + 1] === ':PROPERTIES:'))
    const line = pick([
      ':status: [[id:fc000000-0000-4000-a000-000000000001][Todo]]',
      ':status: [[id:fc000000-0000-4000-a000-000000000003][Done]]',
      `:mood: calm ${n}`,
      ':rating: 4',
      ':hora: <2026-11-02 Mon>',
    ])
    const end = lines.indexOf(':END:', h.at)
    const key = present(line.split(' ')[0])
    const was = lines.slice(h.at + 1, end).findIndex((l) => l.startsWith(`${key} `))
    if (was >= 0) lines[h.at + 1 + was] = line
    else lines.splice(end, 0, line)
    return `${h.title} ${line}`
  },
  note(lines, pick, n) {
    const h = pick(rows(lines).filter((h) => h.id !== null && lines[h.at + 1] === ':PROPERTIES:'))
    lines.splice(lines.indexOf(':END:', h.at) + 1, 0, `A line typed in Emacs, ${n}.`)
    return `note on ${h.title}`
  },
  link(lines, pick) {
    const h = pick(rows(lines).filter((h) => h.id !== null))
    const target = pick(headings(lines).filter((t) => t.id !== null && !isAnchor(t) && t.id !== h.id))
    let at = h.at + 1
    while (at < lines.length && !/^\*+ /u.test(present(lines[at]))) at++
    lines.splice(at, 0, `${'*'.repeat(h.level + 1)} [[id:${String(target.id)}][${target.title.replace(/[[\]]/gu, '')}]]`)
    return `place ${target.title} under ${h.title}`
  },
  bareLink(lines, pick) {
    // A link with no label typed alone on a heading: a place of its node, as
    // one with its label is (the user's answer, 2026-11-26).
    const h = pick(rows(lines).filter((h) => h.id !== null))
    const target = pick(headings(lines).filter((t) => t.id !== null && !isAnchor(t) && t.id !== h.id))
    let at = h.at + 1
    while (at < lines.length && !/^\*+ /u.test(present(lines[at]))) at++
    lines.splice(at, 0, `${'*'.repeat(h.level + 1)} [[${pick(['id', 'ref'])}:${String(target.id)}]]`)
    return `place ${target.title} under ${h.title} with no label`
  },
  formula(lines, pick, n) {
    // A formula row typed in Emacs (FX2): `:KIND: formula` in its drawer, a
    // name and a formula over a link as its text, and, every other time, a
    // link line placing it under another row, labelled with its name.
    const hs = rows(lines).filter((h) => h.id !== null)
    const h = pick(hs)
    const target = pick(headings(lines).filter((t) => t.id !== null && !isAnchor(t)))
    const id = `f0a00000-0000-4000-a000-${String(n).padStart(12, '0')}`
    let at = h.at + 1
    while (at < lines.length && !/^\*+ /u.test(present(lines[at]))) at++
    const title = `Share ${n} =[[id:${String(target.id)}][${target.title.replace(/[[\]]/gu, '')}]]/2`
    lines.splice(at, 0, `${'*'.repeat(h.level + 1)} ${title}`, ':PROPERTIES:', `:ID: ${id}`, ':KIND: formula', ':END:')
    if (n % 2 === 1) return `a formula under ${h.title}`
    const elsewhere = pick(rows(lines).filter((r) => r.id !== null && r.id !== id && r.id !== h.id))
    let under = elsewhere.at + 1
    while (under < lines.length && !/^\*+ /u.test(present(lines[under]))) under++
    lines.splice(under, 0, `${'*'.repeat(elsewhere.level + 1)} [[id:${id}][Share ${n}]]`)
    return `a formula under ${h.title}, placed again under ${elsewhere.title}`
  },
  unlink(lines, pick) {
    const h = pick(headings(lines).filter((h) => h.id === null && /^\[\[(id|ref):[^\]]+\](?:\[[^\]]*\])?\]$/u.test(h.title) && h.end === h.at + 1))
    lines.splice(h.at, 1)
    return `remove the line placing ${h.title}`
  },
  task(lines, pick) {
    const h = pick(rows(lines).filter((h) => h.id !== null))
    const m = /^(TODO|DONE) (.*)$/u.exec(h.title)
    const title = m === null ? `TODO ${h.title}` : m[1] === 'TODO' ? `DONE ${String(m[2])}` : present(m[2])
    lines[h.at] = headingLine(h, title, h.tags)
    return `task ${title}`
  },
  renameField(lines, pick, n) {
    const h = pick(below(lines, PROPERTIES).filter((h) => h.level === 3))
    lines[h.at] = headingLine(h, `${h.title}${n % 3}`, h.tags)
    return `rename the field ${h.title}`
  },
  renameTag(lines, pick, n) {
    const h = pick(below(lines, TAGS).filter((h) => h.level === 3))
    lines[h.at] = headingLine(h, `${h.title}_${n % 3}`, [])
    return `rename the tag ${h.title}`
  },
  bind(lines, pick) {
    const fields = pick(below(lines, TAGS).filter((h) => h.level === 4 && h.title === 'Fields'))
    const def = pick(below(lines, PROPERTIES).filter((h) => h.level === 3 && h.id !== null))
    lines.splice(fields.end, 0, `***** [[ref:${String(def.id)}][${def.title}]]`)
    return `bind ${def.title}`
  },
  templateRow(lines, pick, n) {
    const t = pick(below(lines, TAGS).filter((h) => h.level === 4 && h.title === 'Template'))
    lines.splice(t.end, 0, `***** Template row ${n}`)
    return 'a template row'
  },
  day(lines, pick, n) {
    const month = pick(below(lines, CALENDAR).filter((h) => h.level === 4))
    const m = /^(\d{4})-(\d{2})/u.exec(month.title)
    if (m === null) return null
    const d = 1 + (n % 27)
    const date = new Date(Number(m[1]), Number(m[2]) - 1, d)
    const name = date.toLocaleDateString('en-US', { weekday: 'long' })
    lines.splice(month.end, 0, `***** ${String(m[1])}-${String(m[2])}-${String(d).padStart(2, '0')} ${name}`, `****** On that day, ${n}`)
    return `a day typed in ${month.title}`
  },
  trashRow(lines, pick, n, trash) {
    // Another writer's trash: the subtree leaves the org file for the trash file.
    const hs = headings(lines)
    const h = pick(rows(lines).filter((h) => h.id !== null))
    const parent = [...hs].reverse().find((p) => p.at < h.at && p.level < h.level)
    if (parent === undefined || parent.id === null) return null
    const prev = [...hs].reverse().find((p) => p.at < h.at && p.level === h.level && p.at > parent.at)
    const cut = lines.splice(h.at, h.end - h.at).map((l) => (/^\*+ /u.test(l) ? l.slice(h.level - 1) : l))
    const end = cut.indexOf(':END:')
    if (end === -1) return null
    const minute = 10 + (n % 40)
    const from = `:TRASHED_FROM: [[id:${parent.id}][${parent.title}]]${prev?.id ? ` after [[id:${prev.id}][${prev.title}]]` : ''}`
    cut.splice(end, 0, `:TRASHED: [2026-10-28 Wed 11:${minute}]`, from)
    trash.splice(trash.length - (trash.at(-1) === '' ? 1 : 0), 0, ...cut)
    return `trash ${h.title}`
  },
  restoreRow(lines, pick, _n, trash) {
    // Another writer's restore: the entry goes back to the org file, under Home.
    const entries = headings(trash).filter((h) => h.level === 1)
    const e = pick(entries)
    const cut = trash.splice(e.at, e.end - e.at).filter((l) => !l.startsWith(':TRASHED'))
    const home = present(headings(lines).find((h) => h.id === HOME))
    lines.splice(home.end, 0, ...cut.map((l) => (/^\*+ /u.test(l) ? `**${l}` : l)))
    return `restore ${e.title}`
  },
  forgetRow(_lines, pick, _n, trash) {
    // Another writer's delete for good: the entry leaves the trash file.
    const e = pick(headings(trash).filter((h) => h.level === 1))
    trash.splice(e.at, e.end - e.at)
    return `delete ${e.title} for good`
  },
  // The shapes of docs/plans/leaner-files.md, as an older file meets them.
  bareDay(lines, pick) {
    // A day's drawer taken off: a load gives it the id its date gives it.
    const h = pick(below(lines, CALENDAR).filter((h) => h.level === 5 && lines[h.at + 1] === ':PROPERTIES:'))
    const end = lines.indexOf(':END:', h.at)
    lines.splice(h.at + 1, end - h.at)
    return `bare ${h.title}`
  },
  propertyAsDrawer(lines, pick) {
    // A property heading's link line written back as its title and a
    // `:PROPERTY:` drawer, as a hand edit or a History version brings it.
    const at = pick(
      lines.flatMap((l, i) => {
        const m = /^(\*+) \[\[id:[^\]]+\]\[.*\]\]$/u.exec(l)
        if (m === null) return []
        // Its Properties heading, a level up, holds the marker.
        for (let j = i - 1; j >= 0; j--) {
          const up = /^(\*+) /u.exec(present(lines[j]))
          if (up === null) continue
          if (present(up[1]).length >= present(m[1]).length) continue
          return present(up[1]).length === present(m[1]).length - 1 && lines[j + 1] === ':PROPERTIES:' && lines[j + 2] === ':KIND: properties' ? [i] : []
        }
        return []
      }),
    )
    const m = present(/^(\*+) \[\[id:([^\]]+)\]\[(.*)\]\]$/u.exec(present(lines[at])))
    const title = present(m[3]).replaceAll('\u200b', '')
    lines.splice(at, 1, `${String(m[1])} ${title}`, ':PROPERTIES:', `:PROPERTY: ${String(m[2])}`, ':END:')
    return `property ${title} with a drawer`
  },
  freeTypeOn(lines, pick) {
    // A definition's default type or multi written out, as an older file holds it.
    const p = present(headings(lines).find((h) => h.id === PROPERTIES))
    const defs = headings(lines).filter((h) => h.at > p.at && h.at < p.end && h.level === p.level + 1 && h.id !== null)
    const d = pick(defs)
    const end = lines.indexOf(':END:', d.at)
    const drawer = lines.slice(d.at + 1, end)
    const choices = [
      ...(drawer.some((l) => l.startsWith(':TYPE: ')) ? [] : [':TYPE: free']),
      ...(drawer.some((l) => l.startsWith(':MULTI: ')) ? [] : [':MULTI: true']),
    ]
    if (choices.length === 0) return null
    const line = pick(choices)
    // After its id and times, where the writer wrote it.
    let at = d.at + 2
    while (at < end && /^:(ID|CREATED|UPDATED|TYPE): /u.test(present(lines[at]))) at++
    lines.splice(at, 0, line)
    return `${line} written on ${d.title}`
  },
  placeValue(lines, pick) {
    // A link line naming a value's node, typed under a row: a second place of
    // a node that lived in its field alone (docs/plans/values-as-places.md).
    const hs = headings(lines)
    const values = hs.filter((v) => {
      if (v.id === null) return false
      const outline = [...hs].reverse().find((up) => up.at < v.at && up.level <= v.level - 2)
      return outline !== undefined && outline.level === v.level - 2 && lines[outline.at + 1] === ':PROPERTIES:' && lines[outline.at + 2] === ':KIND: properties'
    })
    const target = pick(values)
    const h = pick(rows(lines).filter((h) => h.id !== null && h.id !== target.id && (h.at < target.at || h.at >= target.end)))
    let at = h.at + 1
    while (at < lines.length && !/^\*+ /u.test(present(lines[at]))) at++
    lines.splice(at, 0, `${'*'.repeat(h.level + 1)} [[id:${String(target.id)}][${target.title.replace(/[[\]]/gu, '')}]]`)
    return `place the value ${target.title} under ${h.title}`
  },
}
export function edit(texts: WorkspaceTexts, seed: number, count: number): { texts: WorkspaceTexts; done: string[] } {
  const r = rng(seed)
  const pick = <T>(xs: readonly T[]): T => {
    if (xs.length === 0) throw new Error('nothing to pick')
    return present(xs[Math.floor(r() * xs.length)])
  }
  const lines = texts.text.split('\n')
  const trash = texts.trash.split('\n')
  const done: string[] = []
  const names = Object.keys(EDITS)
  for (let tries = 0; done.length < count && tries < count * 10; tries++) {
    const name = pick(names)
    const copy = [...lines]
    const trashCopy = [...trash]
    try {
      const what = present(EDITS[name])(copy, pick, seed * 100 + tries, trashCopy)
      if (what === null) continue
      lines.splice(0, lines.length, ...copy)
      trash.splice(0, trash.length, ...trashCopy)
      done.push(what)
    } catch {
      // Nothing to pick for this edit here.
      continue
    }
  }
  return { texts: { text: lines.join('\n'), trash: trash.join('\n') }, done }
}

// ---------------------------------------------------------------------------
// Two indexes, compared
// ---------------------------------------------------------------------------

/**
 * Each id a load minted (a heading with none, a copy's, a whole-line value's
 * block) read by where it sits and what it says, so two loads compare.
 */
function canonical(db: Database, known: ReadonlySet<string>): (text: string) => string {
  const memo = new Map<string, string>()
  const block = db.prepare('SELECT content FROM blocks WHERE id = ?').pluck()
  const parents = db
    .prepare("SELECT parent_id FROM placements WHERE block_id = ? ORDER BY parent_id = '00000000-0000-0000-0000-000000000002', is_reference, rowid")
    .pluck()
  const name = (id: string, depth = 0): string => {
    if (known.has(id) || depth > 20) return id
    const had = memo.get(id)
    if (had !== undefined) return had
    // Escaped as a JSON string's insides: the name lands in one.
    const content = JSON.stringify((block.get(id) as string | undefined) ?? '?').slice(1, -1)
    const parent = parents.get(id) as string | undefined
    const out = `<${content}${parent === undefined ? '' : ` under ${name(parent, depth + 1)}`}>`
    memo.set(id, out)
    return out
  }
  return (text) => text.replace(UUID, (id) => name(id))
}

export function graphText(db: Database, known: ReadonlySet<string>) {
  const g = graphOf(db)
  const c = canonical(db, known)
  const named = JSON.parse(c(JSON.stringify(g))) as Record<string, unknown>
  // Sorted again by the names: a list sorted by id sorts by them now. A
  // parent's children and a block's values keep their order among themselves.
  const by = (cut: string) => (x: unknown) => (typeof x === 'string' ? present(x.split(cut)[0]) : JSON.stringify(x))
  const sorts: Record<string, (x: unknown) => string> = { children: by(' > '), values: by(' = '), listed: () => '' }
  const search = named['search'] as Record<string, string[]>
  for (const words of Object.keys(search)) search[words] = [...present(search[words])].sort()
  for (const [key, value] of Object.entries(named)) {
    if (!Array.isArray(value)) continue
    const keyOf = sorts[key] ?? ((x: unknown) => (typeof x === 'string' ? x : JSON.stringify(x)))
    named[key] = value
      .map((x, i) => ({ x, i, k: keyOf(x) }))
      .sort((p, q) => (p.k < q.k ? -1 : p.k > q.k ? 1 : p.i - q.i))
      .map((e) => e.x)
  }
  return named as typeof g
}

/** Done, in the corpus: four values name it, in Home's file and the Library's, and a tag's task setting. */
export const DONE = 'fc000000-0000-4000-a000-000000000003'
export const DONE_RENAMED = 'Done and dusted'
/** The reloads made with Done renamed and its holders behind, and those whose load read a note naming a node. */

export const load = (texts: WorkspaceTexts, dir: string, behind?: ReadonlyMap<string, BehindEntry>): Database => {
  const db = openDatabase(dir)
  loadFiles(db, texts.text, { zone: hostTimeZone(), trash: texts.trash, now: NOW, ...(behind === undefined ? {} : { behind }) })
  return db
}

export const saved = (db: Database): WorkspaceTexts => {
  const { text, written } = renderWorkspace(db)
  return { text, trash: renderTrash(db, written).text }
}

/** What the reloads driven a step at a time ran: how many, their steps, and the steps of the tries that then threw for a file and rolled back. */
export const stepped = { reloads: 0, steps: 0, undone: 0, turns: 0, kinds: [] as string[] }

/**
 * A plan's steps one at a time, in one transaction held open across them
 * with the foreign keys off, as the write line runs a reload of many
 * headings (EA15b part 4, step 7). A step that throws rolls everything back.
 * Each step's count stands between the one before it and the plan's size.
 */
export function stepThrough(db: Database, plan: ReloadPlan): Reloaded {
  db.pragma('foreign_keys = OFF')
  try {
    db.exec('BEGIN IMMEDIATE')
    let ran = 0
    try {
      let last = 0
      let step = plan.steps.next()
      while (step.done !== true) {
        if (!db.inTransaction) throw new Error('a step ended the transaction')
        if (step.value < last || step.value > plan.size) throw new Error(`a step counted ${step.value} after ${last}, of ${plan.size}`)
        last = step.value
        stepped.steps++
        ran++
        step = plan.steps.next()
      }
      db.exec('COMMIT')
      stepped.reloads++
      return step.value
    } catch (err) {
      if (db.inTransaction) db.exec('ROLLBACK')
      // A file the try needs (`NeedFiles`): the steps it ran before asking were written and undone.
      if (err instanceof Error && 'need' in err) stepped.undone += ran
      throw err
    }
  } finally {
    db.pragma('foreign_keys = ON')
  }
}

/**
 * `EDITS[name]` made to the text at six seeds, each reloaded and compared by `compare`: how many seeds it changed
 * something at, and the first two differences spelled out. `RELOAD_ONE_EDIT_SEEDS=150` runs more seeds by hand
 * (backlog #1512: the gaps of 2026-12-10 stood at seeds 19 to 148), and the failures then start with every seed that differs.
 */
export function oneEditAtSixSeeds(
  name: string,
  compare: (change: (before: WorkspaceTexts) => WorkspaceTexts) => string,
): { applied: number; failures: string } {
  const seeds = Number(process.env['RELOAD_ONE_EDIT_SEEDS'] ?? 6)
  const failures: string[] = []
  const differ: number[] = []
  const applied: string[] = []
  for (let seed = 1; seed <= seeds; seed++) {
    let what: string | null = null
    const diff = compare((before) => {
      const r = rng(seed)
      const pick = <T>(xs: readonly T[]): T => {
        if (xs.length === 0) throw new Error('nothing to pick')
        return present(xs[Math.floor(r() * xs.length)])
      }
      const lines = before.text.split('\n')
      const trash = before.trash.split('\n')
      try {
        what = present(EDITS[name])(lines, pick, seed, trash)
      } catch {
        what = null
      }
      return { text: lines.join('\n'), trash: trash.join('\n') }
    })
    if (what !== null) applied.push(what)
    if (what !== null && diff !== '') {
      failures.push(`seed ${seed}, ${String(what)}:\n${diff}`)
      differ.push(seed)
    }
  }
  const spelled = failures.slice(0, 2).join('\n\n')
  return { applied: applied.length, failures: seeds > 6 && differ.length > 0 ? `seeds ${differ.join(', ')} differ\n${spelled}` : spelled }
}

/**
 * How much the reloads by file read, of every file the folder holds; and of
 * the last one, the files it read whole, the headings its parts kept, the
 * tries it took, and its last try's files read in part with each file's
 * text as that try read it.
 */
export const reads = {
  read: 0,
  all: 0,
  reloads: 0,
  whole: 0,
  kept: 0,
  tries: 0,
  parts: new Set<string>() as ReadonlySet<string>,
  after: new Map<string, string>() as ReadonlyMap<string, string>,
}

/**
 * Load the corpus, take the files a save writes, make `change` to their
 * joined text and cut it into files again; reload by file from the files
 * that differ, each read in part (`textsInPart`, EA15b part 4) until the
 * reload asks for it whole, load the folder afresh, and compare the two.
 */
export function compareByFiles(change: (before: WorkspaceTexts) => WorkspaceTexts, from: WorkspaceTexts = corpus): string {
  const made = filesCase(change, from)
  try {
    return made.compare(reloadByFiles(made.kept, made.reload, made.opts))
  } finally {
    made.close()
  }
}

/** `compareByFiles` for an edit made to the files themselves, which one text cut again would put in other files: a date typed in the file above its own. */
export function compareFilesEdited(changeFiles: (files: Map<string, string>) => void, from: WorkspaceTexts = corpus): string {
  const made = filesCase((before) => before, from, changeFiles)
  try {
    return made.compare(reloadByFiles(made.kept, made.reload, made.opts))
  } finally {
    made.close()
  }
}

/**
 * `compareByFiles`, the reload in steps (EA15b part 4, step 7): each try's
 * plan run a step at a time in a transaction of its own
 * (`reloadByFilesLong`), a try that needs another file rolled back whole,
 * and each try a task of its own (part 4b, step 7).
 */
export async function compareByFilesInSteps(change: (before: WorkspaceTexts) => WorkspaceTexts, from: WorkspaceTexts = corpus): Promise<string> {
  const made = filesCase(change, from)
  try {
    // Every plan through the steps, whatever its size, and a turn of the loop at each turn.
    const turn = (at: Turn) => {
      stepped.turns++
      stepped.kinds.push(at.turn)
      return new Promise<void>((resolve) => setImmediate(resolve))
    }
    return made.compare(await reloadByFilesLong(made.kept, made.reload, { ...made.opts, long: 0 }, async (plan) => stepThrough(made.kept, plan), turn))
  } finally {
    made.close()
  }
}

/**
 * What a reload by file reads from, the folder's files `files` changed to
 * `afterFiles` outside Aleph: the files that differ, each read in part
 * (`textsInPart`, EA15b part 4) until the reload asks for it whole, as the
 * session's watch hands them over.
 */
export function filesReload(files: ReadonlyMap<string, string>, afterFiles: ReadonlyMap<string, string>, trash: FilesReload['trash']): FilesReload {
  const changed = new Map<string, string | null>()
  for (const [path, text] of afterFiles) if (files.get(path) !== text) changed.set(path, text)
  for (const path of files.keys()) if (!afterFiles.has(path)) changed.set(path, null)
  const among = (texts: ReadonlyMap<string, string>, paths: ReadonlySet<string>) => new Map([...texts].filter(([path]) => paths.has(path)))
  return {
    changed,
    all: new Set([...files.keys(), ...afterFiles.keys()]),
    texts: (paths, whole, keep, open) => {
      const part = textsInPart(among(files, paths), among(afterFiles, paths), whole, new Map(), keep, open)
      reads.kept = part.kept
      reads.parts = part.parts
      reads.after = part.after
      return {
        before: joinFolder(part.before).text,
        after: joinFolder(part.after).text,
        conflicts: 0,
        parts: part.parts,
        ajar: part.ajar,
        windowed: part.windowed,
      }
    },
    trash,
  }
}

/** A reload by file's case: the index to reload, what it reloads from, and the comparison of its result with a fresh load. */
function filesCase(change: (before: WorkspaceTexts) => WorkspaceTexts, from: WorkspaceTexts, changeFiles?: (files: Map<string, string>) => void) {
  const root = mkdtempSync(join(tmpdir(), 'aleph-reload-files-'))
  let kept: Database | null = null
  const close = () => {
    kept?.close()
    rmSync(root, { recursive: true, force: true })
  }
  try {
    const first = load(from, join(root, 'first'))
    const rendered = renderFolder(first)
    const files = rendered.files
    const before: WorkspaceTexts = { text: joinFolder(files).text, trash: renderTrash(first, rendered.written).text }
    first.close()
    const index = load(before, join(root, 'kept'))
    kept = index
    const edited = change(before)
    const afterFiles = changeFiles === undefined ? splitText(edited.text, hostTimeZone(), NOW) : new Map(files)
    changeFiles?.(afterFiles)
    const reload = filesReload(files, afterFiles, { before: before.trash, after: edited.trash })
    const all = reload.all
    const opts = {
      syncTagTemplate: (dd: Database, tag: string, at: number) => {
        syncTagTemplate({ db: dd, requestOrgSync: () => {} }, tag, at)
      },
      now: NOW,
    }
    const compare = (reloaded: FilesReloaded): string => {
      if (!reloaded.ok) return `refused: ${reloaded.reason}`
      const counts = listRowsApart(index, 'the kept list counts after the reload')
      if (counts !== '') return counts
      reads.read += reloaded.read
      reads.all += all.size
      reads.reloads++
      reads.whole = reloaded.whole
      reads.tries = reloaded.tries
      // With the note of renames still catching up, as `compare()` loads: a
      // reload's index is what a load of the files with the note builds.
      const fresh = load({ text: joinFolder(afterFiles).text, trash: edited.trash }, join(root, 'fresh'), behindNote(index))
      try {
        const known = new Set([...joinFolder(afterFiles).text.matchAll(UUID), ...edited.trash.matchAll(UUID)].map((m) => m[0]))
        const k = graphText(index, known)
        const f = graphText(fresh, known)
        const diff = graphDiff(k, f)
        if (!diff.includes('file: ')) return diff
        const kl = k.file.split('\n')
        const fl = f.file.split('\n')
        const at = kl.findIndex((l, i) => l !== fl[i])
        return `${diff}\n  reloaded: ${kl.slice(Math.max(0, at - 3), at + 4).join('\n            ')}\n  loaded:   ${fl.slice(Math.max(0, at - 3), at + 4).join('\n            ')}`
      } finally {
        fresh.close()
      }
    }
    return { kept: index, reload, opts, compare, close }
  } catch (err) {
    close()
    throw err
  }
}

/** The edit of seed 267: the trail's "mentions" row placed again, as a link line, first under the trail. */
export function placeTrailRowFirst(before: WorkspaceTexts): WorkspaceTexts {
  const lines = before.text.split('\n')
  const trail = headings(lines).find((h) => h.id === TRAIL)
  const row = headings(lines).find((h) => h.id === TRAIL_MENTIONS)
  if (trail === undefined || row === undefined) throw new Error('the corpus holds no trail')
  let at = trail.at + 1
  while (at < lines.length && !/^\*+ /u.test(present(lines[at]))) at++
  lines.splice(at, 0, `${'*'.repeat(trail.level + 1)} [[id:${TRAIL_MENTIONS}][${row.title.replace(/[[\]]/gu, '')}]]`)
  return { text: lines.join('\n'), trash: before.trash }
}

/** An edit to the text's lines, around the heading of `id`. */
export function atHeading(id: string, change: (lines: string[], h: Heading) => void): (before: WorkspaceTexts) => WorkspaceTexts {
  return (before) => {
    const lines = before.text.split('\n')
    const h = headings(lines).find((h) => h.id === id)
    if (h === undefined) throw new Error(`the corpus holds no ${id}`)
    change(lines, h)
    return { text: lines.join('\n'), trash: before.trash }
  }
}

/** The subtree of `h` copied with its ids as the last child of `target`, as a paste in Emacs makes it. */
function copyUnder(lines: string[], h: Heading, target: Heading): void {
  const copy = lines.slice(h.at, h.end).map((l) => (/^\*+ /u.test(l) ? l.replace(/^\*+/u, (s) => '*'.repeat(s.length - h.level + target.level + 1)) : l))
  lines.splice(target.end, 0, ...copy)
}

/** The heading of `id` copied with its ids, and what is under it, as the last child of the heading of `target`. */
export const copiedUnder = (id: string, target: string) =>
  atHeading(id, (lines, h) => {
    const t = headings(lines).find((x) => x.id === target)
    if (t === undefined) throw new Error(`the corpus holds no ${target}`)
    copyUnder(lines, h, t)
  })

/** A heading gone, with what is under it. */
export const removed = (id: string) => atHeading(id, (lines, h) => void lines.splice(h.at, h.end - h.at))

/** The ids of the headings in a file's text, in order. */
export const idsOf = (text: string | undefined) => [...(text ?? '').matchAll(/^:ID:\s+(\S+)$/gmu)].map((m) => present(m[1]))
