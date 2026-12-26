import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import { localShape, type LocalDepth, type LocalFocus, type LocalShape, type LocalWhy } from '../lib/graph-local.js'
import type { GraphNames } from '../lib/graph-names.js'
import { hiddenBy } from '../lib/graph-switches.js'
import { withoutLines, type GraphShape } from '../lib/held-graph.js'
import { persistedGraphState } from './useGraphSettings.js'
import { present } from '@aleph/shared'

interface LocalGraphArgs {
  names: GraphNames
  data: GraphShape | null
  sceneLocalRef: MutableRefObject<boolean>
  localWhyRef: MutableRefObject<LocalWhy>
  pictureRef: MutableRefObject<'quick' | 'slow' | null>
  selectionRef: MutableRefObject<(() => number | null) | null>
  returnToRef: MutableRefObject<number | null>
}

/** The local graph's switch, focus and depth, and the gestures that set them (EA14e). */
export function useLocalGraph({ names, data, sceneLocalRef, localWhyRef, pictureRef, selectionRef, returnToRef }: LocalGraphArgs) {
  // The local graph (EA14e, docs/plans/ea14-the-graph-at-a-million.md): the
  // switch, its focus and its depth. The build effect reads what it needs
  // through refs, and says through them what it shows.
  const [localOn, setLocalOn] = useState(() => persistedGraphState.local.on)
  const [localFocus, setLocalFocus] = useState<LocalFocus | null>(() => persistedGraphState.local.focus)
  const [localDepth, setLocalDepth] = useState<LocalDepth>(() => persistedGraphState.local.depth)
  useEffect(() => {
    persistedGraphState.local = { on: localOn, focus: localFocus, depth: localDepth }
  }, [localOn, localFocus, localDepth])
  const localOnRef = useRef(localOn)
  localOnRef.current = localOn
  const localFocusRef = useRef(localFocus)
  localFocusRef.current = localFocus
  /** The local graph around `next`: from the map, or from another focus. */
  const focusOn = useCallback(
    (next: LocalFocus) => {
      const now = localFocusRef.current
      if (sceneLocalRef.current && now?.slot === next.slot && now.id === next.id) return
      // Entering, the local graph starts where the map's camera stands.
      if (!sceneLocalRef.current) persistedGraphState.localCamera = persistedGraphState.camera
      localWhyRef.current = 'fresh'
      pictureRef.current = 'quick'
      setLocalOn(true)
      setLocalFocus(next)
    },
    [sceneLocalRef, localWhyRef, pictureRef],
  )
  const focusOnSlot = useCallback(
    (slot: number) => {
      void names.want([slot]).then(() => {
        const id = names.id(slot)
        if (id !== undefined) focusOn({ id, slot })
      })
    },
    [names, focusOn],
  )
  // A click on a node with the switch on (the build effect's).
  const focusOnSlotRef = useRef(focusOnSlot)
  focusOnSlotRef.current = focusOnSlot
  const turnLocal = (on: boolean) => {
    if (on) {
      const slot = selectionRef.current?.() ?? null
      if (slot !== null) focusOnSlot(slot)
      else setLocalOn(true)
      return
    }
    if (sceneLocalRef.current) {
      pictureRef.current = 'slow'
      returnToRef.current = localFocus?.slot ?? null
    }
    setLocalOn(false)
    setLocalFocus(null)
  }
  const pickDepth = (depth: LocalDepth) => {
    if (depth === localDepth) return
    if (sceneLocalRef.current) {
      localWhyRef.current = 'reflow'
      pictureRef.current = 'quick'
    }
    setLocalDepth(depth)
  }
  // The focus's name, for the card's line.
  const [focusLabel, setFocusLabel] = useState<string | null>(null)
  useEffect(() => {
    if (localFocus === null) {
      setFocusLabel(null)
      return
    }
    let current = true
    const { slot } = localFocus
    void names.want([slot]).then(() => {
      if (current) setFocusLabel(names.label(slot) ?? null)
    })
    return () => {
      current = false
    }
  }, [localFocus, names, data])
  return { localOn, localFocus, setLocalFocus, localDepth, localOnRef, focusOn, focusOnSlotRef, turnLocal, pickDepth, focusLabel }
}

export type LocalGraph = ReturnType<typeof useLocalGraph>

interface LocalShapeArgs {
  data: GraphShape | null
  names: GraphNames
  localOn: boolean
  localFocus: LocalFocus | null
  setLocalFocus: Dispatch<SetStateAction<LocalFocus | null>>
  localDepth: LocalDepth
  showTags: boolean
  showOptions: boolean
  showUntagged: boolean
  showDays: boolean
  /** The lines the card leaves out, by slot (docs/plans/graph-line-names.md). */
  hidden: ReadonlySet<number>
}

/** The local graph's shape, and the focus gone; called after the badge's effect, in their order. */
export function useLocalShape(args: LocalShapeArgs): LocalShape | null {
  const { data, names, localOn, localFocus, setLocalFocus, localDepth, showTags, showOptions, showUntagged, showDays, hidden } = args
  // The local graph's shape (lib/graph-local.ts): walked again as the graph,
  // the focus, the depth or a switch changes. Null while the map shows: the
  // switch off, no focus picked, or the focus's node gone.
  const local = useMemo<LocalShape | null>(() => {
    if (!localOn || localFocus === null || !data) return null
    const i = localFocus.slot < data.indexOf.length ? present(data.indexOf[localFocus.slot]) : -1
    if (i < 0) return null
    const v = { showTags, showOptions, showUntagged, showDays }
    // By the lines that show: a node reached only through one left out is no neighbour.
    const lines = hidden.size === 0 ? data : withoutLines(data, (slot) => hidden.has(slot))
    return localShape(lines, i, localDepth, (j) => !hiddenBy(data, j, v))
  }, [localOn, localFocus, localDepth, data, showTags, showOptions, showUntagged, showDays, hidden])
  // A focus whose node went, or whose slot another node took, leaves the
  // local graph for the map, the switch still on.
  useEffect(() => {
    if (!localOn || localFocus === null || !data) return
    const { slot, id } = localFocus
    if (slot >= data.indexOf.length || present(data.indexOf[slot]) < 0) {
      setLocalFocus(null)
      return
    }
    let current = true
    void names.want([slot]).then(() => {
      const now = names.id(slot)
      if (current && now !== undefined && now !== id) setLocalFocus(null)
    })
    return () => {
      current = false
    }
  }, [data, localOn, localFocus, names, setLocalFocus])
  return local
}
