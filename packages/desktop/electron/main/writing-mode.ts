// Writing mode's two reaches into the main process (docs/plans/writing-mode.md).
// The mode itself lives in the window. The View menu's item has to follow the
// window in front, so each window says whether it is in the mode and whether
// its page takes it, and the item shows the answer of the one in front: ticked
// in the mode, grey on a page the mode doesn't take. On the Mac the window's three buttons
// are hidden while the mode is on, and the window shows them when the pointer
// reaches the top edge.

import { app, BrowserWindow, Menu } from 'electron'
import { onFromApp } from './ipc/guard.js'
import { WRITING_MODE_ITEM } from './menu.js'
import { IS_MAC } from './platform.js'

interface Said {
  on: boolean
  takes: boolean
}

/** What each window (by its page's id) last said. */
const windows = new Map<number, Said>()

/** The item as `said`. */
function show({ on, takes }: Said): void {
  const item = Menu.getApplicationMenu()?.getMenuItemById(WRITING_MODE_ITEM)
  if (item === null || item === undefined) return
  item.checked = on
  item.enabled = takes
}

/** The item as the window in front has it. One that says nothing of the mode (quick capture) leaves the item as it was. */
function follow(): void {
  const front = BrowserWindow.getFocusedWindow()
  const said = front === null ? undefined : windows.get(front.webContents.id)
  if (said !== undefined) show(said)
}

/** A window's report shows when that window is in front, or when none is (a hidden window, as the e2e runs have). */
function report(id: number, said: Said): void {
  windows.set(id, said)
  if (BrowserWindow.getFocusedWindow() === null) show(said)
  else follow()
}

export function startWritingMode(): void {
  onFromApp('aleph:writing-mode-state', (event, on: unknown, takes: unknown) => {
    report(event.sender.id, { on: on === true, takes: takes === true })
  })
  // The three buttons, for the Mac: nothing else draws them.
  onFromApp('aleph:window-buttons', (event, visible: unknown) => {
    if (!IS_MAC) return
    const win = BrowserWindow.fromWebContents(event.sender)
    if (win !== null && !win.isDestroyed()) win.setWindowButtonVisibility(visible !== false)
  })
  app.on('browser-window-focus', follow)
  app.on('browser-window-created', (_e, win) => {
    const id = win.webContents.id
    win.on('closed', () => {
      windows.delete(id)
    })
  })
}
