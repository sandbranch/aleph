// Where a node was made (docs/plans/where-made.md, `places.ts`): a reading
// outside every place makes the lookup's places once, chained by part-of up
// to the country; a reading inside a place takes it, a named one first, a
// quiet one records nothing; the rows a gesture made are stamped; and the
// lines round-trip through the file.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { HOME, SOURCE } from '../../../test-support/writer-workspace.js'
import { openDatabase } from '../db/index.js'
import { loadWorkspace } from '../org-sync/load.js'
import { renderWorkspace, serializeWorkspace } from '../org-sync/sync.js'
import { renderTrash } from '../org-sync/trash-render.js'
import { present, TAGS_BLOCK_ID, type NamedHere, type SearchQuery } from '@aleph/shared'
import { createBlock, updateBlock } from './block-edits.js'
import { getBlockTags } from './tag-blocks.js'
import { createPropertyDefinition, updatePropertyDefinition } from './property-definitions.js'
import type { Ctx } from './context.js'
import { restoreLabels, takeRelabelReceipt } from './labels.js'
import { replaceTag } from './tag-replace.js'
import { renameTag } from './tag-edits.js'
import { addWorldPlace, madeIn, metersBetween, namedPlaces, namePlaceHere, nameWhereYouStand, placeChains, placeFor, placeRemoval, rowsMadeSince, setPlaceQuiet, stampMadeAt, type Lookup, type Reading } from './places.js'
import { positionAfterLast } from './positions.js'
import { deleteDecision, fileIfUnplaced, libraryOrphans, libraryOrphansAmong } from './library-filing.js'
import { createPlacement } from './placement-edits.js'
import { restoreBlock, trashBlock } from './trash.js'
import { deleteForGood } from './trash-view.js'
import { dissolveLibraryNode, undissolveLibraryNode } from './library-dissolve.js'
import { addPropertyValue, removePropertyValue } from './block-properties.js'
import { removeValue } from './value-removal.js'
import { executeSearchQuery, setBlockKind } from './search.js'
import { setSearchQuery } from './search-queries.js'
import { SearchKeeper } from './search-kept.js'
import { TrashHeldWatch } from './trash-held.js'
import { ChangeSets } from '../change-sets.js'

let dir: string
let db: Database

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aleph-places-'))
  db = openDatabase(dir)
  loadWorkspace(db, SOURCE)
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

const ctx = (): Ctx => ({ db, requestOrgSync: () => {} })
const ALVALADE = { lat: 38.7486, lon: -9.1452, accuracy: 20 }
const NEAR_ALVALADE = { lat: 38.7491, lon: -9.1446, accuracy: 20 }
const HOME_SPOT = { lat: 38.7480, lon: -9.1460, accuracy: 10 }
let lookups = 0
const lookup: Lookup = async () => {
  lookups += 1
  return { neighbourhood: 'Alvalade', city: 'Lisboa', country: 'Portugal', address: 'Avenida de Roma 12' }
}
const nameOf = (id: string) => db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(id) as string

describe('where a node was made', () => {
  beforeEach(() => {
    lookups = 0
  })

  it('makes the lookup’s places once, chained up to the country, and takes them after', async () => {
    const place = present(await placeFor(ctx(), ALVALADE, 'neighbourhood', lookup))
    expect(nameOf(place)).toBe('Alvalade')
    expect(madeIn(ctx(), stampAndMade(place)).map((p) => p.name)).toEqual(['Alvalade', 'Lisboa', 'Portugal'])
    // A reading inside it takes it, with no lookup.
    expect(await placeFor(ctx(), NEAR_ALVALADE, 'neighbourhood', lookup)).toBe(place)
    expect(lookups).toBe(1)
    // A city's grain names the city.
    db.prepare("UPDATE blocks SET geo = NULL WHERE id = ?").run(place)
    const city = present(await placeFor(ctx(), ALVALADE, 'city', lookup))
    expect(nameOf(city)).toBe('Lisboa')
    expect(db.prepare("SELECT COUNT(*) FROM blocks WHERE content = 'Lisboa'").pluck().get()).toBe(1)
  })

  it('names a reading inside a coarser place at the precision asked: a city or the country never stands in', async () => {
    const alvalade = present(await placeFor(ctx(), ALVALADE, 'neighbourhood', lookup))
    // Areeiro: two kilometres from Alvalade, outside its circle, inside Lisboa's and Portugal's.
    const AREEIRO = { lat: 38.7425, lon: -9.1335, accuracy: 20 }
    expect(metersBetween(AREEIRO, ALVALADE)).toBeGreaterThan(1000)
    const areeiro = present(await placeFor(ctx(), AREEIRO, 'neighbourhood', async () => ({ neighbourhood: 'Areeiro', city: 'Lisboa', country: 'Portugal' })))
    expect(lookups).toBe(1)
    expect(madeIn(ctx(), stampAndMade(areeiro)).map((p) => p.name)).toEqual(['Areeiro', 'Lisboa', 'Portugal'])
    expect(db.prepare("SELECT COUNT(*) FROM blocks WHERE content IN ('Lisboa', 'Portugal')").pluck().get()).toBe(2)
    // At a city's grain, a reading inside Alvalade takes Lisboa.
    expect(nameOf(present(await placeFor(ctx(), ALVALADE, 'city', lookup)))).toBe('Lisboa')
    expect(madeIn(ctx(), stampAndMade(alvalade)).map((p) => p.name)).toEqual(['Alvalade', 'Lisboa', 'Portugal'])
  })

  it("chains places by a field of their own, never a field of yours marked part-of", async () => {
    const yours = createPropertyDefinition(ctx(), 'projecto', 'node', false).id
    updatePropertyDefinition(ctx(), yours, { partOf: true })
    const place = present(await placeFor(ctx(), ALVALADE, 'neighbourhood', lookup))
    expect(db.prepare('SELECT COUNT(*) FROM block_properties WHERE property_id = ?').pluck().get(yours)).toBe(0)
    expect(madeIn(ctx(), stampAndMade(place)).map((p) => p.name)).toEqual(['Alvalade', 'Lisboa', 'Portugal'])
  })

  it('takes a named place ahead of the neighbourhood, and records nothing in a quiet one', async () => {
    const alvalade = present(await placeFor(ctx(), ALVALADE, 'neighbourhood', lookup))
    const home = made(namePlaceHere(ctx(), { name: 'Home' }, HOME_SPOT, 150, alvalade))
    expect(metersBetween(HOME_SPOT, ALVALADE)).toBeLessThan(1000)
    expect(await placeFor(ctx(), { ...HOME_SPOT, lat: HOME_SPOT.lat + 0.0005 }, 'neighbourhood', lookup)).toBe(home)
    expect(madeIn(ctx(), stampAndMade(home)).map((p) => p.name)).toEqual(['Home', 'Alvalade', 'Lisboa', 'Portugal'])
    setPlaceQuiet(ctx(), home, true)
    expect(await placeFor(ctx(), HOME_SPOT, 'neighbourhood', lookup)).toBeNull()
  })

  it('is found by "made at", following part-of up the chain', async () => {
    const alvalade = present(await placeFor(ctx(), ALVALADE, 'neighbourhood', lookup))
    const home = made(namePlaceHere(ctx(), { name: 'Home' }, HOME_SPOT, 150, alvalade))
    const atHome = stampAndMade(home)
    const inAlvalade = stampAndMade(alvalade)
    const elsewhere = createBlock(ctx(), 'Made nowhere', null, HOME, positionAfterLast(db, HOME)).block.id
    const lisboa = db.prepare("SELECT id FROM blocks WHERE content = 'Lisboa'").pluck().get() as string
    const found = (await executeSearchQuery(ctx(), 'made-at-probe', { filter: { kind: 'relation', relation: 'made-at', target: lisboa } })).map((r) => r.block.id)
    expect(found).toEqual(expect.arrayContaining([atHome, inAlvalade]))
    expect(found).not.toContain(elsewhere)
    const atHomeOnly = (await executeSearchQuery(ctx(), 'made-at-probe', { filter: { kind: 'relation', relation: 'made-at', target: home } })).map((r) => r.block.id)
    expect(atHomeOnly).toEqual([atHome])
  })

  it("lists the places you named, under a neighbourhood's radius, with whether each is quiet", async () => {
    const alvalade = present(await placeFor(ctx(), ALVALADE, 'neighbourhood', lookup))
    expect(namedPlaces(ctx())).toEqual([])
    const home = made(namePlaceHere(ctx(), { name: 'Home' }, HOME_SPOT, 150, alvalade))
    expect(namedPlaces(ctx())).toEqual([{ id: home, name: 'Home', radius: 150, quiet: false }])
    setPlaceQuiet(ctx(), home, true)
    expect(namedPlaces(ctx())).toEqual([{ id: home, name: 'Home', radius: 150, quiet: true }])
    trashBlock(ctx(), home)
    expect(namedPlaces(ctx())).toEqual([])
  })

  it('names a place and the places above it, finest first, for each place asked once', async () => {
    const alvalade = present(await placeFor(ctx(), ALVALADE, 'neighbourhood', lookup))
    const home = made(namePlaceHere(ctx(), { name: 'Home' }, HOME_SPOT, 150, alvalade))
    const lisboa = db.prepare("SELECT id FROM blocks WHERE content = 'Lisboa'").pluck().get() as string
    const chains = placeChains(ctx(), [home, home, lisboa, 'no-such-place'])
    expect(Object.keys(chains)).toEqual([home, lisboa, 'no-such-place'])
    expect(chains[home]?.map((p) => p.name)).toEqual(['Home', 'Alvalade', 'Lisboa', 'Portugal'])
    expect(chains[lisboa]?.map((p) => p.name)).toEqual(['Lisboa', 'Portugal'])
    expect(chains['no-such-place']).toEqual([])
    // A place in the Trash is passed over, and the chain goes on up.
    trashBlock(ctx(), lisboa)
    expect(placeChains(ctx(), [home])[home]?.map((p) => p.name)).toEqual(['Home', 'Alvalade', 'Portugal'])
  })

  it('stamps the rows a gesture made, none of the workspace’s own, and writes them back', async () => {
    const since = db.prepare('SELECT MAX(rowid) FROM blocks').pluck().get() as number
    const row = createBlock(ctx(), 'Written on the bus', null, HOME, positionAfterLast(db, HOME)).block.id
    const place = present(await placeFor(ctx(), ALVALADE, 'neighbourhood', lookup))
    const made = rowsMadeSince(ctx(), since)
    expect(made).toEqual([row])
    stampMadeAt(ctx(), made, place)
    const text = serializeWorkspace(db)
    expect(text).toContain(`:MADE_AT: [[id:${place}]]`)
    expect(text).toMatch(/:GEO: 38\.7486,-9\.1452\n:RADIUS: 1000\n/)
    // The chain as a field of its own in the place's Properties outline,
    // clear of the definition's :PART_OF: (fields as rows).
    expect(text).toMatch(/\[\[id:[^\]]+\]\[within\]\]\n\*+ \[\[id:[^\]]+\]\[Portugal\]\]/)
    const againDir = mkdtempSync(join(tmpdir(), 'aleph-places-again-'))
    const again = openDatabase(againDir)
    try {
      loadWorkspace(again, text)
      expect(again.prepare('SELECT made_at FROM blocks WHERE id = ?').pluck().get(row)).toBe(place)
      expect(again.prepare('SELECT radius FROM blocks WHERE id = ?').pluck().get(place)).toBe(1000)
    } finally {
      again.close()
      rmSync(againDir, { recursive: true, force: true })
    }
  })
})

// CLAUDE.md, rule 12 (docs/plans/own-tags-and-fields.md): what Aleph makes
// takes any name you give it, and what uses it keeps working.
describe('a place named by where rows were made', () => {
  // The orphan rule (`library-filing.ts`): a live row's Made at names its
  // place, as a link or a field's value does (your word of 2026-11-17).
  it('is no orphan while a live row was made there, and its last place deleted keeps it', async () => {
    const place = present(await placeFor(ctx(), ALVALADE, 'neighbourhood', lookup))
    fileIfUnplaced(db, place)
    expect(libraryOrphans(db).has(place)).toBe(true)
    const row = createBlock(ctx(), 'Written in Alvalade', null, HOME, positionAfterLast(db, HOME)).block.id
    stampMadeAt(ctx(), [row], place)
    expect(libraryOrphans(db).has(place)).toBe(false)
    expect(libraryOrphansAmong(db, [place]).has(place)).toBe(false)
    // The row in the Trash names nothing: an orphan again until it comes back.
    db.prepare('INSERT INTO trash (block_id, trashed_at) VALUES (?, ?)').run(row, Date.now())
    expect(libraryOrphans(db).has(place)).toBe(true)
    db.prepare('DELETE FROM trash WHERE block_id = ?').run(row)

    // Placed on Home too, that place deleted: the Library keeps it, or,
    // with the row in the Trash, the place goes there too.
    const onHome = createPlacement(ctx(), place, HOME, positionAfterLast(db, HOME))
    expect(deleteDecision(db, onHome.id).outcome).toBe('detach')
    db.prepare('INSERT INTO trash (block_id, trashed_at) VALUES (?, ?)').run(row, Date.now())
    expect(deleteDecision(db, onHome.id).outcome).toBe('trash')
  })
})

// Each place listed once, and removable (docs/plans/your-places-once.md).
// Every case runs again with the places' tag and field renamed (CLAUDE.md,
// rule 12).
const NORTH = (meters: number): Reading => ({ lat: HOME_SPOT.lat + meters / 111_320, lon: HOME_SPOT.lon, accuracy: 10 })

describe.each([
  ['', false],
  [', the tag and field renamed', true],
])('naming where you stand%s', (_label, renamed) => {
  let alvalade = ''
  let home = ''

  beforeEach(async () => {
    lookups = 0
    alvalade = present(await placeFor(ctx(), ALVALADE, 'neighbourhood', lookup))
    home = made(namePlaceHere(ctx(), { name: 'Home' }, HOME_SPOT, 150, alvalade))
    if (renamed) renamePlaceRoles()
  })

  const spots = () => db.prepare('SELECT COUNT(*) FROM blocks WHERE geo IS NOT NULL').pluck().get() as number

  it('takes a place you have when the name is one of its names, without case or accents, and makes nothing', () => {
    const before = spots()
    updateBlock(ctx(), home, 'Home', null)
    db.prepare('UPDATE blocks SET aliases = ? WHERE id = ?').run(JSON.stringify(['São Bento']), home)
    for (const name of ['Home', 'home', ' HOME ', 'sao bento']) {
      expect(namePlaceHere(ctx(), { name }, NORTH(20), 150, null)).toEqual({ kind: 'had', id: home, name: 'Home', quiet: false })
    }
    expect(spots()).toBe(before)
  })

  it('asks about the nearest place around you when the name is none of its names, and writes nothing', () => {
    const before = spots()
    expect(namePlaceHere(ctx(), { name: 'The café' }, NORTH(100), 150, null)).toEqual({ kind: 'ask', covers: { id: home, name: 'Home' } })
    expect(spots()).toBe(before)
    // Outside its reach there is nothing to ask about.
    expect(namePlaceHere(ctx(), { name: 'The café' }, NORTH(160), 150, alvalade).kind).toBe('made')
  })

  it('adds the name to the place’s other names', () => {
    const answer = namePlaceHere(ctx(), { name: ' The café ', choice: { as: 'other-name', id: home } }, NORTH(100), 150, null)
    expect(answer).toEqual({ kind: 'had', id: home, name: 'Home', quiet: false, added: { name: 'The café', before: [], after: ['The café'] } })
    expect(namePlaceHere(ctx(), { name: 'the cafe' }, NORTH(100), 150, null)).toMatchObject({ kind: 'had', id: home })
    expect(reloaded((again) => again.prepare('SELECT aliases FROM blocks WHERE id = ?').pluck().get(home))).toBe('["The café"]')
  })

  it('makes a separate place part of what the covering one is part of', () => {
    const cafe = made(namePlaceHere(ctx(), { name: 'The café', choice: { as: 'separate', id: home } }, NORTH(100), 150, home))
    expect(madeIn(ctx(), stampAndMade(cafe)).map((p) => p.name)).toEqual(['The café', 'Alvalade', 'Lisboa', 'Portugal'])
    expect(reloaded((again) => placeChains({ db: again, requestOrgSync: () => {} }, [cafe])[cafe]?.map((p) => p.name))).toEqual(['The café', 'Alvalade', 'Lisboa', 'Portugal'])
  })

  it('takes whichever of the places around you answers to the name, else asks about the nearest', () => {
    const cafe = made(namePlaceHere(ctx(), { name: 'The café', choice: { as: 'separate', id: home } }, NORTH(100), 150, null))
    expect(namePlaceHere(ctx(), { name: 'Home' }, NORTH(90), 150, null)).toMatchObject({ kind: 'had', id: home })
    expect(namePlaceHere(ctx(), { name: 'the café' }, NORTH(10), 150, null)).toMatchObject({ kind: 'had', id: cafe })
    expect(namePlaceHere(ctx(), { name: 'Office' }, NORTH(90), 150, null)).toEqual({ kind: 'ask', covers: { id: cafe, name: 'The café' } })
  })

  it('takes a place that is off as it is, and says so', () => {
    setPlaceQuiet(ctx(), home, true)
    expect(namePlaceHere(ctx(), { name: 'home' }, HOME_SPOT, 150, null)).toEqual({ kind: 'had', id: home, name: 'Home', quiet: true })
  })

  it('never asks about a place the lookup made', () => {
    // Inside Alvalade's circle and outside Home's reach.
    expect(namePlaceHere(ctx(), { name: 'Office' }, { lat: 38.7505, lon: -9.1440, accuracy: 10 }, 150, alvalade).kind).toBe('made')
  })

  it('takes the nearer of two places of one reach', async () => {
    const cafe = made(namePlaceHere(ctx(), { name: 'The café', choice: { as: 'separate', id: home } }, NORTH(100), 150, null))
    expect(await placeFor(ctx(), NORTH(10), 'neighbourhood', lookup)).toBe(home)
    expect(await placeFor(ctx(), NORTH(90), 'neighbourhood', lookup)).toBe(cafe)
  })

  it('records nothing inside the reach of a place that is off, however near another’s centre', async () => {
    const cafe = made(namePlaceHere(ctx(), { name: 'The café', choice: { as: 'separate', id: home } }, NORTH(100), 150, null))
    setPlaceQuiet(ctx(), cafe, true)
    expect(await placeFor(ctx(), NORTH(10), 'neighbourhood', lookup)).toBeNull()
    setPlaceQuiet(ctx(), cafe, false)
    setPlaceQuiet(ctx(), home, true)
    expect(await placeFor(ctx(), NORTH(90), 'neighbourhood', lookup)).toBeNull()
  })

  it('lists none of the lookup’s streets', async () => {
    const street = present(await placeFor(ctx(), { lat: 38.76, lon: -9.1, accuracy: 10 }, 'address', lookup))
    expect(nameOf(street)).toBe('Avenida de Roma 12')
    expect(namedPlaces(ctx()).map((p) => p.name)).toEqual(['Home'])
  })

  it('asks the lookup only for a place it will make where none of yours stands', async () => {
    const look = { lookup, centre: async () => null }
    expect(await nameWhereYouStand(ctx(), { name: 'Home' }, HOME_SPOT, look)).toMatchObject({ kind: 'had' })
    expect(await nameWhereYouStand(ctx(), { name: 'Café' }, HOME_SPOT, look)).toMatchObject({ kind: 'ask' })
    expect(await nameWhereYouStand(ctx(), { name: 'Café', choice: { as: 'separate', id: home } }, NORTH(100), look)).toMatchObject({ kind: 'made', made: [expect.any(String)] })
    expect(lookups).toBe(1)
    // Across town, where none of yours stands: the neighbourhood and city the lookup makes are part of the step.
    const elsewhere: Lookup = async () => ({ neighbourhood: 'Olivais', city: 'Lisboa', country: 'Portugal' })
    const answer = await nameWhereYouStand(ctx(), { name: 'Office' }, { lat: 38.772, lon: -9.107, accuracy: 10 }, { ...look, lookup: elsewhere })
    const gym = made(answer)
    expect((answer as { made: string[] }).made.map(nameOf)).toEqual(['Olivais', 'Office'])
    expect(madeIn(ctx(), stampAndMade(gym)).map((p) => p.name)).toEqual(['Office', 'Olivais', 'Lisboa', 'Portugal'])
  })

  it('takes a place of the world you have by its name without case or accents', async () => {
    db.prepare('UPDATE blocks SET aliases = ? WHERE id = ?').run(JSON.stringify(['São Bento']), home)
    const pick = { name: 'sao bento', lat: HOME_SPOT.lat, lon: HOME_SPOT.lon, grain: 'other' as const, kind: 'Station', where: 'Porto' }
    expect(await addWorldPlace(ctx(), pick, lookup)).toEqual({ id: home, made: [] })
  })
})

describe.each([
  ['', false],
  [', the tag and field renamed', true],
])('removing a place%s', (_label, renamed) => {
  let alvalade = ''
  let home = ''
  /** A place filed inside Home, outside its reach. */
  let shed = ''

  beforeEach(async () => {
    alvalade = present(await placeFor(ctx(), ALVALADE, 'neighbourhood', lookup))
    home = made(namePlaceHere(ctx(), { name: 'Home' }, HOME_SPOT, 150, alvalade))
    shed = made(namePlaceHere(ctx(), { name: 'Shed' }, NORTH(900), 20, home))
    if (renamed) renamePlaceRoles()
  })

  const chain = (id: string, of: Database = db) => placeChains({ db: of, requestOrgSync: () => {} }, [id])[id]?.map((p) => p.name)
  const within = (id: string) => chain(id)?.slice(1)

  it('says what it would touch: the places inside it, what is above, the notes made there', () => {
    const note = stampAndMade(home)
    const plan = placeRemoval(ctx(), home)
    expect(plan).toMatchObject({ id: home, filed: true, above: { id: alvalade, name: 'Alvalade' }, shows: 'Alvalade', notes: 1 })
    expect(plan.inside.map((v) => v.field.blockId)).toEqual([shed])
    // The place inside it is none of what the confirm counts.
    expect(plan.usage).toEqual({ places: 0, mentions: 0, values: 0 })
    expect(madeIn(ctx(), note).map((p) => p.name)[0]).toBe('Home')
  })

  it('shows the places above for what was made there, and keeps them above the places inside it', () => {
    const note = stampAndMade(home)
    const removed = remove(home)
    const shown = ['Alvalade', 'Lisboa', 'Portugal']
    expect(madeIn(ctx(), note).map((p) => p.name)).toEqual(shown)
    expect(chain(shed)).toEqual(['Shed', ...shown])
    expect(namedPlaces(ctx()).map((p) => p.name)).toEqual(['Shed'])
    // The note's line in the file keeps its link to it.
    expect(serializeWorkspace(db)).toContain(`:MADE_AT: [[id:${home}]]`)
    reloaded((again) => {
      expect(chain(shed, again)).toEqual(['Shed', ...shown])
      expect(madeIn({ db: again, requestOrgSync: () => {} }, note).map((p) => p.name)).toEqual(shown)
    })
    removed.undo()
    expect(chain(shed)).toEqual(['Shed', 'Home', ...shown])
    expect(madeIn(ctx(), note).map((p) => p.name)).toEqual(['Home', ...shown])
    expect(namedPlaces(ctx()).map((p) => p.name).sort()).toEqual(['Home', 'Shed'])
  })

  it('comes back with the Trash’s Restore, the places once inside it staying above it', () => {
    const note = stampAndMade(home)
    remove(home)
    restoreBlock(ctx(), home)
    expect(madeIn(ctx(), note).map((p) => p.name)[0]).toBe('Home')
    expect(within(shed)).toEqual(['Alvalade', 'Lisboa', 'Portugal'])
  })

  it('takes a place inside it that is in the Trash too', () => {
    trashBlock(ctx(), shed)
    remove(home)
    restoreBlock(ctx(), shed)
    expect(chain(shed)).toEqual(['Shed', 'Alvalade', 'Lisboa', 'Portugal'])
  })

  it('gone for good, takes no note and is no longer listed', async () => {
    const note = stampAndMade(home)
    remove(home)
    deleteForGood(ctx(), [home])
    expect(namedPlaces(ctx()).map((p) => p.name)).toEqual(['Shed'])
    expect(await placeFor(ctx(), HOME_SPOT, 'neighbourhood', lookup)).toBe(alvalade)
    expect(madeIn(ctx(), note)).toEqual([])
    expect(serializeWorkspace(db)).toContain(`:MADE_AT: [[id:${home}]]`)
    expect(reloaded((again) => namedPlaces({ db: again, requestOrgSync: () => {} }).map((p) => p.name))).toEqual(['Shed'])
  })

  it('removes two one after the other, the places above passing over both', () => {
    const lisboa = db.prepare("SELECT id FROM blocks WHERE content = 'Lisboa'").pluck().get() as string
    const note = stampAndMade(home)
    remove(home)
    remove(alvalade)
    expect(madeIn(ctx(), note).map((p) => p.name)).toEqual(['Lisboa', 'Portugal'])
    expect(chain(shed)).toEqual(['Shed', 'Lisboa', 'Portugal'])
    trashBlock(ctx(), lisboa)
    expect(madeIn(ctx(), note).map((p) => p.name)).toEqual(['Portugal'])
  })

  it('is found by "made at" the place above, run whole and as a kept search’s step', async () => {
    const note = stampAndMade(home)
    const trash = new TrashHeldWatch(db)
    trash.install()
    const changes = new ChangeSets(db)
    changes.install()
    const searches = new SearchKeeper({ margin: 2, movedRows: 3 })
    const whole: Ctx = { db, requestOrgSync: () => { trash.settle() } }
    const kept: Ctx = { ...whole, searches }
    const node = createBlock(kept, 'Made at Alvalade', null, HOME, positionAfterLast(db, HOME)).block.id
    const query: SearchQuery = { filter: { kind: 'relation', relation: 'made-at', target: alvalade } }
    setBlockKind(kept, node, 'search')
    setSearchQuery(kept, node, query)
    const found = async (of: Ctx) => (await executeSearchQuery(of, node, query)).map((r) => r.block.id)
    const step = async () => {
      const body = changes.drain()
      if (body !== null) searches.take(kept, body)
      expect(await found(kept)).toEqual(await found(whole))
      return found(whole)
    }
    expect(await step()).toContain(note)
    // The removal by the window's calls, through the keeper's context.
    remove(home, kept)
    expect(await step()).toContain(note)
    restoreBlock(kept, home)
    expect(await step()).toContain(note)
    // Trashed from its page, with the places inside it still naming it: found through it too.
    const inShed = stampAndMade(shed)
    trashBlock(kept, home)
    expect(await step()).toEqual(expect.arrayContaining([note, inShed]))
  })

  it('counts a mention to ask about, and turns it to its words', () => {
    const row = createBlock(ctx(), `Back at [[id:${home}][Home]]`, null, HOME, positionAfterLast(db, HOME)).block.id
    expect(placeRemoval(ctx(), home).usage).toEqual({ places: 0, mentions: 1, values: 0 })
    remove(home)
    expect(nameOf(row)).toBe('Back at Home')
  })
})

describe('the places renamed', () => {
  // Across the river, outside Lisboa's own circle (10 km), which the lookup still names Lisboa.
  const FAR = { lat: 38.7486, lon: -8.97, accuracy: 20 }
  const elsewhere: Lookup = async () => ({ neighbourhood: 'Montijo', city: 'Lisboa', country: 'Portugal' })
  const tagBlock = (name: string) =>
    db
      .prepare('SELECT b.id FROM blocks b JOIN placements p ON p.block_id = b.id AND p.parent_id = ? WHERE b.content = ? AND b.id NOT IN (SELECT block_id FROM trash)')
      .pluck()
      .get(TAGS_BLOCK_ID, name) as string | undefined
  const fieldNamed = (name: string) =>
    db.prepare('SELECT d.id FROM property_definitions d JOIN blocks b ON b.id = d.id WHERE b.content = ?').pluck().all(name) as string[]

  it('keeps the chain, its field and its tag through renames of both', async () => {
    const alvalade = present(await placeFor(ctx(), ALVALADE, 'neighbourhood', lookup))
    const [within] = fieldNamed('within')
    updateBlock(ctx(), present(within), 'Pertence a', null)
    updateBlock(ctx(), present(tagBlock('place')), 'lugar', null)
    // The chain still reads up to the country, by the renamed field.
    expect(madeIn(ctx(), stampAndMade(alvalade)).map((p) => p.name)).toEqual(['Alvalade', 'Lisboa', 'Portugal'])
    // A place made after the renames joins the chain by it, tagged by the renamed tag.
    expect(metersBetween(FAR, ALVALADE)).toBeGreaterThan(10_000)
    const montijo = present(await placeFor(ctx(), FAR, 'neighbourhood', elsewhere))
    expect(madeIn(ctx(), stampAndMade(montijo)).map((p) => p.name)).toEqual(['Montijo', 'Lisboa', 'Portugal'])
    expect(getBlockTags(ctx(), montijo).map((t) => t.tag)).toEqual(['lugar'])
    expect(fieldNamed('within')).toEqual([])
    expect(tagBlock('place')).toBeUndefined()
    // A row made since is still told from a place.
    const since = db.prepare('SELECT MAX(rowid) FROM blocks').pluck().get() as number
    await placeFor(ctx(), { lat: 38.76, lon: -9.10, accuracy: 20 }, 'neighbourhood', async () => ({ neighbourhood: 'Olivais', city: 'Lisboa', country: 'Portugal' }))
    expect(rowsMadeSince(ctx(), since)).toEqual([])
  })

  it('finds a place you renamed by the name the lookup gave it, until an undo takes that name back', async () => {
    await placeFor(ctx(), ALVALADE, 'neighbourhood', lookup)
    const lisboa = db.prepare("SELECT id FROM blocks WHERE content = 'Lisboa'").pluck().get() as string
    updateBlock(ctx(), lisboa, 'Lisbon', null)
    expect(JSON.parse(db.prepare('SELECT aliases FROM blocks WHERE id = ?').pluck().get(lisboa) as string)).toEqual(['Lisboa'])
    const montijo = present(await placeFor(ctx(), FAR, 'neighbourhood', elsewhere))
    expect(madeIn(ctx(), stampAndMade(montijo)).map((p) => p.name)).toEqual(['Montijo', 'Lisbon', 'Portugal'])
    expect(db.prepare("SELECT COUNT(*) FROM blocks WHERE content IN ('Lisboa', 'Lisbon')").pluck().get()).toBe(1)
    // The rename's undo puts its other names back as they were.
    const receipt = present(takeRelabelReceipt(db, lisboa))
    updateBlock(ctx(), lisboa, 'Lisboa', null, { labels: 'keep' })
    restoreLabels(ctx(), receipt)
    expect(db.prepare('SELECT aliases FROM blocks WHERE id = ?').pluck().get(lisboa)).toBeNull()
  })

  it('hands the tag’s role to the tag that replaces it', async () => {
    await placeFor(ctx(), ALVALADE, 'neighbourhood', lookup)
    const other = createBlock(ctx(), 'Somewhere', null, HOME, positionAfterLast(db, HOME)).block.id
    updateBlock(ctx(), other, 'Somewhere #sitio', null)
    const replaced = replaceTag(ctx(), 'place', 'sitio')
    expect(replaced.ownRole).toEqual({ role: 'places', before: expect.any(String), after: tagBlock('sitio') })
    const montijo = present(await placeFor(ctx(), FAR, 'neighbourhood', elsewhere))
    expect(getBlockTags(ctx(), montijo).map((t) => t.tag)).toEqual(['sitio'])
    expect(tagBlock('place')).toBeUndefined()
  })

  it('writes each role in its drawer and reads it back', async () => {
    await placeFor(ctx(), ALVALADE, 'neighbourhood', lookup)
    const text = serializeWorkspace(db)
    expect(text).toMatch(/\* place\n:PROPERTIES:\n(?::[A-Z_]+: .*\n)*:ALEPH_ROLE: places\n:END:/)
    expect(text).toMatch(/\* within\n:PROPERTIES:\n(?::[A-Z_]+: .*\n)*:ALEPH_ROLE: place-within\n:END:/)
    const againDir = mkdtempSync(join(tmpdir(), 'aleph-places-roles-'))
    const again = openDatabase(againDir)
    try {
      loadWorkspace(again, text.replace('* within\n', '* Pertence a\n'))
      expect(again.prepare("SELECT b.content FROM blocks b WHERE b.role = 'place-within'").pluck().all()).toEqual(['Pertence a'])
      expect(again.prepare("SELECT b.content FROM blocks b WHERE b.role = 'places'").pluck().all()).toEqual(['place'])
    } finally {
      again.close()
      rmSync(againDir, { recursive: true, force: true })
    }
  })
})

/** The places' tag and field, renamed as you would. */
function renamePlaceRoles(): void {
  const named = (role: string) => db.prepare('SELECT id FROM blocks WHERE role = ?').pluck().get(role) as string
  updateBlock(ctx(), named('place-within'), 'Pertence a', null)
  renameTag(ctx(), nameOf(named('places')), 'lugar')
}

/** What a load of the saved files reads back, the trash's among them. */
function reloaded<T>(read: (again: Database) => T): T {
  const org = renderWorkspace(db)
  const trash = renderTrash(db, org.written).text
  const againDir = mkdtempSync(join(tmpdir(), 'aleph-places-reload-'))
  const again = openDatabase(againDir)
  try {
    loadWorkspace(again, org.text, { trash })
    return read(again)
  } finally {
    again.close()
    rmSync(againDir, { recursive: true, force: true })
  }
}

/** A removal as the window makes it (`services/places.ts` in src), with its undo. */
function remove(id: string, on: Ctx = ctx()): { undo: () => void } {
  const plan = placeRemoval(on, id)
  const taken: Array<{ field: Parameters<typeof addPropertyValue>[1]; added: string | null }> = []
  for (const { valueId, field } of plan.inside) {
    removeValue(on, valueId, true)
    const added = plan.above === null || plan.above.id === field.blockId ? null : addPropertyValue(on, field, plan.above.name, plan.above.id).id
    taken.push({ field, added })
  }
  const receipt = dissolveLibraryNode(on, id)
  return {
    undo: () => {
      undissolveLibraryNode(on, receipt)
      for (const { field, added } of taken.reverse()) {
        if (added !== null) removePropertyValue(on, added)
        addPropertyValue(on, field, 'Home', id)
      }
    },
  }
}

/** The id of the place a naming made. */
function made(answer: NamedHere): string {
  expect(answer.kind).toBe('made')
  return (answer as Extract<NamedHere, { kind: 'made' }>).id
}

/** A row made and stamped at `place`, its id. */
function stampAndMade(place: string): string {
  const row = createBlock(ctx(), 'A note', null, HOME, positionAfterLast(db, HOME)).block.id
  stampMadeAt(ctx(), [row], place)
  return row
}
