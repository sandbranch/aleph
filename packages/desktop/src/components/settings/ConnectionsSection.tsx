import type { ConnectionsState } from '@aleph/shared'
import { useConnections } from '../../hooks/useConnections.js'
import { hasEntry } from '../../lib/claude-desktop-row.js'
import { showToast } from '../../lib/toast.js'
import { THIS_COMPUTER } from '../../lib/platform.js'
import { Switch } from '../buttons/Switch.js'
import { SettingsGroup, SettingsPage, SettingsRow } from './SettingsLayout.js'
import { Button } from '../buttons/Button.js'
import { ClaudeDesktopRow } from './ClaudeDesktopRow.js'

// Settings › Connections (docs/plans/mcp-and-api.md): the MCP, through which
// AI apps you set up reach the workspace, and the local API, through which
// scripts and apps on this Mac do. Each is off until you turn it on, and
// turning it on is your yes: their writes reach the workspace directly,
// each a step you can undo, recorded in the activity log, kept by History.
// This Mac's, in its preferences; one token for both. Claude Desktop has a
// row of its own between the switch and the lines to copy, which set Aleph up
// in its settings file with one press (docs/plans/claude-desktop-setup.md).

const copy = (text: string, what: string) => void navigator.clipboard.writeText(text).then(() => showToast(`${what} copied`))

/** `initial` is what the pane read as it switched here, so the page draws whole; without it the page reads its own. */
export function ConnectionsSection({ initial }: { initial?: ConnectionsState | null | undefined }) {
  const connections = useConnections(initial)
  const { state } = connections
  if (state === null) return null
  const set = (patch: { mcp?: boolean; api?: boolean }) => connections.set(patch)
  const claude = state.claudeDesktop
  // The row stays while Aleph's entry is in Claude's file, the switch off, so Remove stays with it.
  const claudeRow = claude !== null && (state.mcp || hasEntry(claude))
  return (
    <SettingsPage lead="Apps and scripts you allow here read this workspace and change it without asking first. Undo takes back each change they make, and History keeps every earlier version.">
      <SettingsGroup title="AI apps (MCP)" note="An app writes as itself. A node it makes names the app in its bullet’s tooltip, and a search by Origin finds every node an app wrote.">
        <SettingsRow label="Let AI apps connect" description="Lets Claude and other apps that support MCP read and change this workspace. An app may send what it reads to its maker: Claude sends it to Anthropic.">
          <Switch checked={state.mcp} onChange={(on) => void set({ mcp: on })} label="Let AI apps connect" />
        </SettingsRow>
        {claudeRow && (
          <ClaudeDesktopRow
            claude={claude}
            writing={connections.writing}
            onSetUp={() => void connections.setUpClaude()}
            onRemove={() => void connections.removeClaude()}
            onShow={() => void connections.showClaudeFile()}
          />
        )}
        {state.mcp && (
          <SettingsRow
            label={claudeRow ? 'Set up another app' : 'Set up an app'}
            description={claudeRow ? 'Paste these lines into another app’s MCP settings, then restart that app.' : 'Paste these lines into the app’s MCP settings, then restart the app. In Claude, they go in Settings › Developer › Edit Config.'}
            stacked
          >
            <div className="settings-connection-config">
              <pre className="settings-code">{state.mcpConfig}</pre>
              <Button onClick={() => { copy(state.mcpConfig, 'Lines') }}>
                Copy
              </Button>
            </div>
          </SettingsRow>
        )}
      </SettingsGroup>
      <SettingsGroup title="Scripts (local API)" note={`Only apps and scripts on ${THIS_COMPUTER} can reach it.`}>
        <SettingsRow
          label="Let scripts connect"
          description={state.apiBlocked ? `Another app on ${THIS_COMPUTER} is using port ${new URL(state.apiUrl).port}, so scripts can’t connect. Quit that app or turn its API off, then turn this switch on again.` : 'Lets scripts call Aleph over HTTP, sending the token below as a bearer token.'}
        >
          <Switch checked={state.api && !state.apiBlocked} onChange={(on) => void set({ api: on })} label="Let scripts connect" />
        </SettingsRow>
        {state.api && !state.apiBlocked && (
          <SettingsRow label="Address" description={`GET ${state.apiUrl}/tools lists the tools. POST ${state.apiUrl}/tools/<name> runs one.`}>
            <Button onClick={() => { copy(state.apiUrl, 'Address') }}>
              Copy
            </Button>
          </SettingsRow>
        )}
      </SettingsGroup>
      {(state.mcp || state.api) && (
        <SettingsGroup title="Token">
          <SettingsRow label="Token" description="Every app and script sends this token to connect. A new token shuts out every app and script that uses this one, until you give them the new one.">
            <Button onClick={() => { copy(state.token, 'Token') }}>
              Copy
            </Button>
            <Button variant="ghost" onClick={() => void connections.newToken()}>
              New token
            </Button>
          </SettingsRow>
        </SettingsGroup>
      )}
    </SettingsPage>
  )
}
