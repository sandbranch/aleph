import { fieldValueLabel, type ViewDetail } from '@aleph/shared'
import { contentToPlainText } from '../lib/render-links.js'

// What a list shows of each row besides its text (docs/plans/views.md,
// `:SHOW:`): the values of the fields its view shows, muted at the row's
// end, after its tags. A date reads as its cell does, a value that is a
// block by its text; a field's values are joined by commas, fields by a
// middle dot, each field's name in the tooltip.

/** A shown field's values as its cell shows them. */
function detailTexts(detail: ViewDetail): string[] {
  return detail.values
    .map((v) => fieldValueLabel(detail.type, detail.type === 'date' || detail.type === 'boolean' ? v : contentToPlainText(v), detail.dateShow))
    .filter((t) => t !== '')
}

export function RowDetails({ details, stacked = false }: { details: readonly ViewDetail[]; stacked?: boolean }) {
  const parts = details.map((d) => ({ name: d.name, text: detailTexts(d).join(', ') })).filter((p) => p.text !== '')
  if (parts.length === 0) return null
  // On a card (docs/plans/page-layouts.md): a field a line, its name muted before its values.
  if (stacked) {
    return (
      <dl className="row-details row-details--stacked">
        {parts.map((p) => (
          <div key={p.name} className="row-details-field">
            <dt>{p.name}</dt>
            <dd>{p.text}</dd>
          </div>
        ))}
      </dl>
    )
  }
  return (
    <span className="row-details" title={parts.map((p) => `${p.name}: ${p.text}`).join(' · ')}>
      {parts.map((p) => p.text).join(' · ')}
    </span>
  )
}
