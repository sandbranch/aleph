// Words under a year or a month that name no date (backlog #1970): an edit outside Aleph can put a row there with nothing under it, and a save
// writes it, where an empty date you only browsed writes nothing.
import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { joinFolder } from '@aleph/org'
import { monthBlockId } from '@aleph/shared'
import { openDatabase } from '../db/index.js'
import { loadWorkspace } from './load.js'
import { renderFolder } from './sync.js'

const HOME = '* Home\n:PROPERTIES:\n:ID: 00000000-0000-0000-0000-000000000008\n:END:\n'
const MAY = `:PROPERTIES:\n:ID: ${monthBlockId(2026, 5)}\n:END:\n`

/** The files a save writes after a load of `files`. */
function saved(files: Record<string, string>): Map<string, string> {
  const dir = mkdtempSync(join(tmpdir(), 'aleph-calendar-words-'))
  const db = openDatabase(dir)
  try {
    loadWorkspace(db, joinFolder(new Map(Object.entries({ 'home.org': HOME, ...files }))).text)
    return new Map([...renderFolder(db).files].map(([path, text]) => [path, text]))
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('a row under a year or a month whose words name no date', () => {
  it.each([
    ['in a year’s file', { 'calendar/2026.org': '* Buy a kayak\n' }, 'calendar/2026.org'],
    ['under a year in calendar.org', { 'calendar.org': '* 2026\n** Buy a kayak\n' }, 'calendar/2026.org'],
    ['in a month’s file', { 'calendar/2026-05.org': `${MAY}* Buy a kayak\n` }, 'calendar/2026-05.org'],
    ['in a month’s file beside a day', { 'calendar/2026-05.org': `${MAY}* 2026-05-03 Sunday\n** Swam\n* Buy a kayak\n` }, 'calendar/2026-05.org'],
  ])('is written: %s', (_name, files, path) => {
    const once = saved(files)
    expect(once.get(path)).toMatch(/^\* Buy a kayak$/mu)
    expect(saved(Object.fromEntries(once))).toEqual(once)
  })

  it('an empty year, month and day write nothing', () => {
    const files = saved({ 'calendar.org': '* 2026\n** 2026-05 May\n*** 2026-05-03 Sunday\n' })
    expect([...files.keys()].filter((path) => path.startsWith('calendar/'))).toEqual([])
  })
})
