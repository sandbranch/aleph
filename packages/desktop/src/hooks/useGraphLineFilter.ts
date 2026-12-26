import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react'
import type { GraphLinesWhole } from '@aleph/shared'
import { keepFieldsOff, readFieldsOff } from '../lib/graph-fields-off.js'
import { LineFilter } from '../lib/graph-line-filter.js'
import type { GraphLines } from '../lib/graph-lines.js'
import type { LocalWhy } from '../lib/graph-local.js'
import { graphLineService } from '../services/graph-line-service.js'
import { workspaceService } from '../services/workspace-service.js'

interface GraphLineFilterArgs {
  lines: GraphLines
  showProperties: boolean
  sceneLocalRef: MutableRefObject<boolean>
  localWhyRef: MutableRefObject<LocalWhy>
  pictureRef: MutableRefObject<'quick' | 'slow' | null>
}

const EMPTY: ReadonlySet<number> = new Set()

/** The lines left out as the scene reads them, and what applies a change of them to it (`graph-view/line-marks.ts`). */
export interface LinesLeftOut {
  hidden: ReadonlySet<number>
  /** Show properties: off, a line a link joins too stays and says no property. */
  properties: boolean
  apply: (() => void) | null
}

/**
 * The lines the Graph's card leaves out (docs/plans/graph-line-names.md): the
 * properties unticked, kept for the workspace on this computer, and all of them
 * with Show properties off, the ticks kept. `hidden` holds their edge slots. The map stays where it is as lines
 * go and come; a local graph, which walks the lines that show, settles again.
 */
export function useGraphLineFilter({ lines, showProperties, sceneLocalRef, localWhyRef, pictureRef }: GraphLineFilterArgs) {
  const [off, setOff] = useState<ReadonlySet<string>>(() => new Set())
  const [hidden, setHidden] = useState(EMPTY)
  const linesRef = useRef<LinesLeftOut>({ hidden, properties: showProperties, apply: null })
  linesRef.current.hidden = hidden
  linesRef.current.properties = showProperties
  useEffect(() => {
    linesRef.current.apply?.()
  }, [hidden, showProperties])
  const [fields, setFields] = useState<GraphLinesWhole['fields'] | null>(null)
  const workspaceRef = useRef<string | null>(null)
  // The person's own change under way, not a write's: a local graph settles again for it.
  const flippedRef = useRef(false)

  const change = useCallback((next: ReadonlySet<string>) => {
    if (workspaceRef.current !== null) keepFieldsOff(workspaceRef.current, next)
    setOff(next)
  }, [])
  const [filter] = useState(
    () =>
      new LineFilter(
        lines,
        (asked) => graphLineService.whole(asked),
        (next) => {
          if (flippedRef.current && sceneLocalRef.current) {
            localWhyRef.current = 'reflow'
            pictureRef.current = 'quick'
          }
          flippedRef.current = false
          setHidden(next)
        },
        (answer) => {
          setFields(answer.fields)
          if (answer.gone.length === 0) return
          setOff((was) => {
            const kept = new Set([...was].filter((id) => !answer.gone.includes(id)))
            if (workspaceRef.current !== null) keepFieldsOff(workspaceRef.current, kept)
            return kept
          })
        },
      ),
  )
  useEffect(() => filter.watch(), [filter])
  useEffect(() => {
    filter.set(off, showProperties)
  }, [filter, off, showProperties])

  useEffect(() => {
    let current = true
    workspaceService
      .getStatus()
      .then(({ dir }) => {
        if (!current || dir === null) return
        workspaceRef.current = dir
        const kept = readFieldsOff(dir)
        if (kept.size > 0) setOff(kept)
      })
      .catch(() => {
        /* why: no workspace folder means nothing kept; every property stays ticked. */
      })
    return () => {
      current = false
    }
  }, [])

  const toggleField = (id: string) => {
    flippedRef.current = true
    const next = new Set(off)
    if (!next.delete(id)) next.add(id)
    change(next)
  }
  /** Show properties flipped on the card. */
  const propertiesFlipped = () => {
    flippedRef.current = true
  }
  /** The properties that draw a line now, with how many each. */
  const readFields = async () => (await filter.read())?.fields ?? []
  return { off, hidden, linesRef, fields, toggleField, propertiesFlipped, readFields }
}

export type GraphLineFilterState = ReturnType<typeof useGraphLineFilter>
