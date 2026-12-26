import { useCallback, useEffect, useState, type ReactNode } from 'react'
import type { NameChoice, NamedHere, PlaceRemoval } from '@aleph/shared'
import { errorWords } from '../lib/error-words.js'
import { getNamedPlaces, getPlaceRemoval, setPlaceQuiet, type NamedPlace } from '../lib/places-ipc.js'
import { showToast } from '../lib/toast.js'
import { onPinChanges } from '../services/graph-changes.js'
import { historyStore } from '../services/history/history-store.js'
import { namePlace, removePlace } from '../services/places.js'
import { useLibraryDissolve } from './useLibraryDissolve.js'
import { locationWords, readPlaceNow } from './usePlaceReadings.js'

// The places you named, for Settings › Places (docs/plans/your-places-once.md):
// the list, each place's switch and removal, and naming where you stand, with
// what each of them says in a toast.

const count = (n: number) => n.toLocaleString('en')

/** What naming did, when it took a place you have; a place made says nothing. */
function namedWords(answer: NamedHere): string | null {
  if (answer.kind !== 'had') return null
  const said = answer.added === undefined ? `${answer.name} is already here` : `“${answer.added.name}” is now another name for ${answer.name}`
  return answer.quiet ? `${said}. It’s off, so nodes made there record nothing.` : said
}

/** What removing a place did: where it went, and what the nodes made there show now. */
function removedWords(name: string, { notes, shows }: PlaceRemoval): string {
  const said = `${name} moved to the Trash`
  if (notes === 0) return said
  const one = notes === 1
  const now = shows === null ? `${one ? 'shows' : 'show'} no location` : `now ${one ? 'shows' : 'show'} ${shows}`
  return `${said}. ${count(notes)} ${one ? 'node' : 'nodes'} made there ${now}.`
}

/**
 * Name where you stand: the place of yours to ask about while the name waits
 * for your answer, `done` once named, or null when nothing was, which a toast
 * has said. A place named where you stand waits for a fresh reading: the last
 * one may be gone or stale.
 */
export async function nameWhereYouAre(name: string, choice?: NameChoice): Promise<{ id: string; name: string } | 'done' | null> {
  try {
    const where = await readPlaceNow()
    if (where.kind !== 'found') {
      showToast(locationWords(where))
      return null
    }
    const answer = await namePlace(name, choice)
    if (answer.kind === 'ask') return answer.covers
    const said = namedWords(answer)
    if (said !== null) showToast(said)
    return 'done'
  } catch (err) {
    // why: the toast tells the person.
    showToast(errorWords(err, 'The location wasn’t named.'))
    return null
  }
}

export function useYourPlaces(): {
  places: NamedPlace[]
  refresh: () => void
  setLinked: (place: NamedPlace, linked: boolean) => void
  /** To the Trash, in one undo step, asked first when something mentions the place or holds it. */
  remove: (place: NamedPlace) => void
  confirmDialog: ReactNode
} {
  const [places, setPlaces] = useState<NamedPlace[]>([])
  const refresh = useCallback(
    () =>
      void getNamedPlaces().then(setPlaces, () => {
        setPlaces([])
      }),
    [],
  )
  useEffect(() => {
    refresh()
    // An undo, a Restore or a rename changes a place's pin, and the list with it.
    return onPinChanges(() => {
      refresh()
    })
  }, [refresh])
  const { requestDissolve, confirmDialog } = useLibraryDissolve()

  const remove = async (place: NamedPlace) => {
    const failed = (err: unknown) => {
      showToast(errorWords(err, 'The location wasn’t deleted.'))
    }
    try {
      const plan = await getPlaceRemoval(place.id)
      const run = async () => {
        try {
          const done = await removePlace(place.id)
          refresh()
          showToast(removedWords(place.name, done), [{ label: 'Undo', run: () => void historyStore.undo() }])
        } catch (err) {
          // why: the toast tells the person.
          failed(err)
        }
      }
      // The places inside it are no part of the count: removing moves them up first.
      await requestDissolve([place.id], [place.name], run, () => Promise.resolve(plan.usage))
    } catch (err) {
      // why: the toast tells the person.
      failed(err)
    }
  }

  return {
    places,
    refresh,
    setLinked: (place, linked) => void setPlaceQuiet(place.id, !linked).then(refresh),
    remove: (place) => void remove(place),
    confirmDialog,
  }
}
