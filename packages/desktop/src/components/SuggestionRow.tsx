import { memo, type ReactNode } from 'react'
import type { AncestorEntry, ValueHolder } from '@aleph/shared'
import { matchRanges } from '@aleph/shared'
import { matchLineStart } from '../lib/match-line.js'
import { pathCrumbs } from '../lib/paths.js'
import { useShownText } from '../hooks/useShownText.js'
import { nodeIconMark } from './NodeIcon.js'
import { useNodeIcon } from '../contexts/NodeIconsContext.js'
import { TagChip } from './TagChip.js'

type ShownText = ReturnType<typeof useShownText>

function buildBreadcrumb(ancestors: AncestorEntry[], heldIn: ValueHolder | undefined, shown: ShownText): string {
  // The rule every path follows (`lib/paths.ts`): no Library, no Pinned. A
  // field's value with no place of its own names its node and its field.
  const labels =
    heldIn === undefined
      ? pathCrumbs(ancestors, { shown }).map((c) => c.label)
      : [...pathCrumbs(heldIn.path, { shown }).map((c) => c.label), heldIn.field]
  if (labels.length === 0) return ''
  const joined = labels.join(' › ')
  if (joined.length <= 60) return joined
  // Drop middle crumbs first — the rightmost (immediate parent) is the
  // most disambiguating signal and the leftmost gives the root context.
  if (labels.length >= 3) {
    const compact = `${String(labels[0])} › … › ${String(labels[labels.length - 1])}`
    if (compact.length <= 60) return compact
  }
  return joined.slice(0, 60) + '…'
}

interface SuggestionRowProps {
  title: string
  /** The node the title names, and its text when the row holds it: a formula in its sentence shows its value (#1641). */
  id?: string | undefined
  content?: string | undefined
  /** Beside the title in the faint ink: a node's main name, on a row of another of its names. */
  aside?: string | undefined
  tags?: string[] | undefined
  ancestors?: AncestorEntry[] | undefined
  /** A field's value with no place of its own: the node and the field that hold it, its path. */
  heldIn?: ValueHolder | undefined
  /**
   * What was searched for, marked by the search rule (S5,
   * docs/plans/s5-one-search.md): as much of each word as was typed, accents
   * and case aside ("Noe" in Noemi Sandoval, your answer of 2026-10-20), the
   * words typed found in order as one run (2026-10-15), a plural or a
   * respelling whole. A result found by meaning alone holds none.
   */
  highlight?: string | undefined
  /** The words a result found by a typo holds for the typed ones, marked whole. */
  near?: readonly string[] | undefined
  /** At the line's end in figures of one width: what a formula picker's row would bring (FX3). Left out when it repeats the title. */
  value?: string | undefined
  /** On the meta line in place of the path: what a formula picker's function or word does (FX3). */
  detail?: string | undefined
  /** What a screen reader says for `value`, when its text alone says too little (`…` while pending). */
  valueName?: string | undefined
}

/**
 * `title` with what `query` finds in it marked (`matchRanges`); a long title
 * whose match lies past the line's cut starts a few words before it, after
 * "…" (`matchLineStart`).
 */
function marked(title: string, query: string, near: readonly string[]): ReactNode {
  const ranges = matchRanges(title, query, near)
  if (ranges.length === 0) return title
  const from = matchLineStart(title, query, ranges)
  const out: ReactNode[] = from > 0 ? ['…'] : []
  let at = from
  for (const [start, end] of ranges) {
    if (end <= from) continue
    const begin = Math.max(start, from)
    if (begin > at) out.push(title.slice(at, begin))
    out.push(<mark key={begin} className="suggestion-row-hit">{title.slice(begin, end)}</mark>)
    at = end
  }
  if (at < title.length) out.push(title.slice(at))
  return out
}

/**
 * A suggestion's text, drawn again only when what it shows changed: a list
 * whose highlight moves, or that narrows to fewer rows, draws its rows'
 * buttons and keeps their text.
 */
export const SuggestionRow = memo(function SuggestionRow({ title: named, id, content, aside, tags = [], ancestors = [], heldIn, highlight, near = [], value, detail, valueName }: SuggestionRowProps) {
  const shown = useShownText()
  const icon = useNodeIcon(id)
  const title = id === undefined ? named : shown(id, named, content)
  const breadcrumb = detail ?? buildBreadcrumb(ancestors, heldIn, shown)
  const hasMeta = tags.length > 0 || breadcrumb.length > 0
  const titleLine = (
    <span className="suggestion-row-title">
      {nodeIconMark(icon)}
      {title ? (highlight ? marked(title, highlight, near) : title) : <em>Untitled</em>}
      {aside !== undefined && <span className="suggestion-row-aside">{aside}</span>}
    </span>
  )

  return (
    <span className="suggestion-row">
      {value === undefined || value === '' || value === title ? (
        titleLine
      ) : (
        <span className="suggestion-row-line">
          {titleLine}
          <span className="suggestion-row-value" {...(valueName === undefined ? {} : { role: 'img', 'aria-label': valueName })}>
            {value}
          </span>
        </span>
      )}
      {hasMeta && (
        <span className="suggestion-row-meta">
          {tags.length > 0 && (
            <span className="suggestion-row-tags">
              {tags.map((tag) => (
                <TagChip key={tag} tag={tag} readOnly />
              ))}
            </span>
          )}
          {breadcrumb && (
            <span className="suggestion-row-crumbs" title={detail === undefined ? breadcrumb : undefined}>
              {breadcrumb}
            </span>
          )}
        </span>
      )}
    </span>
  )
})
