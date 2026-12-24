// The window's one map from a change set to what it reads again (EA6,
// `lib/land-changes.ts`): each rule below is one the main process's change
// sets are held to (`electron/main/change-sets.test.ts`).

import { describe, expect, it } from 'vitest'
import { formulaCellKey, inlineCellKey, type ChangeSet } from '@aleph/shared'
import {
  CLIPPINGS_TOPIC,
  DAYS_TOPIC,
  FORMULAS_TOPIC,
  SEMANTIC_STATUS_TOPIC,
  TRAILS_TOPIC,
  landingFor,
  mergeChanges,
  namesList,
  type OnScreen,
} from './land-changes.js'

const B = (n: number) => `fa000000-0000-4000-a000-00000000000${n}`

function changeSet(names: Partial<Omit<ChangeSet, 'seq' | 'from'>>): ChangeSet {
  return {
    seq: 1,
    from: [],
    blocks: [],
    lists: [],
    places: [],
    tags: [],
    tagNames: [],
    fields: [],
    refs: [],
    queries: [],
    results: [],
    related: [],
    globals: [],
    ...names,
  }
}

/**
 * Home shows rows 1 and 2; row 1 is open, showing 3; row 3 is open, showing
 * 4. Row 2's text links to node 9.
 */
function screen(extra: Partial<OnScreen> = {}): OnScreen {
  return {
    lists: new Map([
      ['home', new Set([B(1), B(2)])],
      [B(1), new Set([B(3)])],
      [B(3), new Set([B(4)])],
    ]),
    links: new Map([
      ['home', new Set([B(9)])],
      [B(1), new Set<string>()],
      [B(3), new Set<string>()],
    ]),
    byRow: new Set<string>(),
    entries: new Map(),
    topics: ['properties:a', 'properties:b', 'can-tick:a', 'inverse:a', 'references:a'],
    ...extra,
  }
}

const land = (names: Partial<Omit<ChangeSet, 'seq' | 'from'>>, on = screen()) => landingFor(mergeChanges([changeSet(names)]), on)

describe('the landing of a change set', () => {
  it("reads a place's Made here where its pin changed, and nothing else for it (docs/plans/map-section.md, part 2)", () => {
    const landed = land({ pins: ['casa'] })
    expect(landed.topics).toContain('inverse:casa')
    expect(landed.topics).not.toContain('references:casa')
    expect(landed.lists).toEqual([])
  })

  it("reads a page's Related where a semantic pass names it, and the index's status at every pass's end (EA9)", () => {
    const landed = land({ related: ['page'], globals: ['meaning'] })
    expect(landed.topics).toContain('related:page')
    expect(landed.topics).toContain(SEMANTIC_STATUS_TOPIC)
    expect(landed.lists).toEqual([])
    expect(land({ blocks: [B(1)] }).topics).not.toContain(SEMANTIC_STATUS_TOPIC)
  })

  it("reads a formula's value where a change set names it, and its row in a list on screen for its facts (FX2)", () => {
    const named = land({ formulas: [B(3)] })
    expect(named.topics).toContain(`formula:${B(3)}`)
    expect(named.topics).not.toContain(FORMULAS_TOPIC)
    // The list holding the formula's row reads it again, and nothing else does.
    expect(named.lists).toEqual([B(1)])
    expect(named.topics).not.toContain(`block:${B(3)}`)
    const byRow = land({ formulas: [B(3)] }, screen({ byRow: new Set([B(1)]) }))
    expect(byRow.rows).toEqual([[B(1), [B(3)]]])
    expect(land({ blocks: [B(1)] }).topics.some((t) => t.startsWith('formula:'))).toBe(false)
  })

  it("reads a property's computed value where a change set names its cell, and its node's row in a list on screen (FX4)", () => {
    const key = formulaCellKey(B(3), B(7))
    const named = land({ formulas: [key] })
    expect(named.topics).toContain(`formula:${key}`)
    // The list holding the node's row reads it again, and nothing else does.
    expect(named.lists).toEqual([B(1)])
    const byRow = land({ formulas: [key] }, screen({ byRow: new Set([B(1)]) }))
    expect(byRow.rows).toEqual([[B(1), [B(3)]]])
    // A node off screen reads nothing but its cell.
    const off = land({ formulas: [formulaCellKey(B(8), B(7))] })
    expect(off.lists).toEqual([])
    expect(off.topics).toContain(`formula:${formulaCellKey(B(8), B(7))}`)
  })

  it('reads the value of a formula in a sentence where a change set names its key, and its row, so its list’s facts stay current (FX5, #1643)', () => {
    // The sentence's row is on screen, in the list a formula row there would have read again.
    const key = inlineCellKey(B(3), '[[id:x][Left]]*2')
    const named = land({ formulas: [key] })
    expect(named.topics).toContain(`formula:${key}`)
    expect(named.lists).toEqual([B(1)])
    expect(land({ formulas: [key] }, screen({ byRow: new Set([B(1)]) })).rows).toEqual([[B(1), [B(3)]]])
    // A sentence off screen reads nothing but its value.
    expect(land({ formulas: [inlineCellKey(B(8), '1+1')] }).lists).toEqual([])
    // Named beside a formula row, the row's list is read once.
    expect(land({ formulas: [key, B(3)] }).lists).toEqual([B(1)])
  })

  it("reads every value and every list on screen when every formula is worked out again (FX2: an open's first build, the numbers settings)", () => {
    const rebuilt = land({ globals: ['formulas'] })
    expect(rebuilt.topics).toContain(FORMULAS_TOPIC)
    expect(rebuilt.lists.sort()).toEqual(['home', B(1), B(3)].sort())
  })

  it('reads, after a rebuild of the keeper, only the lists holding a row of a formula it names (#1638)', () => {
    // The keeper names the formulas whose values changed: one in Home, one off screen.
    const named = land({ formulas: [B(2), B(8)] })
    expect(named.topics).not.toContain(FORMULAS_TOPIC)
    expect(named.lists).toEqual(['home'])
    expect(land({ formulas: [B(2)] }, screen({ byRow: new Set(['home']) })).rows).toEqual([['home', [B(2)]]])
  })

  it('reads a list it names where it is on screen, and notifies it anywhere', () => {
    const l = land({ lists: ['home', 'elsewhere', null] })
    expect(l.lists).toEqual(['home'])
    expect(l.topics).toEqual(expect.arrayContaining(['children:home', 'children:elsewhere', 'children:null']))
  })

  it('reads again every list showing a row whose block it names, by any kind a row shows', () => {
    for (const kind of ['blocks', 'tags', 'places', 'refs', 'fields'] as const) {
      const l = land({ [kind]: [B(3)] })
      expect(l.lists, kind).toEqual([B(1)])
      expect(l.topics, kind).toEqual(expect.arrayContaining([`block:${B(3)}`, `children:${B(1)}`]))
    }
    // A query or a tag's name shows in no row.
    expect(land({ queries: [B(3)], tagNames: ['note'] }).lists).toEqual([])
  })

  it("reads again a list holding a row whose own list changed: its facts count that list's rows", () => {
    const l = land({ lists: [B(3)] })
    expect(l.lists).toEqual(expect.arrayContaining([B(3), B(1)]))
  })

  it("lands a block's own reads by their kinds", () => {
    const l = land({ tags: [B(2)], fields: [B(1)], refs: [B(4)], places: [B(1)], queries: [B(2)], tagNames: ['note'] })
    expect(l.topics).toEqual(
      expect.arrayContaining([
        `tags:${B(2)}`,
        `properties:${B(2)}`,
        `properties:${B(1)}`,
        `references:${B(4)}`,
        `references:${B(1)}`,
        `inverse:${B(4)}`,
        `search:${B(2)}`,
        TRAILS_TOPIC,
        'blocks-by-tag:note',
      ]),
    )
    expect(l.topics).not.toContain(`inverse:${B(1)}`)
  })

  it('asks the rows on screen under a block that moved whether they can be ticked', () => {
    const l = land({ places: [B(1)] })
    expect(l.topics).toEqual(expect.arrayContaining([`can-tick:${B(3)}`, `can-tick:${B(4)}`]))
    expect(land({ blocks: [B(1)] }).topics).not.toContain(`can-tick:${B(3)}`)
  })

  it('reads every field, tick and named section on screen when a definition or a tag setting changes', () => {
    const defs = land({ globals: ['definitions'] })
    // A field's heading moves its holders between a named section and References.
    expect(defs.topics).toEqual(expect.arrayContaining(['properties:a', 'properties:b', 'can-tick:a', 'inverse:a', 'references:a', 'property-definitions']))
    const tags = land({ globals: ['tag-settings'] })
    expect(tags.topics).toEqual(expect.arrayContaining(['properties:a', 'can-tick:a', 'tag-settings']))
    expect(tags.topics).not.toContain('inverse:a')
    expect(tags.topics).not.toContain('references:a')
    expect(land({ globals: ['trash'] }).topics).toContain('trash')
  })

  it('notifies a list of entries when a block it shows, or a list it read, is named', () => {
    const on = screen({
      entries: new Map([
        ['references:page', { blocks: new Set([B(7)]), lists: new Set<string>(), links: new Set([B(9)]) }],
        ['options:def', { blocks: new Set<string>(), lists: new Set(['container']), links: new Set<string>() }],
      ]),
    })
    expect(land({ places: [B(7)] }, on).topics).toContain('references:page')
    expect(land({ lists: ['container'] }, on).topics).toContain('options:def')
    expect(land({ blocks: [B(8)] }, on).topics).not.toContain('references:page')
    // An entry's links draw their node's tags.
    expect(land({ tags: [B(9)] }, on).topics).toContain('references:page')
    expect(land({ tags: [B(9)] }, on).topics).not.toContain('options:def')
  })

  it('a day named in blocks or places notifies no days; the days global does (E110)', () => {
    const on = screen()
    // A day's own row or its places: its note, its times, a row that links to it alone.
    expect(land({ blocks: [B(3)] }, on).topics).not.toContain('days')
    expect(land({ places: [B(3)] }, on).topics).not.toContain('days')
    expect(land({ lists: [B(3)], blocks: [B(4)], places: [B(4)] }, on).topics).not.toContain('days')
    expect(land({ globals: ['days'] }, on).topics).toContain(DAYS_TOPIC)
  })

  it('reads a named row alone in a list no view orders, and the list whole where it is named or its links are', () => {
    const on = screen({ byRow: new Set(['home', B(1)]) })
    const typed = land({ blocks: [B(2)] }, on)
    expect(typed.lists).toEqual([])
    expect(typed.rows).toEqual([['home', [B(2)]]])
    expect(typed.topics).toContain('children:home')
    // A list named, or one whose rows link to a node retagged, is read whole.
    expect(land({ blocks: [B(2)], lists: ['home'] }, on).rows).toEqual([])
    expect(land({ tags: [B(9)] }, on).lists).toEqual(['home'])
    expect(land({ tags: [B(9)] }, on).rows).toEqual([])
    // A list not read row by row is read whole, as before.
    expect(land({ blocks: [B(4)] }, on).lists).toEqual([B(3)])
  })

  it('reads again a list whose rows link to a node retagged, trashed or restored, and no other', () => {
    expect(land({ tags: [B(9)] }).lists).toEqual(['home'])
    expect(land({ blocks: [B(9)], globals: ['trash'] }).lists).toEqual(['home'])
    // Its text changing changes no link's tint.
    expect(land({ blocks: [B(9)] }).lists).toEqual([])
  })

  it('reads the whole lists the links draw from only for what changes them', () => {
    expect(land({ globals: ['clippings'] }).topics).toContain(CLIPPINGS_TOPIC)
    expect(land({ globals: ['days'] }).topics).toContain(DAYS_TOPIC)
    // Typing changes none of them.
    const typed = land({ blocks: [B(1)], refs: [B(4)] }).topics
    expect(typed).not.toContain(CLIPPINGS_TOPIC)
    expect(typed).not.toContain(DAYS_TOPIC)
  })

  it('tells Settings › Storage when a file link comes or goes', () => {
    expect(land({ refs: ['assets/paper.pdf'] }).topics).toContain('file-links')
    expect(land({ refs: [B(1)] }).topics).not.toContain('file-links')
  })

  it('merges several change sets into one landing', () => {
    const c = mergeChanges([changeSet({ blocks: [B(1)] }), { ...changeSet({ lists: [null] }), seq: 2 }])
    expect(c.seqs).toEqual([1, 2])
    expect([...c.lists]).toEqual(['null'])
    expect(c.all).toBe(false)
    expect(mergeChanges([{ ...changeSet({}), all: true }]).all).toBe(true)
  })

  it('merges the formulas named', () => {
    expect([...mergeChanges([changeSet({ formulas: ['a'] }), changeSet({ formulas: ['b', 'a'] }), changeSet({})]).formulas]).toEqual(['a', 'b'])
  })
})

// A write that moves only a row's edited time names it in `edited` (#1910, docs/plans/field-edit-refresh.md): what
// shows the time reads it from the window's store, and only what orders or lists by it reads again.
describe('the landing of an edited time', () => {
  const entries = (blocks: string[]) => ({ blocks: new Set(blocks), lists: new Set<string>(), links: new Set<string>() })

  it('raises no topic of the row, and reads no list holding it', () => {
    const landed = land({ edited: [[B(3), 5000]] }, screen({ byRow: new Set([B(1)]) }))
    expect(landed.topics).not.toContain(`block:${B(3)}`)
    expect(landed.lists).toEqual([])
    expect(landed.rows).toEqual([])
  })

  it('reads whole a list on screen whose view reads the time, and not one off screen', () => {
    const landed = land({ edited: [[B(3), 5000]], editedLists: [B(1), 'off-screen'] }, screen({ byRow: new Set([B(1)]) }))
    expect(landed.lists).toEqual([B(1)])
    expect(landed.rows).toEqual([])
    expect(landed.topics).toContain(`children:${B(1)}`)
    expect(landed.topics).not.toContain('children:off-screen')
  })

  it('reads again the References, inverse relations, tag pages and Unlinked mentions showing the row, kept newest first; no other list of entries', () => {
    const on = screen({
      entries: new Map([
        ['references:page', entries([B(3)])],
        ['inverse:page', entries([B(3)])],
        ['blocks-by-tag:book', entries([B(3)])],
        ['references:other', entries([B(4)])],
        [`search:${B(9)}`, entries([B(3)])],
        ['recent', entries([B(3)])],
      ]),
    })
    const topics = land({ edited: [[B(3), 5000]] }, on).topics
    expect(topics).toEqual(expect.arrayContaining(['references:page', 'inverse:page', 'blocks-by-tag:book']))
    expect(topics).not.toContain('references:other')
    expect(topics).not.toContain(`search:${B(9)}`)
    expect(topics).not.toContain('recent')
  })

  it('merges the times named, each node keeping the one that arrived last, even an older time, and the lists', () => {
    const merged = mergeChanges([
      changeSet({
        edited: [
          ['a', 7],
          ['b', 3],
        ],
        editedLists: ['p'],
      }),
      // A History restore or a take carrying an older `:UPDATED:` moves a time backwards.
      changeSet({ edited: [['a', 5]], editedLists: ['q'] }),
    ])
    expect([...merged.edited]).toEqual([
      ['a', 5],
      ['b', 3],
    ])
    expect([...merged.editedLists]).toEqual(['p', 'q'])
  })

  it('names a list read ahead as changed where its view reads the time', () => {
    const merged = mergeChanges([changeSet({ lists: ['p'], editedLists: ['q'] })])
    expect(namesList(merged, 'p')).toBe(true)
    expect(namesList(merged, 'q')).toBe(true)
    expect(namesList(merged, 'r')).toBe(false)
  })
})
