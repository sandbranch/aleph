import { useEffect, useSyncExternalStore } from 'react'
import { getPlaces, placeReading } from '../lib/ipc.js'
import { LOCATION_SETTINGS, SYSTEM_NAME } from '../lib/platform.js'

/** How often the window reads where the computer is while Places is on. */
const EVERY_MS = 5 * 60_000

/**
 * What the window knows of where the computer is, for Settings › Places:
 * nothing asked yet (`off`), a reading on its way, one found (with how far
 * off it may be, in meters), or none: the system's settings keep it from
 * Aleph (`denied`), or the system couldn't tell (`unavailable`).
 */
export type LocationState =
  | { kind: 'off' }
  | { kind: 'reading' }
  | { kind: 'found'; accuracy: number }
  | { kind: 'denied' }
  | { kind: 'unavailable' }

let state: LocationState = { kind: 'off' }
const listeners = new Set<() => void>()

function setState(next: LocationState): void {
  state = next
  for (const listener of listeners) listener()
}

/** Settings › Places shows what the window knows of where the computer is. */
export function useLocationState(): LocationState {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => state,
  )
}

/**
 * Read where the computer is now and hand it to the main process: what
 * naming a place where you stand waits for, since the last reading may be
 * gone or stale. Resolves to what the window then knows.
 */
export function readPlaceNow(maximumAge = 60_000): Promise<LocationState> {
  return new Promise((resolve) => {
    if (!('geolocation' in navigator)) {
      setState({ kind: 'unavailable' })
      resolve(state); return
    }
    if (state.kind !== 'found') setState({ kind: 'reading' })
    navigator.geolocation.getCurrentPosition(
      (p) => {
        void placeReading({ lat: p.coords.latitude, lon: p.coords.longitude, accuracy: p.coords.accuracy }).finally(() => {
          setState({ kind: 'found', accuracy: p.coords.accuracy })
          resolve(state)
        })
      },
      (err) => {
        setState(err.code === err.PERMISSION_DENIED ? { kind: 'denied' } : { kind: 'unavailable' })
        resolve(state)
      },
      { maximumAge, timeout: 20_000 },
    )
  })
}

/**
 * Where nodes are made (docs/plans/where-made.md): while Settings › Places
 * is on, the window reads where the computer is (Chromium's own location,
 * the system's location services, which ask you once) every five minutes
 * and when it's focused, and gives it to the main process, which stamps the
 * rows you make next. Off, nothing is read.
 */
export function usePlaceReadings(): void {
  useEffect(() => {
    let timer: number | null = null
    let live = true
    const read = () => {
      void getPlaces().then((settings) => {
        if (!live) return
        if (settings?.on !== true) { setState({ kind: 'off' }); return }
        void readPlaceNow(EVERY_MS)
      })
    }
    read()
    timer = window.setInterval(read, EVERY_MS)
    window.addEventListener('focus', read)
    window.addEventListener('aleph:places-changed', read)
    return () => {
      live = false
      if (timer !== null) window.clearInterval(timer)
      window.removeEventListener('focus', read)
      window.removeEventListener('aleph:places-changed', read)
    }
  }, [])
}

/** What the location row says for each state: the system's settings named where it can open them. */
export function locationWords(state: LocationState): string {
  const where = LOCATION_SETTINGS === null ? 'in your system’s location settings' : `under ${LOCATION_SETTINGS}`
  switch (state.kind) {
    case 'found':
      return `Aleph knows where you are, to within about ${Math.max(10, Math.round(state.accuracy / 10) * 10).toLocaleString('en')} metres.`
    case 'denied':
      return `${SYSTEM_NAME} doesn’t let Aleph read your location. Allow Aleph ${where}.`
    case 'unavailable':
      return `${SYSTEM_NAME} couldn’t tell where you are. Check that location services are on ${where}.`
    default:
      return 'Reading where you are…'
  }
}
