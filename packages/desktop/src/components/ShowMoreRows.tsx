import { useRef } from 'react'
import { useRowStop } from '../contexts/RowsModelContext.js'
import { Button } from './buttons/Button.js'

// A long list open inside a row shows its first rows, and this at its end
// (EA10, docs/plans/ea10-long-lists-by-window.md, §5, your answer of
// 2026-10-27): a press reads the next ones, which appear under the last in
// place with no motion (motion rule 2), until VZ3 gives such a list a window
// of its own. References' "Show more…" button, at the rows' indent; its
// hover tints at once (motion rule 6). A stop for the arrows, pressed by
// Enter or Space as any button is.

export function ShowMoreRows({ stopKey, count, onShow, label }: { stopKey: string; count: number; onShow: () => void; label?: string | undefined }) {
  const ref = useRef<HTMLButtonElement>(null)
  useRowStop(stopKey, ref)
  return (
    <Button variant="text" ref={ref} className="references-load-more outline-show-more" data-row-stop onClick={onShow}>
      {label ?? `Show ${count.toLocaleString('en')} more`}
    </Button>
  )
}
