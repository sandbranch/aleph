// An empty property offered the nodes its node's text links (backlog #1784,
// docs/plans/fill-from-links.md): which properties get an offer, with which
// nodes, and whether one click fills it.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { present } from '@aleph/shared'
import { countedAsync } from '../../../test-support/counted.js'
import { openDatabase } from '../db/index.js'
import { partialIndexes, planOf, wholeScans } from '../db/whole-scans.js'
import { loadWorkspace } from '../org-sync/load.js'
import { createBlock, updateBlock } from './block-edits.js'
import { addPropertyValue, getBlockProperties } from './block-properties.js'
import type { Ctx } from './context.js'
import { fieldOffers } from './field-offers.js'
import { trashBlock } from './trash.js'
import { hideBlockField } from './value-removal.js'

const STAMP = '[2026-12-23 Wed 09:00]'
const h = (lvl: number, title: string, id: string, extra = '') => `${'*'.repeat(lvl)} ${title}\n:PROPERTIES:\n:ID: ${id}\n:CREATED: ${STAMP}\n${extra}:END:\n`
const id = (n: number) => `f0000000-0000-4000-a000-${String(n).padStart(12, '0')}`
const ROW = id(1)
const MERIDIAN = id(2)
const POLARIS = id(3)
const VERA = id(4)
const OTTO = id(5)
const KICKOFF = id(6)
const PROJECT = id(10)
const ATTENDEES = id(11)
const ORGANIZER = id(12)
const CONTACT = id(13)
const STAGE = id(14)
const ROSTER = id(15)
const THEMES = id(16)
const link = (to: string, label: string) => `[[id:${to}][${label}]]`
const bySearch = (sid: string, tag: string) =>
  h(4, `Nodes tagged ${tag}`, sid, `:KIND: search\n:QUERY: {"filter":{"kind":"tag","op":"has-any","tags":["${tag}"]}}\n`)

/**
 * A workspace: a meeting whose text links nodes, #person and #project nodes,
 * and the properties a meeting may have. The meeting's tag binds `fields`;
 * `people` adds more #person nodes, for the cost.
 */
function source(text: string, fields: string[], people = 0): string {
  const more = Array.from({ length: people }, (_, i) => h(3, `Person ${String(i)}  :person:`, id(1000 + i))).join('')
  return (
    h(1, 'Root', '00000000-0000-0000-0000-000000000001') +
    h(2, 'Home', '00000000-0000-0000-0000-000000000008') +
    h(3, `${text}  :meeting:`, ROW) +
    h(3, 'Meridian  :project:', MERIDIAN) +
    h(3, 'Polaris  :project:', POLARIS) +
    h(3, 'Vera  :person:', VERA) +
    h(3, 'Otto  :person:', OTTO) +
    more +
    h(2, 'Tags', '00000000-0000-0000-0000-000000000004') +
    h(3, 'meeting', id(20)) +
    h(4, 'Fields', id(21), ':KIND: fields\n') +
    fields.map((f) => `***** [[ref:${f}][f]]\n`).join('') +
    h(3, 'person', id(22)) +
    h(3, 'project', id(23)) +
    h(2, 'Properties', '00000000-0000-0000-0000-000000000005') +
    h(3, 'project', PROJECT, ':TYPE: free\n:MULTI: false\n:VALUES: nodes\n') +
    bySearch(id(30), 'project') +
    h(3, 'attendees', ATTENDEES, ':TYPE: free\n:MULTI: true\n:VALUES: nodes\n') +
    bySearch(id(31), 'person') +
    h(3, 'organizer', ORGANIZER, ':TYPE: free\n:MULTI: false\n:VALUES: nodes\n') +
    bySearch(id(32), 'person') +
    h(3, 'contact', CONTACT, ':TYPE: free\n:MULTI: true\n:VALUES: nodes\n') +
    h(3, 'stage', STAGE, ':TYPE: free\n:MULTI: false\n:VALUES: fixed\n') +
    h(4, 'Options', id(33), ':KIND: options\n') +
    h(5, 'Kickoff', KICKOFF) +
    h(3, 'roster', ROSTER, ':TYPE: free\n:MULTI: true\n:VALUES: nodes\n:SET_BY: formula\n') +
    bySearch(id(34), 'person') +
    h(3, 'themes', THEMES, ':TYPE: free\n:MULTI: true\n:VALUES: nodes\n') +
    h(4, 'Close in meaning', id(35), ':KIND: search\n:QUERY: {"filter":{"kind":"meaning","text":"planning"}}\n')
  )
}

const KICKOFF_TEXT = `Preparing the ${link(MERIDIAN, 'Meridian')} kickoff with ${link(VERA, 'Vera')} and ${link(OTTO, 'Otto')}`

let dir: string
let db: Database
let ctx: Ctx
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aleph-field-offers-'))
  db = openDatabase(dir)
  ctx = { db, requestOrgSync: () => {} }
})
afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

const load = (text: string, fields: string[], people = 0) => {
  loadWorkspace(db, source(text, fields, people))
}
const offers = async () => (await fieldOffers(ctx, ROW)).map((o) => ({ ...o, nodes: o.nodes.map((n) => n.label) }))
const fill = (propertyId: string, nodeId: string, label: string) => {
  const field = present(getBlockProperties(ctx, ROW).find((f) => f.propertyId === propertyId))
  addPropertyValue(ctx, { id: field.id, blockId: ROW, propertyId }, label, nodeId)
}

describe("an empty property's offer from its node's text", () => {
  it('Project, one value, with one project linked: one click fills it', async () => {
    load(KICKOFF_TEXT, [PROJECT])
    expect(await offers()).toEqual([{ propertyId: PROJECT, nodes: ['Meridian'], fills: true }])
  })

  it('Attendees, several values, the only property over #person: one click fills it with both', async () => {
    load(KICKOFF_TEXT, [PROJECT, ATTENDEES])
    expect(await offers()).toEqual([
      { propertyId: PROJECT, nodes: ['Meridian'], fills: true },
      { propertyId: ATTENDEES, nodes: ['Vera', 'Otto'], fills: true },
    ])
  })

  it('Project, one value, with two projects linked: the picker', async () => {
    load(`${link(MERIDIAN, 'Meridian')} or ${link(POLARIS, 'Polaris')}`, [PROJECT])
    expect(await offers()).toEqual([{ propertyId: PROJECT, nodes: ['Meridian', 'Polaris'], fills: false }])
  })

  it('Organizer and Attendees, both over #person: the picker on either', async () => {
    load(KICKOFF_TEXT, [ATTENDEES, ORGANIZER])
    expect(await offers()).toEqual([
      { propertyId: ATTENDEES, nodes: ['Vera', 'Otto'], fills: false },
      { propertyId: ORGANIZER, nodes: ['Vera', 'Otto'], fills: false },
    ])
  })

  it('a filled Organizer still makes Attendees open the picker, and shows none itself', async () => {
    load(KICKOFF_TEXT, [ATTENDEES, ORGANIZER])
    fill(ORGANIZER, VERA, 'Vera')
    expect(await offers()).toEqual([{ propertyId: ATTENDEES, nodes: ['Vera', 'Otto'], fills: false }])
  })

  it('a property that takes any node shows none, and keeps no other from filling', async () => {
    load(KICKOFF_TEXT, [ATTENDEES, CONTACT])
    expect(await offers()).toEqual([{ propertyId: ATTENDEES, nodes: ['Vera', 'Otto'], fills: true }])
  })

  it('a property set by a formula, one taken off with × and one filled give no offer', async () => {
    load(KICKOFF_TEXT, [PROJECT, ATTENDEES, ROSTER])
    expect(getBlockProperties(ctx, ROW).find((f) => f.propertyId === ROSTER)?.propertySetBy).toBe('formula')
    hideBlockField(ctx, ROW, ATTENDEES)
    fill(PROJECT, MERIDIAN, 'Meridian')
    expect(await offers()).toEqual([])
  })

  it('a property set by a formula keeps no other from filling', async () => {
    load(KICKOFF_TEXT, [ATTENDEES, ROSTER])
    expect(await offers()).toEqual([{ propertyId: ATTENDEES, nodes: ['Vera', 'Otto'], fills: true }])
  })

  it('offers an option the text links', async () => {
    load(`The ${link(KICKOFF, 'Kickoff')} of ${link(MERIDIAN, 'Meridian')}`, [STAGE])
    expect(await offers()).toEqual([{ propertyId: STAGE, nodes: ['Kickoff'], fills: true }])
  })

  it('a node linked twice is offered once, in the order the text first links it', async () => {
    load(`${link(OTTO, 'Otto')}, ${link(VERA, 'Vera')} and ${link(OTTO, 'Otto')} again`, [ATTENDEES])
    expect(await offers()).toEqual([{ propertyId: ATTENDEES, nodes: ['Otto', 'Vera'], fills: true }])
  })

  it('the node itself is never one, though it links itself and its search finds it', async () => {
    load(`${link(ROW, 'This')} with ${link(VERA, 'Vera')}`, [ATTENDEES])
    db.prepare("INSERT INTO block_tags (block_id, tag, created_at) VALUES (?, 'person', 0)").run(ROW)
    expect(await offers()).toEqual([{ propertyId: ATTENDEES, nodes: ['Vera'], fills: true }])
  })

  it('a node in the Trash is none', async () => {
    load(KICKOFF_TEXT, [ATTENDEES])
    trashBlock(ctx, OTTO)
    expect(await offers()).toEqual([{ propertyId: ATTENDEES, nodes: ['Vera'], fills: true }])
  })

  it('a link in a node under it counts for nothing', async () => {
    load(`About ${link(MERIDIAN, 'Meridian')}`, [PROJECT])
    createBlock(ctx, `And ${link(POLARIS, 'Polaris')}`, null, ROW, 'a0')
    expect(await offers()).toEqual([{ propertyId: PROJECT, nodes: ['Meridian'], fills: true }])
  })

  it('a name with no link counts for nothing, and a link typed later is offered', async () => {
    load('Preparing the Meridian kickoff', [PROJECT])
    expect(await offers()).toEqual([])
    updateBlock(ctx, ROW, `Preparing the ${link(MERIDIAN, 'Meridian')} kickoff`, null)
    expect(await offers()).toEqual([{ propertyId: PROJECT, nodes: ['Meridian'], fills: true }])
  })

  it('a search by meaning gives no mark, and keeps another from filling at once', async () => {
    load(KICKOFF_TEXT, [ATTENDEES, THEMES])
    expect(await offers()).toEqual([{ propertyId: ATTENDEES, nodes: ['Vera', 'Otto'], fills: false }])
  })

  it('reads no large table whole, and as many statements with 50 people as with 2,000, with 1 link as with 20', async () => {
    const runs = async (people: number, links: number) => {
      const linked = [VERA, ...Array.from({ length: links - 1 }, (_, i) => id(1000 + i))]
      load(`With ${linked.map((to) => link(to, 'someone')).join(', ')} on ${link(MERIDIAN, 'Meridian')}`, [PROJECT, ATTENDEES, ORGANIZER], people)
      const c = await countedAsync(db, () => fieldOffers(ctx, ROW))
      expect(c.result.find((o) => o.propertyId === ATTENDEES)?.nodes).toHaveLength(links)
      const partial = partialIndexes(db)
      for (const sql of c.sources) {
        const plan = planOf(
          db,
          sql,
          [...sql.matchAll(/\?/gu)].map(() => ''),
        )
        // A read whose plan can't be asked would pass for nothing; a write of the counts a search settles has none.
        expect(plan.length > 0 || !/^\s*(SELECT|WITH)\b/iu.test(sql), sql).toBe(true)
        expect(wholeScans(sql, plan, partial)).toEqual([])
      }
      db.close()
      rmSync(dir, { recursive: true, force: true })
      dir = mkdtempSync(join(tmpdir(), 'aleph-field-offers-'))
      db = openDatabase(dir)
      ctx = { db, requestOrgSync: () => {} }
      return c.runs
    }
    const few = await runs(50, 1)
    expect(await runs(2000, 1)).toBe(few)
    expect(await runs(50, 20)).toBe(few)
    expect(await runs(2000, 20)).toBe(few)
  })
})
