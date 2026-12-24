// A day typed again in Emacs while Aleph is closed (backlog #1635, docs/plans/repeated-dates.md): `calendar.org` names a date whose month has
// a file of its own. The day opens from its date with the rows of both, once, and `calendar.org` lets go of what was typed.
import { expect, test } from '@playwright/test'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { launchOn, workspaceFiles } from './workspace.js'
import { CALENDAR_NOW as NOW, continuous, dated, datetree, madeDay, pad, MONTHS } from './calendar-days.js'
import { drawer } from '../test-support/org-headings.js'

const launch = launchOn(NOW)

const HOME = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** a home row
** Calendar
${drawer('00000000-0000-0000-0000-000000000003')}`

test('a day typed in calendar.org while Aleph is closed opens from its date with the rows of both', async () => {
  const ws = await launch(
    `${HOME}${datetree([
      { offset: 0, rows: ['today one'] },
      { offset: -1, rows: ['Walked to the pier'] },
    ])}`,
  )
  try {
    const day = dated(-1)
    const calendar = join(ws.dir, 'calendar.org')
    const page = await ws.relaunch(async () => {
      const month = `${day.y}-${pad(day.m)}`
      writeFileSync(calendar, `* ${day.y}\n** ${month} ${String(MONTHS[day.m - 1])}\n*** ${month}-${pad(day.d)} ${day.weekday}\n**** Lunch at the harbour\n`)
    })
    await continuous(page)
    const shown = madeDay(page, -1)
    await expect(shown).toHaveCount(1)
    await expect(shown).toContainText('Walked to the pier')
    await expect(shown).toContainText('Lunch at the harbour')
    // One file holds the day, and the next open meets it once.
    await expect.poll(() => [...workspaceFiles(ws.dir).values()].filter((text) => text.includes('Lunch at the harbour')).length, { timeout: 15_000 }).toBe(1)
    expect(existsSync(calendar)).toBe(false)
  } finally {
    await ws.close()
  }
})
