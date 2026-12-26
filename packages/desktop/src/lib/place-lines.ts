// Where a row was made, as its bullet's tooltip says it under its times
// (docs/plans/where-made.md): "Made in Casa", the place alone (2026-11-17).
//
// A row's read brings its place's id (`RowFacts.madeAt`). The names are read
// here once a place, in one call for the rows that mount together, and held
// for the window's life: a workspace has a handful of places, and every row
// made in one shares its line. A change set that names a place of the chain
// (its `block:` topic: renamed, moved under another, trashed) reads it again,
// once, by the first row that sees it; a row mounting after such a change
// with none on screen sees it too, since its version is no longer the one
// the line was read at.

import { useEffect, useSyncExternalStore } from 'react'
import { useTopicVersions } from '../contexts/DataVersion.js'
import { getPlaceChains } from './ipc.js'
import { present } from '@aleph/shared'

type Chain = ReadonlyArray<{ id: string; name: string }>

interface Entry {
  chain: Chain | null
  /** The topics' version the chain was read at; null until a row first sees it. */
  seen: number | null
  reading: boolean
}

const entries = new Map<string, Entry>()
const listeners = new Set<() => void>()
const NO_TOPICS: readonly string[] = []
let asked = new Set<string>()
let flushing = false

function notify(): void {
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const subscribeNone = () => () => {}

/** Read a place's chain, with the others asked in the same tick. */
function read(id: string): void {
  let entry = entries.get(id)
  if (entry === undefined) entries.set(id, (entry = { chain: null, seen: null, reading: false }))
  if (entry.reading) return
  entry.reading = true
  asked.add(id)
  if (flushing) return
  flushing = true
  queueMicrotask(() => {
    flushing = false
    const ids = [...asked]
    asked = new Set()
    const done = (chains: Record<string, Chain> | null) => {
      for (const id of ids) {
        const e = entries.get(id)
        if (e === undefined) continue
        e.reading = false
        if (chains !== null) e.chain = chains[id] ?? []
      }
      notify()
    }
    void getPlaceChains(ids).then(done, () => {
      done(null)
    })
  })
}

/** The words a row's tooltip adds under its times, for the place it was made in; undefined for none. */
export function usePlaceLine(placeId: string | undefined): string | undefined {
  const chain = useSyncExternalStore(placeId === undefined ? subscribeNone : subscribe, () =>
    placeId === undefined ? undefined : (entries.get(placeId)?.chain ?? undefined),
  )
  // The place itself too: in the Trash it leaves its chain, and a Restore or an undo brings it back.
  const topics = placeId === undefined ? NO_TOPICS : [...new Set([placeId, ...(chain ?? []).map((p) => p.id)])].map((id) => `block:${id}`)
  const version = useTopicVersions(topics)
  useEffect(() => {
    if (placeId === undefined) return
    const entry = entries.get(placeId)
    if (entry === undefined || (entry.chain === null && !entry.reading)) {
      read(placeId)
      return
    }
    if (entry.chain === null) return
    if (entry.seen === null) entry.seen = version
    else if (entry.seen !== version) {
      entry.seen = version
      read(placeId)
    }
  }, [placeId, version, chain])
  return chain !== undefined && chain.length > 0 ? placeLine(chain) : undefined
}

/** "Made in Casa": the place alone; its own page follows the places above it (your answer of 2026-11-17). */
function placeLine(chain: Chain): string {
  return `Made in ${present(chain[0]).name}`
}

/**
 * A bullet's tooltip: its times, under them where it was made, and where it
 * came from when it wasn't typed here (`originWords`, F6).
 */
export function bulletTitle(times: string | undefined, place: string | undefined, origin?: string): string | undefined {
  const lines = [times, place, origin].filter((l): l is string => l !== undefined)
  return lines.length === 0 ? undefined : lines.join('\n')
}
