// Where nodes are made, on this Mac (docs/plans/where-made.md): its settings
// (off until you turn it on, the precision), the window's latest reading of
// where the Mac is (Chromium's own location, Core Location on the Mac), and
// the lookup that names a place, OpenStreetMap's Nominatim, which turning
// the setting on agrees to. After a gesture makes rows, they are stamped
// with the place they were made in; a reading older than ten minutes is none.

import { app, net } from 'electron'
import type { Ctx } from './services/context.js'
import { inLine } from './services/write-line.js'
import type { PreferenceStore } from './preferences.js'
import { placeFor, rowsMadeSince, stampMadeAt, type Grain, type LookedUp, type Precision, type Reading } from './services/places.js'
import { now as clockNow } from '@aleph/shared/clock'

/** The gestures that make rows: after each, its new rows are stamped. */
export const MAKES_ROWS = new Set(['create_block', 'apply_outline_edit', 'paste_rows', 'duplicate_rows', 'file_capture'])

/** A reading this old is none. */
const STALE_MS = 10 * 60_000

/** Nominatim's zoom for each grain. */
const ZOOM: Record<Grain, number> = { address: 18, neighbourhood: 16, city: 10, country: 3 }

/** Nominatim asks for a request a second at most; each waits its turn. */
const TURN_MS = 1_100
let nextTurn = 0
async function nominatimTurn(): Promise<void> {
  const now = clockNow()
  const at = Math.max(now, nextTurn)
  nextTurn = at + TURN_MS
  if (at > now) await new Promise((resolve) => setTimeout(resolve, at - now))
}

function nominatimBase(): string {
  return process.env['ALEPH_PLACES_URL'] ?? 'https://nominatim.openstreetmap.org'
}

export interface PlacesSettings {
  on: boolean
  precision: Precision
}

export class Places {
  private reading: (Reading & { at: number }) | null = null

  constructor(private readonly preferences: PreferenceStore) {}

  settings(): PlacesSettings {
    return this.preferences.get().places
  }

  set(patch: Partial<PlacesSettings>): PlacesSettings {
    this.preferences.set({ places: { ...this.settings(), ...patch } })
    if (!this.settings().on) this.reading = null
    return this.settings()
  }

  /** The window's reading of where the Mac is. */
  setReading(reading: Reading): void {
    if (!this.settings().on) return
    this.reading = { ...reading, at: clockNow() }
  }

  /** The latest reading, while it is fresh. */
  current(): Reading | null {
    return this.reading !== null && clockNow() - this.reading.at <= STALE_MS ? this.reading : null
  }

  /** Before a gesture: where the rows it makes start. */
  before(ctx: Ctx): number {
    return (ctx.db.prepare('SELECT COALESCE(MAX(rowid), 0) FROM blocks').pluck().get() as number | undefined) ?? 0
  }

  /** After a gesture: its new rows stamped with the place they were made in. */
  async after(ctx: Ctx, since: number): Promise<void> {
    const settings = this.settings()
    const reading = this.current()
    if (!settings.on || reading === null) return
    const rows = rowsMadeSince(ctx, since)
    if (rows.length === 0) return
    try {
      const place = await placeFor(ctx, reading, settings.precision, lookupPlace, lookupCentre)
      // Stamped after the lookup answered: at its turn, behind a large write that started meanwhile (EA15b part 3).
      if (place !== null) await inLine(ctx, () => { stampMadeAt(ctx, rows, place) })
    } catch (err) {
      console.error('[places] the place could not be named:', err)
    }
  }
}

/** Nominatim's names at a reading, in the system's language; asks with a generic client name. */
export async function lookupPlace(reading: Reading, precision: Precision): Promise<LookedUp> {
  await nominatimTurn()
  const url = `${nominatimBase()}/reverse?format=jsonv2&lat=${reading.lat}&lon=${reading.lon}&zoom=${ZOOM[precision]}&addressdetails=1`
  const res = await net.fetch(url, { headers: { 'User-Agent': 'Aleph', 'Accept-Language': app.getLocale() } })
  if (!res.ok) throw new Error(`the lookup answered ${res.status}`)
  const body = (await res.json()) as { address?: Record<string, string> }
  const a = body.address ?? {}
  const street = [a['road'], a['house_number']].filter(Boolean).join(' ')
  return {
    ...(street !== '' ? { address: street } : {}),
    ...((a['neighbourhood'] ?? a['suburb'] ?? a['quarter'] ?? a['city_district']) !== undefined ? { neighbourhood: a['neighbourhood'] ?? a['suburb'] ?? a['quarter'] ?? a['city_district'] } : {}),
    ...((a['city'] ?? a['town'] ?? a['village'] ?? a['municipality']) !== undefined ? { city: a['city'] ?? a['town'] ?? a['village'] ?? a['municipality'] } : {}),
    ...(a['country'] !== undefined ? { country: a['country'] } : {}),
  }
}

/**
 * Where Nominatim puts the place of a grain around a reading: the city's,
 * the country's own point (docs/plans/map-section.md, part 2). Asked only
 * for a place about to be made; null when it answers none.
 */
export async function lookupCentre(reading: Reading, grain: Grain): Promise<{ lat: number; lon: number } | null> {
  await nominatimTurn()
  const url = `${nominatimBase()}/reverse?format=jsonv2&lat=${reading.lat}&lon=${reading.lon}&zoom=${ZOOM[grain]}`
  const res = await net.fetch(url, { headers: { 'User-Agent': 'Aleph', 'Accept-Language': app.getLocale() } })
  if (!res.ok) return null
  const body = (await res.json()) as { lat?: string | number; lon?: string | number }
  const lat = Number(body.lat)
  const lon = Number(body.lon)
  return Number.isFinite(lat) && Number.isFinite(lon) && body.lat !== undefined && body.lon !== undefined ? { lat, lon } : null
}
