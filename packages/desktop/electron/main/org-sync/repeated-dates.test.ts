// A date written twice in the Calendar (backlog #1635, docs/plans/repeated-dates.md): a load of the files reads it as one node, holding what
// both headings held; the files a save writes hold it once and load alike; and a reload that reads only the file edited builds what that load does.
import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { DAYS_BLOCK_ID, joinFolder } from '@aleph/org'
import { dayBlockId, monthBlockId, present, yearBlockId } from '@aleph/shared'
import { openDatabase } from '../db/index.js'
import { findCalendarChild } from '../services/calendar-blocks.js'
import { compareFilesEdited } from '../../../test-support/reload-harness.js'
import type { WorkspaceTexts } from './reload-types.js'
import { renderFiles } from './file-scope.js'
import { loadWorkspace } from './load.js'
import { renderFolder } from './sync.js'
import { renderTrash } from './trash-render.js'
import { graphDiff, graphOf } from './test-support.js'

type Files = Record<string, string>

const id = (n: number) => `da7e0000-0000-4000-a000-${String(n).padStart(12, '0')}`
const drawer = (lines: string) => `:PROPERTIES:\n${lines}\n:END:\n`
const ROW = id(1)
const LUNCH = id(2)
const LINK = id(3)
const COPIED = id(4)

const HOME: Files = { 'home.org': `* Home\n${drawer(':ID: 00000000-0000-0000-0000-000000000008')}` }
/** May of 2026, whose 3rd holds a row. */
const MAY = `${drawer(`:ID: ${monthBlockId(2026, 5)}`)}* 2026-05-03 Sunday\n${drawer(`:ID: ${dayBlockId(2026, 5, 3)}`)}** Walked to the pier\n${drawer(`:ID: ${ROW}`)}`
const BASE: Files = { ...HOME, 'calendar/2026-05.org': MAY }
const lunch = (stars: string) => `${stars} Lunch at the harbour\n${drawer(`:ID: ${LUNCH}`)}`

/** Every index opened by a case, closed at its end. */
function withIndex<T>(run: (load: (files: Files, trash?: string) => Database) => T): T {
  const root = mkdtempSync(join(tmpdir(), 'aleph-repeated-dates-'))
  const open: Database[] = []
  try {
    return run((files, trash) => {
      const db = openDatabase(join(root, String(open.length)))
      open.push(db)
      loadWorkspace(db, joinFolder(new Map(Object.entries(files))).text, trash === undefined ? {} : { trash })
      return db
    })
  } finally {
    for (const db of open) db.close()
    rmSync(root, { recursive: true, force: true })
  }
}

const written = (db: Database): Files => Object.fromEntries([...renderFolder(db).files].map(([path, text]) => [path, text]))
const rowsOf = (db: Database, parent: string) =>
  db
    .prepare(
      'SELECT b.content FROM placements p JOIN blocks b ON b.id = p.block_id WHERE p.parent_id = ? AND b.id NOT IN (SELECT block_id FROM trash) ORDER BY p.position',
    )
    .pluck()
    .all(parent) as string[]
const column = (db: Database, blockId: string, name: 'note' | 'icon' | 'cover' | 'planning' | 'task_state' | 'content') =>
  db.prepare(`SELECT ${name} FROM blocks WHERE id = ?`).pluck().get(blockId) as string | null

/** The texts of a node's field values, each the node a value names or the text on its line. */
const valuesOf = (db: Database, blockId: string) =>
  db
    .prepare(
      `SELECT COALESCE(b.content, v.value) FROM block_property_values v JOIN block_properties p ON p.id = v.property_id
         LEFT JOIN blocks b ON b.id = v.ref_block_id WHERE p.block_id = ? ORDER BY v.position`,
    )
    .pluck()
    .all(blockId) as string[]

/** The page a date opens, as every way to it finds it. */
function pageOf(db: Database, y: string, m?: string, d?: string): string {
  let at = present(findCalendarChild(db, DAYS_BLOCK_ID, 1, y), 'the year')
  if (m !== undefined) at = present(findCalendarChild(db, at, 2, m), 'the month')
  if (d !== undefined) at = present(findCalendarChild(db, at, 3, d), 'the day')
  return at
}
const thirdOfMay = (db: Database) => pageOf(db, '2026', '2026-05 May', '2026-05-03 Sunday')

/**
 * What holds in every case: the files a save writes load as the index they
 * came from, a second save writes the same, and each file of the year is one
 * the writer renders alone.
 */
function steady(load: (files: Files, trash?: string) => Database, db: Database): void {
  const trash = renderTrash(db, renderFolder(db).written).text
  const files = written(db)
  const again = load(files, trash)
  expect(written(again)).toEqual(files)
  expect(graphDiff(graphOf(again), graphOf(db))).toBe('')
  const calendar = Object.keys(files).filter((path) => path.startsWith('calendar/'))
  for (const path of calendar) expect(renderFiles(db, [path])?.get(path), path).toBe(files[path])
}

describe('a date written twice loads as one', () => {
  const CASES: Array<[name: string, files: Files, rows: string[]]> = [
    [
      'a year typed in calendar.org',
      { ...BASE, 'calendar.org': `* 2026\n** 2026-05 May\n*** 2026-05-03 Sunday\n${lunch('****')}` },
      ['Walked to the pier', 'Lunch at the harbour'],
    ],
    [
      'a month typed in its year’s file',
      { ...BASE, 'calendar/2026.org': `${drawer(`:ID: ${yearBlockId(2026)}`)}* 2026-05 May\n** 2026-05-03 Sunday\n${lunch('***')}` },
      ['Walked to the pier', 'Lunch at the harbour'],
    ],
    [
      'a day typed again in its month',
      { ...HOME, 'calendar/2026-05.org': `${MAY}* 2026-05-03 Sunday\n${lunch('**')}` },
      ['Walked to the pier', 'Lunch at the harbour'],
    ],
    [
      'the later day holding the date’s id',
      { ...HOME, 'calendar/2026-05.org': `${drawer(`:ID: ${monthBlockId(2026, 5)}`)}* 2026-05-03 Sunday\n${lunch('**')}${MAY.slice(MAY.indexOf('* 2026'))}` },
      ['Lunch at the harbour', 'Walked to the pier'],
    ],
    [
      'three of one month',
      {
        ...BASE,
        'calendar.org': `* 2026\n** 2026-05 May\n*** 2026-05-03 Sunday\n${lunch('****')}* 2026\n** 2026-05 May\n*** 2026-05-03 Sunday\n**** Swam\n${drawer(`:ID: ${id(9)}`)}`,
      },
      ['Walked to the pier', 'Lunch at the harbour', 'Swam'],
    ],
  ]
  it.each(CASES)('%s', (_name, files, rows) => {
    withIndex((load) => {
      const db = load(files)
      expect(rowsOf(db, thirdOfMay(db))).toEqual(rows)
      expect(thirdOfMay(db)).toBe(dayBlockId(2026, 5, 3))
      expect(rowsOf(db, DAYS_BLOCK_ID)).toEqual(['2026'])
      steady(load, db)
    })
  })

  it('a day copied in Emacs with its ids: its rows stand on the one day', () => {
    withIndex((load) => {
      const day = MAY.slice(MAY.indexOf('* 2026'))
      const db = load({ ...HOME, 'calendar/2026-05.org': `${MAY}${day}` })
      expect(rowsOf(db, thirdOfMay(db))).toEqual(['Walked to the pier', 'Walked to the pier'])
      steady(load, db)
    })
  })

  it('rows and headings that name no date stay as they are', () => {
    withIndex((load) => {
      const db = load({ ...BASE, 'calendar.org': `* 2026\n** December\n** December\n** A row straight under the year\n` })
      expect(rowsOf(db, yearBlockId(2026)).sort()).toEqual(['2026-05 May', 'A row straight under the year', 'December', 'December'])
      steady(load, db)
    })
  })
})

/** May with its 3rd holding `first` in its drawer and body, and the 3rd typed again holding `later`. */
const twice = (first: string, later: string, laterHeading = '2026-05-03 Sunday'): Files => ({
  ...HOME,
  'calendar/2026-05.org': `${drawer(`:ID: ${monthBlockId(2026, 5)}`)}* 2026-05-03 Sunday\n${first}* ${laterHeading}\n${later}${lunch('**')}`,
})

describe('what the later heading holds itself joins the first', () => {
  it('its note, tags, names, field, icon, cover, planning line and Template rows taken out, on a first with none', () => {
    withIndex((load) => {
      const files = twice(
        '',
        `SCHEDULED: <2026-05-03 Sun>\n${drawer(`:ALIASES: "Harbour day"\n:MOOD: calm\n:ICON: ⛵\n:COVER: [[file:assets/pier.jpg]]\n:TEMPLATE_DELETED: [[id:${id(40)}][Water the plants]]`)}The ferry was late.\n`,
        '2026-05-03 Sunday  :travel:',
      )
      // The Template's row the day named, which has to stand somewhere.
      const db = load({ ...files, 'home.org': `${present(files['home.org'])}** Water the plants\n${drawer(`:ID: ${id(40)}`)}` })
      const day = thirdOfMay(db)
      expect(column(db, day, 'note')).toBe('The ferry was late.\n\nHarbour day')
      expect(column(db, day, 'icon')).toBe('⛵')
      expect(column(db, day, 'cover')).toContain('assets/pier.jpg')
      expect(column(db, day, 'planning')).toBe('SCHEDULED: <2026-05-03 Sun>')
      expect(db.prepare('SELECT tag FROM block_tags WHERE block_id = ?').pluck().all(day)).toContain('travel')
      expect(valuesOf(db, day)).toEqual(['calm'])
      expect(db.prepare('SELECT source_id FROM block_template_declines WHERE block_id = ?').pluck().all(day)).toEqual([id(40)])
      steady(load, db)
    })
  })

  it('beside what the first holds: both notes, both values, the first’s icon, cover, planning line and task', () => {
    withIndex((load) => {
      const files = twice(
        `SCHEDULED: <2026-05-03 Sun>\n${drawer(':MOOD: calm\n:ICON: ⚓\n:COVER: [[file:assets/bay.jpg]]')}Up early.\n`,
        `DEADLINE: <2026-05-04 Mon>\n${drawer(':MOOD: tired\n:MOOD+: calm\n:ICON: ⛵\n:COVER: [[file:assets/pier.jpg]]')}The ferry was late.\n`,
        'TODO 2026-05-03 Sunday',
      )
      files['calendar/2026-05.org'] = present(files['calendar/2026-05.org']).replace('* 2026-05-03 Sunday', '* DONE 2026-05-03 Sunday')
      const db = load(files)
      const day = thirdOfMay(db)
      expect(column(db, day, 'note')).toBe(
        'Up early.\n\nThe ferry was late.\n\n[[file:assets/pier.jpg]]\n\nTODO 2026-05-03 Sunday\n\nDEADLINE: <2026-05-04 Mon>',
      )
      expect(column(db, day, 'icon')).toBe('⚓')
      expect(column(db, day, 'cover')).toContain('assets/bay.jpg')
      expect(column(db, day, 'planning')).toBe('SCHEDULED: <2026-05-03 Sun>')
      expect(column(db, day, 'task_state')).toBe('done')
      expect(valuesOf(db, day)).toEqual(['calm', 'tired'])
      steady(load, db)
    })
  })
})

describe('links to a heading read as another', () => {
  const LATER = id(20)
  const day = dayBlockId(2026, 5, 3)
  /** Home's rows that name the later 3rd of May: a text, a note, a value, a placement line, a search and a trail. */
  const linking = `${present(HOME['home.org'])}** Read [[id:${LATER}][that Sunday]]\n${drawer(`:ID: ${LINK}\n:WHEN: [[id:${LATER}][that Sunday]]`)}See [[id:${LATER}][it]].\n** [[id:${LATER}][that Sunday]]\n** Sundays\n${drawer(`:ID: ${id(21)}\n:KIND: search\n:QUERY: {"linksTo":"${LATER}"}`)}** A way there\n${drawer(`:ID: ${id(22)}\n:KIND: trail\n:FROM: [[id:${ROW}][Walked]]\n:TO: [[id:${LATER}][that Sunday]]`)}`

  it('go to the one that stays, and no file holds the later id', () => {
    withIndex((load) => {
      const db = load({ ...twice(`${drawer(`:ID: ${day}`)}** Walked to the pier\n${drawer(`:ID: ${ROW}`)}`, drawer(`:ID: ${LATER}`)), 'home.org': linking })
      expect(column(db, LINK, 'content')).toBe(`Read [[id:${day}][that Sunday]]`)
      expect(column(db, LINK, 'note')).toBe(`See [[id:${day}][it]].`)
      expect(db.prepare('SELECT COUNT(*) FROM blocks WHERE id = ?').pluck().get(LATER)).toBe(0)
      expect(JSON.stringify(written(db))).not.toContain(LATER)
      expect(db.prepare('SELECT to_id FROM block_trails WHERE block_id = ?').pluck().get(id(22))).toBe(day)
      steady(load, db)
    })
  })

  it('stay on a day that was copied and given another date', () => {
    withIndex((load) => {
      const month = `${drawer(`:ID: ${monthBlockId(2026, 5)}`)}* 2026-05-02 Saturday\n${drawer(`:ID: ${COPIED}`)}* 2026-05-03 Sunday\n${drawer(`:ID: ${day}`)}* 2026-05-03 Sunday\n${drawer(`:ID: ${COPIED}`)}${lunch('**')}`
      const db = load({
        'home.org': `${present(HOME['home.org'])}** Read [[id:${COPIED}][that Saturday]]\n${drawer(`:ID: ${LINK}`)}`,
        'calendar/2026-05.org': month,
      })
      expect(column(db, LINK, 'content')).toBe(`Read [[id:${COPIED}][that Saturday]]`)
      expect(column(db, COPIED, 'content')).toBe('2026-05-02 Saturday')
      expect(rowsOf(db, thirdOfMay(db))).toEqual(['Lunch at the harbour'])
      steady(load, db)
    })
  })

  it('hold on a heading that stays under an id that isn’t its date’s', () => {
    withIndex((load) => {
      const db = load({ ...twice(drawer(`:ID: ${LATER}`), ''), 'home.org': linking })
      expect(thirdOfMay(db)).toBe(LATER)
      expect(column(db, LINK, 'content')).toBe(`Read [[id:${LATER}][that Sunday]]`)
      steady(load, db)
    })
  })
})

describe('a date in the Trash is no second one', () => {
  const day = dayBlockId(2026, 5, 3)
  const entry = (own: string) =>
    `* 2026-05-03 Sunday\n${drawer(`:ID: ${own}\n:TRASHED: [2026-05-04 Mon 10:00]\n:TRASHED_FROM: [[id:${monthBlockId(2026, 5)}][2026-05 May]]`)}** Deleted with the day\n${drawer(`:ID: ${id(31)}`)}`
  const live = (own: string) => ({ ...HOME, 'calendar/2026-05.org': `${drawer(`:ID: ${monthBlockId(2026, 5)}`)}* 2026-05-03 Sunday\n${own}${lunch('**')}` })
  it.each([
    ['the date’s id on the entry', entry(day), live('')],
    ['the date’s id on the live one', entry(id(30)), live(drawer(`:ID: ${day}`))],
  ])('%s', (_name, trash, files) => {
    withIndex((load) => {
      const db = load(files, trash)
      expect(rowsOf(db, thirdOfMay(db))).toEqual(['Lunch at the harbour'])
      expect(db.prepare('SELECT COUNT(*) FROM trash').pluck().get()).toBeGreaterThan(0)
      expect(db.prepare('SELECT parent_id FROM placements WHERE block_id = ?').pluck().get(id(31))).not.toBe(thirdOfMay(db))
      steady(load, db)
    })
  })
})

describe('a reload that reads the file edited builds what a load of the folder does', () => {
  const from: WorkspaceTexts = {
    text: joinFolder(
      new Map(
        Object.entries({
          ...BASE,
          'calendar/2026-06.org': `${drawer(`:ID: ${monthBlockId(2026, 6)}`)}* 2026-06-01 Monday\n** Rained\n${drawer(`:ID: ${id(8)}`)}`,
        }),
      ),
    ).text,
    trash: '',
  }
  const append = (path: string, text: string) => (files: Map<string, string>) => void files.set(path, `${files.get(path) ?? ''}${text}`)
  it.each([
    ['a year typed in calendar.org, its months in their own files', append('calendar.org', `* 2026\n** 2026-05 May\n*** 2026-05-03 Sunday\n${lunch('****')}`)],
    ['a year typed in calendar.org with a day no file holds', append('calendar.org', `* 2026\n** 2026-05 May\n*** 2026-05-09 Saturday\n${lunch('****')}`)],
    ['a month typed in its year’s file', append('calendar/2026.org', `* 2026-06 June\n** 2026-06-01 Monday\n${lunch('***')}`)],
    ['a day typed again in its month', append('calendar/2026-05.org', `* 2026-05-03 Sunday\n${lunch('**')}`)],
    [
      'a later day with a note, a tag and a field',
      append('calendar.org', `* 2026\n** 2026-05 May\n*** 2026-05-03 Sunday  :travel:\n${drawer(':MOOD: calm')}The ferry was late.\n${lunch('****')}`),
    ],
  ])('%s', (_name, change) => {
    expect(compareFilesEdited(change, from)).toBe('')
  })
})
