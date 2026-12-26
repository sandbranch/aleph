// Every action the palette can offer, with its default keys (K2,
// docs/plans/custom-shortcuts.md): what Settings › Shortcuts lists, whatever
// is on screen. The palette's providers offer them by these ids, with labels
// of their own where the row's state names them ("Edit note").

import { QUICK_CAPTURE_ACTION, QUICK_CAPTURE_KEYS } from '@aleph/shared'
import type { ActionGroup } from './actions.js'

export interface CatalogAction {
  id: string
  name: string
  group: ActionGroup
  keys?: string
  /** The keys belong to the app menu, which takes them before the window: not rebindable. */
  fixed?: boolean
}

export const ACTION_CATALOG: readonly CatalogAction[] = [
  { id: 'row.indent', name: 'Indent', group: 'Row', keys: 'Tab' },
  { id: 'row.outdent', name: 'Outdent', group: 'Row', keys: 'Shift+Tab' },
  { id: 'row.move-up', name: 'Move up', group: 'Row', keys: 'Mod+Shift+ArrowUp' },
  { id: 'row.move-down', name: 'Move down', group: 'Row', keys: 'Mod+Shift+ArrowDown' },
  { id: 'row.new-child', name: 'New child row', group: 'Row', keys: 'Shift+Enter' },
  { id: 'row.open', name: 'Open the row', group: 'Row', keys: 'Mod+.' },
  { id: 'row.expand', name: 'Expand', group: 'Row', keys: 'Mod+ArrowDown' },
  { id: 'row.collapse', name: 'Collapse', group: 'Row', keys: 'Mod+ArrowUp' },
  // The whole outline a level at a time, wherever the caret is (your
  // Inbox, 2026-10-17: every command with keys in the palette).
  { id: 'outline.expand-level', name: 'Expand a level', group: 'Row', keys: 'Mod+Alt+ArrowRight' },
  { id: 'outline.collapse-level', name: 'Collapse a level', group: 'Row', keys: 'Mod+Alt+ArrowLeft' },
  // The whole view at once, no keys of its own (your answers, 2026-10-18).
  { id: 'outline.collapse-all', name: 'Collapse all', group: 'Row' },
  // Everything but the caret's branch (#149), no keys of its own as Collapse all.
  { id: 'outline.collapse-others', name: 'Collapse all but this branch', group: 'Row' },
  { id: 'row.delete-instance', name: 'Delete this row', group: 'Row', keys: 'Mod+Shift+Backspace' },
  { id: 'row.note', name: 'Add or edit note', group: 'Row', keys: 'Alt+Enter' },
  { id: 'row.checkbox', name: 'Add or remove checkbox', group: 'Row', keys: 'Mod+Enter' },
  { id: 'row.duplicate', name: 'Duplicate', group: 'Row', keys: 'Mod+D' },
  // Cmd+Shift+T, since Cmd+T opens a new tab (your answer, 2026-10-16).
  { id: 'row.add-tag', name: 'Add tag', group: 'Row', keys: 'Mod+Shift+T' },
  // Its own key, since Cmd+Y is redo (your answer, 2026-12-12, backlog #144).
  { id: 'row.repeat', name: 'Repeat the last action', group: 'Row', keys: 'Mod+Shift+Y' },
  { id: 'row.other-names', name: 'Other names…', group: 'Row' },
  { id: 'row.attach-file', name: 'Attach file…', group: 'Row' },
  { id: 'row.move-to', name: 'Move to…', group: 'Row' },
  { id: 'row.bring-back', name: 'Bring back on…', group: 'Row' },
  { id: 'row.wrap', name: 'Put under a new row', group: 'Row' },
  { id: 'row.unwrap', name: 'Unwrap', group: 'Row' },
  { id: 'row.view', name: 'View…', group: 'Row' },
  { id: 'row.open-in-new-tab', name: 'Open in new tab', group: 'Row' },
  { id: 'row.open-to-side', name: 'Open to the side', group: 'Row' },
  { id: 'row.open-in-main-view', name: 'Open in main view', group: 'Row' },
  { id: 'row.pin', name: 'Pin to sidebar', group: 'Row' },
  { id: 'row.unpin', name: 'Unpin from sidebar', group: 'Row' },
  { id: 'row.turn-into-search', name: 'Turn into search node', group: 'Row' },
  { id: 'row.turn-into-code', name: 'Turn into code block', group: 'Row' },
  { id: 'row.turn-into-text', name: 'Turn into text', group: 'Row' },
  { id: 'row.turn-into-plain', name: 'Turn into plain block', group: 'Row' },
  { id: 'row.language', name: 'Language…', group: 'Row' },
  { id: 'row.show-in-graph', name: 'Show in graph', group: 'Row' },
  { id: 'row.history', name: 'History', group: 'Row' },
  { id: 'row.copy-link', name: 'Copy link', group: 'Row' },
  { id: 'row.delete', name: 'Delete block', group: 'Row' },
  { id: 'text.bold', name: 'Bold', group: 'Text', keys: 'Mod+B' },
  { id: 'text.italic', name: 'Italic', group: 'Text', keys: 'Mod+I' },
  { id: 'text.underline', name: 'Underline', group: 'Text', keys: 'Mod+U' },
  { id: 'text.strike', name: 'Strikethrough', group: 'Text', keys: 'Mod+Shift+X' },
  { id: 'text.code', name: 'Inline code', group: 'Text', keys: 'Mod+E' },
  { id: 'text.highlight', name: 'Highlight', group: 'Text', keys: 'Mod+Shift+H' },
  { id: 'text.link', name: 'Link to a node…', group: 'Text' },
  { id: 'text.clear', name: 'Clear formatting', group: 'Text' },
  { id: 'text.search', name: 'Search for the selection', group: 'Text' },
  { id: 'go.calendar', name: 'Calendar', group: 'Go to', keys: 'Mod+1' },
  { id: 'go.home', name: 'Notebook', group: 'Go to', keys: 'Mod+2' },
  { id: 'go.graph', name: 'Graph', group: 'Go to', keys: 'Mod+3' },
  { id: 'go.today', name: 'Today', group: 'Go to', keys: 'Mod+Shift+1' },
  { id: 'go.map', name: 'Map', group: 'Go to', keys: 'Mod+4' },
  { id: 'go.library', name: 'Library', group: 'Go to', keys: 'Mod+5' },
  { id: 'go.tags', name: 'Tags', group: 'Go to', keys: 'Mod+6' },
  { id: 'go.properties', name: 'Properties', group: 'Go to', keys: 'Mod+7' },
  { id: 'go.trash', name: 'Trash', group: 'Go to', keys: 'Mod+8' },
  { id: 'go.random', name: 'Random node', group: 'Go to', keys: 'Mod+Shift+L' },
  { id: 'go.review', name: 'Weekly review', group: 'Go to' },
  { id: 'go.back', name: 'Back', group: 'Go to', keys: 'Mod+[' },
  { id: 'go.forward', name: 'Forward', group: 'Go to', keys: 'Mod+]' },
  { id: 'go.search', name: 'Search', group: 'Go to', keys: 'Mod+F' },
  { id: 'go.up-level', name: 'Up a level', group: 'Go to', keys: 'Mod+Shift+.' },
  // The page's first and last row (#151); in a row's text they were its start and end.
  { id: 'go.first-row', name: 'First row', group: 'Go to', keys: 'Mod+Home' },
  { id: 'go.last-row', name: 'Last row', group: 'Go to', keys: 'Mod+End' },
  { id: 'app.palette', name: 'Command palette', group: 'App', keys: 'Mod+K' },
  { id: 'app.settings', name: 'Settings', group: 'App', keys: 'Mod+,', fixed: true },
  { id: 'app.sidebar', name: 'Show or hide the sidebar', group: 'App' },
  // No key of its own: the person gives it one (docs/plans/writing-mode.md).
  { id: 'app.writing-mode', name: 'Writing mode', group: 'App' },
  { id: 'app.new-tab', name: 'New tab', group: 'App', keys: 'Mod+T', fixed: true },
  { id: 'app.new-window', name: 'New window', group: 'App', keys: 'Mod+Shift+N', fixed: true },
  { id: 'app.select-all', name: 'Select all', group: 'App', keys: 'Mod+A', fixed: true },
  { id: 'app.paste-as-clones', name: 'Paste as clones', group: 'App', keys: 'Mod+Shift+V', fixed: true },
  { id: 'app.close-tab', name: 'Close tab', group: 'App', keys: 'Mod+W', fixed: true },
  { id: 'app.next-tab', name: 'Next tab', group: 'App', keys: 'Ctrl+Tab' },
  { id: 'app.previous-tab', name: 'Previous tab', group: 'App', keys: 'Ctrl+Shift+Tab' },
  // Cmd+Opt+T, since Cmd+Shift+T is Add tag (your answer, 2026-12-02, backlog #141).
  { id: 'app.reopen-tab', name: 'Reopen closed tab', group: 'App', keys: 'Mod+Alt+T' },
  { id: QUICK_CAPTURE_ACTION, name: 'Quick capture', group: 'App', keys: QUICK_CAPTURE_KEYS },
  { id: 'app.undo', name: 'Undo', group: 'App', keys: 'Mod+Z' },
  { id: 'app.redo', name: 'Redo', group: 'App', keys: 'Mod+Shift+Z' },
]

const BY_ID = new Map(ACTION_CATALOG.map((a) => [a.id, a]))

export function catalogAction(id: string): CatalogAction | undefined {
  return BY_ID.get(id)
}
