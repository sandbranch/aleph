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

/** Whether this window is in the mode, and whether the menu's item does anything here: its tick, and its grey. */
export function tellWritingMode(on: boolean, takes: boolean): void {
  try {
    window.aleph.writingModeState(on, takes)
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
