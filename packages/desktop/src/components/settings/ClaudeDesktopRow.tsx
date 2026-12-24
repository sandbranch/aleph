import type { ClaudeDesktop } from '@aleph/shared'
import { now } from '@aleph/shared/clock'
import { claudeDesktopRow } from '../../lib/claude-desktop-row.js'
import { REVEAL_IN_FILES } from '../../lib/platform.js'
import { Button } from '../buttons/Button.js'
import { Icon } from '../Icon.js'
import { SettingsRow } from './SettingsLayout.js'

/**
 * Settings › Connections' row for Claude Desktop (docs/plans/claude-desktop-setup.md):
 * what Claude's settings file holds of this Aleph, as the row's description,
 * with Set up (Update, Set up again) while it writes disabled, Show in Finder
 * for a file Aleph can't read or write, and the trash icon that takes Aleph
 * out. The words and the buttons are `claudeDesktopRow`'s.
 */
export function ClaudeDesktopRow({
  claude,
  writing,
  onSetUp,
  onRemove,
  onShow,
}: {
  claude: ClaudeDesktop
  writing: boolean
  onSetUp: () => void
  onRemove: () => void
  onShow: () => void
}) {
  const row = claudeDesktopRow(claude, now())
  return (
    <SettingsRow label="Claude Desktop" description={row.description} warning={row.warning}>
      {row.show && <Button onClick={onShow}>{REVEAL_IN_FILES}</Button>}
      {row.setUp !== null && (
        <Button disabled={writing} onClick={onSetUp}>
          {row.setUp}
        </Button>
      )}
      {row.remove && (
        <Button
          variant="ghost"
          iconOnly
          disabled={writing}
          aria-label="Remove Aleph from Claude"
          title="Remove Aleph from Claude’s settings"
          onClick={onRemove}
        >
          <Icon name="delete" size={16} />
        </Button>
      )}
    </SettingsRow>
  )
}
