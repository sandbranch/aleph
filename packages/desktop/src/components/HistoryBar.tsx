import { useRef, useState } from 'react'
import { DAY_NAMES, MONTH_NAMES, type NodeVersion, nowDate } from '@aleph/shared'
import { useHistory } from '../contexts/HistoryContext.js'
import { ContextMenu } from './ContextMenu.js'
import { Button } from './buttons/Button.js'
import { versionLine } from '../lib/version-line.js'

// A node's history (H2, docs/plans/history.md): the bar above a page shown as
// it was, a decoration on the hoisted view (rule §10), as the trail bar is.
// Older and Newer step through the node's versions; the version's date opens
// the list of every one, by day; Restore writes the page back, inside
// itself; Close returns to today. The buttons are the `.btn` primitive.

function dayOf(ms: number): string {
  const d = new Date(ms)
  const today = nowDate()
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1)
  const same = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
  if (same(d, today)) return 'Today'
  if (same(d, yesterday)) return 'Yesterday'
  const year = d.getFullYear() === today.getFullYear() ? '' : ` ${d.getFullYear()}`
  return `${String(DAY_NAMES[d.getDay()])}, ${d.getDate()} ${String(MONTH_NAMES[d.getMonth()])}${year}`
}

const timeOf = (ms: number) => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })

export function HistoryBar() {
  const { state, show, restore, close } = useHistory()
  const whenRef = useRef<HTMLButtonElement>(null)
  const [list, setList] = useState(false)
  const [busy, setBusy] = useState(false)
  if (state === null) return null
  const { versions, index, opened } = state
  const version = versions[index]
  const run = (fn: () => Promise<void>) => {
    if (busy) return
    setBusy(true)
    void fn().finally(() => { setBusy(false) })
  }

  // The list, newest first, under day headings.
  const days: Array<{ day: string; entries: Array<{ v: NodeVersion; i: number }> }> = []
  versions.forEach((v, i) => {
    const day = dayOf(v.at)
    const last = days[days.length - 1]
    if (last?.day === day) last.entries.push({ v, i })
    else days.push({ day, entries: [{ v, i }] })
  })

  return (
    <nav className="history-bar" aria-label="History">
      <Button
        disabled={busy || index >= versions.length - 1}
        onClick={() => { run(() => show(index + 1)) }}
      >
        Older
      </Button>
      {version === undefined ? (
        <span className="history-bar-when">No versions yet</span>
      ) : (
        <Button
          variant="text"
          ref={whenRef}
          className="history-bar-when"
          title="Every version"
          onClick={() => { setList(true) }}
        >
          <span className="history-bar-date">
            {dayOf(version.at)}, {timeOf(version.at)}
          </span>
          <span className="history-bar-detail">{versionLine(version)}</span>
        </Button>
      )}
      <Button disabled={busy || index === 0} onClick={() => { run(() => show(index - 1)) }}>
        Newer
      </Button>
      <span className="history-bar-spacer" />
      {opened !== null && !opened.exists && <span className="history-bar-note">Not in this version</span>}
      <Button
        disabled={busy || !opened?.exists}
        title="Put the page back as it was in this version. Nodes added since stay."
        onClick={() => { run(restore) }}
      >
        Restore
      </Button>
      <Button disabled={busy} onClick={() => { run(close) }}>
        Close
      </Button>
      {list && (
        <ContextMenu onClose={() => { setList(false) }} anchorRef={whenRef} className="app-menu history-menu">
          <div role="menu">
            {days.map(({ day, entries }) => (
              <div key={day} role="group" aria-label={day}>
                <div className="app-menu-label">{day}</div>
                {entries.map(({ v, i }) => (
                  <button
                    key={v.commit}
                    type="button"
                    role="menuitem"
                    className={`app-menu-item${i === index ? ' is-selected' : ''}`}
                    onClick={() => {
                      setList(false)
                      run(() => show(i))
                    }}
                  >
                    <span className="history-menu-time">{timeOf(v.at)}</span>
                    <span className="history-menu-detail">{versionLine(v)}</span>
                  </button>
                ))}
              </div>
            ))}
          </div>
        </ContextMenu>
      )}
    </nav>
  )
}
