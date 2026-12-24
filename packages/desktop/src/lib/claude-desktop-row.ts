// What Settings › Connections' row for Claude Desktop says and offers in each
// state (docs/plans/claude-desktop-setup.md, What the row says): its words,
// whether it is a warning (something to fix outside Aleph), and its buttons.
// The words follow docs/voice-and-words.md. They say that Set up changes
// Claude's own settings file and keeps the rest of it, that Claude has to be
// quit (closing its window isn't enough), and, for an entry gone, what may
// have taken it out, as a possibility.

import { MONTH_NAMES, formatDayLabel, type ClaudeDesktop } from '@aleph/shared'
import { FILE_MANAGER, SYSTEM_NAME, THIS_COMPUTER } from './platform.js'

export interface ClaudeDesktopRow {
  description: string
  /** Something to fix outside Aleph: the row's warning wash and icon. */
  warning: boolean
  /** The button that writes Aleph's entry, by its label; null when the row offers none. */
  setUp: string | null
  /** Show in Finder, for a file Aleph can't read or write. */
  show: boolean
  /** The icon button that takes Aleph out of Claude's settings. */
  remove: boolean
}

const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' })
const sameDay = (a: Date, b: Date): boolean => a.toDateString() === b.toDateString()

/** When Claude last called, in words: "at 14:05", "yesterday at 14:05", or the day as the Calendar names it. */
function lastCall(at: number, now: number): string {
  const when = new Date(at)
  const today = new Date(now)
  const yesterday = new Date(now)
  yesterday.setDate(today.getDate() - 1)
  const time = clock.format(when)
  if (sameDay(when, today)) return `at ${time}`
  if (sameDay(when, yesterday)) return `yesterday at ${time}`
  return `on ${formatDayLabel(when.getDate(), String(MONTH_NAMES[when.getMonth()]), when.getFullYear())} at ${time}`
}

const RESTART = 'Claude reads the file when it opens, so quit Claude and open it again afterwards.'
const UNREADABLE = {
  'not-json': 'Aleph can’t read Claude’s settings file because its text isn’t valid JSON, so Aleph leaves the file as it is until it’s fixed.',
  'not-settings':
    'Aleph can’t read Claude’s settings file because its settings aren’t in the form Claude writes, so Aleph leaves the file as it is until it’s fixed.',
  refused: `${SYSTEM_NAME} won’t let Aleph read Claude’s settings file, so Aleph leaves it as it is. Check the file’s permissions in ${FILE_MANAGER}.`,
} as const

const row = (description: string, more: Partial<Omit<ClaudeDesktopRow, 'description'>> = {}): ClaudeDesktopRow => ({
  description,
  warning: false,
  setUp: null,
  show: false,
  remove: false,
  ...more,
})

/** The row for the state Claude's file is in now. */
function stateRow(cd: ClaudeDesktop, now: number): ClaudeDesktopRow {
  const { state } = cd
  switch (state.kind) {
    case 'not-set-up':
      return row(`Adds Aleph to Claude’s own settings file and keeps everything else in the file as it was. ${RESTART}`, { setUp: 'Set up' })
    case 'set-up':
      return row('Aleph is in Claude’s settings. Claude hasn’t connected since Aleph opened.', { remove: true })
    case 'waiting':
      return row(
        'Aleph is in Claude’s settings, and Claude reads them when it opens. Quit Claude and open it again, since closing its window leaves Claude running with the settings it had.',
        { remove: true },
      )
    case 'connected':
      return row(`Claude is connected, and last reached Aleph ${lastCall(state.at, now)}.`, { remove: true })
    case 'out-of-date':
      return row('Claude’s settings for Aleph are out of date, because Aleph moved or its token changed. Update them, then quit Claude and open it again.', {
        setUp: 'Update',
        remove: true,
      })
    case 'taken-out':
      return row(
        `Aleph is no longer in Claude’s settings. Claude may have taken it out when it saved its own settings, or a policy on ${THIS_COMPUTER} may have removed it.`,
        { setUp: 'Set up again' },
      )
    case 'unreadable':
      return row(UNREADABLE[state.problem], { warning: true, show: true })
  }
}

/** What the row says and offers, a write that failed saying so in place of the state's words. */
export function claudeDesktopRow(cd: ClaudeDesktop, now: number): ClaudeDesktopRow {
  const base = stateRow(cd, now)
  if (cd.state.kind === 'unreadable' || cd.failed === null) return base
  if (cd.failed === 'busy')
    return {
      ...base,
      description: 'Aleph didn’t change Claude’s settings file because something else kept changing it at the same time. Try again in a moment.',
    }
  return {
    ...base,
    description: `${SYSTEM_NAME} didn’t let Aleph change Claude’s settings file, so the file is as it was. Check its permissions in ${FILE_MANAGER}.`,
    warning: true,
    show: true,
  }
}

/** Whether a state has an entry of this Aleph's in the file: the row stays for it while the MCP is off, so Remove stays too. */
export const hasEntry = (cd: ClaudeDesktop): boolean =>
  cd.state.kind === 'set-up' || cd.state.kind === 'waiting' || cd.state.kind === 'connected' || cd.state.kind === 'out-of-date'
