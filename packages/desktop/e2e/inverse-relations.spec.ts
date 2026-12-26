// Inverse relations (docs/plans/part-of-and-inverse.md): a node lists what
// points at it under the name the field's definition gives, under its
// Properties, and those holders leave References' "Appears as". The name is
// set on the definition's rows, and written to its drawer as `:INVERSE:`.
// A part-of field (`:PART_OF: t`) lists its holders as Parts, and the Part
// of clause follows the chain.

import { expect, test } from '@playwright/test'
import { gotoSection, launchWith, workspaceText } from './workspace.js'
import { elementInk } from './ink.js'
import { present } from '@aleph/shared'
import { drawer } from '../test-support/org-headings.js'

const HARTWELL = 'ie000000-0000-4000-a000-000000000001'
const COMPANY = 'ie000000-0000-4000-a000-000000000011'
const SITE = 'ie000000-0000-4000-a000-000000000013'

const ORG = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Hartwell
${drawer(HARTWELL)}*** Ana
${drawer('ie000000-0000-4000-a000-000000000002', `:company: [[id:${HARTWELL}][Hartwell]]\n`)}*** Rui
${drawer('ie000000-0000-4000-a000-000000000003', `:company: [[id:${HARTWELL}][Hartwell]]\n`)}*** The office
${drawer('ie000000-0000-4000-a000-000000000004', `:site: [[id:${HARTWELL}][Hartwell]]\n`)}** Properties
${drawer('00000000-0000-0000-0000-000000000005')}*** company
${drawer(COMPANY, ':TYPE: free\n:MULTI: false\n:VALUES: nodes\n:INVERSE: People\n')}*** site
${drawer(SITE, ':TYPE: free\n:MULTI: false\n:VALUES: nodes\n')}`

test('a node lists who points at it under the field’s name, and the name is set on the field', async () => {
  const ws = await launchWith(ORG)
  const { page } = ws
  const org = () => workspaceText(ws.dir)
  try {
    await gotoSection(page, 'Notebook')
    await page.locator(`.outline-item-row[data-row-block-id="${HARTWELL}"] .outline-item-bullet`).first().dblclick()
    await expect(page.locator('.hoist-title')).toHaveText(['Hartwell'])
    const people = page.locator('.inverse-relations-section .references-subsection', { hasText: 'People' })
    await expect(people).toBeVisible()
    // Below the page's content, above References, under a heading of its own (the answer of 2026-11-17).
    const relations = page.locator('.inverse-relations-section')
    await expect(relations.locator('.references-heading')).toHaveText('Relations')
    const box = present(await relations.boundingBox())
    const content = present(await page.locator('.outline-item-add-row').last().boundingBox())
    const references = present(await page.locator('.references-section:not(.inverse-relations-section)').first().boundingBox())
    expect(box.y).toBeGreaterThanOrEqual(content.y + content.height)
    expect(box.y + box.height).toBeLessThanOrEqual(references.y)
    await expect(people.locator('.block-editor-input', { hasText: /^Ana$/ })).toBeVisible()
    await expect(people.locator('.block-editor-input', { hasText: /^Rui$/ })).toBeVisible()
    // References keeps the field with no name, and no longer lists People's.
    await expect(page.locator('.references-section').last()).toContainText(/Appears as site/i)
    await expect(page.locator('.references-section').last()).not.toContainText(/Appears as company/i)

    // Name the site field on its definition: the office moves to Places.
    await gotoSection(page, 'Properties')
    const site = page.locator('.outline-item-row').filter({ has: page.locator('.block-editor-input', { hasText: /^site$/ }) }).first()
    await site.locator('.outline-item-bullet').first().click()
    const input = page.locator('.settings-row-input[aria-label="Listed on the value as"]')
    await expect(input).toBeVisible()
    await input.fill('Places')
    await page.keyboard.press('Enter')
    await expect.poll(org).toMatch(/\*\*\* site\n:PROPERTIES:\n(?::[A-Z_]+: .*\n)*:INVERSE: Places\n:END:\n/)
    // Each name one step: a second name, then two undos, take both back.
    await input.fill('Sites')
    await page.keyboard.press('Enter')
    await expect.poll(org).toMatch(/:INVERSE: Sites\n/)
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(org).toMatch(/:INVERSE: Places\n/)
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(org).not.toMatch(/\*\*\* site\n:PROPERTIES:\n(?::[A-Z_]+: .*\n)*:INVERSE:/)
    await page.keyboard.press('ControlOrMeta+Shift+z')
    await expect.poll(org).toMatch(/\*\*\* site\n:PROPERTIES:\n(?::[A-Z_]+: .*\n)*:INVERSE: Places\n:END:\n/)

    await gotoSection(page, 'Notebook')
    while (await page.locator('.hoist-title').count() > 0) {
      await page.locator('.breadcrumb-bar .crumb').first().click()
      await page.waitForTimeout(200)
    }
    await page.locator(`.outline-item-row[data-row-block-id="${HARTWELL}"] .outline-item-bullet`).first().dblclick()
    await expect(page.locator('.hoist-title')).toHaveText(['Hartwell'])
    const places = page.locator('.inverse-relations-section .references-subsection', { hasText: 'Places' })
    await expect(places.locator('.block-editor-input', { hasText: /^The office$/ })).toBeVisible()
  } finally {
    await ws.close()
  }
})

test('the count on a row opens what it counts: the values that name it, listed under their field’s name', async () => {
  const ws = await launchWith(ORG)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    const row = page.locator(`.outline-item-row[data-row-block-id="${HARTWELL}"]`)
    // Ana and Rui name it as company, the office as site: three values.
    const badge = row.locator('.block-reference-count')
    await expect(badge).toHaveText('3')
    // The tooltip names what the 3 is made of, read as the pointer arrives.
    await badge.hover()
    await expect(badge).toHaveAttribute('title', 'Appears in 3 properties')
    await badge.click()
    const people = page.locator('.inverse-relations-section .references-subsection', { hasText: 'People' })
    await expect(people.locator('.block-editor-input', { hasText: /^Ana$/ })).toBeVisible()
    await expect(people.locator('.block-editor-input', { hasText: /^Rui$/ })).toBeVisible()
    await expect(page.locator('.references-section').last()).toContainText(/Appears as site/i)
  } finally {
    await ws.close()
  }
})

const PT = 'ie000000-0000-4000-a000-000000000021'
const LIS = 'ie000000-0000-4000-a000-000000000022'
const ALF = 'ie000000-0000-4000-a000-000000000023'
const RUA = 'ie000000-0000-4000-a000-000000000024'
const PLACES = 'ie000000-0000-4000-a000-000000000025'
const COUNTRY = 'ie000000-0000-4000-a000-000000000031'
const field = (extra = '') => `:TYPE: free\n:MULTI: false\n:VALUES: nodes\n${extra}`
const PARTS_QUERY = JSON.stringify({ filter: { kind: 'relation', relation: 'part-of', target: PT, depth: 1 } })

// Lisbon is a #city whose country is Portugal, a field not yet part-of;
// Alfama's town is Lisbon and the street's bairro is Alfama, both part-of.
const PARTS = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Portugal
${drawer(PT)}*** Lisbon  :city:
${drawer(LIS, `:country: [[id:${PT}][Portugal]]\n`)}*** Alfama
${drawer(ALF, `:town: [[id:${LIS}][Lisbon]]\n`)}*** Rua dos Remédios
${drawer(RUA, `:bairro: [[id:${ALF}][Alfama]]\n`)}*** Places
${drawer(PLACES, `:KIND: search\n:QUERY: ${PARTS_QUERY}\n`)}** Tags
${drawer('00000000-0000-0000-0000-000000000004')}*** city
${drawer('ie000000-0000-4000-a000-000000000041')}**** Fields
${drawer('ie000000-0000-4000-a000-000000000042', ':KIND: fields\n')}***** [[ref:${COUNTRY}][country]]
** Properties
${drawer('00000000-0000-0000-0000-000000000005')}*** country
${drawer(COUNTRY, field())}*** town
${drawer('ie000000-0000-4000-a000-000000000032', field(':PART_OF: t\n'))}*** bairro
${drawer('ie000000-0000-4000-a000-000000000033', field(':PART_OF: t\n'))}`

test('a part-of field lists its holders as Parts, each opening to its own, and the Part of clause follows the chain', async () => {
  const ws = await launchWith(PARTS)
  const { page } = ws
  const org = () => workspaceText(ws.dir)
  const queryOf = () => {
    const text = org()
    const at = text.indexOf(`:ID: ${PLACES}`)
    return text.slice(at, text.indexOf(':END:', at))
  }
  // The rows the search node lists, by title: its panel's own rows aside.
  const results = async () => {
    await page.waitForTimeout(800)
    return page.evaluate(() => {
      const out = new Set<string>()
      // A node a field also holds is a clone, its row a pill (docs/plans/exact-clones.md).
      for (const el of document.querySelectorAll('.outline-item-row :is(.block-editor-input, .clone-pill)')) {
        if (el.closest('.search-setup-panel')) continue
        const t = el.textContent.trim()
        if (t) out.add(t)
      }
      return [...out].sort()
    })
  }
  try {
    // The switch, its line naming the field's tag, writes `:PART_OF: t`.
    await gotoSection(page, 'Properties')
    const country = page.locator('.outline-item-row').filter({ has: page.locator('.block-editor-input', { hasText: /^country$/ }) }).first()
    await country.locator('.outline-item-bullet').first().click()
    const line = page.locator('.settings-row', { hasText: 'A city is part of its country' })
    await expect(line.locator('.settings-row-value')).toHaveText('Off')
    // With it off, the name's placeholder is None.
    await expect(page.locator('.settings-row-input[aria-label="Listed on the value as"]')).toHaveAttribute('placeholder', 'None')
    await line.locator('.settings-row-value').click()
    await page.locator('.settings-popover-item', { hasText: 'On' }).click()
    await expect.poll(org).toMatch(/\*\*\* country\n:PROPERTIES:\n(?::[A-Z_]+: .*\n)*:PART_OF: t\n:END:\n/)
    await expect(page.locator('.settings-row-input[aria-label="Listed on the value as"]')).toHaveAttribute('placeholder', 'Parts')

    // Portugal lists Lisbon under Parts; Lisbon, opened, lists Alfama.
    await gotoSection(page, 'Notebook')
    await page.locator(`.outline-item-row[data-row-block-id="${PT}"] .outline-item-bullet`).first().dblclick()
    await expect(page.locator('.hoist-title')).toHaveText(['Portugal'])
    const parts = page.locator('.inverse-relations-section .references-subsection', { hasText: 'Parts' }).first()
    const lisbon = parts.locator(`.outline-item-row[data-row-block-id="${LIS}"]`).first()
    await expect(lisbon).toBeVisible()
    await lisbon.locator('.outline-item-toggle').first().click()
    await expect(parts.locator(`.inverse-relations-section .outline-item-row[data-row-block-id="${ALF}"]`).first()).toBeVisible()

    // The clause: one level, then three, then the whole chain.
    while (await page.locator('.hoist-title').count() > 0) {
      await page.locator('.breadcrumb-bar .crumb').first().click()
      await page.waitForTimeout(200)
    }
    await page.locator(`.outline-item-row[data-row-block-id="${PLACES}"] .outline-item-bullet`).first().dblclick()
    await expect(page.locator('.hoist-title')).toHaveText(['Places'])
    const levels = page.locator('.search-clause-row input[aria-label="Levels"]')
    await expect(levels).toHaveValue('1')
    expect(await results()).toEqual(['Lisbon'])
    await levels.fill('3')
    await expect.poll(results).toEqual(['Alfama', 'Lisbon', 'Rua dos Remédios'])
    await expect.poll(queryOf).toContain('"relation":"part-of","target":"' + PT + '","depth":3}')
    await levels.fill('2')
    await expect.poll(results).toEqual(['Alfama', 'Lisbon'])
    await levels.fill('')
    await expect.poll(results).toEqual(['Alfama', 'Lisbon', 'Rua dos Remédios'])
    await expect.poll(queryOf).toContain('"relation":"part-of","target":"' + PT + '"}')
  } finally {
    await ws.close()
  }
})

// A field's heading and part-of switch per tag (docs/plans/inverse-by-tag.md).
const CC = 'ie000000-0000-4000-a000-000000000101'
const PROJECTO = 'ie000000-0000-4000-a000-000000000111'
const BY_TAG = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Command Center
${drawer(CC)}*** Plan the launch  :iniciativa:
${drawer('ie000000-0000-4000-a000-000000000102', `:projecto: [[id:${CC}][Command Center]]\n`)}*** Weekly  :reunião:
${drawer('ie000000-0000-4000-a000-000000000103', `:projecto: [[id:${CC}][Command Center]]\n`)}** Tags
${drawer('00000000-0000-0000-0000-000000000004')}*** iniciativa
${drawer('ie000000-0000-4000-a000-000000000121')}**** Fields
${drawer('ie000000-0000-4000-a000-000000000131', ':KIND: fields\n')}***** [[ref:${PROJECTO}][projecto]]
*** reunião
${drawer('ie000000-0000-4000-a000-000000000122')}**** Fields
${drawer('ie000000-0000-4000-a000-000000000132', ':KIND: fields\n')}***** [[ref:${PROJECTO}][projecto]]
** Properties
${drawer('00000000-0000-0000-0000-000000000005')}*** projecto
${drawer(PROJECTO, ':TYPE: free\n:MULTI: false\n:VALUES: nodes\n:INVERSE: Iniciativas\n:PART_OF: t\n')}`

test('a field on two tags sets each one’s heading and switch apart, and the value lists them apart', async () => {
  const ws = await launchWith(BY_TAG)
  const { page } = ws
  const org = () => workspaceText(ws.dir)
  // The definition's heading as a whole line: a holder's own `projecto` property heading, deeper, holds the words too.
  const projecto = () => org().split(/^\*\*\* projecto$/m)[1]?.split(':END:')[0] ?? ''
  try {
    await gotoSection(page, 'Properties')
    const field = page.locator('.outline-item-row').filter({ has: page.locator('.block-editor-input', { hasText: /^projecto$/ }) }).first()
    await field.locator('.outline-item-bullet').first().click()
    const tagRow = (tag: string) => page.locator('.settings-row--tag').filter({ has: page.locator('.block-tag-name', { hasText: new RegExp(`^${tag}$`) }) })
    await expect(tagRow('iniciativa')).toBeVisible()
    await expect(tagRow('reunião')).toBeVisible()
    // Each heading's placeholder is the field's own.
    await expect(tagRow('reunião').locator('.settings-row-input')).toHaveAttribute('placeholder', 'Iniciativas')

    // The chip sits on its row's line: its centre on the bullet's, from the pixels, in both themes.
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => { document.documentElement.setAttribute('data-theme', t) }, theme)
      await page.waitForTimeout(150)
      const chip = await elementInk(page, tagRow('reunião').locator('.block-tag'))
      const bullet = await elementInk(page, tagRow('reunião').locator('.settings-row-bullet'))
      expect(Math.abs((chip.top + chip.bottom) / 2 - (bullet.top + bullet.bottom) / 2), theme).toBeLessThanOrEqual(0.75)
    }
    await page.evaluate(() => { document.documentElement.removeAttribute('data-theme') })

    // #reunião's heading, then its switch off: the drawer writes both, by the tag.
    await tagRow('reunião').locator('.settings-row-input').fill('Reuniões')
    await page.keyboard.press('Enter')
    await expect.poll(projecto).toContain(':INVERSE_FOR: #reunião "Reuniões"\n')
    await tagRow('reunião').locator('.settings-row-value').click()
    await page.locator('.settings-popover-item', { hasText: /^Off$/ }).click()
    await expect.poll(projecto).toContain(':PART_OF_FOR: #reunião nil\n')
    // The field's own switch names the tags it holds for.
    await expect(page.locator('.settings-row', { hasText: 'A iniciativa is part of its projecto' })).toBeVisible()

    // Command Center lists its initiatives and its meetings apart.
    await gotoSection(page, 'Notebook')
    await page.locator(`.outline-item-row[data-row-block-id="${CC}"] .outline-item-bullet`).first().dblclick()
    await expect(page.locator('.hoist-title')).toHaveText(['Command Center'])
    const section = (name: string) => page.locator('.inverse-relations-section .references-subsection', { hasText: name })
    await expect(section('Iniciativas').locator('.block-editor-input', { hasText: /^Plan the launch$/ })).toBeVisible()
    await expect(section('Reuniões').locator('.block-editor-input', { hasText: /^Weekly$/ })).toBeVisible()
    await expect(section('Iniciativas').locator('.block-editor-input', { hasText: /^Weekly$/ })).toHaveCount(0)

    // Each was one step: two undos take both back.
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(projecto).not.toContain(':PART_OF_FOR:')
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(projecto).not.toContain(':INVERSE_FOR:')
  } finally {
    await ws.close()
  }
})

test('under a row a group shows 20 of its entries, and Show more… 20 more', async () => {
  // Under a row nothing windows a list: Relations' first 500 mounted at
  // once held the window 340 ms opening Phase 1's row (2026-11-19).
  const holders = Array.from({ length: 25 }, (_, i) => {
    const n = String(i + 1).padStart(2, '0')
    return `*** Holder ${n}\n${drawer(`ie000000-0000-4000-a000-0000000001${n}`, `:company: [[id:${HARTWELL}][Hartwell]]\n`)}`
  }).join('')
  const org = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Hartwell
${drawer(HARTWELL)}**** a row of its own, so the row opens
${holders}** Properties
${drawer('00000000-0000-0000-0000-000000000005')}*** company
${drawer(COMPANY, ':TYPE: free\n:MULTI: false\n:VALUES: nodes\n:INVERSE: People\n')}`
  const ws = await launchWith(org)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await page.locator(`.outline-item-row[data-row-block-id="${HARTWELL}"] .outline-item-toggle`).first().click()
    // Hartwell's row is the one with Relations on Home.
    const people = page.locator('.inverse-relations-section .references-subsection', { hasText: 'People' })
    await expect(people.locator('.disclosure-toggle-count')).toHaveText('(25)')
    const entries = people.locator('.block-editor-input', { hasText: /^Holder \d\d$/ })
    await expect(entries).toHaveCount(20)
    await people.locator('.references-load-more').click()
    await expect(entries).toHaveCount(25)
    await expect(people.locator('.references-load-more')).toHaveCount(0)
  } finally {
    await ws.close()
  }
})

// Every Free field can name its other side (docs/plans/one-field-type-for-writing.md):
// a value that is one mention names its node, as a pick does; a value with
// words beside the mention only mentions it, and stays under References.
test('a Freeform field names its other side', async () => {
  const WONG = 'ie000000-0000-4000-a000-000000000041'
  const DIRECTOR = 'ie000000-0000-4000-a000-000000000044'
  const org = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Wong
${drawer(WONG)}*** A film
${drawer('ie000000-0000-4000-a000-000000000042', `:director: Directed by [[id:${WONG}][Wong]]\n`)}*** Another film
${drawer('ie000000-0000-4000-a000-000000000043', `:director: [[id:${WONG}][Wong]]\n`)}** Properties
${drawer('00000000-0000-0000-0000-000000000005')}*** director
${drawer(DIRECTOR, ':TYPE: free\n:MULTI: false\n')}`
  const ws = await launchWith(org)
  const { page } = ws
  try {
    await gotoSection(page, 'Properties')
    const director = page.locator('.outline-item-row').filter({ has: page.locator('.block-editor-input', { hasText: /^director$/ }) }).first()
    await director.locator('.outline-item-bullet').first().click()
    await expect(page.locator('.settings-row').filter({ has: page.locator('.settings-row-label', { hasText: /^Values$/ }) }).locator('.settings-row-value')).toHaveText(['Freeform'])
    const input = page.locator('.settings-row-input[aria-label="Listed on the value as"]')
    await expect(input).toBeVisible()
    await input.fill('Films')
    await page.keyboard.press('Enter')
    await expect.poll(() => workspaceText(ws.dir)).toMatch(/\*\*\* director\n:PROPERTIES:\n(?::[A-Z_]+: .*\n)*:INVERSE: Films\n:END:\n/)

    await gotoSection(page, 'Notebook')
    await page.locator(`.outline-item-row[data-row-block-id="${WONG}"] .outline-item-bullet`).first().dblclick()
    await expect(page.locator('.hoist-title')).toHaveText(['Wong'])
    const films = page.locator('.inverse-relations-section .references-subsection', { hasText: 'Films' })
    await expect(films.locator('.block-editor-input', { hasText: /^Another film$/ })).toBeVisible()
    await expect(films.locator('.block-editor-input', { hasText: /^A film$/ })).toHaveCount(0)
    const references = page.locator('.references-section').last()
    await expect(references).toContainText(/Appears as director/i)
    await expect(references.locator('.block-editor-input', { hasText: /^A film$/ })).toBeVisible()
    await expect(references.locator('.block-editor-input', { hasText: /^Another film$/ })).toHaveCount(0)
  } finally {
    await ws.close()
  }
})
