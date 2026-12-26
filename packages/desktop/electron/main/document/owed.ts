// What a computer's takes wrote while another computer writes the files, for the merge's upkeep (`merge-upkeep.ts`)
// once this one takes the role (docs/plans/ea13-devices-in-sync.md, §6). Kept in the store's meta, so a restart
// forgets none of it.

import type { BucketStore } from './store.js'
import type { MergeTouched } from './merge-upkeep.js'

/** The store's meta key that keeps it. */
const OWED_META = 'owed'

/**
 * The ids a computer that doesn't write the files keeps of what its takes
 * wrote, for the merge's upkeep once it takes the role: the oldest go past
 * it. A writer's own takes settle the same merges, so the list matters only
 * for a writer that gave the role up before taking them.
 */
const OWED_IDS = 5_000

export type Owed = { [K in keyof MergeTouched]: string[] }

/** A take that wrote nothing. */
export const nothingTouched = (): Owed => ({ blocks: [], made: [], tagged: [], filled: [], placed: [], extended: [], trashed: [], bound: [] })

/** What takes made while another computer wrote the files left to settle; null when they left nothing. */
export function readOwed(store: BucketStore): Owed | null {
  const raw = store.meta(OWED_META)
  return raw === null ? null : { ...nothingTouched(), ...(JSON.parse(raw) as Partial<Owed>) }
}

/** The upkeep settled what was owed. */
export function clearOwed(store: BucketStore): void {
  store.setMeta(OWED_META, null)
}

/** What a take wrote, with what earlier takes left owed after it. */
export function withOwed(touched: MergeTouched, owed: Owed | null): Owed {
  const was = owed ?? nothingTouched()
  const both = (key: keyof MergeTouched): string[] => [...touched[key], ...was[key]]
  return {
    blocks: both('blocks'),
    made: both('made'),
    tagged: both('tagged'),
    filled: both('filled'),
    placed: both('placed'),
    extended: both('extended'),
    trashed: both('trashed'),
    bound: both('bound'),
  }
}

/** `touched` joins what is owed, each id once, the newest `OWED_IDS` of a kind. */
export function owe(store: BucketStore, touched: MergeTouched): void {
  const was = readOwed(store) ?? nothingTouched()
  const keep = (key: keyof MergeTouched): string[] => [...new Set([...was[key], ...touched[key]])].slice(-OWED_IDS)
  const next: Owed = {
    blocks: keep('blocks'),
    made: keep('made'),
    tagged: keep('tagged'),
    filled: keep('filled'),
    placed: keep('placed'),
    extended: keep('extended'),
    trashed: keep('trashed'),
    bound: keep('bound'),
  }
  if (Object.values(next).some((ids) => ids.length > 0)) store.setMeta(OWED_META, JSON.stringify(next))
}
