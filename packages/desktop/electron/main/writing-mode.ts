// Writing mode's two reaches into the main process (docs/plans/writing-mode.md).
// The mode itself lives in the window. The View menu's tick has to follow the
// window in front, so each window says whether it is in the mode and the item
// shows the answer of the one in front. On the Mac the window's three buttons
// are hidden while the mode is on, and the window shows them when the pointer
// reaches the top edge.

import { app, BrowserWindow, Menu } from 'electron'
import { onFromApp } from './ipc/guard.js'
import { WRITING_MODE_ITEM } from './menu.js'
import { IS_MAC } from './platform.js'

/** The windows (by their page's id) that are in the mode now. */
const inMode = new Set<number>()

function tick(): void {
  const item = Menu.getApplicationMenu()?.getMenuItemById(WRITING_MODE_ITEM)
  if (item === null || item === undefined) return
  const front = BrowserWindow.getFocusedWindow()
  item.checked = front !== null && inMode.has(front.webContents.id)
}

/** A window's report sets the tick when that window is in front, or when none is (a hidden window, as the e2e runs have). */
function report(id: number, on: boolean): void {
  if (on) inMode.add(id)
  else inMode.delete(id)
  const front = BrowserWindow.getFocusedWindow()
  if (front === null || front.webContents.id === id) {
    const item = Menu.getApplicationMenu()?.getMenuItemById(WRITING_MODE_ITEM)
    if (item !== null && item !== undefined) item.checked = on
  } else tick()
}

export function startWritingMode(): void {
  onFromApp('aleph:writing-mode-state', (event, on: unknown) => {
    report(event.sender.id, on === true)
  })
  // The three buttons, for the Mac: nothing else draws them.
  onFromApp('aleph:window-buttons', (event, visible: unknown) => {
    if (!IS_MAC) return
    const win = BrowserWindow.fromWebContents(event.sender)
    if (win !== null && !win.isDestroyed()) win.setWindowButtonVisibility(visible !== false)
  })
  app.on('browser-window-focus', tick)
  app.on('browser-window-created', (_e, win) => {
    const id = win.webContents.id
    win.on('closed', () => {
      inMode.delete(id)
    })
  })
}
