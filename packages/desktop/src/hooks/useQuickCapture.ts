import { useCallback, useEffect, useRef, useState } from 'react'
import { isBlankDraft, newBlockId, newCaptureDraft, type BlockWithPlacement, present, now } from '@aleph/shared'
import { localDataService } from '../services/local-data-service.js'
import { captureDraft, draftRow } from '../services/capture-draft.js'
import { historyStore } from '../services/history/history-store.js'
import {
  captureDone,
  captureDraft as savedDraft,
  captureMouse,
  captureReady,
  onCaptureBegin,
  onCapturePause,
  onCloseTab,
  saveCaptureDraft,
} from '../lib/ipc.js'

/** How long the draft waits after a change before it is saved with the app. */
const SAVE_MS = 300

/**
 * Quick capture (W2, docs/plans/tabs-and-windows.md): the capture window's
 * one row, a draft that nothing else sees until it lands in today
 * (docs/plans/capture-draft.md).
 *
 * A capture begins when the main process says so, or when this window comes
 * up with one waiting, on the draft as it was left: in memory, or as saved
 * with the app, or a new one. Enter and the Add button land it; Escape, Cmd+W
 * and a click elsewhere put the window away and keep it; the menu's Delete
 * throws it away. The draft is saved with the app as it changes, so a quit or
 * a crash keeps it. Landing reads it after the row's blur, whose save reaches
 * the draft at once.
 */
export function useQuickCapture(): {
  /** The draft as its row; null between a landing (or a throw-away) and the next capture. */
  row: BlockWithPlacement | null
  /** Bumped each time the window comes back to its row: the caret goes back into it. */
  shown: number
  land: () => Promise<void>
  putAway: () => Promise<void>
  discard: () => Promise<void>
} {
  const [row, setRow] = useState<BlockWithPlacement | null>(null)
  const [shown, setShown] = useState(0)
  const busy = useRef(false)
  /** Clicks at the pointer go through to the app below. */
  const through = useRef(false)
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const saveNow = useCallback(async () => {
    if (saveTimer.current !== null) clearTimeout(saveTimer.current)
    saveTimer.current = null
    await saveCaptureDraft(captureDraft.get())
  }, [])

  useEffect(
    () =>
      captureDraft.subscribe(() => {
        if (saveTimer.current !== null) clearTimeout(saveTimer.current)
        saveTimer.current = setTimeout(() => {
          saveTimer.current = null
          void saveCaptureDraft(captureDraft.get())
        }, SAVE_MS)
      }),
    [],
  )

  const begin = useCallback(async () => {
    if (busy.current) return
    busy.current = true
    try {
      let draft = captureDraft.get()
      if (draft === null) {
        draft = (await savedDraft()) ?? newCaptureDraft(newBlockId(), now())
        captureDraft.set(draft)
      }
      const id = draft.id
      const fresh = draftRow(draft)
      through.current = false
      void captureMouse(false)
      setRow((r) => (r !== null && r.block.id === id ? r : fresh))
      setShown((n) => n + 1)
    } finally {
      busy.current = false
    }
  }, [])

  // The draft is over: landed, thrown away, or blank as the window went. The
  // window hides, its undo steps go (they name the draft), and the next
  // capture starts a new one.
  const end = useCallback(async () => {
    captureDraft.set(null)
    await saveNow()
    historyStore.clear()
    setRow(null)
    await captureDone()
  }, [saveNow])

  /** The row's last typing reaches the draft: its editor saves as it blurs. */
  const flush = () => {
    const active = document.activeElement
    if (active instanceof HTMLElement) active.blur()
  }

  const land = useCallback(async () => {
    if (busy.current || captureDraft.get() === null) return
    busy.current = true
    try {
      flush()
      const draft = present(captureDraft.get())
      // A failed landing keeps the draft, and the window.
      if (!isBlankDraft(draft)) await localDataService.fileCapture(draft)
      await end()
    } finally {
      busy.current = false
    }
  }, [end])

  const putAway = useCallback(async () => {
    if (busy.current) return
    busy.current = true
    try {
      flush()
      const draft = captureDraft.get()
      if (draft === null || isBlankDraft(draft)) {
        await end()
        return
      }
      await saveNow()
      await captureDone()
    } finally {
      busy.current = false
    }
  }, [end, saveNow])

  // A click elsewhere put the window away already: the draft is saved now.
  const pause = useCallback(async () => {
    if (busy.current) return
    flush()
    await saveNow()
  }, [saveNow])

  const discard = useCallback(async () => {
    if (busy.current) return
    busy.current = true
    try {
      await end()
    } finally {
      busy.current = false
    }
  }, [end])

  useEffect(() => {
    const offBegin = onCaptureBegin(() => void begin())
    const offPause = onCapturePause(() => void pause())
    const offClose = onCloseTab(() => void putAway())
    void captureReady().then((waiting) => {
      if (waiting) void begin()
    })
    // Escape with no editor focused. An editor's is its own: the row's puts
    // the window away (its gestures), a menu's closes the menu, the note's
    // goes back to the row.
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== 'Escape' || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return
      if (e.target instanceof Element && e.target.closest('[contenteditable="true"], input, textarea') !== null) return
      e.preventDefault()
      void putAway()
    }
    // Over the clear part of the window, clicks go through to the app below.
    function onMouseMove(e: MouseEvent) {
      const t = e.target
      const clear = t === document.documentElement || t === document.body || (t instanceof Element && t.matches('#root, .capture-root'))
      if (clear === through.current) return
      through.current = clear
      void captureMouse(clear)
    }
    window.addEventListener('keydown', onKeyDown)
    document.addEventListener('mousemove', onMouseMove)
    return () => {
      offBegin()
      offPause()
      offClose()
      window.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('mousemove', onMouseMove)
    }
  }, [begin, pause, putAway])

  return { row, shown, land, putAway, discard }
}
