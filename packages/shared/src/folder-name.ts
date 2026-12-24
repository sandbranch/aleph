// The folder a workspace's name makes (#1694, docs/plans/rename-the-folder.md):
// the name as a folder can hold it on every system, by the strictest one's
// rules (Windows'), so the folder syncs everywhere. The workspace keeps the
// name as it was typed; only the folder takes this form.

/** The bytes a folder's name may take: under the 255 most systems allow, leaving room for what a sync service adds (`.icloud`, ` 2`). */
const MOST_BYTES = 200

/** Windows' device names, which no file or folder may carry, with or without an extension. */
const DEVICE_NAME = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/iu

/** The characters Windows refuses in a name; the control characters are refused too (`refused`). */
const REFUSED = '<>:"/\\|?*'

/** Whether a folder's name can't hold `ch`: one Windows refuses, or a control character. */
const refused = (ch: string): boolean => REFUSED.includes(ch) || (ch.codePointAt(0) ?? 0) < 0x20 || ch === '\u007f'

const byteLength = (text: string): number => new TextEncoder().encode(text).length

/** `text` cut to `MOST_BYTES` bytes at a grapheme's edge, so no emoji or accent is split. */
function cutToBytes(text: string): string {
  if (byteLength(text) <= MOST_BYTES) return text
  let kept = ''
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)) {
    if (byteLength(kept + segment) > MOST_BYTES) break
    kept += segment
  }
  return kept
}

/**
 * The folder name for a workspace named `name`: each character a folder can't
 * hold becomes a dash, the name in Unicode's composed form (a Mac's folder may
 * come back decomposed from a sync), dots and spaces trimmed from both ends (a
 * leading dot hides the folder, Windows refuses a trailing one), a device name
 * such as `CON` given a dash after it, and the length cut to what systems
 * allow. Null when nothing is left of it, which leaves the folder as it is.
 */
export function folderNameFor(name: string): string | null {
  const trimmed = (text: string): string => text.replace(/^[\s.]+|[\s.]+$/gu, '')
  let folder = cutToBytes(trimmed(name.normalize('NFC').replace(/[\s\S]/gu, (ch) => (refused(ch) ? '-' : ch))))
  folder = trimmed(folder)
  // Nothing but marks the replacements left: no name at all.
  if (/^[-\s.]*$/u.test(folder)) return null
  const stem = folder.split('.')[0] ?? folder
  if (DEVICE_NAME.test(stem.trim())) folder = `${stem}-${folder.slice(stem.length)}`
  return folder
}
