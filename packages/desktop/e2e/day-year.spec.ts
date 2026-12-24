// A date mention names its day without the year ("Friday, 25 September"),
// as the file keeps it. On screen, a link to a day outside this year shows
// the year after the label (the answer of 2026-10-09): a stylesheet
// rule per day, as the link tints are, so the row's text stays the label.

import { expect, test } from '@playwright/test'
import { dayHeading, monthHeading } from '@aleph/shared'
import { gotoSection, launchOn } from './workspace.js'
import { drawer } from '../test-support/org-headings.js'

// The app's clock starts on a day of this spec's own, so the dates it reads are fixed (docs/plans/app-clock.md).
const NOW = '2026-03-18T10:00:00'
const launch = launchOn(NOW)

const SOON = 'dy000000-0000-4000-a000-000000000001'
const FAR = 'dy000000-0000-4000-a000-000000000002'
const THIS_YEAR = new Date(NOW).getFullYear()
const NEXT_YEAR = THIS_YEAR + 1

const ORG = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Call on [[id:${SOON}][Tuesday, 3 March]] and again on [[id:${FAR}][Saturday, 25 September]]
${drawer('dy000000-0000-4000-a000-000000000003')}** Calendar
${drawer('00000000-0000-0000-0000-000000000003')}*** ${THIS_YEAR}
**** ${monthHeading(THIS_YEAR, 3)}
***** ${dayHeading(THIS_YEAR, 3, 3)}
${drawer(SOON)}*** ${NEXT_YEAR}
**** ${monthHeading(NEXT_YEAR, 9)}
***** ${dayHeading(NEXT_YEAR, 9, 25)}
${drawer(FAR)}`

test('a link to a day outside this year shows the year after its label, on screen only', async () => {
  const ws = await launch(ORG)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    const pill = (id: string) => page.locator(`.inline-link[data-link-id="${id}"]`).first()
    const after = (id: string) => pill(id).evaluate((el) => getComputedStyle(el, '::after').content)
    await expect.poll(() => after(FAR)).toBe(`" ${NEXT_YEAR}"`)
    expect(await after(SOON)).toBe('none')
    // The text is the label as written: the year is drawn, never typed in.
    await expect(pill(FAR)).toHaveText('Saturday, 25 September')
    expect(await page.locator('.block-editor-input', { hasText: 'Call on' }).first().textContent()).not.toContain(String(NEXT_YEAR))
  } finally {
    await ws.close()
  }
})
