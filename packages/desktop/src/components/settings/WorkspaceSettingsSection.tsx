import { useEffect, useRef, useState } from 'react'
import { folderNameFor, numbersFor, workspaceName, type NumbersSettings } from '@aleph/shared'
import { useWorkspaceDevices } from '../../hooks/useWorkspaceDevices.js'
import { deviceLine } from '../../lib/device-line.js'
import { YOUR_COMPUTER } from '../../lib/platform.js'
import { useWorkspaceSettings } from '../../hooks/useWorkspaceSettings.js'
import { getWorkspaceStatus, renameWorkspace } from '../../lib/ipc.js'
import { renameNotice } from '../../lib/rename-words.js'
import { heldEmojiSet, loadEmojiSet } from '../../lib/emoji-source.js'
import { rememberEmoji, untoned, type EmojiSet } from '../../lib/emoji-panel.js'
import { EmojiPanel } from './EmojiPanel.js'
import { Button } from '../buttons/Button.js'
import { RemoveButton } from '../buttons/RemoveButton.js'
import { SettingsFold, SettingsGroup, SettingsPage, SettingsRow } from './SettingsLayout.js'
import { SemanticIndexGroup } from './SemanticIndexGroup.js'
import { SETTINGS } from '../../lib/settings-catalog.js'
import { TextInput } from '../buttons/TextInput.js'
import { SegmentedControl } from '../buttons/SegmentedControl.js'
import { usePutTipsBack } from '../../hooks/usePutTipsBack.js'

// Settings › Workspace (docs/plans/workspace-settings.md): the workspace's
// own name and emoji, kept in `.aleph/settings.json` in its folder and
// carried with it. The name shows in the switcher, the recent workspaces and
// the window's title, and a name typed here renames the workspace's folder to
// match (#1694, docs/plans/rename-the-folder.md): the window starts over on
// the same page, or a line under the row says why the folder kept its name.
// The emoji comes from Aleph's own panel (docs/plans/emoji-panel.md).

/**
 * The devices that share the workspace (EA13c, docs/plans/ea13-devices-in-sync.md,
 * What you see, question 7): a row a device, read-only, this computer
 * first. Each row's text changes in place as its device's file does, with
 * no motion.
 */
function DevicesGroup() {
  const read = useWorkspaceDevices()
  if (read === null) return null
  return (
    <SettingsGroup title="Devices" note="The computers and phones that share this workspace through its synced folder.">
      {read.list.devices.map((d) => (
        <SettingsRow key={d.id} label={d.name} description={deviceLine(d, read.list.thisComputer, read.now)} />
      ))}
    </SettingsGroup>
  )
}

/**
 * The marks numbers and formulas are read and shown with (FX2, docs/plans/fx2-formula-rows.md
 * 2.8). The separator's choice shows with a point mark only: a comma mark
 * leaves `;` the one choice. It grows in and out as the mark changes
 * (`SettingsFold`, motion rule 2: a disclosure). A group of rows the open
 * records, as the zone is: it waits for the numbers to be recorded.
 */
function NumbersGroup({ numbers, update }: { numbers: NumbersSettings | null; update: (patch: { numbers: NumbersSettings }) => Promise<void> }) {
  if (numbers === null) return null
  return (
    <SettingsGroup title="Numbers">
      <SettingsRow
        label={SETTINGS.decimalMark.label}
        setting={SETTINGS.decimalMark.id}
        description="How numbers in your nodes and formulas are read and shown."
      >
        <SegmentedControl
          segments={SETTINGS.decimalMark.steps}
          value={numbers.decimalMark}
          onChange={(mark) => {
            void update({ numbers: numbersFor(mark, numbers.separator) })
          }}
          label={SETTINGS.decimalMark.label}
        />
      </SettingsRow>
      <SettingsFold open={numbers.decimalMark === '.'}>
        <SettingsRow
          label={SETTINGS.separator.label}
          setting={SETTINGS.separator.id}
          description="What you type between a function’s values: SUM(1, 2) or SUM(1; 2). Formulas are kept with ; in the files."
        >
          <SegmentedControl
            segments={SETTINGS.separator.steps}
            value={numbers.separator}
            onChange={(separator) => {
              void update({ numbers: numbersFor('.', separator) })
            }}
            label={SETTINGS.separator.label}
          />
        </SettingsRow>
      </SettingsFold>
    </SettingsGroup>
  )
}

/**
 * The tips Aleph ships with, put back in the Notebook under one row
 * (#72, docs/plans/tips-again.md). The press closes Settings and opens the
 * row's page; ⌘Z takes it back. Its words wait for the copy pass
 * (docs/copy-audit.md).
 */
function TipsGroup({ onClose }: { onClose: () => void }) {
  const { state, putBack } = usePutTipsBack('Tips', onClose)
  return (
    <SettingsGroup title="Tips">
      <SettingsRow label="Tips" description={state === 'failed' ? 'The tips couldn’t be put back.' : 'Puts the tips Aleph ships with back in the Notebook.'}>
        <Button disabled={state === 'working'} onClick={() => void putBack()}>
          Put back
        </Button>
      </SettingsRow>
    </SettingsGroup>
  )
}

export function WorkspaceSettingsSection({ onClose }: { onClose: () => void }) {
  const { settings, update } = useWorkspaceSettings()
  const [folder, setFolder] = useState('')
  const [draft, setDraft] = useState(settings.name ?? '')
  const emojiButton = useRef<HTMLButtonElement>(null)
  // The panel's emoji, read as the page opens so a click finds them.
  const [emoji, setEmoji] = useState<EmojiSet | null>(heldEmojiSet)
  const [picking, setPicking] = useState(false)
  // Why the last name typed left the folder as it was (`lib/rename-words.ts`); null once the name changes again.
  const [notice, setNotice] = useState<{ words: string; taken: boolean } | null>(null)

  useEffect(() => {
    void getWorkspaceStatus().then((s) => {
      const place = s.dir ?? s.path
      setFolder(place === null ? '' : workspaceName(place))
    })
  }, [])
  useEffect(() => {
    setDraft(settings.name ?? '')
  }, [settings.name])
  useEffect(() => {
    let live = true
    void loadEmojiSet().then((set) => {
      if (live) setEmoji(set)
    })
    return () => {
      live = false
    }
  }, [])

  // A name typed renames the folder with it. Enter on a name whose folder another folder blocked asks again, once the other is moved away.
  const commitName = (again = false) => {
    const name = draft.trim()
    if (name === (settings.name ?? '') && !(again && notice?.taken === true)) return
    const wanted = name === '' ? null : name
    setNotice(null)
    void renameWorkspace(wanted).then(async (result) => {
      if (result === null) {
        await update({ name: wanted })
        return
      }
      const words = renameNotice(result, wanted === null ? null : folderNameFor(wanted), folder)
      setNotice(words === null ? null : { words, taken: result.why === 'taken' })
    })
  }
  return (
    <SettingsPage>
      <SettingsGroup title="Name and emoji">
        {/* One row, the emoji first, as the switcher shows them (your Inbox,
            2026-10-20); its remove button inside its box, as a search
            field holds its clear button (your Inbox, 2026-10-28). */}
        <SettingsRow
          label={SETTINGS.workspaceName.label}
          setting={SETTINGS.workspaceName.id}
          description={
            <>
              The emoji and the name show in the workspace menu and the list of recent workspaces, and the name in the window’s title. A new name renames the
              workspace’s folder to match, so a script, a backup or Emacs that points at the old path needs the new one.
              {notice !== null && (
                <span className="workspace-rename-notice" role="status">
                  {notice.words}
                </span>
              )}
            </>
          }
        >
          <span className="settings-workspace-emoji-box">
            <Button
              ref={emojiButton}
              className={settings.emoji === null ? 'settings-workspace-emoji' : 'settings-workspace-emoji has-emoji'}
              title="Choose the workspace's emoji"
              aria-expanded={picking}
              // Opens once the panel's emoji are read: at once but for a
              // click before the page's read has landed.
              onClick={() => {
                setPicking((p) => !p)
              }}
            >
              {settings.emoji ?? 'Emoji…'}
            </Button>
            {settings.emoji !== null && (
              <RemoveButton className="settings-workspace-emoji-remove" onClick={() => void update({ emoji: null })} title="Remove the emoji" />
            )}
          </span>
          {picking && emoji !== null && (
            <EmojiPanel
              set={emoji}
              anchorEl={emojiButton.current}
              trigger={emojiButton.current}
              onClose={() => {
                setPicking(false)
              }}
              onPick={(picked) => {
                setPicking(false)
                rememberEmoji(untoned(emoji, picked))
                void update({ emoji: picked })
              }}
            />
          )}
          <TextInput
            className="settings-workspace-name"
            aria-label="Workspace name"
            value={draft}
            placeholder={folder}
            onChange={(e) => {
              setDraft(e.target.value)
            }}
            onBlur={() => {
              commitName()
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                commitName(true)
              } else if (e.key === 'Escape' && draft !== (settings.name ?? '')) {
                e.preventDefault()
                e.stopPropagation()
                setDraft(settings.name ?? '')
              }
            }}
          />
        </SettingsRow>
      </SettingsGroup>
      {/* The zone every time in the files is written in
          (docs/plans/home-time-zone.md), read only: the open records it, and
          changing it rewrites every file (a parked item of its own). */}
      {settings.timeZone !== null && (
        <SettingsGroup title="Time zone">
          <SettingsRow label="Zone of the files" description={`Every time in this workspace’s files is written in this zone, wherever ${YOUR_COMPUTER} is.`}>
            <span className="settings-item-value" data-testid="workspace-time-zone">
              {settings.timeZone}
            </span>
          </SettingsRow>
        </SettingsGroup>
      )}
      <NumbersGroup numbers={settings.numbers} update={update} />
      <DevicesGroup />
      <SemanticIndexGroup />
      <TipsGroup onClose={onClose} />
    </SettingsPage>
  )
}
