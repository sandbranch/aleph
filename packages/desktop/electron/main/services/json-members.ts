// Edits to a JSON file's text that leave every byte outside the edit as it
// was (docs/plans/claude-desktop-setup.md, Writing): another app's settings
// file, changed in one member, keeps its order, its indentation and its line
// ends. The caller has checked the text with JSON.parse first, so the
// scanner skips what it doesn't edit without checking it again.

/** A member of an object in the text: its key, and where its key and value start and end. */
export interface Member {
  key: string
  /** The key's opening quote. */
  start: number
  /** Just after the key's closing quote. */
  keyEnd: number
  valueStart: number
  /** Just after the value. */
  end: number
}

/** An object in the text: its braces, and its members in order. */
export interface ObjectSpan {
  open: number
  close: number
  members: Member[]
}

const SPACE = /[ \t\r\n]/
const VALUE_STOP = /[ \t\r\n,}\]]/

function skipSpace(text: string, at: number): number {
  let i = at
  while (i < text.length && SPACE.test(text.charAt(i))) i++
  return i
}

/** Just after the string whose opening quote is at `at`. */
function stringEnd(text: string, at: number): number {
  let i = at + 1
  while (i < text.length) {
    const c = text.charAt(i)
    if (c === '"') return i + 1
    i += c === '\\' ? 2 : 1
  }
  return i
}

/** Just after the object or array whose bracket is at `at`. */
function nestEnd(text: string, at: number): number {
  let depth = 0
  let i = at
  while (i < text.length) {
    const c = text.charAt(i)
    if (c === '"') {
      i = stringEnd(text, i)
      continue
    }
    if (c === '{' || c === '[') depth++
    if ((c === '}' || c === ']') && --depth === 0) return i + 1
    i++
  }
  return i
}

/** Just after the value that starts at `at`. */
function valueEnd(text: string, at: number): number {
  const c = text.charAt(at)
  if (c === '"') return stringEnd(text, at)
  if (c === '{' || c === '[') return nestEnd(text, at)
  let i = at
  while (i < text.length && !VALUE_STOP.test(text.charAt(i))) i++
  return i
}

/** The object whose `{` is at `open`. */
export function objectAt(text: string, open: number): ObjectSpan {
  const members: Member[] = []
  let i = skipSpace(text, open + 1)
  while (text.charAt(i) === '"') {
    const keyEnd = stringEnd(text, i)
    // The colon, and the space on each side of it.
    const valueStart = skipSpace(text, skipSpace(text, keyEnd) + 1)
    const end = valueEnd(text, valueStart)
    members.push({ key: JSON.parse(text.slice(i, keyEnd)) as string, start: i, keyEnd, valueStart, end })
    i = skipSpace(text, end)
    if (text.charAt(i) === ',') i = skipSpace(text, i + 1)
  }
  return { open, close: i, members }
}

/** The text's top-level object, after a byte-order mark if it has one; null when the text holds none. */
export function topObject(text: string): ObjectSpan | null {
  const open = skipSpace(text, text.startsWith('\uFEFF') ? 1 : 0)
  return text.charAt(open) === '{' ? objectAt(text, open) : null
}

/** Where the member named `key` is among `object`'s: the last of that name, the one JSON.parse keeps; -1 for none. */
export function memberIndex(object: ObjectSpan, key: string): number {
  for (let i = object.members.length - 1; i >= 0; i--) if (object.members[i]?.key === key) return i
  return -1
}

/** The member named `key`, as `memberIndex` finds it. */
export const memberOf = (object: ObjectSpan, key: string): Member | undefined => object.members[memberIndex(object, key)]

/** The indentation the file lays out in: null for a file on one line, else its first indented line's, or two spaces. */
function indentOf(text: string): string | null {
  if (!text.trim().includes('\n')) return null
  return /\n([ \t]+)\S/.exec(text)?.[1] ?? '  '
}

const lineEndOf = (text: string): string => (text.includes('\r\n') ? '\r\n' : '\n')

/** The space at the start of the line that holds `at`. */
function lineIndent(text: string, at: number): string {
  const lineStart = text.lastIndexOf('\n', at - 1) + 1
  return /^[ \t]*/.exec(text.slice(lineStart))?.[0] ?? ''
}

/** `value` as JSON laid out as the file lays out its own, each line after its first starting at `indent`. */
function laidOut(value: unknown, text: string, indent: string): string {
  const unit = indentOf(text)
  if (unit === null) return JSON.stringify(value)
  return JSON.stringify(value, null, unit)
    .split('\n')
    .join(lineEndOf(text) + indent)
}

/** The text with `member`'s value replaced by `value`, laid out from the member's line. */
export function replaceValue(text: string, member: Member, value: unknown): string {
  return text.slice(0, member.valueStart) + laidOut(value, text, lineIndent(text, member.start)) + text.slice(member.end)
}

/** The text with a member `key` added at the end of `object`, spaced as the member before it is. */
export function insertMember(text: string, object: ObjectSpan, key: string, value: unknown): string {
  const last = object.members.at(-1)
  if (last !== undefined) {
    const lead = /[ \t\r\n]*$/.exec(text.slice(0, last.start))?.[0] ?? ''
    const colon = text.slice(last.keyEnd, last.valueStart)
    const added = `,${lead}${JSON.stringify(key)}${colon}${laidOut(value, text, lineIndent(text, last.start))}`
    return text.slice(0, last.end) + added + text.slice(last.end)
  }
  // An empty object: on one line, the member inside the braces; laid out, the
  // member on a line of its own, one step in from the line of the brace.
  const unit = indentOf(text)
  if (unit === null) return `${text.slice(0, object.open + 1)}${JSON.stringify(key)}:${JSON.stringify(value)}${text.slice(object.close)}`
  const eol = lineEndOf(text)
  const outer = lineIndent(text, object.open)
  const inner = outer + unit
  return `${text.slice(0, object.open + 1)}${eol}${inner}${JSON.stringify(key)}: ${laidOut(value, text, inner)}${eol}${outer}${text.slice(object.close)}`
}

/** The text without `object`'s member at `index`, and the comma and space that joined it to the one before or after. */
export function removeMember(text: string, object: ObjectSpan, index: number): string {
  const member = object.members[index]
  if (member === undefined) return text
  const before = object.members[index - 1]
  if (before !== undefined) return text.slice(0, before.end) + text.slice(member.end)
  const after = object.members[index + 1]
  if (after !== undefined) return text.slice(0, member.start) + text.slice(after.start)
  return text.slice(0, object.open + 1) + text.slice(object.close)
}
