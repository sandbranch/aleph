import { useCallback, useRef, type RefObject } from 'react'
import { serializeEditorDOM } from '../lib/editor-dom.js'
import { takeWaitingLabels } from '../lib/labels-waiting.js'
import { attachRelabel } from '../services/history/index.js'
import { rawLocalDataService } from '../services/local-data-service.js'

/**
 * A rename's labels, which the typing saves defer until the edit ends
 * (docs/plans/other-names.md), for the row editor and the hoisted title. A
 * typing save sets `labelsDeferred`; `settleLabels`, at the edit's end, sends
 * them once, after the last save, which the main process takes first. What
 * they changed joins the step that wrote the name, for undo to put back
 * (docs/plans/clones-pills-links.md). The labels an undo left waiting go with
 * them, whichever row they are of (`lib/labels-waiting.ts`).
 */
export function useDeferredLabels(blockId: string, ref: RefObject<HTMLDivElement | null>) {
  const labelsDeferred = useRef(false)
  const settleLabels = useCallback(() => {
    const waiting = new Set(takeWaitingLabels())
    if (labelsDeferred.current) waiting.add(blockId)
    labelsDeferred.current = false
    if (waiting.size === 0) return
    const el = ref.current
    const content = el ? serializeEditorDOM(el) : null
    for (const id of waiting) {
      void rawLocalDataService
        .settleLabels(id)
        .then((receipt) => {
          const named = receipt?.content ?? (id === blockId ? content : null)
          if (named !== null) attachRelabel(id, named, receipt)
        })
        .catch((e: unknown) => {
          console.error('[labels] settling labels failed', e)
        })
    }
  }, [blockId, ref])
  return { labelsDeferred, settleLabels }
}
