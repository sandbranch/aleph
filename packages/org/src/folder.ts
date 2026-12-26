// The workspace as a folder of org files (EA12,
// docs/plans/ea12-the-folder-of-org-files.md, The folder).
//
//   home.org  library.org  calendar.org  tags.org  properties.org  favorites.org
//   calendar/2026.org      a year's own lines
//   calendar/2026-10.org   a month: its own lines, its days
//   library/2026-10.org    the Library's pages made that month
//
// Each of Root's anchors starts a file named for it, and so does each year
// and each month of the Calendar. A file named for a node holds the node's
// own lines at its top, as Org's file-level property drawer with the
// heading's text as `#+title:`, and the node's children as level-1 headings.
// A month's and a day's drawer holds its `:ID:` and no times: its date is
// its time (docs/plans/leaner-files.md).
// The Calendar's, the Library's and a year's file is written only while it
// says something a load wouldn't make anyway (EA12c, `quietTop`): their ids
// are fixed or their date's, and their times say nothing, so a folder holds
// none of the three until one holds a note, a heading or a title of its own.
// A Library month is no node: it holds the pages whose `:CREATED:` falls in
// it, at level 1. The folder is Root, which no file holds: the join makes it
// with its fixed id and Home's creation time.
//
// `serializeFolder` (./serialize.ts) writes the index's tree cut into these
// files; `joinFolder` puts them back into the one text a load reads, each
// heading at its depth under Root, so the load and its passes read the folder
// as they read one file. A join of what the writer wrote is `serialize`'s
// text, Root's own lines aside. For that, a parent whose children are files
// lists them first, in their files' order, then the children its file holds:
// the Calendar and each year their dated children in date order, and the
// Library its pages in the order they were made.

import { ANCHOR_LABELS, monthHeading, present, readMonthHeading, readYearHeading, wallTime, yearBlockId, yearOfId, now as clockNow } from '@aleph/shared'
import { createdOfId, parseCreatedValue } from './timestamp.js'
import {
  DAYS_BLOCK_ID,
  FAVORITES_BLOCK_ID,
  HOME_BLOCK_ID,
  LIBRARY_BLOCK_ID,
  PROPERTIES_BLOCK_ID,
  PROPERTIES_KIND,
  ROOT_BLOCK_ID,
  TAGS_BLOCK_ID,
} from './types.js'

/** The file a workspace folder is known by: an open needs it. */
export const HOME_FILE = 'home.org'

/** Root's anchors, each with its file, in the order a load reads them. */
export const ANCHOR_FILES: ReadonlyArray<readonly [id: string, path: string]> = [
  [HOME_BLOCK_ID, HOME_FILE],
  [LIBRARY_BLOCK_ID, 'library.org'],
  [DAYS_BLOCK_ID, 'calendar.org'],
  [TAGS_BLOCK_ID, 'tags.org'],
  [PROPERTIES_BLOCK_ID, 'properties.org'],
  [FAVORITES_BLOCK_ID, 'favorites.org'],
]

export const ANCHOR_FILE: ReadonlyMap<string, string> = new Map(ANCHOR_FILES)

/** The folders the layout writes in, beside the workspace's own. */
export const CALENDAR_DIR = 'calendar'
export const LIBRARY_DIR = 'library'

const pad = (n: number): string => String(n).padStart(2, '0')

/** A year's file. */
export function yearFile(y: number): string {
  return `${CALENDAR_DIR}/${y}.org`
}

/** A month's file; `m` is 1–12. */
export function monthFile(y: number, m: number): string {
  return `${CALENDAR_DIR}/${y}-${pad(m)}.org`
}

/**
 * The Library month a page made at `createdAt` lives in, in the workspace's
 * home zone, as its drawer writes it (docs/plans/home-time-zone.md): a trip
 * moves no page between files.
 */
export function libraryFile(createdAt: number, zone: string): string {
  const ms = Number.isFinite(createdAt) && !Number.isNaN(new Date(createdAt).getTime()) ? createdAt : 0
  const at = wallTime(ms, zone)
  return `${LIBRARY_DIR}/${at.y}-${pad(at.m)}.org`
}

const YEAR_FILE = /^calendar\/(\d{4})\.org$/u
const MONTH_FILE = /^calendar\/(\d{4})-(\d{2})\.org$/u
const LIBRARY_FILE = /^library\/(-?\d+)-(\d{2})\.org$/u

/** A month read off a path, when it names one: `m` is 1–12. */
function readMonth(match: RegExpExecArray | null): { y: number; m: number } | null {
  if (match === null) return null
  const m = Number(match[2])
  return m >= 1 && m <= 12 ? { y: Number(match[1]), m } : null
}

/**
 * Whether a path inside the workspace folder is one the layout names: the
 * files a load reads, and the ones a listing of the folder offers it.
 */
export function namedByLayout(path: string): boolean {
  return (
    ANCHOR_FILES.some(([, p]) => p === path) ||
    YEAR_FILE.test(path) ||
    readMonth(MONTH_FILE.exec(path)) !== null ||
    readMonth(LIBRARY_FILE.exec(path)) !== null
  )
}

// --- a node's own lines at the top of its file ------------------------------------

/**
 * Whether a node's times say nothing (EA12c): the Calendar and the Library,
 * whose ids are fixed, and a year, whose id is its date's. The writer
 * writes them no times, and a load dates them itself. A month and a day
 * write none either, the writer telling them by where they stand or by
 * their date ids (docs/plans/leaner-files.md, `renderBlock`).
 */
export function isQuietNode(id: string): boolean {
  return id === DAYS_BLOCK_ID || id === LIBRARY_BLOCK_ID || yearOfId(id) !== null
}

/**
 * The top a quiet node's file would hold if it said nothing: the drawer with
 * its id, and its title. A file that holds this alone isn't written, and the
 * join makes it where the file is missing. Null for any other node. A
 * month's file is never quiet: written, it holds its days.
 */
export function quietTop(id: string): string | null {
  const year = yearOfId(id)
  const title = year !== null ? String(year) : id === DAYS_BLOCK_ID || id === LIBRARY_BLOCK_ID ? ANCHOR_LABELS[id] : undefined
  return title === undefined ? null : `:PROPERTIES:\n:ID: ${id}\n:END:\n#+title: ${title}\n`
}

/**
 * A node's own lines as its file's top: the property drawer first, which Org
 * reads as the file's own (org-roam's file nodes use it), then its heading's
 * text as `#+title:`, then its planning line and its note. `own` is what the
 * walk renders after a heading's stars: the heading's text, the planning
 * line, the drawer and the note, each ending its line.
 */
export function ownLinesAsTop(own: string): string {
  const eol = own.indexOf('\n')
  const headline = own.slice(0, eol)
  let rest = own.slice(eol + 1)
  let planning = ''
  if (!rest.startsWith(':PROPERTIES:\n')) {
    const end = rest.indexOf('\n')
    planning = rest.slice(0, end + 1)
    rest = rest.slice(end + 1)
  }
  const close = rest.indexOf('\n:END:\n')
  if (!rest.startsWith(':PROPERTIES:\n') || close === -1) return `#+title:${headline}\n${planning}${rest}`
  const drawer = rest.slice(0, close + ':END:\n'.length + 1)
  return `${drawer}#+title:${headline}\n${planning}${rest.slice(drawer.length)}`
}

const PLANNING = /^(CLOSED|SCHEDULED|DEADLINE): /u
const TITLE = /^#\+title:/iu

interface Top {
  /** Lines before the drawer: home.org's are the workspace's preamble. */
  preamble: string
  /** The node's own lines, as a heading after its stars holds them. */
  own: string
  /** The drawer's `:CREATED:` value, as written; null with none. */
  created: string | null
}

/**
 * A file's top read back into its node's own lines: `ownLinesAsTop`'s
 * inverse. A top an edit outside Aleph left otherwise still reads: with no
 * `#+title:`, the heading takes `title`; with no drawer, an anchor's file
 * gives it the anchor's id, which the path says, and a year's or a month's
 * gets one from the load.
 */
function readTop(top: string, title: string, anchorId: string | null): Top {
  const lines = top === '' ? [] : top.replace(/\n$/u, '').split('\n')
  const open = lines.findIndex(l => l.trim() === ':PROPERTIES:')
  const close = open === -1 ? -1 : lines.findIndex((l, i) => i > open && l.trim() === ':END:')
  const line = (l: string) => `${l}\n`
  if (open === -1 || close === -1) {
    const at = lines.findIndex(l => TITLE.test(l))
    const headline = at === -1 ? ` ${title}` : titleOf(present(lines[at]))
    const drawer = anchorId === null ? '' : `:PROPERTIES:\n:ID: ${anchorId}\n:END:\n`
    const body = lines.filter((_, i) => i !== at).map(line).join('')
    return { preamble: '', own: `${headline}\n${drawer}${body}`, created: null }
  }
  const preamble = lines.slice(0, open).map(line).join('')
  const drawer = lines.slice(open, close + 1).map(line).join('')
  const created = lines.slice(open + 1, close).map(createdValue).find(v => v !== undefined) ?? null
  let next = close + 1
  let headline = ` ${title}`
  if (next < lines.length && TITLE.test(present(lines[next]))) headline = titleOf(present(lines[next++]))
  let planning = ''
  if (next < lines.length && PLANNING.test(present(lines[next]))) planning = line(present(lines[next++]))
  const body = lines.slice(next).map(line).join('')
  return { preamble, own: `${headline}\n${planning}${drawer}${body}`, created }
}

/**
 * A drawer line's `:CREATED:` value, trimmed; undefined for any other line, and
 * for a value a line break sits inside. Trimmed by `trim`: a `(.*?)\s*$`
 * pattern is tried from each space of a long run (#2024).
 */
function createdValue(line: string): string | undefined {
  const key = /^\s*:CREATED:/iu.exec(line)
  if (key === null) return undefined
  const value = line.slice(key[0].length).trim()
  return /[\r\u2028\u2029\n]/u.test(value) ? undefined : value
}

/** A `#+title:` line's text as a heading's, after its stars: it starts with a space. */
function titleOf(line: string): string {
  const text = line.slice('#+title:'.length)
  return text.startsWith(' ') ? text : ` ${text}`
}

// --- the join -----------------------------------------------------------------------

/** A heading line, as the parser reads one: stars, then a space, or nothing but space. */
const HEADING = /^\*+(?: |[^\S\n]*$)/mu
const HEADINGS = /^(?=\*+(?: |[^\S\n]*$))/gmu

/** A file's text cut at its first heading: its top, and its headings. */
function cut(text: string): { top: string; body: string } {
  const at = text.search(HEADING)
  return at === -1 ? { top: text, body: '' } : { top: text.slice(0, at), body: text.slice(at) }
}

/** Every heading of `body` moved `depth` levels down. */
function deeper(body: string, depth: number): string {
  return body.replace(HEADINGS, '*'.repeat(depth))
}

/**
 * A level-1 heading whose drawer marks it a node's Properties outline (docs/plans/fields-as-rows.md).
 * One space after the star, then the rest of the line: `[^\S\n]+[^\n]*` shares a
 * long run of spaces out every way when no drawer follows (#2024).
 */
const OUTLINE_OPENING = new RegExp(`^\\*[^\\S\\n][^\\n]*\\n:PROPERTIES:\\n(?:(?!:END:)[^\\n]*\\n)*?:KIND:[^\\S\\n]+${PROPERTIES_KIND}[^\\S\\n]*\\n`, 'u')

/**
 * A file's body cut after the node's Properties outline, when the body opens
 * with it: the writer writes a node's outline before its rows, so the join
 * puts it before the files under the node (a year's months, the Calendar's
 * years, the Library's months), as the one text holds it.
 */
function outlineFirst(body: string): { outline: string; rest: string } {
  if (!OUTLINE_OPENING.test(body)) return { outline: '', rest: body }
  const next = body.slice(1).search(/^\*(?:[^\S\n]|$)/mu)
  const end = next === -1 ? body.length : next + 1
  return { outline: body.slice(0, end), rest: body.slice(end) }
}

/** A file's text ending its last line, as the one text holds it. */
function ended(text: string): string {
  return text === '' || text.endsWith('\n') ? text : `${text}\n`
}

export interface JoinedFolder {
  /** The one text a load reads. */
  text: string
  /**
   * What the text leaves out, a line each: a file the layout doesn't name
   * (`home 2.org`, iCloud's conflict copy), or a Library month's lines
   * before its first heading, which belong to no node.
   */
  leftOut: string[]
}

/** home.org's top, read; null with no home file. */
function readHome(text: string | undefined): Top | null {
  return text === undefined ? null : readTop(cut(text).top, 'Home', HOME_BLOCK_ID)
}

/** The Root heading with its drawer, which takes the home node's `:CREATED:` as written. */
function rootHeading(created: string | null): string {
  const times = created === null ? '' : `:CREATED: ${created}\n`
  return `* Root\n:PROPERTIES:\n:ID: ${ROOT_BLOCK_ID}\n${times}:END:\n`
}

/** The files under the Calendar (each year's own file and its months') and the Library's month files, by their paths; the Library's in date order. */
function calendarFiles(paths: Iterable<string>): {
  years: Map<number, { path: string | null; months: Array<{ m: number; path: string }> }>
  library: Array<{ y: number; m: number; path: string }>
} {
  const years = new Map<number, { path: string | null; months: Array<{ m: number; path: string }> }>()
  const yearOf = (y: number) => {
    let year = years.get(y)
    if (year === undefined) years.set(y, (year = { path: null, months: [] }))
    return year
  }
  const library: Array<{ y: number; m: number; path: string }> = []
  for (const path of paths) {
    const year = YEAR_FILE.exec(path)
    if (year !== null) yearOf(Number(year[1])).path = path
    const month = readMonth(MONTH_FILE.exec(path))
    if (month !== null) yearOf(month.y).months.push({ m: month.m, path })
    const page = readMonth(LIBRARY_FILE.exec(path))
    if (page !== null) library.push({ ...page, path })
  }
  library.sort((a, b) => a.y - b.y || a.m - b.m)
  return { years, library }
}

/**
 * The folder's files, by their paths inside it, as the one text a load
 * reads: Root, then each anchor's file with the files under it, every
 * heading at its depth under Root.
 */
export function joinFolder(files: ReadonlyMap<string, string>): JoinedFolder {
  const out: string[] = []
  const leftOut: string[] = []
  const used = new Set<string>()
  const take = (path: string): string | undefined => {
    const text = files.get(path)
    if (text !== undefined) used.add(path)
    return text === undefined ? undefined : ended(text)
  }

  // The files under the Calendar and the Library, by their paths.
  const { years, library } = calendarFiles(files.keys())

  /** A node's file at `level`: its own lines and its Properties outline, the files under it, then the headings it holds. */
  const node = (text: string | undefined, level: number, title: string, anchorId: string | null, under?: () => void): Top | null => {
    const { top, body } = cut(text ?? '')
    const read = readTop(text === undefined ? '' : top, title, anchorId)
    const { outline, rest } = outlineFirst(body)
    out.push('*'.repeat(level), read.own, deeper(outline, level))
    under?.()
    out.push(deeper(rest, level))
    return read
  }

  const homeText = take(present(ANCHOR_FILES[0])[1])
  const home = readHome(homeText)
  if (home !== null) out.push(home.preamble)
  out.push(rootHeading(home?.created ?? null))

  for (const [id, path] of ANCHOR_FILES) {
    const text = id === HOME_BLOCK_ID ? homeText : take(path)
    // The Calendar and the Library stand with no file of their own (EA12c).
    if (text === undefined && !isQuietNode(id)) continue
    const title = ANCHOR_LABELS[id] ?? ''
    if (id === HOME_BLOCK_ID) {
      // Its preamble went before Root, as the one text holds it.
      out.push('**', present(home, 'the home text').own, deeper(cut(text ?? '').body, 2))
    } else if (id === LIBRARY_BLOCK_ID) {
      node(text, 2, title, id, () => {
        for (const month of library) {
          const { top, body } = cut(present(take(month.path)))
          if (top.trim() !== '') leftOut.push(`${month.path}: the lines before its first heading`)
          out.push(deeper(body, 2))
        }
      })
    } else if (id === DAYS_BLOCK_ID) {
      node(text, 2, title, id, () => {
        for (const [y, year] of [...years].sort(([a], [b]) => a - b)) {
          node(year.path === null ? undefined : take(year.path), 3, String(y), yearBlockId(y), () => {
            for (const month of year.months.sort((a, b) => a.m - b.m)) node(take(month.path), 4, monthHeading(y, month.m), null)
          })
        }
      })
    } else {
      node(text, 2, title, id)
    }
  }

  for (const path of [...files.keys()].sort()) if (!used.has(path)) leftOut.push(path)
  return { text: out.join(''), leftOut }
}

// --- the cut of one text ------------------------------------------------------------

interface Heading {
  /** Its line's index. */
  at: number
  level: number
  /** Its text after the stars, trimmed. */
  text: string
  /** The `:ID:` of the drawer that opens its body; null for a placement line or a heading with none. */
  id: string | null
  /** The `:CREATED:` of that drawer, read as a time, or with none its id's (EA12c); null with neither. */
  created: number | null
  /** The index past its subtree's last line. */
  end: number
  children: Heading[]
}

const DRAWER_ID = /^\s*:ID:\s+(\S+)\s*$/iu

/** A heading line's level, or 0 for a line that isn't one. */
function levelOf(line: string): number {
  if (line.charCodeAt(0) !== 42 /* * */) return 0
  let n = 0
  while (line.charCodeAt(n) === 42) n++
  return n === line.length || line[n] === ' ' || line.slice(n).trim() === '' ? n : 0
}

/** The `:ID:` and `:CREATED:` of the drawer that opens the body whose first line is `from` (after a planning line, when it has one), the time read in `zone`, or with none the id's. */
function readDrawer(lines: readonly string[], from: number, zone: string): { id: string | null; created: number | null } {
  let id: string | null = null
  let created: number | null = null
  let j = from
  if (j < lines.length && PLANNING.test(present(lines[j]).trimStart())) j++
  if (j < lines.length && present(lines[j]).trim() === ':PROPERTIES:') {
    for (j++; j < lines.length && present(lines[j]).trim() !== ':END:' && levelOf(present(lines[j])) === 0; j++) {
      id ??= DRAWER_ID.exec(present(lines[j]))?.[1] ?? null
      const stamp = createdValue(present(lines[j]))
      if (stamp !== undefined && created === null) created = parseCreatedValue(stamp, zone)
    }
    if (created === null && id !== null) created = createdOfId(id)
  }
  return { id, created }
}

/** The headings of `lines`, as a tree: each with its drawer's id and time, read in `zone`. */
function headingsOf(lines: readonly string[], zone: string): Heading[] {
  const top: Heading[] = []
  const open: Heading[] = []
  for (let i = 0; i < lines.length; i++) {
    const level = levelOf(present(lines[i]))
    if (level === 0) continue
    while (open.length > 0 && present(open[open.length - 1]).level >= level) present(open.pop()).end = i
    const { id, created } = readDrawer(lines, i + 1, zone)
    const heading: Heading = { at: i, level, text: present(lines[i]).slice(level).trim(), id, created, end: lines.length, children: [] }
    ;(open.length === 0 ? top : present(open[open.length - 1]).children).push(heading)
    open.push(heading)
  }
  for (const h of open) h.end = lines.length
  return top
}

/**
 * The one text cut into the folder's files: `joinFolder`'s inverse for a
 * text in the shape the writer writes whole, Root at level 1 and its
 * anchors under it, known by their ids: a new workspace's first files, a
 * merge's result, and the workspaces tests and the e2e harness write. A
 * Library page with no `:CREATED:` goes in `now`'s month, as the load dates
 * it; each month in the workspace's home zone, `zone`.
 */
export function splitText(text: string, zone: string, now: number = clockNow()): Map<string, string> {
  const lines = text.split('\n')
  if (lines[lines.length - 1] === '') lines.pop()
  const line = (i: number) => `${String(lines[i])}\n`
  const files = new Map<string, string[]>()
  const file = (path: string) => {
    let parts = files.get(path)
    if (parts === undefined) files.set(path, (parts = []))
    return parts
  }
  /** A heading's lines and its subtree's, `by` levels up. */
  const subtree = (h: Heading, by: number, into: string[]) => {
    for (let i = h.at; i < h.end; i++) {
      const level = levelOf(present(lines[i]))
      into.push(level === 0 ? line(i) : `${present(lines[i]).slice(by)}\n`)
    }
  }
  /** A node's own lines at its file's top, as `ownLinesAsTop` writes them. */
  const own = (h: Heading) => {
    const end = h.children[0]?.at ?? h.end
    let text = `${present(lines[h.at]).slice(h.level)}\n`
    for (let i = h.at + 1; i < end; i++) text += line(i)
    return ownLinesAsTop(text)
  }
  /**
   * A node in a file of its own: its own lines, then its children, each
   * `place`d or at level 1. A quiet node's file (EA12c) that says nothing
   * isn't written: its top is `quietTop`, or its title alone, which the join
   * gives the same drawer.
   */
  const node = (h: Heading, path: string, place: (child: Heading) => boolean = () => false, quiet: string | null = h.id) => {
    const parts = file(path)
    parts.push(own(h))
    for (const child of h.children) if (!place(child)) subtree(child, h.level, parts)
    const top = quiet === null || (h.id !== null && h.id !== quiet) ? null : quietTop(quiet)
    if (top !== null && parts.length === 1 && (parts[0] === top || parts[0] === top.slice(top.indexOf('#+title:')))) files.delete(path)
  }

  const roots = headingsOf(lines, zone)
  const root = roots[0]
  if (root === undefined) return new Map([[HOME_FILE, lines.map((_, i) => line(i)).join('')]])
  const preamble: string[] = []
  for (let i = 0; i < root.at; i++) preamble.push(line(i))
  const strays: Heading[] = [...roots.slice(1)]
  for (const anchor of root.children) {
    const path = anchor.id === null ? undefined : ANCHOR_FILE.get(anchor.id)
    if (path === undefined || files.has(path)) {
      strays.push(anchor)
      continue
    }
    if (anchor.id === LIBRARY_BLOCK_ID) {
      node(anchor, path, page => {
        subtree(page, anchor.level, file(libraryFile(page.created ?? now, zone)))
        return true
      })
    } else if (anchor.id === DAYS_BLOCK_ID) {
      node(anchor, path, year => {
        const y = readYearHeading(year.text)
        if (y === null || files.has(yearFile(y))) return false
        node(
          year,
          yearFile(y),
          month => {
            const m = readMonthHeading(month.text)
            if (m?.y !== y || files.has(monthFile(y, m.m))) return false
            node(month, monthFile(y, m.m))
            return true
          },
          yearBlockId(y),
        )
        return true
      })
    } else {
      node(anchor, path)
    }
  }
  // Home's preamble before its drawer; what no anchor holds at Home's end.
  const homeParts = file(HOME_FILE)
  homeParts.unshift(...preamble)
  for (const stray of strays) subtree(stray, stray.level - 1, homeParts)
  return new Map([...files].map(([path, parts]) => [path, parts.join('')]))
}
