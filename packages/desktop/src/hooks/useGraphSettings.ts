import { useEffect, useRef, useState, type MutableRefObject } from 'react'
import { useDataVersion } from '../contexts/DataVersion.js'
import { LOCAL_DEPTH, type LocalFocus, type LocalWhy } from '../lib/graph-local.js'
import { loadSwitches, SWITCHES_KEY, type GraphSwitches, type Visibility } from '../lib/graph-switches.js'
import { loadTuning, TUNING_KEY, type GraphTuning } from '../lib/graph-tuning.js'
import { localDataService } from '../services/local-data-service.js'

// GraphView is unmounted when the user navigates away from the section, so
// plain component state evaporates on every visit. The panel's state, the
// search query and the camera are kept at module scope, so coming back to
// the section restores them for the session. The four switches and the
// panel open or closed are kept on this computer too (localStorage, beside
// the tuning), so a relaunch, rebuilt or not, brings them back as you left
// them (your Inbox, 2026-11-16); the search, the camera and the local
// graph start fresh at each launch.
export const persistedGraphState = {
  ...loadSwitches(),
  searchQuery: '',
  camera: null as { k: number; x: number; y: number } | null,
  tuning: loadTuning(),
  // The local graph (EA14e): on or off, its focus by id and slot, its depth,
  // and its own camera; `camera` stays the map's.
  local: { on: false, focus: null as LocalFocus | null, depth: LOCAL_DEPTH },
  localCamera: null as { k: number; x: number; y: number } | null,
}

interface GraphSettingsArgs {
  sceneLocalRef: MutableRefObject<boolean>
  localWhyRef: MutableRefObject<LocalWhy>
  pictureRef: MutableRefObject<'quick' | 'slow' | null>
}

/** The Graph's card: the four switches, the panel, the search's text, the tuning, and Reset layout. */
export function useGraphSettings({ sceneLocalRef, localWhyRef, pictureRef }: GraphSettingsArgs) {
  const { bump } = useDataVersion()
  const [panelOpen, setPanelOpen] = useState(() => persistedGraphState.panelOpen)
  const [showTags, setShowTags] = useState(() => persistedGraphState.showTags)
  const [showOptions, setShowOptions] = useState(() => persistedGraphState.showOptions)
  const [showUntagged, setShowUntagged] = useState(() => persistedGraphState.showUntagged)
  const [showDays, setShowDays] = useState(() => persistedGraphState.showDays)
  const [showProperties, setShowProperties] = useState(() => persistedGraphState.showProperties)
  const [searchQuery, setSearchQuery] = useState(() => persistedGraphState.searchQuery)
  // The tuning sliders (lib/graph-tuning.ts). The
  // build effect reads the values through the ref and exposes the two
  // imperative appliers.
  const [tuning, setTuning] = useState<GraphTuning>(() => persistedGraphState.tuning)
  const tuningRef = useRef(tuning)
  // True while the change being applied came from a force slider, so the
  // layout re-settles under it live.
  const forceTuneRef = useRef(false)
  const applyTuningRef = useRef<((live?: boolean) => void) | null>(null)
  // Re-arranges the layout for a flipped switch (set by the build effect).
  const reflowRef = useRef<(() => void) | null>(null)
  const reflowOnToggle = useRef(false)
  // The switches, for the build effect, which runs outside React.
  const visibilityRef = useRef<Visibility>({ showTags, showOptions, showUntagged, showDays })

  // Mirror panel state into the module-level cache so the next mount of
  // this component restores what the user left behind, and the switches
  // into localStorage for the next launch (module comment above). Camera
  // transform is mirrored from inside the d3-zoom handler in the build effect.
  useEffect(() => {
    const switches: GraphSwitches = { panelOpen, showTags, showOptions, showUntagged, showDays, showProperties }
    Object.assign(persistedGraphState, switches)
    try {
      localStorage.setItem(SWITCHES_KEY, JSON.stringify(switches))
    } catch {
      // why: nowhere to keep them; the session still has them.
    }
  }, [panelOpen, showTags, showOptions, showUntagged, showDays, showProperties])
  useEffect(() => {
    persistedGraphState.searchQuery = searchQuery
  }, [searchQuery])

  // A switch flipped: the map reflows in place; a local graph walks again and re-settles.
  const switchFlipped = () => {
    reflowOnToggle.current = true
    if (sceneLocalRef.current) {
      localWhyRef.current = 'reflow'
      pictureRef.current = 'quick'
    }
  }

  // Node places are no undo step (2026-11-12, at your word): Reset layout
  // asks first, since nothing brings the places back.
  const [askingReset, setAskingReset] = useState(false)
  const handleResetLayout = async () => {
    setAskingReset(false)
    await localDataService.clearGraphPositions()
    bump(['graph'])
  }
  return {
    panelOpen,
    setPanelOpen,
    showTags,
    setShowTags,
    showOptions,
    setShowOptions,
    showUntagged,
    setShowUntagged,
    showDays,
    setShowDays,
    showProperties,
    setShowProperties,
    searchQuery,
    setSearchQuery,
    tuning,
    setTuning,
    tuningRef,
    forceTuneRef,
    applyTuningRef,
    reflowRef,
    reflowOnToggle,
    visibilityRef,
    switchFlipped,
    askingReset,
    setAskingReset,
    handleResetLayout,
  }
}

export type GraphSettings = ReturnType<typeof useGraphSettings>

interface GraphSettingsAppliedArgs {
  settings: GraphSettings
  applySwitchesRef: MutableRefObject<(() => void) | null>
}

/** The switches and the tuning applied to the scene, called after the local graph's effects, in their order. */
export function useGraphSettingsApplied({ settings, applySwitchesRef }: GraphSettingsAppliedArgs): void {
  const { showTags, showOptions, showUntagged, showDays, tuning, tuningRef, forceTuneRef, applyTuningRef, reflowRef, reflowOnToggle, visibilityRef } = settings
  // A switch applies to the scene without re-running the build effect: the
  // scene is expensive to rebuild.
  useEffect(() => {
    visibilityRef.current = { showTags, showOptions, showUntagged, showDays }
    applySwitchesRef.current?.()
    // Only a switch the user flipped re-arranges; "Show in graph" turning
    // one on quietly must not re-lay the graph out under them.
    if (reflowOnToggle.current) {
      reflowOnToggle.current = false
      reflowRef.current?.()
    }
  }, [showTags, showOptions, showUntagged, showDays, visibilityRef, applySwitchesRef, reflowOnToggle, reflowRef])
  useEffect(() => {
    tuningRef.current = tuning
    persistedGraphState.tuning = tuning
    try {
      localStorage.setItem(TUNING_KEY, JSON.stringify(tuning))
    } catch {
      // why: nowhere to keep it; the session still has the values.
    }
    applyTuningRef.current?.(forceTuneRef.current)
    forceTuneRef.current = false
  }, [tuning, tuningRef, applyTuningRef, forceTuneRef])
}
