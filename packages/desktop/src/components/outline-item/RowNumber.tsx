import { useLayoutEffect, useRef } from 'react'
import { useRowNumber } from '../../contexts/RowNumberContext.js'

/**
 * A row's number in a numbered list (docs/plans/numbered-rows.md): between
 * its bullet and its text, a decoration of the row (rule §10), outside its
 * editor, so it is never selected or copied with the text. What stands under
 * the text starts past it: the row is told the column's width.
 */
export function RowNumber({ placementId }: { placementId: string | undefined }) {
  const number = useRowNumber(placementId)
  const ref = useRef<HTMLSpanElement>(null)
  const shown = number !== null
  useLayoutEffect(() => {
    const el = ref.current
    const row = el?.parentElement
    if (el === null || row === null || row === undefined) return
    const observer = new ResizeObserver(([entry]) => {
      const size = entry?.borderBoxSize[0]?.inlineSize
      if (size !== undefined) row.style.setProperty('--row-number-width', `${size}px`)
    })
    observer.observe(el)
    return () => {
      observer.disconnect()
      row.style.removeProperty('--row-number-width')
    }
  }, [shown])
  if (number === null) return null
  return (
    <span ref={ref} className="row-number" style={{ width: `${number.width}ch` }}>
      {number.text}
    </span>
  )
}
