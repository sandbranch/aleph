import { useState, type ReactNode } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import type { IdentityDevice, IdentityResult, IdentityView } from '@aleph/shared'
import { identityCalls, useIdentity } from '../../hooks/useIdentity.js'
import { deviceLine, failureLine, keyInFours, timeOfDay } from '../../lib/identity-words.js'
import { MOTION, tween } from '../../lib/motion.js'
import { showToast } from '../../lib/toast.js'
import { ConfirmDialog } from '../ConfirmDialog.js'
import { Icon } from '../Icon.js'
import { IdentitySetup, type SetupStart } from '../IdentitySetup.js'
import { Button } from '../buttons/Button.js'
import { ApproveDeviceDialog } from './ApproveDeviceDialog.js'
import { PassphraseDialog, type PassphraseMode } from './PassphraseDialog.js'
import { RecoverDialog } from './RecoverDialog.js'
import { SettingsGroup, SettingsPage, SettingsRow } from './SettingsLayout.js'

// Settings › Identity (docs/plans/n1-identity.md, D21 and 4.6): the person's
// key, the recovery sheet, and the computers approved to publish and share as
// them. One page a state of the identity's view: none (with or without an
// identity in the workspace's folder), waiting for approval, ready, removed,
// and the two the key store can leave (unreadable, unavailable). The rail
// shows no entry while identity is off (`SettingsPane`).
//
// The view comes from the window's identity store, which follows the main
// process from the window's start, so the page draws whole at once and needs
// no read at the switch (`useSectionSwitch`'s READS).
//
// No request of another computer is listed or announced
// (docs/plans/n1-review2-fixes.md, DF1): a computer that holds the key offers
// "Approve a computer…" under its devices, and the person types the five
// words the new computer shows. Anyone who can write to the workspace folder
// can write a request, so nothing a request holds reaches the page before
// those words prove it.
//
// Each device's line says whether it holds the key, and Remove says what it
// can't do to such a computer: Aleph can't take the key back from it
// (docs/plans/n1-review2-fixes.md, DF2 to DF4). A removed computer that still
// holds the key offers "Forget my key here…" and "Use this computer again"
// in place of "Ask again", since it can't tell whether its person removed it.
//
// On a computer whose key is locked by a passphrase, every action opens the
// passphrase's dialog first, then runs. Motion (4.6): the dialogs arrive and
// leave through ConfirmDialog's own, and an approval's toast through the
// toast's own; a device row arrives at `base` and leaves
// at `quick`, while the rows present as the page opens stand there at once;
// the waiting words fade in at `base`; nothing loops.

type Dialog =
  | { kind: 'setup'; start: SetupStart; confirmed: boolean }
  | { kind: 'recover'; keep: boolean }
  | { kind: 'approve' }
  | { kind: 'remove'; device: IdentityDevice }
  | { kind: 'forget' }
  | { kind: 'anew' }
  | { kind: 'passphrase'; mode: PassphraseMode; then: () => void }

type Ready = Extract<IdentityView, { status: 'ready' | 'removed' }>
type None = Extract<IdentityView, { status: 'none' }>

const NONE_NOTE =
  'Your identity is a key that signs what you publish and share, so others can tell it came from you. Aleph makes it on this computer, and no server holds a copy.'
/** The warning before the first share: the unchecked sheet's note here, and the text N4's Publish shows. */
const SHEET_WARNING =
  'Before you share anything, check that you can read your recovery sheet. It is the one way back to your identity if you lose every computer that holds your key, and Aleph can’t recover it for you.'

/** What removing a computer does. */
const REMOVE_DEVICE = 'It can no longer publish or share as you, and what it signs is refused. To bring it back later, approve it again.'
/** What removing a key this computer held before its recovery does: the key may still be in use on the computer its data was copied from. */
const REMOVE_EARLIER =
  'This is the key this computer used before its recovery, or the key of the computer its data was copied from. A computer still using it will stop publishing and sharing as you, and what it signs is refused. To bring that computer back later, approve it again.'

/** What removing a computer that holds the key does, and what it can't. */
const removeHolder = (name: string): string =>
  `${name} holds your key. Once removed, what it signs with its own key is refused, but Aleph can’t take your key back from it. If you still have that computer, open Aleph on it and choose Forget my key here. If someone else has it and can get into it, they can still act as you.`
/** What removing an earlier key that holds the key does. */
const REMOVE_EARLIER_HOLDER =
  'This is the key this computer used before its recovery, or the key of the computer its data was copied from. A computer still using it will stop publishing and sharing as you, and what it signs is refused. If that computer holds your key, Aleph can’t take the key back from it. To bring that computer back later, approve it again.'

/** The Remove dialog's body for `device`: by whether it is an earlier key, and whether it holds the key. */
function removeBody(device: IdentityDevice): string {
  if (device.earlier) return device.holdsKey ? REMOVE_EARLIER_HOLDER : REMOVE_EARLIER
  return device.holdsKey ? removeHolder(device.name) : REMOVE_DEVICE
}

/** The removed page's note when the key is still on this computer. */
const REMOVED_WITH_KEY =
  'Another computer that holds your key removed this one, so what this computer signs no longer counts. Your key is still here. If you removed it yourself, you can forget your key here. If you didn’t, someone else has your key, and Aleph can’t take it back from them.'
/** What forgetting the key on this computer does. */
const FORGET_BODY =
  'Aleph deletes its copy of your key from this computer. Your recovery sheet and the other computers that hold your key keep theirs. To use this computer again afterwards, ask for approval from one of them, or type your recovery sheet.'

/** Whether a passphrase locks the key in this run: every action unlocks it first. */
function isLocked(view: IdentityView): boolean {
  return view.available && 'locked' in view && view.keyStore === 'passphrase' && view.locked
}

const failed = (result: IdentityResult): void => {
  if (!result.ok) showToast(failureLine(result.reason), [], { failed: true })
}

/** What a call's result shows: `done` in a toast when it worked, else the refusal's line. */
const toastOr =
  (done: string) =>
  (result: IdentityResult): void => {
    if (result.ok) showToast(done)
    else failed(result)
  }

/** The page's actions: each runs after the passphrase's dialog where the key is locked, one at a time. */
function useIdentityActions(view: IdentityView) {
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const [busy, setBusy] = useState(false)
  const close = () => {
    setDialog(null)
  }
  const locked = isLocked(view)
  /** Runs `then` now, or once the key is unlocked. */
  const guard = (then: () => void) => () => {
    if (locked) setDialog({ kind: 'passphrase', mode: 'unlock', then })
    else then()
  }
  const run = async <T extends IdentityResult>(call: () => Promise<T>, next: (result: T) => void) => {
    if (busy) return
    setBusy(true)
    try {
      next(await call())
    } finally {
      setBusy(false)
    }
  }
  // A computer with no key store Aleph can use, and no passphrase yet: choose one, then go on.
  const thenChoose = (again: () => void) => {
    setDialog({ kind: 'passphrase', mode: 'choose', then: again })
  }
  const setUp = (): void => {
    void run(
      () => identityCalls.create(null),
      (made) => {
        if (made.ok) setDialog({ kind: 'setup', start: { step: 'sheet', words: made.words }, confirmed: false })
        else if (made.reason === 'locked') setDialog({ kind: 'setup', start: { step: 'passphrase' }, confirmed: false })
        else {
          close()
          failed(made)
        }
      },
    )
  }
  const ask = (): void => {
    void run(identityCalls.ask, (asked) => {
      if (!asked.ok && asked.reason === 'locked') thenChoose(ask)
      else {
        close()
        failed(asked)
      }
    })
  }
  const showSheet = (confirmed: boolean) => (): void => {
    void run(identityCalls.sheet, (sheet) => {
      if (sheet.ok) setDialog({ kind: 'setup', start: { step: 'sheet', words: sheet.words }, confirmed })
      else {
        close()
        failed(sheet)
      }
    })
  }
  const remove = (device: IdentityDevice) => {
    close()
    void run(() => identityCalls.remove(device.device), failed)
  }
  return {
    dialog,
    busy,
    close,
    remove,
    setUp: guard(setUp),
    ask: guard(ask),
    cancel: () => void run(identityCalls.cancelAsk, failed),
    recover: (keep: boolean) =>
      guard(() => {
        setDialog({ kind: 'recover', keep })
      }),
    anew: () => {
      setDialog({ kind: 'anew' })
    },
    checkSheet: guard(showSheet(false)),
    showSheet: guard(showSheet(true)),
    approve: guard(() => {
      setDialog({ kind: 'approve' })
    }),
    askRemove: (device: IdentityDevice) =>
      guard(() => {
        setDialog({ kind: 'remove', device })
      }),
    retry: () => void identityCalls.refresh(),
    askForget: () => {
      setDialog({ kind: 'forget' })
    },
    forgetKey: () => {
      close()
      void run(identityCalls.forgetKey, toastOr('Forgot your key on this computer'))
    },
    rejoin: guard(() => void run(identityCalls.rejoin, toastOr('This computer is one of your devices again'))),
  }
}
type Actions = ReturnType<typeof useIdentityActions>

/** The dialog the page has open, if any. */
function IdentityDialog({ dialog, actions }: { dialog: Dialog; actions: Actions }) {
  switch (dialog.kind) {
    case 'setup':
      return <IdentitySetup start={dialog.start} confirmed={dialog.confirmed} onClose={actions.close} />
    case 'recover':
      return <RecoverDialog keep={dialog.keep} onClose={actions.close} />
    case 'approve':
      return <ApproveDeviceDialog onClose={actions.close} />
    case 'passphrase':
      return <PassphraseDialog mode={dialog.mode} onUnlocked={dialog.then} onCancel={actions.close} />
    case 'remove':
      return (
        <ConfirmDialog
          title={`Remove ${dialog.device.name}?`}
          body={<p>{removeBody(dialog.device)}</p>}
          confirmLabel="Remove"
          destructive
          onConfirm={() => {
            actions.remove(dialog.device)
          }}
          onCancel={actions.close}
        />
      )
    case 'forget':
      return (
        <ConfirmDialog
          title="Forget your key on this computer?"
          body={<p>{FORGET_BODY}</p>}
          confirmLabel="Forget key"
          destructive
          onConfirm={actions.forgetKey}
          onCancel={actions.close}
        />
      )
    case 'anew':
      return (
        <ConfirmDialog
          title="Start a new identity?"
          body={<p>This workspace already has one. A new identity is a different person to everyone you share with.</p>}
          confirmLabel="Start a new identity"
          destructive
          onConfirm={actions.setUp}
          onCancel={actions.close}
        />
      )
  }
}

/** What the none page says of the workspace's identity: none, one made on a named computer, or one whose computer can't be told (4.6). */
function folderNote(made: None['folderIdentity']): string {
  if (made === null) return 'None on this computer yet.'
  return made.madeOn === null ? 'This workspace already has an identity.' : `This workspace already has an identity, made on ${made.madeOn}.`
}

/** No identity on this computer: make one, bring one back, or ask to join the one the workspace has. */
function NonePage({ view, actions }: { view: None; actions: Actions }) {
  const { request } = view
  if (request !== null && !request.expired) {
    return (
      <SettingsPage lead="Waiting for approval. On a computer that holds your key, open Settings › Identity, choose Approve a computer, and type these words.">
        <SettingsGroup>
          <SettingsRow
            label={
              <span key={request.words.join(' ')} className="identity-words">
                {request.words.join(' ')}
              </span>
            }
            description={`The request lasts 30 minutes, until ${timeOfDay(request.expiresAt)}.`}
          >
            <Button disabled={actions.busy} onClick={actions.cancel}>
              Cancel request
            </Button>
          </SettingsRow>
        </SettingsGroup>
      </SettingsPage>
    )
  }
  if (request !== null) {
    return (
      <SettingsPage lead={NONE_NOTE}>
        <SettingsGroup>
          <SettingsRow label="Request" description="The request ran out.">
            <Button variant="primary" disabled={actions.busy} onClick={actions.ask}>
              Ask again
            </Button>
          </SettingsRow>
        </SettingsGroup>
      </SettingsPage>
    )
  }
  const made = view.folderIdentity
  return (
    <SettingsPage lead={NONE_NOTE}>
      <SettingsGroup
        actions={
          made !== null ? (
            <Button variant="text" disabled={actions.busy} onClick={actions.anew}>
              Start a new identity
            </Button>
          ) : undefined
        }
      >
        <SettingsRow label="Your identity" description={folderNote(made)}>
          <Button disabled={actions.busy} onClick={actions.recover(false)}>
            Use a recovery sheet
          </Button>
          {made === null ? (
            <Button variant="primary" disabled={actions.busy} onClick={actions.setUp}>
              Set up identity
            </Button>
          ) : (
            <Button variant="primary" disabled={actions.busy} onClick={actions.ask}>
              Ask to approve this computer
            </Button>
          )}
        </SettingsRow>
      </SettingsGroup>
    </SettingsPage>
  )
}

/** The recovery sheet's row: checked, unchecked (with the warning), or not on this computer. */
function SheetRow({ view, actions }: { view: Ready; actions: Actions }) {
  if (!view.holdsKey) {
    return (
      <SettingsRow label="Recovery sheet" description="Your key isn’t on this computer. To approve or remove devices from here, type your recovery sheet.">
        <Button disabled={actions.busy} onClick={actions.recover(true)}>
          Keep my key here too
        </Button>
      </SettingsRow>
    )
  }
  if (!view.sheetConfirmed) {
    return (
      <SettingsRow label="Recovery sheet" description={SHEET_WARNING} warning>
        <Button variant="primary" disabled={actions.busy} onClick={actions.checkSheet}>
          Check the sheet
        </Button>
      </SettingsRow>
    )
  }
  return (
    <SettingsRow label="Recovery sheet" description="Checked. Show it again to print a new copy.">
      <Button disabled={actions.busy} onClick={actions.showSheet}>
        Show the sheet
      </Button>
    </SettingsRow>
  )
}

/** A row that arrives at `base` and leaves at `quick` (4.6, Motion), parted from the row above by the rows' rule. */
function ListRow({ children }: { children: ReactNode }) {
  return (
    <motion.div
      className="identity-list-row"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1, transition: tween(MOTION.base) }}
      exit={{ opacity: 0, transition: tween(MOTION.quick) }}
    >
      {children}
    </motion.div>
  )
}

/** The person's computers, this one first, and on a computer that holds the key and stands, "Approve a computer…" under them. */
function DevicesGroup({ view, actions }: { view: Ready; actions: Actions }) {
  const now = Date.now()
  const holds = view.holdsKey && view.status === 'ready'
  return (
    <SettingsGroup
      title="Your devices"
      actions={
        holds ? (
          <Button disabled={actions.busy} onClick={actions.approve}>
            Approve a computer…
          </Button>
        ) : undefined
      }
    >
      <AnimatePresence initial={false}>
        {view.devices
          .filter((device) => device.removedAt === null)
          .map((device) => (
            <ListRow key={device.device}>
              <SettingsRow label={device.name} description={deviceLine(device, now)}>
                {holds && !device.thisDevice && (
                  <Button
                    variant="ghost"
                    iconOnly
                    disabled={actions.busy}
                    aria-label={`Remove ${device.name}`}
                    title={`Remove ${device.name}`}
                    onClick={actions.askRemove(device)}
                  >
                    <Icon name="delete" size={16} />
                  </Button>
                )}
              </SettingsRow>
            </ListRow>
          ))}
      </AnimatePresence>
    </SettingsGroup>
  )
}

function ReadyPage({ view, actions }: { view: Ready; actions: Actions }) {
  const alone = view.holdsKey && view.holders === 1
  return (
    <SettingsPage>
      <SettingsGroup title="You" note={alone ? 'Your key is on this computer alone. If you lose it, you’ll need your recovery sheet.' : undefined}>
        <SettingsRow label="Your key" description="What you publish and share carries this key, so others can tell it came from you.">
          <span className="settings-item-value identity-key">{keyInFours(view.person)}</span>
        </SettingsRow>
        <SheetRow view={view} actions={actions} />
      </SettingsGroup>
      <DevicesGroup view={view} actions={actions} />
    </SettingsPage>
  )
}

/** A state with one note and its button, and sometimes another beside it: removed, the keys unreadable, the key store not answering. */
function NotePage({
  label,
  note,
  button,
  onPress,
  busy,
  also,
}: {
  label: string
  note: string
  button: string
  onPress: () => void
  busy: boolean
  also?: { button: string; onPress: () => void }
}) {
  return (
    <SettingsPage>
      <SettingsGroup>
        <SettingsRow label={label} description={note}>
          {also !== undefined && (
            <Button disabled={busy} onClick={also.onPress}>
              {also.button}
            </Button>
          )}
          <Button variant="primary" disabled={busy} onClick={onPress}>
            {button}
          </Button>
        </SettingsRow>
      </SettingsGroup>
    </SettingsPage>
  )
}

/** Removed, with the key still here: forget it, or give this computer a new device key with it. Neither button is the default. */
function RemovedWithKeyPage({ actions }: { actions: Actions }) {
  return (
    <SettingsPage>
      <SettingsGroup>
        <SettingsRow label="This computer" description={REMOVED_WITH_KEY}>
          <Button disabled={actions.busy} onClick={actions.askForget}>
            Forget my key here…
          </Button>
          <Button disabled={actions.busy} onClick={actions.rejoin}>
            Use this computer again
          </Button>
        </SettingsRow>
      </SettingsGroup>
    </SettingsPage>
  )
}

function IdentityPage({ view, actions }: { view: Exclude<IdentityView, { available: false }>; actions: Actions }) {
  switch (view.status) {
    case 'none':
      return <NonePage view={view} actions={actions} />
    case 'ready':
      return <ReadyPage view={view} actions={actions} />
    case 'removed':
      if (view.holdsKey) return <RemovedWithKeyPage actions={actions} />
      return (
        <NotePage
          label="This computer"
          note="This computer was removed from your devices. It can no longer publish or share as you. To bring it back, ask again and approve it from a computer that holds your key."
          button="Ask again"
          onPress={actions.ask}
          busy={actions.busy}
        />
      )
    case 'unreadable':
      return (
        <NotePage
          label="Your key"
          note="Aleph can’t read the keys on this computer. If the system’s key store was locked or refused Aleph, try again. If it still can’t, your recovery sheet brings them back."
          button="Use a recovery sheet"
          onPress={actions.recover(false)}
          busy={actions.busy}
          also={{ button: 'Try again', onPress: actions.retry }}
        />
      )
    case 'unavailable':
      return <NotePage label="Key store" note="The system’s key store isn’t answering." button="Try again" onPress={actions.retry} busy={actions.busy} />
  }
}

export function IdentitySection() {
  const view = useIdentity()
  const actions = useIdentityActions(view)
  if (!view.available) return null
  return (
    <>
      <IdentityPage view={view} actions={actions} />
      {actions.dialog !== null && <IdentityDialog dialog={actions.dialog} actions={actions} />}
    </>
  )
}
