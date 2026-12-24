// "Connect X to Y" (TQ1, docs/plans/trail-queries.md): Connect… on a row's
// menu opens the helper pane on the row (TQ5), its picker for Y offering only
// the blocks a question from X reaches by what you wrote, and saying so when
// it reaches nothing (What Connect… offers). Each path shows as the rows
// Keep writes, "participantes → Gil Moreira", the stop a link, the first
// "from"; a link opens its node in the main view and the pane stays, and the
// answer is no place in Back. Escape and × close its tab; a page opened to
// the side takes a tab of its own, in front, and Connect's waits behind it
// with its answer. Through the real model and worker (TQ2), two
// recipes a row joins show a path by meaning beside it; once the row is
// gone, a kept trail's Answer again shows the one path by meaning under a
// line saying that nothing you wrote joins them. The picker finds by
// meaning (TQ4).

import { expect, test } from '@playwright/test'
import { present, type SemanticStatus } from '@aleph/shared'
import { gotoSection, launchWith } from './workspace.js'
import { trashBlock } from './trash.js'
import type { Page } from 'playwright'
import { drawer } from '../test-support/org-headings.js'

const id = (n: number) => `ct000000-0000-4000-a000-0000000000${String(n).padStart(2, '0')}`
const MEET = id(1)
const BEA = id(2)
const GIL = id(3)

const ORG = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Kickoff Safira
${drawer(MEET, `:participantes: [[id:${BEA}][Beatriz Lemos]]\n:participantes+: [[id:${GIL}][Gil Moreira]]\n`)}*** Beatriz Lemos
${drawer(BEA)}*** Gil Moreira
${drawer(GIL)}*** a lonely row
${drawer(id(4))}*** another lonely row
${drawer(id(5))}** Properties
${drawer('00000000-0000-0000-0000-000000000005')}*** participantes
${drawer(id(10), ':TYPE: free\n:VALUES: nodes\n:INVERSE: Reuniões\n')}`

function rowOf(page: Page, title: string) {
  return page
    .locator('.outline-item-row', { has: page.locator('.block-editor-input, .pill-widget', { hasText: new RegExp(`^${title}$`) }) })
    .first()
}

const pane = (page: Page) => page.locator('.helper-pane')

async function openConnect(page: Page, from: string) {
  await rowOf(page, from).click({ button: 'right' })
  await page.locator('.block-context-menu-item', { hasText: 'Connect…' }).click()
  await expect(pane(page)).toBeVisible()
  await expect(page.locator('.picker-popover')).toBeVisible()
  await expect(page.locator('.picker-search')).toBeFocused()
}

async function connect(page: Page, from: string, to: string) {
  await openConnect(page, from)
  await page.keyboard.type(to)
  // The picker opens under the pointer that chose Connect…. A row drawn there
  // does not take the highlight until the pointer moves (#1846), so the top
  // match is the row Enter takes.
  await expect(page.locator('.picker-item .suggestion-row-title').first()).toHaveText(to)
  await page.keyboard.press('Enter')
  await expect(pane(page).locator('.connect-question')).toHaveText(`${from} → ${to}`)
}

test('Connect… opens the helper pane on a row, and shows each path as the rows Keep writes', async () => {
  const ws = await launchWith(ORG)
  const { page } = ws
  try {
    // A row that only shares Home reaches nothing, and the picker says so.
    // Escape closes the picker, and again, the pane.
    await gotoSection(page, 'Notebook')
    await openConnect(page, 'a lonely row')
    await expect(page.locator('.picker-empty')).toHaveText('Nothing connects to it within 6 hops.')
    await expect(page.locator('.picker-item')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(page.locator('.picker-popover')).toHaveCount(0)
    await expect(pane(page)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(pane(page)).toHaveCount(0)

    // Beatriz reaches the meeting, and Gil through it, and nothing else;
    // typing searches those alone. × closes the pane.
    await openConnect(page, 'Beatriz Lemos')
    await expect(page.locator('.side-pane-bar .helper-pane-title')).toHaveText('Connect')
    await expect(page.locator('.side-pane-bar')).toHaveText('Connect')
    const titles = page.locator('.picker-item .suggestion-row-title')
    await expect(titles).toHaveCount(2)
    await expect(titles.filter({ hasText: /^Kickoff Safira$/ })).toHaveCount(1)
    await expect(titles.filter({ hasText: /^Gil Moreira$/ })).toHaveCount(1)
    await page.keyboard.type('lonely')
    await expect(page.locator('.picker-empty')).toHaveText('No connected nodes match.')
    await page.keyboard.press('Escape')
    await page.locator('.side-pane').getByRole('button', { name: 'Close Connect' }).click()
    await expect(pane(page)).toHaveCount(0)

    await connect(page, 'Beatriz Lemos', 'Gil Moreira')
    const first = pane(page).locator('.connect-result').first()
    await expect(first.locator('.disclosure-toggle-label')).toHaveText('3 stops')
    // The rows Keep writes, each stop a link, and nothing read into a row.
    await expect(first.locator('.block-editor-input')).toHaveText([
      /^from → Beatriz Lemos/,
      /^Reuniões → Kickoff Safira/,
      /^participantes → Gil Moreira/,
    ])
    await expect(first.locator('.inline-link')).toHaveCount(3)

    // A stop's link opens it in the main view, and the pane stays with its
    // answer, the meeting the one way; the answer is no place in Back, which
    // returns to Home.
    await expect(pane(page).locator('.connect-result')).toHaveCount(1)
    await first.locator(`.inline-link[data-link-id="${MEET}"]`).click()
    await expect(page.locator('.hoist-title')).toHaveText(['Kickoff Safira'])
    await expect(pane(page).locator('.connect-result')).toHaveCount(1)
    await page.keyboard.press('ControlOrMeta+[')
    await expect(rowOf(page, 'a lonely row')).toBeVisible()
    await expect(pane(page).locator('.connect-result')).toHaveCount(1)

    // A page opened to the side takes a tab of its own, in front; Connect's
    // waits behind it with its answer, and shows when its tab is chosen.
    const side = page.locator('.side-pane')
    await rowOf(page, 'Gil Moreira').click({ button: 'right' })
    await page.locator('.block-context-menu-item', { hasText: 'Open to the side' }).click()
    await expect(side.locator('.titlebar-tab .titlebar-tab-title')).toHaveText(['Connect', 'Gil Moreira'])
    await expect(side.locator('.titlebar-tab.is-active .titlebar-tab-title')).toHaveText('Gil Moreira')
    await expect(side.locator('.hoist-title', { hasText: 'Gil Moreira' }).last()).toBeVisible()
    await expect(pane(page)).toBeHidden()
    await side.locator('.titlebar-tab', { hasText: 'Connect' }).locator('.titlebar-tab-title').click()
    await expect(pane(page).locator('.connect-result')).toHaveCount(1)
    await side.locator('.titlebar-tab', { hasText: 'Connect' }).hover()
    await side.getByRole('button', { name: 'Close Connect' }).click()
    await expect(pane(page)).toHaveCount(0)
    await expect(side.locator('.titlebar-tabs')).toHaveCount(0)
    await expect(side.locator('.hoist-title').last()).toHaveText('Gil Moreira')
  } finally {
    await ws.close()
  }
})

const BREAM = id(20)
const OTHER_BREAM = id(21)
const FISH = id(22)
const MORE_FISH = id(23)
const MEETING = id(24)
const CAR = id(25)
const READING = id(26)

// Two baked sea breams under two lists of fish recipes, beside two rows far
// from cooking, and a row to read that mentions both lists, the meeting and
// the car: the one way between the breams by what you wrote. The real model
// scores the two recipes 0.97, well over the threshold (0.86 for a sea bream
// and a sea bass under lists named apart).
const MEANING_ORG = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Receitas de peixe
${drawer(FISH)}**** Dourada no forno com batatas e cebola
${drawer(BREAM)}*** Mais receitas de peixe
${drawer(MORE_FISH)}**** Dourada assada no forno com batatas e cebola roxa
${drawer(OTHER_BREAM)}*** Reunião com a Marenor sobre a loja online
${drawer(MEETING)}*** Renovar o seguro do carro antes de março
${drawer(CAR)}*** Para ler: [[id:${FISH}][Receitas de peixe]], [[id:${MORE_FISH}][Mais receitas de peixe]], [[id:${MEETING}][a reunião]] e [[id:${CAR}][o seguro]]
${drawer(READING)}`

async function indexed(page: Page): Promise<void> {
  await expect.poll(async () => {
    const s = await page.evaluate(() =>
      (window as unknown as { aleph: { invoke: (c: string, a: unknown) => Promise<SemanticStatus> } }).aleph.invoke('semantic_status', {}))
    return s.total > 0 && s.indexed === s.total && !s.indexing
  }, { timeout: 180_000, intervals: [500] }).toBe(true)
}

test('a path by meaning beside what you wrote; once that is gone, Answer again shows the closest by meaning, marked', async () => {
  test.setTimeout(240_000)
  const ws = await launchWith(MEANING_ORG)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await page.locator(`.outline-item-row[data-row-block-id="${FISH}"] .outline-item-bullet`).first().dblclick()
    await expect(page.locator('.hoist-title')).toHaveText(['Receitas de peixe'])
    await indexed(page)
    await connect(page, 'Dourada no forno com batatas e cebola', 'Dourada assada no forno com batatas e cebola roxa')

    // The row to read joins them; the meaning hop is a way beside it, its
    // row as Keep writes it, the score in its text.
    const byMeaning = pane(page).locator('.connect-result', {
      has: page.locator('.disclosure-toggle-label', { hasText: /^2 stops · 1 by meaning$/ }),
    })
    await expect(byMeaning).toHaveCount(1)
    await expect(byMeaning.locator('.block-editor-input')).toHaveText([
      /^from → Dourada no forno com batatas e cebola/,
      /^close in meaning 0\.\d\d → Dourada assada no forno com batatas e cebola roxa/,
    ])
    await expect(byMeaning.locator(`.inline-link[data-link-id="${OTHER_BREAM}"]`)).toHaveCount(1)
    await expect(pane(page).locator('.connect-note')).toHaveCount(0)

    // Keep the way through the row to read, then let the row go.
    const explicit = pane(page).locator('.connect-result', { has: page.locator(`.inline-link[data-link-id="${READING}"]`) })
    await explicit.locator('.connect-result-action', { hasText: 'Keep' }).click()
    await expect(explicit.locator('.connect-result-action')).toHaveText(['Kept'])
    await trashBlock(page, READING)
    await indexed(page)
    await explicit.locator('.connect-result-action').click()
    await expect(page.locator('.hoist-title')).toHaveText([/^Dourada no forno com batatas e cebola → Dourada assada/])

    // Nothing you wrote joins them now: the one path by meaning, under its line.
    const again = page.locator('.trail-again-section')
    await again.locator('.disclosure-toggle').first().click()
    await expect(again.locator('.connect-note')).toContainText([
      'No explicit path joins them. The closest by meaning:',
      'The kept path is no longer among the answers.',
    ])
    await expect(again.locator('.connect-result')).toHaveCount(1)
    await expect(again.locator('.connect-result .disclosure-toggle-label').first()).toHaveText('2 stops · 1 by meaning')
  } finally {
    await ws.close()
  }
})

test('Connect…’s picker finds Y by meaning, as Cmd+F does', async () => {
  test.setTimeout(240_000)
  const ws = await launchWith(MEANING_ORG)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await indexed(page)
    await rowOf(page, 'Reunião com a Marenor sobre a loja online').click({ button: 'right' })
    await page.locator('.block-context-menu-item', { hasText: 'Connect…' }).click()
    // Off the picker, which opens under the pointer: a row drawn there takes the highlight.
    await page.mouse.move(0, 0)
    await expect(page.locator('.picker-search')).toBeFocused()
    // A phrase no row holds (TQ4): the text search alone lists nothing, and
    // Cmd+F's list finds the recipes by meaning. The picker opens on the
    // blocks the meeting reaches, edited last, the car's row among them (the
    // row to read mentions both), so its leaving says the list answers the
    // phrase. First comes a recipe or the list of fish recipes it sits in:
    // the full-precision model scores them within 0.005 of each other, the
    // list first (0.865 to 0.861), so which leads is the rounding's choice.
    const titles = page.locator('.picker-item .suggestion-row-title')
    await expect(titles.filter({ hasText: 'Renovar o seguro do carro antes de março' })).toHaveCount(1)
    await page.keyboard.type('baked sea bream')
    await expect(titles.filter({ hasText: 'Renovar o seguro do carro antes de março' })).toHaveCount(0)
    await expect(titles.first()).toHaveText(/^(Dourada (no|assada no) forno com batatas e cebola|(Mais r|R)eceitas de peixe)/)
    // The row Enter takes.
    const picked = present(await page.locator('.picker-item.is-active .suggestion-row-title').textContent()).trim()
    await page.keyboard.press('Enter')
    await expect(pane(page).locator('.connect-question')).toHaveText(`Reunião com a Marenor sobre a loja online → ${picked}`)
  } finally {
    await ws.close()
  }
})

// Four weekly meetings of one project between a person and a dashboard are
// one way (the answer of 2026-11-14): the answer shows the cheapest, and
// "and 3 more like it" opens the others under its rows.
const RUI = id(20)
const DASH = id(21)
const WEEKLY = [id(22), id(23), id(24), id(25)]
const MEETINGS = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Ivo Moreira
${drawer(RUI)}*** Painel de encomendas
${drawer(DASH)}${WEEKLY.map((w, i) => `*** Weekly Norteline (${i + 1} Feb) on [[id:${DASH}][Painel de encomendas]]  :reunião:\n${drawer(w, `:participantes: [[id:${RUI}][Ivo Moreira]]\n`)}`).join('')}** Tags
${drawer('00000000-0000-0000-0000-000000000004')}*** reunião
** Properties
${drawer('00000000-0000-0000-0000-000000000005')}*** participantes
${drawer(id(10), ':TYPE: free\n:VALUES: nodes\n:INVERSE: Reuniões\n')}`

test('paths the same way fold under the cheapest, and "and 3 more like it" opens them', async () => {
  const ws = await launchWith(MEETINGS)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await connect(page, 'Ivo Moreira', 'Painel de encomendas')
    // One route: the four meetings are one way.
    const top = pane(page).locator('.connect-result').first()
    const fold = top.locator('.connect-alike > .disclosure-toggle')
    await expect(fold).toHaveText('and 3 more like it')
    await expect(top.locator('.connect-alike .connect-result').first()).toBeHidden()
    await fold.click()
    await expect(top.locator('.connect-alike .connect-result')).toHaveCount(3)
    await expect(top.locator('.connect-alike .connect-result').first()).toBeVisible()
  } finally {
    await ws.close()
  }
})

// A value typed in a field is a node whose only place is the field. With
// nothing typed, Connect…'s list counts it as a place, as any other node;
// a Date value too.
const MEET_V = id(40)
const CAROL_V = id(41)
const FACT_V = id(42)
const WHEN_V = id(43)

const VALUE_ORG = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Kiln session
${drawer(MEET_V, `:attendees: [[id:${CAROL_V}][Lena Barros]]\n:finding: [[id:${FACT_V}][Raised the firing curve]]\n:held: [[id:${WHEN_V}][2026-11-20]]\n`)}**** Raised the firing curve
${drawer(FACT_V, ':KIND: value\n')}**** 2026-11-20
${drawer(WHEN_V, ':KIND: value\n')}*** Lena Barros
${drawer(CAROL_V)}** Properties
${drawer('00000000-0000-0000-0000-000000000005')}*** attendees
${drawer(id(50), ':TYPE: free\n:VALUES: nodes\n:INVERSE: Sessions\n')}*** finding
${drawer(id(51), ':TYPE: free\n')}*** held
${drawer(id(52), ':TYPE: date\n')}`

test('Connect…, with nothing typed, lists a value typed in a field, a Date value too', async () => {
  const ws = await launchWith(VALUE_ORG)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await openConnect(page, 'Lena Barros')
    const titles = page.locator('.picker-item .suggestion-row-title')
    await expect(titles.filter({ hasText: /^Kiln session$/ })).toHaveCount(1)
    await expect(titles.filter({ hasText: /^Raised the firing curve$/ })).toHaveCount(1)
    await expect(titles.filter({ hasText: /^2026-11-20$/ })).toHaveCount(1)
  } finally {
    await ws.close()
  }
})
