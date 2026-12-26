// The Map section (docs/plans/map-section.md): the types the window and the
// main process share. Part 1, the ground: where the drawing comes from and
// what this computer keeps of it. Part 2, the pins: each place as the map
// draws it, with its notes counted.

import type { FieldAddress, LibraryNodeUsage } from './block.js'

/**
 * Whether the map draws detail from the web (Settings › Places › Map): not
 * asked yet, yes, or no. Until a yes, nothing about the map reaches the web,
 * and the map draws the world built into the app. This computer's, as Places'
 * own switch is: it says what this computer sends.
 */
export type MapDetail = 'unasked' | 'web' | 'offline'

/**
 * Whether the map's search also asks the world (part 4): what you type goes
 * to Photon, with the map's area; a place you add asks OpenStreetMap for
 * the places above it. Asked by a line in the search the first time.
 */
export type MapWorldSearch = 'unasked' | 'on' | 'off'

export interface MapSettings {
  detail: MapDetail
  world: MapWorldSearch
}

export const MAP_SETTINGS_DEFAULT: MapSettings = { detail: 'unasked', world: 'unasked' }

/** How fine a place of the world is: what reach it takes when added. */
export type WorldGrain = 'country' | 'city' | 'neighbourhood' | 'street' | 'other'

/** A place of the world the map's search found (part 4). */
export interface WorldPlace {
  name: string
  lat: number
  lon: number
  grain: WorldGrain
  /** What it is, in a word or two: City, Neighbourhood, Restaurant. */
  kind: string
  /** Where it is: its town, or its country. */
  where: string
}

/** A place added from the world: its id, the blocks the add made (itself and the places above it it made), none when you had it. */
export interface AddedPlace {
  id: string
  made: string[]
}

/** The answer to "another name for it, or a separate place?" (docs/plans/your-places-once.md): the place asked about, and which. */
export interface NameChoice {
  as: 'other-name' | 'separate'
  id: string
}

/**
 * What naming where you stand did: a place made (itself and the places above
 * it the naming made), one you had there taken (`added`: the name it gained),
 * or nothing yet, asking about the nearest place of yours around you.
 */
export type NamedHere =
  | { kind: 'made'; id: string; made: string[] }
  | { kind: 'had'; id: string; name: string; quiet: boolean; added?: { name: string; before: string[]; after: string[] } }
  | { kind: 'ask'; covers: { id: string; name: string } }

/** What removing a place you named would touch (docs/plans/your-places-once.md). */
export interface PlaceRemoval {
  id: string
  /** The Library holds it, so its Delete everywhere takes it. */
  filed: boolean
  /** The part-of values of the places that name it: each takes `above` in its place. */
  inside: Array<{ valueId: string; field: FieldAddress }>
  /** The place it is part of, or null. */
  above: { id: string; name: string } | null
  /** The place the notes made there show once it is gone, or null. */
  shows: string | null
  /** The notes made there. */
  notes: number
  /** What the delete's confirm counts, the values of `inside` aside. */
  usage: LibraryNodeUsage
}

/** What this computer keeps of the map's pieces fetched from the web, in app data. */
export interface MapKept {
  /** Pieces kept: map tiles, label fonts. */
  pieces: number
  bytes: number
}

/**
 * The scheme the window asks every piece of the map by
 * (`aleph-map://tiles/{z}/{x}/{y}.pbf`, `aleph-map://fonts/…`,
 * `aleph-map://sprites/…`): the main process answers from the built-in
 * world, then from what it keeps, then from the web on a yes. The window
 * reaches no web address of its own.
 */
export const MAP_SCHEME = 'aleph-map'

/** The deepest zoom the built-in world holds: the whole world down to a country filling the window. */
export const MAP_BUILT_IN_MAX_ZOOM = 5

/** The deepest zoom the web's pieces hold; past it the map draws them larger. */
export const MAP_WEB_MAX_ZOOM = 14

/** The heading of a place's Made here, among its Relations. */
export const MADE_HERE = 'Made here'

/**
 * A place as the map draws it: every live block with coordinates is one.
 * Its notes are the live notes made there (`made`) and those that name it
 * (`named`), a link in their text or the place as a field's value; a note
 * both made there and naming it is one of its `notes`, which is the pin's
 * number. A place is no note of another: Aleixo, within Porto, is none of
 * Porto's notes. Kept as notes change (`place_pins`), never counted at open.
 */
export interface MapPin {
  id: string
  name: string
  lat: number
  lon: number
  /** How far the place reaches, in meters: Casa's 150, a neighbourhood's 1,000. */
  radius: number
  made: number
  named: number
  notes: number
  /** The place above it, by the places' part-of field; null at the top. */
  within: string | null
}
