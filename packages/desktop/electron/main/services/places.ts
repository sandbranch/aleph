// Where a node was made (docs/plans/where-made.md): a reading taken to a
// place node, the finest place it was made in, places chained by their
// part-of field up to the country; and the rows you made stamped with it.
//
// A reading inside a place you have takes it, the place with the smallest
// radius first and the nearest among equals, so a named place (Home, Work)
// comes before the neighbourhood the lookup names; inside the reach of a
// place of yours that is off, nothing is recorded. Outside every place, the
// lookup names it, and the places it names are made once: a place the lookup
// names as one you have, under the same parent, is that one. Nothing here
// reaches the web: `lookup` does, and asks first.
//
// The places you name are each listed once (docs/plans/your-places-once.md):
// naming where one of them already is takes it, or asks.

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
import { libraryNodeUsage } from './library-dissolve.js'
import { setOtherNames } from './other-names.js'
import { readNames } from './names.js'
import {
  FIELDS_KIND,
  LIBRARY_BLOCK_ID,
  OPTIONS_KIND,
  TAGS_BLOCK_ID,
  TEMPLATE_KIND,
  foldWord,
  type AddedPlace,
  type NameChoice,
  type NamedHere,
  type PlaceRemoval,
  type WorldGrain,
  type WorldPlace,
  now,
} from '@aleph/shared'
import { statement } from '../db/statements.js'

/** How fine a place a note records: a street address, a neighbourhood, a city. */
export type Precision = 'address' | 'neighbourhood' | 'city'

/** A place's radius at its grain, in meters. */
export const GRAIN_RADIUS: Record<Precision | 'country', number> = { address: 50, neighbourhood: 1000, city: 10_000, country: 500_000 }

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

/** A place with coordinates and a reach, as the index holds it. */
interface Spot {
  id: string
  name: string
  aliases: string[]
  at: { lat: number; lon: number }
  radius: number
  quiet: boolean
}

/** Every place with coordinates and a radius, out of the Trash. */
function places(ctx: Ctx): Spot[] {
  const rows = ctx.db
    .prepare('SELECT id, content, aliases, geo, radius, place_quiet FROM blocks WHERE geo IS NOT NULL AND radius IS NOT NULL AND id NOT IN (SELECT block_id FROM trash)')
    .all() as Array<{ id: string; content: string; aliases: string | null; geo: string; radius: number; place_quiet: number | null }>
  return rows.flatMap((r) => {
    const at = parseGeo(r.geo)
    return at === null ? [] : [{ id: r.id, name: r.content, aliases: readNames(r.aliases), at, radius: r.radius, quiet: r.place_quiet === 1 }]
  })
}

/** The radii the lookup's places take: any other is a place you named (150 m). */
const GRAIN_RADII: ReadonlySet<number> = new Set(Object.values(GRAIN_RADIUS))

const yours = (p: Spot): boolean => !GRAIN_RADII.has(p.radius)

const byId = (a: Spot, b: Spot): number => (a.id < b.id ? -1 : 1)

/** The places you named whose reach holds the reading: the nearest centre first, the lowest id among equals. */
function placesCovering(ctx: Ctx, reading: Reading): Spot[] {
  return places(ctx)
    .filter((p) => yours(p) && metersBetween(p.at, reading) <= p.radius)
    .sort((a, b) => metersBetween(a.at, reading) - metersBetween(b.at, reading) || byId(a, b))
}

/**
 * The place a reading falls inside: its id, or 'quiet' where nothing is
 * recorded; null outside every place. It takes a place you named, or one the
 * lookup made at the precision asked; a place of another grain never stands
 * in, so a note in Areeiro, inside Lisboa's circle but outside Alvalade's,
 * asks the lookup for its neighbourhood. Any place of yours around the
 * reading that is off keeps it out; else the smallest radius wins, then the
 * nearest centre, then the lowest id (locations-by-position.md, 7 and 9).
 */
function placeAround(ctx: Ctx, reading: Reading, precision: Precision): string | null {
  const inside = places(ctx)
    .filter((p) => (p.radius === GRAIN_RADIUS[precision] || yours(p)) && metersBetween(p.at, reading) <= p.radius)
    .sort((a, b) => a.radius - b.radius || metersBetween(a.at, reading) - metersBetween(b.at, reading) || byId(a, b))
  if (inside.some((p) => yours(p) && p.quiet)) return 'quiet'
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

/**
 * The places of a chain, coarsest first, each as you have it or made under the
 * one above, at its centre or else the reading; those it makes are added to
 * `made`. Answers the finest.
 */
function makeChain(
  ctx: Ctx,
  grains: ReadonlyArray<readonly [Grain, string]>,
  where: { at: ReadonlyMap<Grain, { lat: number; lon: number }>; reading: Reading },
  field: string,
  made: string[],
): string | null {
  let parent: string | null = null
  for (const [grain, name] of grains) {
    const found: string | null = placeFound(ctx, name, parent, field)
    if (found !== null) {
      parent = found
      continue
    }
    const at = where.at.get(grain) ?? where.reading
    parent = makePlace(ctx, name, { geo: `${at.lat.toFixed(4)},${at.lon.toFixed(4)}`, radius: GRAIN_RADIUS[grain] }, parent, () => field)
    made.push(parent)
  }
  return parent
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
  return (await placeMade(ctx, reading, precision, lookup, centre)).id
}

/** `placeFor`, with the places it made, coarsest first, for an undo step that takes them away. */
async function placeMade(ctx: Ctx, reading: Reading, precision: Precision, lookup: Lookup, centre?: Centre): Promise<{ id: string | null; made: string[] }> {
  const around = placeAround(ctx, reading, precision)
  if (around !== null) return { id: around === 'quiet' ? null : around, made: [] }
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
      const made: string[] = []
      return { id: makeChain(ctx, grains, { at, reading }, partOfField(ctx), made), made }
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

/** Names are one without their case and accents: "sao bento" is São Bento. */
const foldName = (name: string): string => foldWord(name.trim())

/** Whether `name` is the place's text or one of its other names. */
const answersTo = (place: { name: string; aliases: readonly string[] }, name: string): boolean =>
  [place.name, ...place.aliases].some((n) => foldName(n) === foldName(name))

/** A place you have named `name`, or with it among its other names, within 50 km of a point; the nearest; or null. */
function placeYouHave(ctx: Ctx, name: string, at: { lat: number; lon: number }): string | null {
  const rows = ctx.db
    .prepare('SELECT id, content, aliases, geo FROM blocks WHERE geo IS NOT NULL AND id NOT IN (SELECT block_id FROM trash)')
    .all() as Array<{ id: string; content: string; aliases: string | null; geo: string }>
  let best: string | null = null
  let bestM = SAME_PLACE_M
  for (const r of rows) {
    if (!answersTo({ name: r.content, aliases: readNames(r.aliases) }, name)) continue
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
    const parent = makeChain(ctx, chain, { at, reading }, field, made)
    const id = makePlace(ctx, pick.name, { geo: `${pick.lat.toFixed(5)},${pick.lon.toFixed(5)}`, radius: WORLD_RADIUS[pick.grain] }, parent, () => field)
    made.push(id)
    ctx.requestOrgSync()
    return { id, made }
  })())
}

/** A place you name where you stand, made whatever stands there: part of `within`, the given radius. */
function makeNamedPlace(ctx: Ctx, name: string, reading: Reading, radius: number, within: string | null): string {
  return ctx.db.transaction(() => {
    const id = makePlace(ctx, name, { geo: `${reading.lat.toFixed(5)},${reading.lon.toFixed(5)}`, radius }, within, () => partOfField(ctx))
    ctx.requestOrgSync()
    return id
  })()
}

/** The name you typed where you stand, and your answer when it was asked about a place of yours there. */
interface Naming {
  name: string
  choice?: NameChoice | undefined
}

/**
 * Naming where you stand. A name one of your places there answers to takes
 * that place, and nothing is made. Another name there asks which you mean,
 * about the nearest (`choice` answers it): another name for that place, or a
 * separate one, which is part of what that place is part of. Where none of
 * yours stands, the place is made as part of `within`.
 */
export function namePlaceHere(ctx: Ctx, asked: Naming, reading: Reading, radius: number, within: string | null): NamedHere {
  const { name, choice } = asked
  return ctx.db.transaction((): NamedHere => {
    const covering = placesCovering(ctx, reading)
    const had = covering.find((p) => answersTo(p, name))
    if (had !== undefined) return { kind: 'had', id: had.id, name: had.name, quiet: had.quiet }
    // A place asked about that has gone meanwhile is asked about no more.
    const chosen = choice === undefined ? undefined : places(ctx).find((p) => p.id === choice.id)
    const nearest = covering[0]
    if (chosen === undefined && nearest !== undefined) return { kind: 'ask', covers: { id: nearest.id, name: nearest.name } }
    if (chosen !== undefined && choice?.as === 'other-name') return addName(ctx, chosen, name.trim())
    const field = placePartOf(ctx)
    const under = chosen === undefined ? within : field === null ? null : parentOf(ctx, chosen.id, field)
    const id = makeNamedPlace(ctx, name, reading, radius, under)
    return { kind: 'made', id, made: [id] }
  })()
}

/**
 * `namePlaceHere` at a reading, with the lookup's help: asked only for a
 * place to be made where none of yours stands, so taking one of yours is at
 * once and works offline. The new place is part of the neighbourhood the
 * lookup names there, and `made` holds what it made of the lookup's too.
 */
export async function nameWhereYouStand(
  ctx: Ctx,
  asked: Naming,
  reading: Reading,
  look: { lookup: Lookup; centre: Centre },
): Promise<NamedHere> {
  const { choice } = asked
  const around =
    choice === undefined && placesCovering(ctx, reading).length === 0
      ? await placeMade(ctx, reading, 'neighbourhood', look.lookup, look.centre).catch(() => {
          // why: no neighbourhood (offline, or the lookup refused) names the place without one.
          return null
        })
      : null
  // Written after the lookups answered: at its turn, behind a large write that started meanwhile (EA15b part 3).
  return inLine(ctx, () => {
    const named = namePlaceHere(ctx, asked, reading, 150, around?.id ?? null)
    return named.kind === 'made' ? { ...named, made: [...(around?.made ?? []), ...named.made] } : named
  })
}

/** `name` among the place's other names, as its page adds one. */
function addName(ctx: Ctx, place: Spot, name: string): NamedHere {
  const after = setOtherNames(ctx, place.id, [...place.aliases, name], [])
  return { kind: 'had', id: place.id, name: place.name, quiet: place.quiet, added: { name, before: place.aliases, after } }
}

/**
 * What removing a place you named would touch: the places it holds, which
 * each take the place above it, the notes made there and what the delete's
 * confirm counts, with those places' values left out.
 */
export function placeRemoval(ctx: Ctx, id: string): PlaceRemoval {
  const field = placePartOf(ctx)
  const aboveId = field === null ? null : parentOf(ctx, id, field)
  const inside = field === null ? [] : insideValues(ctx, id, field)
  const name = (at: string): string | undefined => ctx.db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(at) as string | undefined
  const aboveName = aboveId === null ? undefined : name(aboveId)
  const usage = libraryNodeUsage(ctx, id)
  return {
    id,
    filed: ctx.db.prepare('SELECT 1 FROM placements WHERE block_id = ? AND parent_id = ?').pluck().get(id, LIBRARY_BLOCK_ID) !== undefined,
    inside,
    above: aboveId === null || aboveName === undefined ? null : { id: aboveId, name: aboveName },
    shows: placeChain(ctx, id, field).find((p) => p.id !== id)?.name ?? null,
    notes: ctx.db.prepare('SELECT COUNT(*) FROM blocks WHERE made_at = ? AND geo IS NULL AND id NOT IN (SELECT block_id FROM trash)').pluck().get(id) as number,
    usage: { ...usage, values: usage.values - inside.length },
  }
}

/** The part-of values naming `id` on other places, those in the Trash among them. */
function insideValues(ctx: Ctx, id: string, field: string): PlaceRemoval['inside'] {
  const rows = ctx.db
    .prepare(
      `SELECT v.id AS valueId, bp.block_id AS blockId FROM block_property_values v
         JOIN block_properties bp ON bp.id = v.property_id JOIN blocks b ON b.id = bp.block_id AND b.geo IS NOT NULL
        WHERE v.ref_block_id = ? AND bp.property_id = ? AND bp.block_id != v.ref_block_id`,
    )
    .all(id, field) as Array<{ valueId: string; blockId: string }>
  return rows.map(({ valueId, blockId }) => ({ valueId, field: { id: fieldRowId(blockId, field), blockId, propertyId: field } }))
}

/** A named place keeps notes made inside it out (`quiet`), or links them. */
export function setPlaceQuiet(ctx: Ctx, id: string, quiet: boolean): void {
  ctx.db.prepare('UPDATE blocks SET place_quiet = ?, updated_at = ? WHERE id = ?').run(quiet ? 1 : null, now(), id)
  ctx.requestOrgSync()
}

/** The places you named, the lookup's left out, with whether each is quiet. */
export function namedPlaces(ctx: Ctx): Array<{ id: string; name: string; radius: number; quiet: boolean }> {
  return places(ctx)
    .filter(yours)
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

/**
 * `place` and the places above it by the part-of field, finest first; six at
 * most. A place in the Trash is passed over, so what was made there shows the
 * places above it; one gone for good ends the chain.
 */
function placeChain(ctx: Ctx, place: string, field: string | null): Array<{ id: string; name: string }> {
  const out: Array<{ id: string; name: string }> = []
  const seen = new Set<string>()
  for (let at: string | null = place; at !== null && !seen.has(at) && out.length < 6; at = field === null ? null : parentOf(ctx, at, field)) {
    seen.add(at)
    const place = statement(ctx.db, 'SELECT content AS name, id IN (SELECT block_id FROM trash) AS trashed FROM blocks WHERE id = ?').get(at) as
      | { name: string; trashed: number }
      | undefined
    if (place === undefined) break
    if (place.trashed !== 1) out.push({ id: at, name: place.name })
  }
  return out
}
