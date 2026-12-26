// The calls of Settings › Places' own list (docs/plans/your-places-once.md):
// the places you named, naming where you stand, and what removing one would
// touch. Where a node was made is read in `ipc.ts`.

import type { NameChoice, NamedHere, PlaceRemoval } from '@aleph/shared'
import { invoke } from './ipc.js'

/** A place you named, as the list shows it. */
export interface NamedPlace {
  id: string
  name: string
  radius: number
  quiet: boolean
}

export function getNamedPlaces(): Promise<NamedPlace[]> {
  return invoke<NamedPlace[]>('get_named_places', {})
}

export function setPlaceQuiet(id: string, quiet: boolean): Promise<void> {
  return invoke<undefined>('set_place_quiet', { id, quiet })
}

/** Naming where you stand (Home, Work): a place made, one you have taken, or a question back (`choice` answers it). */
export function namePlaceHere(name: string, choice?: NameChoice): Promise<NamedHere> {
  return window.aleph.namePlaceHere(name, choice)
}

export function getPlaceRemoval(id: string): Promise<PlaceRemoval> {
  return invoke<PlaceRemoval>('get_place_removal', { id })
}
