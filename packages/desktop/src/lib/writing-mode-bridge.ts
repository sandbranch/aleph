// Writing mode's reach into the main process (electron/main/writing-mode.ts):
// the View menu's item, its tick, and the window's three buttons.

/** The View menu's Writing Mode. Returns the unsubscribe. */
export function onWritingModeMenu(callback: () => void): () => void {
  try {
    return window.aleph.onWritingMode(callback)
  } catch {
    return () => {} // why: no bridge under test.
  }
}

/** Whether this window is in the mode, for the menu's tick. */
export function tellWritingMode(on: boolean): void {
  try {
    window.aleph.writingModeState(on)
  } catch {
    // why: no bridge under test.
  }
}

/** The window's three buttons, shown or hidden (the Mac's). */
export function showWindowButtons(visible: boolean): void {
  try {
    window.aleph.windowButtons(visible)
  } catch {
    // why: no bridge under test.
  }
}
