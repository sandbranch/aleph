// First: the app's clock, before any module reads the time (lib/clock-start.ts).
import './lib/clock-start.js'
// Then the audit's commit hook, which must be in place before react-dom loads (lib/audit.ts).
import './lib/audit.js'
import React from 'react'
import ReactDOM from 'react-dom/client'
import { MotionConfig } from 'motion/react'
import App from './App.js'
import CaptureApp from './CaptureApp.js'
import { DataVersionProvider } from './contexts/DataVersion.js'
import { tween } from './lib/motion.js'
import { applyStoredThemeEarly, followThemeAcrossWindows } from './hooks/useTheme.js'
import { applyStoredAppearanceEarly, followAppearanceAcrossWindows } from './hooks/useAppearance.js'
import { applyStoredTextSettingsEarly, followTextSettingsAcrossWindows } from './hooks/useTextSettings.js'
import { followWorkspaceSettings, loadWorkspaceSettings } from './lib/workspace-settings.js'
import { listenForGraphChanges } from './services/graph-changes.js'
import { IN_CAPTURE_WINDOW, installCaptureDraft } from './services/capture-draft.js'
import { installCssGlyphs } from './lib/css-glyphs.js'
import { guardDrops } from './lib/drop-guard.js'
import { WINDOW_CONTROLS } from './lib/platform.js'
// The faces, bundled (design-system D46; Geist since 2026-11-14): Geist for
// the window, Geist Mono for code, each variable and with its italic, in
// subsets the browser loads only for the characters a page uses.
import '@fontsource-variable/geist'
import '@fontsource-variable/geist/wght-italic.css'
import '@fontsource-variable/geist-mono'
import '@fontsource-variable/geist-mono/wght-italic.css'
// The titles' face (D141), with its italic, each with its optical-size axis,
// which the titles pin.
import '@fontsource-variable/source-serif-4/opsz.css'
import '@fontsource-variable/source-serif-4/opsz-italic.css'
import './styles/tokens.css'
import './styles/global.css'
import { present } from '@aleph/shared'

// The system's window controls, before the first paint: the chrome makes
// room for the Mac's traffic lights, and only for them (lib/platform.ts).
document.documentElement.dataset['windowControls'] = WINDOW_CONTROLS

// Before the first paint, or the window flashes light for a frame and then
// flips — which on a dark desktop is a white flash in the face every launch.
applyStoredThemeEarly()
// The theme set in any window reaches this one (W1).
followThemeAcrossWindows()
// The workspace's settings, read from the main process before the first
// paint (docs/plans/v2-self-contained-workspace.md): its colours and its
// text apply now, and spellcheck reads them as the editors mount.
loadWorkspaceSettings()
applyStoredAppearanceEarly()
applyStoredTextSettingsEarly()
// A change made in any window, or brought by a sync, reaches this one at
// once, the colours and the text with it.
followWorkspaceSettings()
followAppearanceAcrossWindows()
followTextSettingsAcrossWindows()

// A search node on screen runs again after any write (docs/plans/live-search-results.md).
listenForGraphChanges()

// A drag let go where nothing takes it does nothing, in both windows (lib/drop-guard.ts).
guardDrops(window)

// The icons CSS draws, as a web link's globe (lib/css-glyphs.ts).
installCssGlyphs()

// Quick capture's window loads the same page at `#capture` (W2,
// docs/plans/tabs-and-windows.md): one row, on a clear window.
// Its draft is answered in the window, before the main process
// (docs/plans/capture-draft.md).
const capture = IN_CAPTURE_WINDOW
if (capture) {
  document.documentElement.classList.add('capture-mode')
  installCaptureDraft()
}

// The faces load before the first render: their @font-face swaps, so a row
// drawn before them would draw in the system's face and move a frame later
// (rows feel instant). Local files, a few milliseconds; never held past a
// frame or two if one fails.
const facesLoaded = Promise.race([
  Promise.all(['400 15px "Geist Variable"', '600 15px "Geist Variable"', '400 15px "Geist Mono Variable"'].map((face) => document.fonts.load(face))),
  new Promise((resolve) => setTimeout(resolve, 200)),
]).catch(() => { /* why: a face that doesn't load draws in the system's face; the first render is not held. */ })

void facesLoaded.then(() => {
  ReactDOM.createRoot(present(document.getElementById('root'))).render(
    <React.StrictMode>
      <MotionConfig reducedMotion="user" transition={tween()}>
        <DataVersionProvider>
          {capture ? <CaptureApp /> : <App />}
        </DataVersionProvider>
      </MotionConfig>
    </React.StrictMode>,
  )
})
