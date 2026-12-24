import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { CODE_LANGUAGES, codeLanguageByName, headerLanguage } from '@aleph/shared'
import { detectLanguage } from '@aleph/shared/code-detect'
import { clearCode, codeTokens, paintCode } from '../lib/code-highlight.js'
import { normalizeCode } from '../lib/code-editor-dom.js'
import { serializeEditorDOM, setCursorAtEnd, setEditorContent } from '../lib/editor-dom.js'
import { restartTextEdit } from '../services/history/index.js'

/** How long typing rests before the language is guessed again. */
const DETECT_REST_MS = 400

export interface CodeBlockLanguage {
  /** The highlight.js grammar the code is coloured with; null colours nothing. */
  id: string | null
  /** The language as the block's tools name it: the bundled label, or the header's own word. */
  label: string | null
  /** Guessed from the code, since the header names none. */
  detected: boolean
}

/**
 * A code block's row (C3, docs/plans/code-and-type.md): its editor switched
 * into code and out of it with the kind, its code coloured, its language
 * guessed when the header names none.
 *
 * The colours follow every change to the editor's text, typed or written
 * (an undo, a paste), through one observer.
 */
export function useCodeBlock(divRef: React.RefObject<HTMLDivElement | null>, isCode: boolean, codeHeader: string | null, content: string): CodeBlockLanguage {
  const named = headerLanguage(codeHeader)
  const bundled = codeLanguageByName(named)
  const [detectedId, setDetectedId] = useState<string | null>(null)
  const id = named !== null ? (bundled?.id ?? null) : detectedId
  const idRef = useRef(id)
  idRef.current = id

  // Into code or out of it: the editor's DOM takes the other shape. The
  // attribute that says which (`data-code`) is on the element by now.
  //
  // The text it writes is the row's as read with the kind, which can be
  // behind the block: two Cmd+Z, the second putting the code back before
  // the first's row landed, had the code written into the editor first and
  // the read's empty text written over it (2026-10-17). So the text follows
  // the block's next read too, unless typed into meanwhile.
  const wasCode = useRef(isCode)
  const reshapedTo = useRef<string | null>(null)
  useLayoutEffect(() => {
    const el = divRef.current
    if (wasCode.current === isCode) {
      const wrote = reshapedTo.current
      reshapedTo.current = null
      if (el && wrote !== null && content !== wrote && serializeEditorDOM(el) === wrote) writeFromBlock(el, content)
      return
    }
    wasCode.current = isCode
    if (!el) return
    reshapedTo.current = writeFromBlock(el, content)
  }, [isCode, content, divRef])

  // Colours, now and after every change to the text.
  useEffect(() => {
    const el = divRef.current
    if (!isCode || !el) return
    let detectTimer: ReturnType<typeof setTimeout> | null = null
    // A composition is the browser's until it ends: the DOM is left alone.
    let composing = false
    const detect = () => {
      if (named !== null) return
      setDetectedId(detectLanguage(serializeEditorDOM(el)))
    }
    const paint = () => {
      // The browser's edit first back in shape: the colours are ranges of
      // the one text node.
      if (!composing) normalizeCode(el)
      paintCode(el, codeTokens(serializeEditorDOM(el), idRef.current))
    }
    const onCompositionStart = () => {
      composing = true
    }
    const onCompositionEnd = () => {
      composing = false
      paint()
    }
    el.addEventListener('compositionstart', onCompositionStart)
    el.addEventListener('compositionend', onCompositionEnd)
    paint()
    detect()
    const observer = new MutationObserver(() => {
      paint()
      if (named === null) {
        if (detectTimer !== null) clearTimeout(detectTimer)
        detectTimer = setTimeout(detect, DETECT_REST_MS)
      }
    })
    observer.observe(el, { characterData: true, childList: true, subtree: true })
    return () => {
      observer.disconnect()
      el.removeEventListener('compositionstart', onCompositionStart)
      el.removeEventListener('compositionend', onCompositionEnd)
      if (detectTimer !== null) clearTimeout(detectTimer)
      clearCode(el)
    }
  }, [isCode, divRef, named, id])

  return {
    id,
    label: bundled?.label ?? named ?? CODE_LANGUAGES.find((l) => l.id === detectedId)?.label ?? null,
    detected: named === null && detectedId !== null,
  }
}

/** The block's text into its editor, in the editor's shape now; returns the text as the editor holds it. */
function writeFromBlock(el: HTMLDivElement, content: string): string {
  const focused = document.activeElement === el
  setEditorContent(el, content)
  // Written from the block, not typed: a typing run opened on the text
  // before starts from this one.
  const held = serializeEditorDOM(el)
  const blockId = el.dataset.blockId
  if (blockId) restartTextEdit(blockId, held)
  if (focused) setCursorAtEnd(el)
  return held
}
