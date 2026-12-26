import { useEffect, useState } from 'react'
import { acceleratorOf, isGlobalAction, type CaptureKeyStatus, present } from '@aleph/shared'
import { ACTION_GROUPS, formatKeys } from '../../lib/actions.js'
import { ACTION_CATALOG, catalogAction } from '../../lib/action-catalog.js'
import {
  bindKeys,
  defaultKeys,
  effectiveKeys,
  globalHolder,
  keysOf,
  resetKeymap,
  setRecordingKeys,
  useKeymap,
} from '../../lib/keymap.js'
import { captureKeyStatus } from '../../lib/ipc.js'
import { useFeatures } from '../../lib/features.js'
import { actionOff } from '../../lib/sections.js'
import { SettingsGroup, SettingsPage, SettingsRow } from './SettingsLayout.js'
import { Button } from '../buttons/Button.js'
import { SYSTEM_NAME, THIS_COMPUTER } from '../../lib/platform.js'

// Settings › Shortcuts (K2, docs/plans/custom-shortcuts.md): every action
// the palette offers, by group, with its keys. A press on the keys records
// new ones: the next chord with Cmd, Ctrl or Option (or a key like Tab or
// an arrow) is the action's; Backspace leaves it with none; Escape keeps
// what it had. Keys another action had move here, and the line under the
// list says so. Reset puts an action's default back, taking it from an
// action that has it since; Reset all puts back every one.
// Settings' own key belongs to the app menu, which takes it first.
// Quick capture's keys work in every app (W2): they need Cmd, Ctrl or
// Option, or are an F key, and its row says when macOS or another app holds
// them. They are this Mac's, and every other action's keys the workspace's
// (docs/plans/v2-self-contained-workspace.md): an action can't take keys
// quick capture holds, the line under the list naming it, and Reset all
// leaves quick capture's alone. An action whose keys it holds, set on
// another Mac, says so on its row.

/** The groups with actions keys can be given to: Settings' (`lib/settings-catalog.ts`) take none. */
const GROUPS = ACTION_GROUPS.filter((g) => ACTION_CATALOG.some((a) => a.group === g))
const nameOf = (id: string) => catalogAction(id)?.name ?? id
/** The line that says `keys` left the action `took`, or null when they left none. */
const tookFrom = (keys: string | undefined, took: string | null) =>
  keys === undefined || took === null ? null : `${formatKeys(keys)} belonged to ${nameOf(took)}, which has no keys now.`

/** The modifiers a key that works in every app needs, as this system writes them: "⌘, ⌃ or ⌥" on the Mac, "Ctrl or Alt" elsewhere. */
const GLOBAL_MODIFIERS = (() => {
  const names = [...new Set(['Mod', 'Ctrl', 'Alt'].map(formatKeys))]
  return `${names.slice(0, -1).join(', ')} or ${String(names[names.length - 1])}`
})()

export function ShortcutsSection() {
  const keymap = useKeymap()
  // A section off on this computer has no actions here, and the Go to keys
  // close up over the rest (Settings › Features).
  const features = useFeatures()
  const [recordingId, setRecordingId] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const changed = Object.keys(keymap).some((id) => !isGlobalAction(id))
  // The global key as the main process holds it, read again after a change:
  // it takes the keymap first, since it takes calls in order.
  const [globalStatus, setGlobalStatus] = useState<CaptureKeyStatus | null>(null)
  useEffect(() => {
    let live = true
    void captureKeyStatus().then((s) => {
      if (live) setGlobalStatus(s)
    })
    return () => {
      live = false
    }
  }, [keymap])

  useEffect(() => {
    if (recordingId === null) return
    setRecordingKeys(true)
    function onKeyDown(e: KeyboardEvent) {
      e.preventDefault()
      e.stopImmediatePropagation()
      const id = present(recordingId)
      const bare = !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey
      if (e.key === 'Escape' && bare) {
        setRecordingId(null)
        return
      }
      if ((e.key === 'Backspace' || e.key === 'Delete') && bare) {
        bindKeys(id, null)
        setNotice(null)
        setRecordingId(null)
        return
      }
      const keys = keysOf(e)
      if (keys === null) return
      if (isGlobalAction(id) && acceleratorOf(keys) === null) {
        setNotice(`${nameOf(id)} works in every app, so its keys need ${GLOBAL_MODIFIERS}. An F key alone works too.`)
        return
      }
      const holder = isGlobalAction(id) ? null : globalHolder(keys)
      if (holder !== null) {
        setNotice(`${formatKeys(keys)} belongs to ${nameOf(holder)}, which works in every app. ${nameOf(id)} keeps its keys.`)
        return
      }
      setNotice(tookFrom(keys, bindKeys(id, keys)))
      setRecordingId(null)
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      setRecordingKeys(false)
    }
  }, [recordingId])

  return (
    <SettingsPage
      lead={
        notice !== null ? (
          <span className="shortcut-notice">{notice}</span>
        ) : (
          `Click an action’s keys, then type new ones. Press ${formatKeys('Backspace')} to leave it with none, or ${formatKeys('Escape')} to keep the ones it had.`
        )
      }
    >
      {GROUPS.map((group, i) => (
        <SettingsGroup
          key={group}
          title={group}
          actions={
            changed && i === GROUPS.length - 1 ? (
              <Button onClick={() => { resetKeymap(); setNotice(null) }}>
                Reset all
              </Button>
            ) : undefined
          }
        >
          {ACTION_CATALOG.filter((a) => a.group === group && !actionOff(a.id, features)).map((a) => {
            const own = Object.hasOwn(keymap, a.id)
            const keys = effectiveKeys(a.id)
            const recording = recordingId === a.id
            const global = isGlobalAction(a.id)
            const unheld = global && keys !== undefined && globalStatus !== null && globalStatus.keys === keys && !globalStatus.registered
            const heldBy = !global && keys !== undefined ? globalHolder(keys) : null
            return (
              <SettingsRow
                key={a.id}
                label={a.name}
                description={
                  unheld ? (
                    <span className="shortcut-unheld">{SYSTEM_NAME} or another app already uses these keys. Click them to choose others.</span>
                  ) : heldBy !== null ? (
                    <span className="shortcut-unheld">{nameOf(heldBy)} uses these keys on {THIS_COMPUTER}. Click them to choose others.</span>
                  ) : undefined
                }
              >
                {own && (
                  <Button variant="ghost" onClick={() => { setNotice(tookFrom(defaultKeys(a.id), bindKeys(a.id, undefined))) }}>
                    Reset
                  </Button>
                )}
                <Button
                  className={`shortcut-keys${keys === undefined && !recording ? ' is-none' : ''}`}
                  pressed={recording}
                  aria-label={`${a.name} keys`}
                  disabled={a.fixed === true}
                  title={a.fixed === true ? 'The app menu sets these keys, so they can’t change.' : 'Record keys'}
                  onClick={() => { setRecordingId(recording ? null : a.id) }}
                >
                  {recording ? 'Type the keys…' : keys !== undefined ? formatKeys(keys) : 'None'}
                </Button>
              </SettingsRow>
            )
          })}
        </SettingsGroup>
      ))}
    </SettingsPage>
  )
}
