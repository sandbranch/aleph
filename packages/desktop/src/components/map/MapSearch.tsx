import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { rankByWords, type MapPin, type MapWorldSearch, type WorldPlace } from '@aleph/shared'
import { searchWorld } from '../../lib/ipc.js'
import { TextInput } from '../buttons/TextInput.js'
import { Button } from '../buttons/Button.js'
import { EmptyState } from '../EmptyState.js'
import { pointerMoved } from '../../lib/pointer-moved.js'
import { leaveAsCopy } from '../../lib/overlay-motion.js'

// The map's search (docs/plans/map-section.md, part 4): a field at the map's
// top left. Your places come first, at once, matched by the rule every
// search in Aleph uses (`rankByWords`), each with the places above it
// ("Casa · Aleixo, Porto"). Places in the world come under them a beat
// later, after a pause in typing, each with its kind and town ("City ·
// Japan"), and never push yours down; until you say yes, a line asks first,
// since what you type would go to Photon. ↑ and ↓ walk the rows, Enter picks
// one, Escape closes the list, then clears the field. The list pops at
// `base` and leaves at `quick`, in place.

/** How long typing pauses before the world is asked: about the 0.3 s the plan names. */
const WORLD_PAUSE_MS = 300
/** How many of your places the list shows. */
const YOURS = 8

export type Picked = { kind: 'yours'; pin: MapPin } | { kind: 'world'; place: WorldPlace }

/** "Aleixo, Porto": the places above a pin, finest first, as the pins name them. */
function above(pin: MapPin, byId: ReadonlyMap<string, MapPin>): string {
  const names: string[] = []
  const seen = new Set<string>([pin.id])
  for (let at = pin.within; at !== null && !seen.has(at) && names.length < 3; at = byId.get(at)?.within ?? null) {
    seen.add(at)
    const place = byId.get(at)
    if (place === undefined) break
    names.push(place.name)
  }
  return names.join(', ')
}

/** One place in the results: the highlighted one is the keys' choice, a hover moves it, a click picks it. */
function ResultRow({ active, onHover, onPick, children }: { active: boolean; onHover: () => void; onPick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      role="option"
      aria-selected={active}
      className="map-search-row"
      data-active={active ? 'true' : 'false'}
      onPointerMove={(e) => { if (pointerMoved(e)) onHover() }}
      onClick={onPick}
    >
      {children}
    </button>
  )
}

/** The list under the field, an overlay: mounted while it shows, so its unmount plays its leave. */
function ResultsList({ children }: { children: ReactNode }) {
  const list = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = list.current
    return () => {
      if (el !== null) leaveAsCopy(el)
    }
  }, [])
  return (
    <div ref={list} id="map-search-results" className="map-search-results overlay-surface" role="listbox" aria-label="Places">
      {children}
    </div>
  )
}

export function MapSearch({
  pins,
  world,
  near,
  onAnswerWorld,
  onPick,
}: {
  pins: readonly MapPin[]
  world: MapWorldSearch
  /** The map's centre, for the world's places near it first. */
  near: () => { lat: number; lon: number } | null
  onAnswerWorld: (answer: 'on' | 'off') => void
  onPick: (picked: Picked) => void
}) {
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const [found, setFound] = useState<{ query: string; places: WorldPlace[] } | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const box = useRef<HTMLDivElement>(null)

  const byId = useMemo(() => new Map(pins.map((p) => [p.id, p])), [pins])
  const q = query.trim()
  const yours = useMemo(() => (q === '' ? [] : rankByWords(pins, q, (p) => p.name, YOURS).filter((r) => r.match !== null).slice(0, YOURS).map((r) => r.item)), [pins, q])

  // The world, after a pause in typing, only after the yes; an answer for an older query is dropped.
  useEffect(() => {
    if (world !== 'on' || q === '') return
    let live = true
    const timer = window.setTimeout(() => {
      void searchWorld(q, near()).then(
        (places) => { if (live) setFound({ query: q, places }) },
        () => { if (live) setFound({ query: q, places: [] }) },
      )
    }, WORLD_PAUSE_MS)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [q, world, near])
  const worldPlaces = found !== null && found.query === q ? found.places : null

  const rows: Picked[] = [...yours.map((pin): Picked => ({ kind: 'yours', pin })), ...(worldPlaces ?? []).map((place): Picked => ({ kind: 'world', place }))]
  const at = Math.min(active, Math.max(0, rows.length - 1))

  // A press outside closes the list; the field keeps its words.
  useEffect(() => {
    if (!open) return
    const press = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', press, true)
    return () => { document.removeEventListener('pointerdown', press, true) }
  }, [open])

  const pick = (picked: Picked) => {
    setOpen(false)
    input.current?.blur()
    onPick(picked)
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      setOpen(true)
      if (rows.length > 0) setActive((i) => (Math.min(i, rows.length - 1) + (e.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length)
    } else if (e.key === 'Enter') {
      const row = rows[at]
      if (row !== undefined) {
        e.preventDefault()
        pick(row)
      }
    } else if (e.key === 'Escape') {
      e.preventDefault()
      if (open && q !== '') setOpen(false)
      else {
        setQuery('')
        input.current?.blur()
      }
    }
  }

  const showWorld = world !== 'off' && q !== ''
  return (
    <div ref={box} className="map-search">
      <TextInput
        ref={input}
        search
        clearable
        size="large"
        floating
        boxClassName="map-search-field"
        className="map-search-input"
        placeholder="Search places"
        aria-label="Search places"
        aria-expanded={open && q !== ''}
        aria-controls="map-search-results"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value)
          setActive(0)
          setOpen(true)
        }}
        onFocus={() => { setOpen(true) }}
        onKeyDown={onKeyDown}
      />
      {open && q !== '' && (
        <ResultsList>
          {yours.length === 0 && <EmptyState size="list" className="map-search-none">None of your places</EmptyState>}
          {yours.map((pin, i) => (
            <ResultRow key={pin.id} active={i === at} onHover={() => { setActive(i) }} onPick={() => { pick({ kind: 'yours', pin }) }}>
              <span className="map-search-name">{pin.name}</span>
              {pin.within !== null && <span className="map-search-meta">{above(pin, byId)}</span>}
            </ResultRow>
          ))}
          {showWorld && (
            <div className="map-search-world" role="group" aria-label="Places in the world">
              <div className="map-search-heading">Places in the world</div>
              {world === 'unasked' ? (
                <div className="map-search-ask">
                  <p>What you type goes to Photon (komoot), with the map’s area; a place you add asks OpenStreetMap for the places around it.</p>
                  <div className="map-search-ask-actions">
                    <Button variant="ghost" onClick={() => { onAnswerWorld('off') }}>
                      Not now
                    </Button>
                    <Button variant="primary" onClick={() => { onAnswerWorld('on') }}>
                      Search the world
                    </Button>
                  </div>
                </div>
              ) : worldPlaces === null ? (
                <EmptyState size="list" className="map-search-none">Searching the world…</EmptyState>
              ) : worldPlaces.length === 0 ? (
                <EmptyState size="list" className="map-search-none">Nothing in the world by that name</EmptyState>
              ) : (
                worldPlaces.map((place, j) => {
                  const i = yours.length + j
                  return (
                    <ResultRow
                      key={`${place.name}:${place.lat}:${place.lon}`}
                      active={i === at}
                      onHover={() => { setActive(i) }}
                      onPick={() => { pick({ kind: 'world', place }) }}
                    >
                      <span className="map-search-name">{place.name}</span>
                      <span className="map-search-meta">{place.where === '' ? place.kind : `${place.kind} · ${place.where}`}</span>
                    </ResultRow>
                  )
                })
              )}
            </div>
          )}
        </ResultsList>
      )}
    </div>
  )
}
