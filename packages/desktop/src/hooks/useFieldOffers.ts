import { useCallback, useEffect, useRef, useState } from 'react'
import type { BlockProperty, FieldOffer, FieldOfferNode } from '@aleph/shared'
import { fieldMayBeOffered, linkPieces } from '@aleph/shared'
import { useDataVersion, useTopicVersions } from '../contexts/DataVersion.js'
import { useHoldReveal } from '../contexts/RevealGate.js'
import { fillFromLinks } from '../services/fill-from-links.js'
import { localDataService } from '../services/local-data-service.js'

// An empty property filled from the links in its node's text (backlog
// #1784, docs/plans/fill-from-links.md): the offers of a node's open
// Properties, read from the main process, which decides each one.
//
// It asks nothing while the text holds no link or no empty property
// narrows what it accepts. It asks again when the text's links change,
// when the node's properties do, and when a linked node's tags do; typing
// words asks nothing. A source can change in ways none of these see, so a
// click reads the offer again first (`recheck`).

/** The nodes a node's text links, each once, in its order, the node itself left out. */
function linkedIn(content: string | null, self: string): string[] {
  if (content === null) return []
  return [...new Set(linkPieces(content).flatMap((p) => (p.kind === 'link' && p.id !== self ? [p.id] : [])))]
}

/** What the read depends on in the node's properties: which hold which values, which were taken off. */
function propertiesKey(properties: readonly BlockProperty[]): string {
  return properties.map((p) => `${p.propertyId ?? p.key}:${String(p.hidden === true)}:${p.values.map((v) => v.refBlockId ?? v.value).join(',')}`).join('|')
}

const same = (a: FieldOffer | undefined, b: FieldOffer | undefined) => JSON.stringify(a) === JSON.stringify(b)

type Offers = ReadonlyMap<string, FieldOffer>

/**
 * A read's offers, with the earlier offer of each property that holds a
 * value now kept: the main process offers an empty property only, and the
 * property's cell still puts the nodes left first (`lib/offered-first.ts`).
 */
function keptWith(fresh: readonly FieldOffer[], was: Offers | undefined, properties: readonly BlockProperty[]): Offers {
  const out = new Map(fresh.map((o) => [o.propertyId, o]))
  for (const p of properties) {
    const kept = p.propertyId === null || p.values.length === 0 || out.has(p.propertyId) ? undefined : was?.get(p.propertyId)
    if (kept !== undefined) out.set(kept.propertyId, kept)
  }
  return out
}

export interface FieldOffers {
  /** Each offered property's offer, by its definition. */
  offers: ReadonlyMap<string, FieldOffer>
  /** The nodes the text links now: a kept offer's nodes count only while among them. */
  linked: readonly string[]
  /** The read hasn't answered for what the section shows: an opening waits for it. */
  waiting: boolean
  /**
   * Reads the property's offer again, before a click acts on it. The offer
   * as `shown`, or null when it changed: the mark takes the new answer, and
   * the click writes nothing.
   */
  recheck: (shown: FieldOffer) => Promise<FieldOffer | null>
  /** Fills the property with the nodes, as one undo step. */
  fill: (field: BlockProperty, nodes: readonly FieldOfferNode[]) => Promise<void>
}

/**
 * The offers of `blockId`'s properties while its section is `open`;
 * `content` is the node's text, null while unread. A property's offer is
 * kept once it holds a value, so its cell can still put the nodes left
 * first (`lib/offered-first.ts`); its mark shows only while it is empty.
 */
export function useFieldOffers(blockId: string, content: string | null, properties: readonly BlockProperty[], open: boolean): FieldOffers {
  const wants = open && properties.some(fieldMayBeOffered)
  const linked = linkedIn(content, blockId)
  const asks = wants && linked.length > 0
  const tagsVersion = useTopicVersions(asks ? linked.map((id) => `tags:${id}`) : [])
  const key = asks ? `${blockId}\u0000${linked.join(',')}\u0000${propertiesKey(properties)}\u0000${String(tagsVersion)}` : null
  const [read, setRead] = useState<{ key: string; offers: Offers } | null>(null)
  const latest = useRef({ key, properties })
  latest.current = { key, properties }
  const answer = useCallback((key: string, fresh: readonly FieldOffer[]) => {
    setRead((was) => ({ key, offers: keptWith(fresh, was?.offers, latest.current.properties) }))
  }, [])

  useEffect(() => {
    if (key === null) return
    let cancelled = false
    void localDataService
      .fieldOffers(blockId)
      .then((offers) => {
        if (!cancelled) answer(key, offers)
      })
      .catch(() => {
        // why: an offer that can't be read shows no mark; the next change asks again.
        if (!cancelled) answer(key, [])
      })
    return () => {
      cancelled = true
    }
  }, [blockId, key, answer])

  // A section opens with its marks in one frame: it waits for the text, then for the offers.
  const waiting = wants && (content === null || (asks && read?.key !== key))
  useHoldReveal(waiting)

  const recheck = useCallback(
    async (shown: FieldOffer): Promise<FieldOffer | null> => {
      const fresh = await localDataService.fieldOffers(blockId)
      const now = fresh.find((o) => o.propertyId === shown.propertyId)
      if (same(now, shown)) return shown
      if (latest.current.key !== null) answer(latest.current.key, fresh)
      return null
    },
    [blockId, answer],
  )

  const { bump } = useDataVersion()
  const fill = useCallback(
    async (field: BlockProperty, nodes: readonly FieldOfferNode[]) => {
      await fillFromLinks(field, nodes)
      bump()
    },
    [bump],
  )

  return { offers: linked.length === 0 ? NONE : (read?.offers ?? NONE), linked, waiting, recheck, fill }
}

const NONE: ReadonlyMap<string, FieldOffer> = new Map()
