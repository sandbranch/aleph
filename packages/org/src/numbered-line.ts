// The drawer line of a numbered list (docs/plans/numbered-rows.md):
// `:NUMBERED: t` among the view's lines, nothing when off.

/** The line for a view's drawer values, or nothing. */
export function numberedLines(view: object): string[] {
  const { numbered } = view as { numbered?: string | null }
  return numbered == null ? [] : [`:NUMBERED: ${numbered}\n`]
}
