// The toast the Trash's Restore shows when it put back links a Delete
// everywhere made plain (docs/plans/restore-puts-links-back.md, section 5):
// how many came back, and how many changed since and stay as text. Mentions
// and values count together as links.

const n = (count: number): string => count.toLocaleString('en')
const links = (count: number): string => `${n(count)} ${count === 1 ? 'link' : 'links'}`

/** The toast's text for a Restore that put `back` of `total` links back. */
export function relinkedText({ back, total }: { back: number; total: number }): string {
  const left = total - back
  if (left === 0) return `${links(back)} put back`
  if (back === 0) return `${links(left)} changed since and ${left === 1 ? 'stays' : 'stay'} as text`
  return `${n(back)} of ${links(total)} put back. ${n(left)} changed since and ${left === 1 ? 'stays' : 'stay'} as text.`
}
