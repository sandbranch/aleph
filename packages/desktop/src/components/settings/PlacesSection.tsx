import { useEffect, useState } from 'react'
import type { MapKept } from '@aleph/shared'
import { useMapSettings } from '../../hooks/useMapSettings.js'
import { readPlaceNow, useLocationState, type LocationState } from '../../hooks/usePlaceReadings.js'
import { errorWords } from '../../lib/error-words.js'
import { useFeatures } from '../../lib/features.js'
import { clearMapKept, getNamedPlaces, getPlaces, mapKept, namePlaceHere, openLocationSettings, setPlaceQuiet, setPlaces, type PlacesSettings } from '../../lib/ipc.js'
import { LOCATION_SETTINGS, SYSTEM_NAME } from '../../lib/platform.js'
import { MAP_DETAIL_WORDS } from '../../lib/map/detail-words.js'
import { showToast } from '../../lib/toast.js'
import { SegmentedControl } from '../buttons/SegmentedControl.js'
import { Switch } from '../buttons/Switch.js'
import { SettingsEmpty, SettingsFold, SettingsGroup, SettingsPage, SettingsRow } from './SettingsLayout.js'
import { Icon } from '../Icon.js'
import { TextInput } from '../buttons/TextInput.js'
import { Button } from '../buttons/Button.js'

// Settings › Places (docs/plans/where-made.md): whether each node records
// where it was made, off until you turn it on, this Mac's; how finely; and
// the places you name where you stand (Home, Work), each linking the notes
// made inside it or recording nothing. Turning it on agrees to the lookup
// that names a place, OpenStreetMap's, which your location reaches then.
// While it's on, a row says what the window knows of where you are: when
// the system keeps your location from Aleph, it says where to allow it,
// with a button to that pane. Its words change in place, with no motion.
// Under them, the Map's (docs/plans/map-section.md): whether it draws streets
// and detail from the web, this computer's, asked at its first open; and what
// this computer keeps of what it fetched, with a way to clear it.

const PRECISIONS = [
  { id: 'address', label: 'Address' },
  { id: 'neighbourhood', label: 'Neighbourhood' },
  { id: 'city', label: 'City' },
] as const

/** What the location row says for each state: the system's settings named where it can open them. */
function locationWords(state: LocationState): string {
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

/** `initial` is what the pane read as it switched here, so the page draws whole; without it the page reads its own. */
export function PlacesSection({ initial }: { initial?: PlacesSettings | null | undefined }) {
  const features = useFeatures()
  const [settings, setSettings] = useState<PlacesSettings | null>(initial ?? null)
  const [named, setNamed] = useState<Array<{ id: string; name: string; radius: number; quiet: boolean }>>([])
  const [naming, setNaming] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const location = useLocationState()
  const refresh = () => void getNamedPlaces().then(setNamed, () => { setNamed([]) })
  useEffect(() => {
    if (initial === undefined) void getPlaces().then(setSettings)
    refresh()
  }, [initial])
  if (settings === null) return null
  const set = async (patch: Partial<PlacesSettings>) => {
    setSettings(await setPlaces(patch))
    window.dispatchEvent(new Event('aleph:places-changed'))
  }
  // A place named where you stand waits for a fresh reading: the last one may be gone or stale.
  const name = async () => {
    const text = naming?.trim() ?? ''
    if (text === '' || busy) return
    setBusy(true)
    try {
      const where = await readPlaceNow()
      if (where.kind !== 'found') {
        showToast(locationWords(where))
      } else {
        await namePlaceHere(text)
        setNaming(null)
        refresh()
      }
    } catch (err) {
      // why: the toast below tells the person.
      showToast(errorWords(err, 'The location wasn’t named.'))
    } finally {
      setBusy(false)
    }
  }
  const blocked = location.kind === 'denied' || location.kind === 'unavailable'
  return (
    <SettingsPage>
      <SettingsGroup note={`Aleph records where a node was made. Later edits leave it as it was. While this is on, your location goes to OpenStreetMap, which names it. ${SYSTEM_NAME} asks once whether Aleph may read your location.`}>
        <SettingsRow label="Record where notes are made" description="Each node you make links to the location where you made it, shown on its page and in its bullet’s tooltip.">
          <Switch checked={settings.on} onChange={(on) => void set({ on })} label="Record where notes are made" />
        </SettingsRow>
        {/* What's under the switch, only while it's on, growing in and out as a fold does (your Inbox of 2026-11-17, as Recent's count). */}
        <SettingsFold open={settings.on}>
          {/* The system keeping your location from Aleph is a warning (your Inbox of 2026-11-17). */}
          <SettingsRow label="Where you are" description={locationWords(location)} warning={blocked}>
            {blocked && LOCATION_SETTINGS !== null && (
              <Button onClick={() => void openLocationSettings()}>
                Open location settings
              </Button>
            )}
          </SettingsRow>
          <SettingsRow label="How finely" description="Address is about 50 metres across, Neighbourhood about 1 kilometre, City about 10 kilometres.">
            <SegmentedControl segments={PRECISIONS} value={settings.precision} onChange={(precision) => void set({ precision })} label="How finely" />
          </SettingsRow>
        </SettingsFold>
      </SettingsGroup>
      <SettingsFold open={settings.on} of="group">
      <SettingsGroup
        title="Your places"
        note="A node made inside one of your locations links to it, ahead of the neighbourhood around it. Turn one off, and nodes made there record nothing."
        actions={
          naming === null ? (
            <Button disabled={!settings.on} onClick={() => { setNaming('') }}>
              Name where you are…
            </Button>
          ) : (
            <>
              <TextInput autoFocus aria-label="The place's name" placeholder="Name this location…" value={naming} onChange={(e) => { setNaming(e.target.value) }} onKeyDown={(e) => e.key === 'Enter' && void name()} />
              <Button disabled={busy} onClick={() => void name()}>
                {busy ? 'Reading where you are…' : 'Name it'}
              </Button>
              <Button variant="ghost" onClick={() => { setNaming(null) }}>
                Cancel
              </Button>
            </>
          )
        }
      >
        {named.length === 0 && <SettingsEmpty>No locations yet. Name where you are to add one.</SettingsEmpty>}
        {named.map((p) => (
          <SettingsRow key={p.id} label={p.name} description={p.quiet ? 'Nodes made here record no location.' : 'Nodes made here link to it.'}>
            <Switch
              checked={!p.quiet}
              onChange={(on) => void setPlaceQuiet(p.id, !on).then(refresh)}
              label={`Link notes made at ${p.name}`}
            />
          </SettingsRow>
        ))}
      </SettingsGroup>
      </SettingsFold>
      {/* The Map's own, gone while it's off on this computer (Settings › Features). */}
      {features.map && <MapGroup />}
    </SettingsPage>
  )
}

/** "1,234 map pieces, 56.7 MB. …" */
function keptWords(kept: MapKept): string {
  if (kept.pieces === 0) return 'Nothing yet. Each area the Map draws from the web is kept here, and draws again offline.'
  const mb = kept.bytes / 1_000_000
  const size = mb < 0.1 ? 'under 0.1 MB' : `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`
  const pieces = kept.pieces === 1 ? '1 map piece' : `${kept.pieces.toLocaleString('en')} map pieces`
  return `${pieces}, ${size}. Each area you’ve seen draws again offline.`
}

function MapGroup() {
  const [map, setMap] = useMapSettings()
  const [kept, setKept] = useState<MapKept | null>(null)
  useEffect(() => {
    void mapKept().then(setKept)
  }, [])
  if (map === null) return null
  return (
    <SettingsGroup title="Map" note="The world’s countries, coasts and largest cities come with Aleph, and draw offline.">
      <SettingsRow label="Draw streets and detail from the web" description={MAP_DETAIL_WORDS}>
        <Switch checked={map.detail === 'web'} onChange={(on) => void setMap({ detail: on ? 'web' : 'offline' })} label="Draw streets and detail from the web" />
      </SettingsRow>
      <SettingsRow label="Search places in the world" description="What you type in the Map’s search goes to Photon, a service run by komoot, with the Map’s area to within about 1 kilometre. A location you add from the results asks OpenStreetMap for the larger places it’s part of, such as its city and country.">
        <Switch checked={map.world === 'on'} onChange={(on) => void setMap({ world: on ? 'on' : 'off' })} label="Search places in the world" />
      </SettingsRow>
      <SettingsRow label="Kept on this computer" description={kept === null ? 'Counting…' : keptWords(kept)}>
        {kept !== null && kept.pieces > 0 && (
          <Button variant="ghost" iconOnly aria-label="Clear what the map keeps" title="Clear what the Map keeps, so it fetches each area again as you look" onClick={() => void clearMapKept().then(setKept)}>
            <Icon name="delete" size={16} />
          </Button>
        )}
      </SettingsRow>
    </SettingsGroup>
  )
}
