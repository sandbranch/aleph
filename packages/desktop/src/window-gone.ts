// The plain page a window stops on when its page process ends three times in
// a minute (backlog #1822, `electron/main/page-ends.ts`): the design system's
// tokens and its button, in the theme the app's page keeps (`hooks/useTheme.ts`,
// whose own code reaches for the bridge this page may not use), and Try again,
// which loads Aleph's page again at the hash the window had.

import '@fontsource-variable/geist'
import { isThemePreference } from '@aleph/shared'
import './styles/tokens.css'
import './styles/primitives.css'
import './styles/window-gone.css'

/** The theme the app's page stored (`useTheme`'s key); "system" leaves the tokens to the system's. */
function applyStoredTheme(): void {
  try {
    const pref = localStorage.getItem('aleph.theme')
    if (isThemePreference(pref) && pref !== 'system') document.documentElement.setAttribute('data-theme', pref)
  } catch {
    // why: storage out of reach: the page follows the system, as the app does with nothing stored.
  }
}

applyStoredTheme()

document.getElementById('window-gone-retry')?.addEventListener('click', () => {
  window.location.replace(`./index.html${window.location.hash}`)
})
