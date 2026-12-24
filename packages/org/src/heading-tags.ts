import { present } from '@aleph/shared'

// `parse_heading_tags` — split supertags off the end of a heading.
//
// The tags are the heading's last word when it is a colon run (`:a:b:`)
// after whitespace, as Org reads them: one space is enough, which is what
// `org-set-tags` leaves on a long heading (docs/plans/emacs-org-file.md,
// decided 2026-10-08). A run with a space inside ("Note  :see this:") is
// content. Aleph writes two spaces, and a run after two is read as it always
// was (docs/plans/a1-org-spec/read-path.md R6).

// Rust's `char::is_alphanumeric` is Unicode-aware (`is_alphabetic ||
// is_numeric`), so `:reunião:` is a valid tag — three live headings in
// workspace.org depend on it. Note this is the OPPOSITE of slugify, which
// treats non-ASCII as a separator.
//
// `-` is read, though Org does not allow it, so the loader can find the tags
// Aleph wrote with one before 2026-09-27 and rename them to `_`
// (`org-sync/load.ts`, pass 3a). Aleph writes `_` since. `@`, `#` and `%`
// are Org's own (`:work:@home:`); a tag Emacs wrote with one used to be
// dropped on the next save (docs/plans/emacs-org-file.md).
const TAG_CHAR = /^[\p{Alphabetic}\p{Nd}\p{Nl}\p{No}_@#%-]+$/u

export function parseHeadingTags(text: string): { content: string; tags: string[] } {
  // Spaces after the tags go with them. The spaces left at the text's end are
  // the caller's to drop, after it has read the keyword (`readHeadingLine`).
  const trimmed = text.replace(/\s+$/u, '')
  const run = /[ \t](:[^\s]+:)$/u.exec(trimmed)
  if (run !== null) {
    const at = run.index
    const tokens = present(run[1]).slice(1, -1).split(':').filter(t => t.length > 0)
    if (trimmed.slice(at - 1, at + 1) === '  ') {
      // The writer's two spaces. Tokens failing the char filter are silently
      // dropped while the rest are kept, and the whole "  :…:" run is still
      // stripped from the content.
      const tags = tokens.filter(t => TAG_CHAR.test(t))
      if (tags.length > 0) {
        return { content: trimmed.slice(0, at - 1), tags }
      }
    } else if (tokens.length > 0 && tokens.every(t => TAG_CHAR.test(t))) {
      // One space (or a tab): Org's own rule, which takes a run only when
      // every tag in it is one, so "ratio :1.5:" stays text.
      return { content: trimmed.slice(0, at), tags: tokens }
    }
  }
  return { content: text, tags: [] }
}
