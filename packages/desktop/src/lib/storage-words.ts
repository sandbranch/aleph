// Settings › Storage's words (A3, docs/plans/attachments.md): the Unused
// row's line and the clean-up's dialog, a whole sentence per case, so each
// reads, and translates, as one piece (docs/plans/copy-rewrite.md). The
// clean-up moves files to the system's trash, named so it reads apart from
// Aleph's own Trash, which holds nodes (`FILES_TRASH`).

import type { AssetCleanupHold } from '@aleph/shared'
import { FILE_MANAGER, FILES_TRASH, SYSTEM_NAME } from './platform.js'

/** The system's names a line takes: macOS, Finder and Finder's Trash on the Mac. */
export interface SystemWords {
  system: string
  fileManager: string
  trash: string
}

const HERE: SystemWords = { system: SYSTEM_NAME, fileManager: FILE_MANAGER, trash: FILES_TRASH }

const count = (n: number) => n.toLocaleString('en')

/** "1 file", "1,200 files". */
export const files = (n: number): string => (n === 1 ? '1 file' : `${count(n)} files`)

/** "5 B", "12 KB", "1.2 MB". */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/** Said when the clean-up's call failed whole, before it could say what it moved. */
const CLEAN_UP_FAILED = 'The clean-up didn’t finish. Try again.'

/** What the last clean-up did. */
export interface CleanedUp {
  /** Unused files the system kept Aleph from moving, still there. */
  refused: number
  moved: number
  /** The call failed whole. */
  failed: boolean
}

/** The sentence for the files the system kept Aleph from moving. */
function refusedLine(refused: number, unused: number, w: SystemWords): string {
  const all = refused === unused
  if (all) {
    return refused === 1
      ? `${w.system} didn’t let Aleph move it. You can move it in ${w.fileManager}.`
      : `${w.system} didn’t let Aleph move them. You can move them in ${w.fileManager}.`
  }
  return refused === 1
    ? `${w.system} didn’t let Aleph move one of them. You can move it in ${w.fileManager}.`
    : `${w.system} didn’t let Aleph move ${count(refused)} of them. You can move those in ${w.fileManager}.`
}

/** The sentence for the files moved, "the other" ones when some were refused. */
function movedLine(moved: number, refused: number, w: SystemWords): string {
  if (refused > 0) {
    return moved === 1 ? `Aleph moved the other file to ${w.trash}.` : `Aleph moved the other ${count(moved)} files to ${w.trash}.`
  }
  return moved === 1 ? `Aleph moved 1 file to ${w.trash}.` : `Aleph moved ${count(moved)} files to ${w.trash}.`
}

/** What the last clean-up did, in sentences: the files the system kept, right after the count that holds them, then the ones moved. */
function outcome(done: CleanedUp, unused: number, w: SystemWords): string[] {
  const out: string[] = []
  const { refused, moved } = done
  if (refused > 0) out.push(refusedLine(refused, unused, w))
  if (moved > 0) out.push(movedLine(moved, refused, w))
  if (done.failed) out.push(CLEAN_UP_FAILED)
  return out
}

/** What the Unused row says while Clean up is held: another computer writes the files, this one is catching up (backlog #1353), or another's edits can't reach it yet (#1952). */
const HELD_LINE: Record<AssetCleanupHold, string> = {
  'not-writer': 'Another computer looks after these files. Clean up from there.',
  'not-in-step': 'This computer is still catching up with your others. Clean up waits until it has.',
  'other-apart': 'Another of your computers may have changes that haven’t reached this one. Open Aleph on it, and Clean up will wait until they arrive.',
}

/** Why Clean up is held, from the stats still being counted (null) or counted. */
export const heldOf = (stats: { held: AssetCleanupHold | null } | null): AssetCleanupHold | null => stats?.held ?? null

/** The Unused row's line. */
export function unusedLine(
  state: {
    /** The files being moved while a clean-up runs, or null. */
    moving: number | null
    /** The unused files, or null while they are counted. */
    unused: ReadonlyArray<{ bytes: number }> | null
    /** What the last clean-up did, or null before one. */
    cleaned: CleanedUp | null
    /** Why Clean up is held on this computer, or null (a hold lists no unused file). */
    held?: AssetCleanupHold | null
  },
  w: SystemWords = HERE,
): string {
  if (state.moving !== null) return `Moving ${files(state.moving)} to ${w.trash}…`
  if (state.unused === null) return 'Counting…'
  if (state.held != null) return HELD_LINE[state.held]
  const done = state.cleaned === null ? [] : outcome(state.cleaned, state.unused.length, w)
  if (state.unused.length === 0) return done.length > 0 ? done.join(' ') : 'Every file here is linked from a node.'
  const bytes = formatBytes(state.unused.reduce((sum, u) => sum + u.bytes, 0))
  const head =
    state.unused.length === 1
      ? `1 file (${bytes}) isn’t linked from any node.`
      : `${count(state.unused.length)} files (${bytes}) aren’t linked from any node.`
  return [head, ...done].join(' ')
}

/** The clean-up dialog's title: the action as a question, or the ask while no file is ticked. */
export function cleanUpTitle(n: number, w: SystemWords = HERE): string {
  if (n === 0) return `Choose the files to move to ${w.trash}`
  return n === 1 ? `Move 1 unused file to ${w.trash}?` : `Move ${count(n)} unused files to ${w.trash}?`
}

/** The clean-up dialog's body: what moves, and what Undo can't bring back. */
export function cleanUpBody(n: number, bytes: number, w: SystemWords = HERE): string {
  if (n === 0) return 'Tick each file you want to move.'
  return n === 1
    ? `No node links to this file (${formatBytes(bytes)}). Undo can’t bring it back. It waits in ${w.trash} until you empty it.`
    : `No node links to these ${count(n)} files (${formatBytes(bytes)}). Undo can’t bring them back. They wait in ${w.trash} until you empty it.`
}

/** The list's count of ticked files. */
export const selectedLine = (ticked: number, total: number): string => `${count(ticked)} of ${count(total)} selected`

/** A tick box's name for a screen reader: the file it moves. */
export const moveFileLabel = (name: string): string => `Move ${name}`

export const SELECT_ALL = 'Select all'
export const CLEAR_SELECTION = 'Clear selection'
