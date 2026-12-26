// The application menu.
//
// Electron installs a default menu when none is set. That default is wrong for
// a shipped app in two ways, and the second one is a real bug rather than
// cosmetics:
//
//   1. Its Help menu links to Electron's own website, documentation and issue
//      tracker, and the app menu is titled "Electron".
//   2. Its Edit menu claims Cmd+Z and Cmd+Shift+Z with the native `undo` and
//      `redo` roles. On macOS a menu accelerator is handled by the OS BEFORE
//      the web contents sees the key event, so those keystrokes never reach
//      the renderer. Aleph implements undo itself, over a block-level history
//      store, so the default menu silently replaces document-level undo with
//      the browser's own text-field undo inside whatever field has focus.
//
// This menu therefore deliberately does NOT include undo/redo. Aleph's
// capture-phase keydown handler owns Cmd+Z, Cmd+Shift+Z and Cmd+Y, and it can
// only do that if nothing above it claims them.

import { IS_MAC } from './platform.js'
import { app, Menu, shell, type MenuItemConstructorOptions } from 'electron'

const isMac = IS_MAC

/** The View menu's Writing Mode item, whose tick and grey follow the window in front (`writing-mode.ts`). */
export const WRITING_MODE_ITEM = 'writing-mode'

export interface MenuActions {
  /** Build the open workspace's index again from its org file. */
  rebuildIndex: () => void
  /** Open the Settings pane in the renderer (the app menu's Settings…). */
  openSettings: () => void
  /** Select All, which the renderer decides: a row's text, or every row (docs/plans/rows-on-the-clipboard.md). */
  selectAll: () => void
  /** Paste the clipboard's rows as clones of their nodes. */
  pasteAsClones: () => void
  /** Tabs and windows (W1): a new tab in the focused window, a new window, close the tab. */
  newTab: () => void
  newWindow: () => void
  closeTab: () => void
  /** Print the page in front, or export it (docs/plans/document-view.md, parts 3 and 4); the window knows which node it shows. */
  exportPage: (kind: 'print' | 'pdf' | 'markdown' | 'word') => void
  /** Writing mode in the window in front (docs/plans/writing-mode.md); the window decides whether its page takes it. */
  writingMode: () => void
}

export function buildAppMenu(actions: MenuActions): void {
  const template: MenuItemConstructorOptions[] = []

  if (isMac) {
    template.push({
      label: app.name,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        // The platform's own place and shortcut for settings. The renderer
        // also listens for Cmd+, itself, but on macOS a menu accelerator is
        // handled before the web contents sees the key (see the note above),
        // so the menu owns the shortcut here and tells the window.
        { label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: () => { actions.openSettings() } },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    })
  }

  template.push({
    label: 'File',
    submenu: [
      // The index is kept between launches and rebuilt only when the file
      // changed outside Aleph or a new build arrives
      // (docs/plans/p1-index-outlives-launch.md). This is the way to ask for
      // one when something looks wrong.
      // Tabs and windows (W1, docs/plans/tabs-and-windows.md). Close Tab
      // closes the window with its last tab.
      { label: 'New Tab', accelerator: 'CmdOrCtrl+T', click: () => { actions.newTab() } },
      { label: 'New Window', accelerator: 'Shift+CmdOrCtrl+N', click: () => { actions.newWindow() } },
      { label: 'Close Tab', accelerator: 'CmdOrCtrl+W', click: () => { actions.closeTab() } },
      { type: 'separator' },
      { label: 'Print…', accelerator: 'CmdOrCtrl+P', click: () => { actions.exportPage('print') } },
      { label: 'Export as PDF…', click: () => { actions.exportPage('pdf') } },
      { label: 'Export as Markdown…', click: () => { actions.exportPage('markdown') } },
      { label: 'Export as Word…', click: () => { actions.exportPage('word') } },
      { type: 'separator' },
      { label: 'Rebuild Index', click: () => { actions.rebuildIndex() } },
      ...(isMac ? [] : [{ type: 'separator' as const }, { role: 'quit' as const }]),
    ],
  })

  template.push({
    label: 'Edit',
    submenu: [
      // No undo/redo here on purpose — see the note at the top of this file.
      { role: 'cut' },
      { role: 'copy' },
      { role: 'paste' },
      // Aleph pastes plain text only, so Paste and Match Style did what
      // Paste does; its shortcut places copied rows as clones
      // (docs/plans/rows-on-the-clipboard.md).
      { label: 'Paste as Clones', accelerator: 'Shift+CmdOrCtrl+V', click: () => { actions.pasteAsClones() } },
      { role: 'delete' },
      // The renderer decides what Select All takes: a row's text first, then
      // every row. Its Cmd+A never reaches the window (the note above).
      { label: 'Select All', accelerator: 'CmdOrCtrl+A', click: () => { actions.selectAll() } },
    ],
  })

  template.push({
    label: 'View',
    submenu: [
      { role: 'reload' },
      { role: 'forceReload' },
      { role: 'toggleDevTools' },
      { type: 'separator' },
      { role: 'resetZoom' },
      { role: 'zoomIn' },
      { role: 'zoomOut' },
      { type: 'separator' },
      // No key here: the person gives it one in Settings › Shortcuts, which the
      // window reads. The tick and the grey follow the window in front (`writing-mode.ts`).
      { id: WRITING_MODE_ITEM, label: 'Writing Mode', type: 'checkbox', checked: false, click: () => { actions.writingMode() } },
      { role: 'togglefullscreen' },
    ],
  })

  template.push({
    label: 'Window',
    submenu: isMac
      ? [
          { role: 'minimize' },
          { role: 'zoom' },
          { type: 'separator' },
          { role: 'front' },
        ]
      : [{ role: 'minimize' }, { role: 'zoom' }, { role: 'close' }],
  })

  template.push({
    role: 'help',
    submenu: [
      {
        label: 'Aleph on GitHub',
        click: () => {
          void shell.openExternal('https://github.com/macedotavares/aleph')
        },
      },
    ],
  })

  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}
