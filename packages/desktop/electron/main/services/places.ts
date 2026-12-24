// Where a node was made (docs/plans/where-made.md): a reading taken to a
// place node, the finest place it was made in, places chained by their
// part-of field up to the country; and the rows you made stamped with it.
//
// A reading inside a place you have takes it, the place with the smallest
// radius first, so a named place (Home, Work) comes before the
// neighbourhood the lookup names, and a quiet one records nothing. Outside
// every place, the lookup names it, and the places it names are made once:
// a place the lookup names as one you have, under the same parent, is that
// one. Nothing here reaches the web: `lookup` does, and asks first.

import type { Ctx } from './context.js'
import { inLine } from './write-line.js'
import { createBlock } from './block-edits.js'
import { addTagProperty, getTagSchema } from './tag-schema.js'
import { addPropertyValue } from './block-properties.js'
import { getPropertyDefinitions, updatePropertyDefinition } from './property-definitions.js'
import { addOwnTag, ownField } from './own-roles.js'
import { ownFieldId, ownTagName } from './own-role-reads.js'
import { fieldRowId } from './tag-fields.js'
import { parseGeo } from './place-pins.js'
import { FIELDS_KIND, OPTIONS_KIND, TAGS_BLOCK_ID, TEMPLATE_KIND, type AddedPlace, type WorldGrain, type WorldPlace, now } from '@aleph/shared'
import { statement } from '../db/statements.js'

/** How fine a place a note records: a street address, a neighbourhood, a city. */
export type Precision = 'address' | 'neighbourhood' | 'city'

/** A place's radius at its grain, in meters. */
const GRAIN_RADIUS: Record<Precision | 'country', number> = { address: 50, neighbourhood: 1000, city: 10_000, country: 500_000 }

/** Where the device is: degrees, and how far off it may be, in meters. */
export interface Reading {
  lat: number
  lon: number
  accuracy: number
}

/** What the lookup names at a reading: the finest grain asked, and the places above it. */
export interface LookedUp {
  address?: string
  neighbourhood?: string
  city?: string
  country?: string
}

export type Lookup = (reading: Reading, precision: Precision) => Promise<LookedUp>

/** A grain of place, from a street address up to the country. */
export type Grain = Precision | 'country'

/**
 * Where the lookup puts the place of a grain around a reading: the city's
 * centre for Porto, the country's for Portugal (docs/plans/map-section.md,
 * part 2); null when it names none.
 */
export type Centre = (reading: Reading, grain: Grain) => Promise<{ lat: number; lon: number } | null>

/** The distance between two readings, in meters (the haversine). */
export function metersBetween(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const rad = Math.PI / 180
  const dLat = (b.lat - a.lat) * rad
  const dLon = (b.lon - a.lon) * rad
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h))
}

/** Every place with coordinates and a radius, out of the Trash. */
function places(ctx: Ctx): Array<{ id: string; name: string; at: { lat: number; lon: number }; radius: number; quiet: boolean }> {
  const rows = ctx.db
    .prepare('SELECT id, content, geo, radius, place_quiet FROM blocks WHERE geo IS NOT NULL AND radius IS NOT NULL AND id NOT IN (SELECT block_id FROM trash)')
    .all() as Array<{ id: string; content: string; geo: string; radius: number; place_quiet: number | null }>
  return rows.flatMap((r) => {
    const at = parseGeo(r.geo)
    return at === null ? [] : [{ id: r.id, name: r.content, at, radius: r.radius, quiet: r.place_quiet === 1 }]
  })
}

/** The radii the lookup's places take: any other is a place you named (150 m). */
const GRAIN_RADII: ReadonlySet<number> = new Set(Object.values(GRAIN_RADIUS))

/**
 * The place a reading falls inside, the smallest first: its id, or 'quiet'
 * for one that records nothing; null outside every place. It takes a place
 * you named, or one the lookup made at the precision asked; a place of
 * another grain never stands in, so a note in Areeiro, inside Lisboa's
 * circle but outside Alvalade's, asks the lookup for its neighbourhood.
 */
function placeAround(ctx: Ctx, reading: Reading, precision: Precision): string | null {
  const inside = places(ctx)
    .filter((p) => (p.radius === GRAIN_RADIUS[precision] || !GRAIN_RADII.has(p.radius)) && metersBetween(p.at, reading) <= p.radius)
    .sort((a, b) => a.radius - b.radius)
  const place = inside[0]
  if (place === undefined) return null
  return place.quiet ? 'quiet' : place.id
}

/**
 * The places' own part-of field, by its role (`place-within`, rule 12),
 * whatever you name it; null when there is none yet. A field of yours marked
 * part-of (a project's) is never taken. It is made as "within", since "part
 * of" writes its key as `:part_of@…:` beside the definition's own
 * `:PART_OF:`.
 */
function placePartOf(ctx: Ctx): string | null {
  return ownFieldId(ctx, 'place-within')
}

/** The places' part-of field, made once, marked part-of and bound to the places' tag, so a place's page shows it. */
function partOfField(ctx: Ctx): string {
  const id = ownField(ctx, 'place-within')
  if (getPropertyDefinitions(ctx).find((d) => d.id === id)?.partOf !== true) updatePropertyDefinition(ctx, id, { partOf: true })
  const tag = ownTagName(ctx, 'places')
  if (!getTagSchema(ctx, tag).some((p) => p.propertyId === id)) addTagProperty(ctx, tag, id)
  return id
}

/** The place above `id`, by its part-of field, or null. */
function parentOf(ctx: Ctx, id: string, field: string): string | null {
  return (ctx.db
    .prepare('SELECT v.ref_block_id FROM block_property_values v WHERE v.property_id = ? AND v.ref_block_id IS NOT NULL LIMIT 1')
    .pluck()
    .get(fieldRowId(id, field)) as string | undefined) ?? null
}

/**
 * A place named `name` under `parent`, as you have it, or null. A place you
 * renamed keeps the name it had among its other names (`labels.ts`), so the
 * lookup's name still finds it.
 */
function placeFound(ctx: Ctx, name: string, parent: string | null, field: string | null): string | null {
  const same = ctx.db
    .prepare(
      `SELECT b.id FROM blocks b JOIN block_tags t ON t.block_id = b.id AND t.tag = ?
        WHERE (b.content = ? OR (b.aliases IS NOT NULL AND EXISTS (SELECT 1 FROM json_each(b.aliases) WHERE value = ?)))
          AND b.id NOT IN (SELECT block_id FROM trash)`,
    )
    .pluck()
    .all(ownTagName(ctx, 'places'), name, name) as string[]
  return same.find((id) => (field === null ? null : parentOf(ctx, id, field)) === parent) ?? null
}

/** A place named `name` under `parent`, as you have it, or made at `at`: in the Library, tagged with the places' tag. */
function placeNamed(ctx: Ctx, name: string, parent: string | null, where: { at: { lat: number; lon: number }; radius: number }, field: string): string {
  const { at, radius } = where
  const found = placeFound(ctx, name, parent, field)
  if (found !== null) return found
  return makePlace(ctx, name, { geo: `${at.lat.toFixed(4)},${at.lon.toFixed(4)}`, radius }, parent, () => field)
}

/**
 * A place made in the Library, tagged with the places' tag, at `geo`
 * ("lat,lon") with `radius` in metres, and part of `within` when given: its
 * part-of field (`field`, asked only then) names it.
 */
function makePlace(ctx: Ctx, name: string, at: { geo: string; radius: number }, within: string | null, field: () => string): string {
  const id = createBlock(ctx, name, null, null, 'a0').block.id
  addOwnTag(ctx, id, 'places')
  ctx.db.prepare('UPDATE blocks SET geo = ?, radius = ? WHERE id = ?').run(at.geo, at.radius, id)
  if (within !== null) {
    const partOf = field()
    const withinName = (ctx.db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(within) as string | undefined) ?? ''
    addPropertyValue(ctx, { id: fieldRowId(id, partOf), blockId: id, propertyId: partOf }, withinName, within)
  }
  return id
}

/**
 * The place a reading names: one you have around it, else the lookup's,
 * made where missing with the places above it. Null when it records
 * nothing (a quiet place, a lookup that names nothing). A place it makes
 * stands where `centre` puts it, the reading where it names nowhere, and a
 * street address at the reading itself.
 */
export async function placeFor(ctx: Ctx, reading: Reading, precision: Precision, lookup: Lookup, centre?: Centre): Promise<string | null> {
  const around = placeAround(ctx, reading, precision)
  if (around === 'quiet') return null
  if (around !== null) return around
  const named = await lookup(reading, precision)
  const grains = ([
    ['country', named.country],
    ['city', named.city],
    ['neighbourhood', precision === 'city' ? undefined : named.neighbourhood],
    ['address', precision === 'address' ? named.address : undefined],
  ] as Array<[Grain, string | undefined]>).flatMap(([grain, name]): Array<[Grain, string]> =>
    name === undefined || name.trim() === '' ? [] : [[grain, name.trim()]],
  )
  const at = await centresFor(ctx, grains, reading, centre)
  // Made after the lookups answered: at its turn, behind a large write that started meanwhile (EA15b part 3).
  return inLine(ctx, () =>
    ctx.db.transaction(() => {
      const field = partOfField(ctx)
      let parent: string | null = null
      for (const [grain, name] of grains) parent = placeNamed(ctx, name, parent, { at: at.get(grain) ?? reading, radius: GRAIN_RADIUS[grain] }, field)
      return parent
    })(),
  )
}

/**
 * Where each place of a chain to be made stands: asked only for those you
 * don't have, the chain read as the transaction that makes it will.
 */
async function centresFor(ctx: Ctx, grains: ReadonlyArray<readonly [Grain, string]>, reading: Reading, centre?: Centre): Promise<Map<Grain, { lat: number; lon: number }>> {
  const at = new Map<Grain, { lat: number; lon: number }>()
  if (centre === undefined) return at
  const field = placePartOf(ctx)
  let parent: string | null = null
  // Once one is new, every place under it is new too.
  let known = true
  for (const [grain, name] of grains) {
    const found: string | null = known ? placeFound(ctx, name, parent, field) : null
    if (found !== null) {
      parent = found
      continue
    }
    known = false
    if (grain === 'address') continue
    const point = await centre(reading, grain).catch(() => {
      // why: a centre the lookup can't give (offline, or refused) leaves the place without a point.
      return null
    })
    if (point !== null) at.set(grain, point)
  }
  return at
}

/** The reach a place of the world takes as it's added: its grain's, or a place's you'd name where you stand. */
const WORLD_RADIUS: Record<WorldGrain, number> = {
  country: GRAIN_RADIUS.country,
  city: GRAIN_RADIUS.city,
  neighbourhood: GRAIN_RADIUS.neighbourhood,
  street: GRAIN_RADIUS.address,
  other: 150,
}

/** The places of the lookup's above a place of the world, by its grain. */
const ABOVE: Record<WorldGrain, Grain[]> = {
  country: [],
  city: ['country'],
  neighbourhood: ['country', 'city'],
  street: ['country', 'city', 'neighbourhood'],
  other: ['country', 'city', 'neighbourhood'],
}

/** How near a place of yours by the same name stands to be the one picked: Porto in Portugal, never Porto Alegre's. */
const SAME_PLACE_M = 50_000

/** A place you have named `name`, or with it among its other names, within 50 km of a point; the nearest; or null. */
function placeYouHave(ctx: Ctx, name: string, at: { lat: number; lon: number }): string | null {
  const rows = ctx.db
    .prepare(
      `SELECT id, geo FROM blocks
        WHERE geo IS NOT NULL AND id NOT IN (SELECT block_id FROM trash)
          AND (content = ? OR (aliases IS NOT NULL AND EXISTS (SELECT 1 FROM json_each(aliases) WHERE value = ?)))`,
    )
    .all(name, name) as Array<{ id: string; geo: string }>
  let best: string | null = null
  let bestM = SAME_PLACE_M
  for (const r of rows) {
    const point = parseGeo(r.geo)
    if (point === null) continue
    const m = metersBetween(point, at)
    if (m <= bestM) {
      best = r.id
      bestM = m
    }
  }
  return best
}

/**
 * A place of the world added to yours (docs/plans/map-section.md, part 4):
 * made as Places makes one, in the Library with the places' tag, its point
 * and its grain's reach, under the places above it, which the lookup names
 * in your system's language and which are made once each, each at the
 * lookup's own centre. A pick that is a place you have, by its name or one
 * of its other names, near it, is that one, and nothing is made. Answers
 * the place and the blocks it made, for the one undo step.
 */
export async function addWorldPlace(ctx: Ctx, pick: WorldPlace, lookup: Lookup, centre?: Centre): Promise<AddedPlace> {
  const have = placeYouHave(ctx, pick.name, pick)
  if (have !== null) return { id: have, made: [] }
  const reading: Reading = { lat: pick.lat, lon: pick.lon, accuracy: 0 }
  const above = ABOVE[pick.grain]
  const named: LookedUp = above.length === 0 ? {} : await lookup(reading, pick.grain === 'city' ? 'city' : 'neighbourhood')
  const chain = above.flatMap((grain): Array<[Grain, string]> => {
    const name = (named as Record<string, string | undefined>)[grain]?.trim()
    return name === undefined || name === '' || name === pick.name ? [] : [[grain, name]]
  })
  const at = await centresFor(ctx, chain, reading, centre)
  // Made after the lookups answered: at its turn, behind a large write that started meanwhile (EA15b part 3).
  return inLine(ctx, () => ctx.db.transaction(() => {
    const field = partOfField(ctx)
    const made: string[] = []
    let parent: string | null = null
    for (const [grain, name] of chain) {
      const found = placeFound(ctx, name, parent, field)
      parent = found ?? placeNamed(ctx, name, parent, { at: at.get(grain) ?? reading, radius: GRAIN_RADIUS[grain] }, field)
      if (found === null) made.push(parent)
    }
    const id = makePlace(ctx, pick.name, { geo: `${pick.lat.toFixed(5)},${pick.lon.toFixed(5)}`, radius: WORLD_RADIUS[pick.grain] }, parent, () => field)
    made.push(id)
    ctx.requestOrgSync()
    return { id, made }
  })())
}

/** A place you name where you stand (Home, Work): part of what the lookup names there, the given radius. */
export function namePlaceHere(ctx: Ctx, name: string, reading: Reading, radius: number, within: string | null): string {
  return ctx.db.transaction(() => {
    const id = makePlace(ctx, name, { geo: `${reading.lat.toFixed(5)},${reading.lon.toFixed(5)}`, radius }, within, () => partOfField(ctx))
    ctx.requestOrgSync()
    return id
  })()
}

/** A named place keeps notes made inside it out (`quiet`), or links them. */
export function setPlaceQuiet(ctx: Ctx, id: string, quiet: boolean): void {
  ctx.db.prepare('UPDATE blocks SET place_quiet = ?, updated_at = ? WHERE id = ?').run(quiet ? 1 : null, now(), id)
  ctx.requestOrgSync()
}

/** The places you named: those with a radius under a neighbourhood's, with whether each is quiet. */
export function namedPlaces(ctx: Ctx): Array<{ id: string; name: string; radius: number; quiet: boolean }> {
  return places(ctx)
    .filter((p) => p.radius < GRAIN_RADIUS.neighbourhood)
    .map(({ id, name, radius, quiet }) => ({ id, name, radius, quiet }))
}

/** The rows a gesture made since `rowid`: yours, none of the workspace's own structure, none a place. */
export function rowsMadeSince(ctx: Ctx, rowid: number): string[] {
  return ctx.db
    .prepare(
      `SELECT b.id FROM blocks b
        WHERE b.rowid > ? AND b.made_at IS NULL AND b.id NOT LIKE '00000000-%'
          AND COALESCE(b.kind, '') NOT IN ('${FIELDS_KIND}', '${TEMPLATE_KIND}', '${OPTIONS_KIND}')
          AND b.id NOT IN (SELECT id FROM property_definitions)
          AND NOT EXISTS (SELECT 1 FROM placements p WHERE p.block_id = b.id AND p.parent_id = '${TAGS_BLOCK_ID}')
          AND NOT EXISTS (SELECT 1 FROM block_tags t WHERE t.block_id = b.id AND t.tag = ?)`,
    )
    .pluck()
    .all(rowid, ownTagName(ctx, 'places')) as string[]
}

/** Stamps rows with the place they were made in. */
export function stampMadeAt(ctx: Ctx, ids: readonly string[], place: string): void {
  if (ids.length === 0) return
  ctx.db.prepare('UPDATE blocks SET made_at = ? WHERE id IN (SELECT value FROM json_each(?)) AND made_at IS NULL').run(place, JSON.stringify(ids))
  ctx.requestOrgSync()
}

/** Where a node was made, as its page says it: its place and the places above, finest first. */
export function madeIn(ctx: Ctx, id: string): Array<{ id: string; name: string }> {
  const place = ctx.db.prepare('SELECT made_at FROM blocks WHERE id = ?').pluck().get(id) as string | null | undefined
  return place == null ? [] : placeChain(ctx, place, placePartOf(ctx))
}

/** A place and the places above it, finest first, as a row's tooltip names them: each place asked, by its id. */
export function placeChains(ctx: Ctx, ids: readonly string[]): Record<string, Array<{ id: string; name: string }>> {
  const field = placePartOf(ctx)
  const out: Record<string, Array<{ id: string; name: string }>> = {}
  for (const id of new Set(ids)) out[id] = placeChain(ctx, id, field)
  return out
}

/** `place` and the places above it by the part-of field, finest first; six at most, a place in the Trash ending it. */
function placeChain(ctx: Ctx, place: string, field: string | null): Array<{ id: string; name: string }> {
  const out: Array<{ id: string; name: string }> = []
  const seen = new Set<string>()
  for (let at: string | null = place; at !== null && !seen.has(at) && out.length < 6; at = field === null ? null : parentOf(ctx, at, field)) {
    seen.add(at)
    const name = statement(ctx.db, 'SELECT content FROM blocks WHERE id = ? AND id NOT IN (SELECT block_id FROM trash)', { pluck: true }).get(at) as string | undefined
    if (name === undefined) break
    out.push({ id: at, name })
  }
  return out
}
