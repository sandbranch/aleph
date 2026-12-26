import { useEffect } from 'react'
import { pressKeys, type PaletteAction } from '../lib/actions.js'
import { readActions, useProvideActions } from '../lib/action-registry.js'
import { currentOverrides, defaultKeys, eventMatches, isRecordingKeys, loadKeymap } from '../lib/keymap.js'
import { formattingEditor, hasTextSelection, runTextCommand, takesLinks, type TextCommand } from '../lib/text-commands.js'
import { collapseAll, collapseOthers } from '../lib/collapse-all.js'

/**
 * Custom shortcuts (K2, docs/plans/custom-shortcuts.md), in every window
 * that edits rows: the main one and quick capture's (W2).
 *
 * The person's keys, the workspace's and this Mac's (lib/keymap.ts), followed
 * as they change; a press of keys given to an action runs it, and the old
 * keys of an action given others do nothing. Ahead of every
 * other key handler (the window, in its capture), and never for a press an
 * action itself makes (`pressKeys`, untrusted), nor while Settings records
 * keys. The actions on the text being edited go with it: an action with a
 * key presses it there, so it does what the key does.
 */
export function useCustomShortcuts(): void {
  useEffect(() => {
    void loadKeymap().catch((err: unknown) => { console.error('keymap not read', err) })
    function onKeyDown(e: KeyboardEvent) {
      if (!e.isTrusted || isRecordingKeys()) return
      const changed = currentOverrides()
      const ids = Object.keys(changed)
      if (ids.length === 0) return
      for (const id of ids) {
        const keys = changed[id]
        if (keys === null || keys === undefined || id === 'app.palette' || !eventMatches(keys, e)) continue
        const action = readActions().find((a) => a.id === id)
        if (action === undefined) continue
        e.preventDefault()
        e.stopImmediatePropagation()
        action.run()
        return
      }
      for (const id of ids) {
        const given = defaultKeys(id)
        if (given === undefined || id === 'app.palette' || !eventMatches(given, e)) continue
        e.preventDefault()
        e.stopImmediatePropagation()
        return
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => { window.removeEventListener('keydown', onKeyDown, true) }
  }, [])
  useProvideActions('editing', () => {
    const el = document.activeElement
    if (!(el instanceof HTMLElement) || !el.isContentEditable) return []
    const press = (keys: string) => () => {
      const now = document.activeElement
      if (now !== null) pressKeys(now, keys)
    }
    const key = (id: string, name: string, group: 'Row' | 'Text', keys: string): PaletteAction => ({ id, name, group, keys, run: press(keys) })
    const row = el.closest('.outline-item-row') !== null
      ? [
          key('row.indent', 'Indent', 'Row', 'Tab'),
          key('row.outdent', 'Outdent', 'Row', 'Shift+Tab'),
          key('row.move-up', 'Move up', 'Row', 'Mod+Shift+ArrowUp'),
          key('row.move-down', 'Move down', 'Row', 'Mod+Shift+ArrowDown'),
          key('row.new-child', 'New child row', 'Row', 'Shift+Enter'),
          key('row.open', 'Open the row', 'Row', 'Mod+.'),
          key('row.expand', 'Expand', 'Row', 'Mod+ArrowDown'),
          key('row.collapse', 'Collapse', 'Row', 'Mod+ArrowUp'),
          key('row.delete-instance', 'Delete this row', 'Row', 'Mod+Shift+Backspace'),
        ]
      : []
    return [
      ...row,
      key('text.bold', 'Bold', 'Text', 'Mod+B'),
      key('text.italic', 'Italic', 'Text', 'Mod+I'),
      key('text.underline', 'Underline', 'Text', 'Mod+U'),
      key('text.strike', 'Strikethrough', 'Text', 'Mod+Shift+X'),
      key('text.code', 'Inline code', 'Text', 'Mod+E'),
      key('text.highlight', 'Highlight', 'Text', 'Mod+Shift+H'),
      ...selectionActions(el),
    ]
  })
}

/**
 * The outline's own actions, wherever focus is while an outline shows:
 * each presses its keys, so it does what they do (`outliner/canvasHooks.ts`
 * takes them), and keys given it in Settings press them too.
 */
export function useOutlineActions(): void {
  useProvideActions('outline', () => {
    // A page's outline: the sidebar's rows (R4) are always there.
    if (document.querySelector('.app-main .outline-item-row') === null) return []
    const press = (keys: string) => () => { pressKeys(document.activeElement ?? document.body, keys) }
    const key = (id: string, name: string, group: 'Row' | 'Go to', keys: string): PaletteAction => ({ id, name, group, keys, run: press(keys) })
    return [
      key('outline.expand-level', 'Expand a level', 'Row', 'Mod+Alt+ArrowRight'),
      key('outline.collapse-level', 'Collapse a level', 'Row', 'Mod+Alt+ArrowLeft'),
      { id: 'outline.collapse-all', name: 'Collapse all', group: 'Row', run: collapseAll },
      { id: 'outline.collapse-others', name: 'Collapse all but this branch', group: 'Row', run: collapseOthers },
      key('go.up-level', 'Up a level', 'Go to', 'Mod+Shift+.'),
      key('go.first-row', 'First row', 'Go to', 'Mod+Home'),
      key('go.last-row', 'Last row', 'Go to', 'Mod+End'),
    ]
  })
}

/**
 * The text actions with no keys, on a selection in an editor that takes
 * them (docs/plans/selection-toolbar.md): Link to a node in a row, and Clear
 * formatting. They run on the editor holding the keys when they run, which
 * the palette gives back before it runs one.
 */
function selectionActions(el: HTMLElement): PaletteAction[] {
  if (!el.hasAttribute('data-formats') || !hasTextSelection(el)) return []
  const command = (id: string, name: string, c: TextCommand): PaletteAction => ({
    id,
    name,
    group: 'Text',
    run: () => {
      const now = formattingEditor()
      if (now !== null) runTextCommand(now, c)
    },
  })
  return [
    ...(takesLinks(el) ? [command('text.link', 'Link to a node…', 'link')] : []),
    command('text.clear', 'Clear formatting', 'clear'),
  ]
}
