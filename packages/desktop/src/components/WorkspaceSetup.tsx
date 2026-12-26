import { Fragment } from 'react'
import type { WorkspaceStatus } from '@aleph/shared'
import { RecentWorkspaceRow } from './RecentWorkspaceRow.js'
import { useWorkspaceSwitcher } from '../hooks/useWorkspaceSwitcher.js'
import { Icon } from './Icon.js'
import { stoppedWhile } from '../lib/opening-words.js'
import { unreadName, unreadReason } from '../lib/unread-words.js'
import { FILE_MANAGER } from '../lib/platform.js'
import { present } from '@aleph/shared'

interface WorkspaceSetupProps {
  status: WorkspaceStatus
}

export function WorkspaceSetup({ status }: WorkspaceSetupProps) {
  const { recents, busy, error, switchTo, openExisting, createNew, forget, reveal, showLog } =
    useWorkspaceSwitcher()

  const isMissing = status.status === 'missing'
  const isInUse = status.status === 'in_use'
  const isUnreadable = status.status === 'unreadable'
  const canRetry = (isInUse || isUnreadable) && status.dir !== null
  // The missing workspace is already named in the text above the list.
  const others = recents.filter(r => !r.current)
  const place = status.dir ?? status.path

  return (
    <div className="workspace-setup">
      <div className="workspace-setup-content">
        <h1 className="workspace-setup-title">
          {isMissing
            ? 'Can’t find the workspace'
            : isInUse
              ? 'Open in another copy of Aleph'
              : isUnreadable
                ? 'Couldn’t read the workspace'
                : 'Welcome to Aleph'}
        </h1>
        <p className="workspace-setup-sub">
          <SetupSentence status={status} place={place} />
        </p>

        <div className="workspace-setup-actions">
          {canRetry && (
            <button
              className="workspace-setup-btn workspace-setup-btn--primary"
              onClick={() => void switchTo(present(status.dir))}
              disabled={busy}
            >
              <Icon name="arrow_counterclockwise" size={24} />
              <span>
                <span className="workspace-setup-btn-title">Try again</span>
                <span className="workspace-setup-btn-sub">
                  {isInUse ? 'After you close it in the other copy' : 'Open the same folder again'}
                </span>
              </span>
            </button>
          )}
          {isUnreadable && (
            <button className="workspace-setup-btn" onClick={() => void showLog()} disabled={busy}>
              <Icon name="document" size={24} />
              <span>
                <span className="workspace-setup-btn-title">Show the log</span>
                <span className="workspace-setup-btn-sub">The file that says what went wrong, in {FILE_MANAGER}</span>
              </span>
            </button>
          )}
          <>
              <button
                className={
                  canRetry
                    ? 'workspace-setup-btn'
                    : 'workspace-setup-btn workspace-setup-btn--primary'
                }
                onClick={() => {
                  void createNew()
                }}
                disabled={busy}
              >
                <Icon name="folder_add" size={24} />
                <span>
                  <span className="workspace-setup-btn-title">Create new workspace</span>
                  <span className="workspace-setup-btn-sub">Choose its name and where its folder goes</span>
                </span>
              </button>

              <button className="workspace-setup-btn" onClick={() => {
                void openExisting()
              }} disabled={busy}>
                <Icon name="folder_open" size={24} />
                <span>
                  <span className="workspace-setup-btn-title">Open existing workspace</span>
                  <span className="workspace-setup-btn-sub">Choose a workspace folder you already have</span>
                </span>
              </button>
          </>
        </div>

        {others.length > 0 && (
          <div className="workspace-setup-recents">
            <div className="app-menu-label">Recent workspaces</div>
            {others.map(w => (
              <RecentWorkspaceRow
                key={w.path}
                workspace={w}
                disabled={busy}
                onOpen={p => void switchTo(p)}
                onForget={p => void forget(p)}
                onReveal={p => void reveal(p)}
              />
            ))}
          </div>
        )}

        {error && <div className="workspace-setup-error">{error}</div>}
        {busy && <div className="workspace-setup-busy">Opening the workspace…</div>}
      </div>
    </div>
  )
}

/**
 * A folder's path in the card's sentence. It breaks after a slash or a space
 * before it breaks inside a word, and the mark that follows it in the sentence
 * stays on its last line (#1756).
 */
function Path({ path, mark = '' }: { path: string | null; mark?: string }) {
  return (
    <span className="workspace-setup-path">
      <code>
        {(path ?? '').split(/(?<=[\\/])/).map((part, i) => (
          <Fragment key={i}>
            {i > 0 && <wbr />}
            {part}
          </Fragment>
        ))}
      </code>
      {mark}
    </span>
  )
}

/** What the card says under its title, for the state it stands for. */
function SetupSentence({ status, place }: { status: WorkspaceStatus; place: string | null }) {
  switch (status.status) {
    case 'missing':
      return (
        <>
          Aleph can’t find the workspace at <Path path={place} mark="." /> Find its
          folder, or create a new workspace.
        </>
      )
    case 'in_use':
      return (
        <>
          The workspace at <Path path={place} /> is open in another copy of
          Aleph. Close it there and try again, or open another workspace.
        </>
      )
    case 'unreadable': {
      const file = status.unreadFile
      // The file and why, in the toast's words (#2047): it says more than the phase the open stopped in.
      if (file !== undefined) {
        return (
          <>
            Aleph left the files in the workspace at <Path path={place} /> as they were, because it
            couldn’t read {unreadName(file.path)}.{unreadReason([file])} Try again, or open another workspace.
          </>
        )
      }
      // Where a failed open stopped, when a job's phase was heard (EA15d, §4.1).
      const stopped = stoppedWhile(status.failedIn)
      return (
        <>
          Aleph couldn’t read the workspace at <Path path={place} mark="," /> and
          left its files as they were.{stopped !== null && ` ${stopped}`} Try
          again, or open another workspace.
        </>
      )
    }
    default:
      return (
        <>
          Your workspace is a folder on your disk. Aleph keeps your notes
          in it as plain-text <code>.org</code> files, with your
          attachments beside them. Put it anywhere, including a synced
          folder such as iCloud Drive or Dropbox.
        </>
      )
  }
}
