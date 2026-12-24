import { useCallback, useEffect, useState } from 'react'
import { isThemePreference, type ThemePreference } from '@aleph/shared'
import { beginTheme, onThemeChanged, setNativeTheme } from '../lib/ipc.js'

export { type ThemePreference } from '@aleph/shared'

const STORAGE_KEY = 'aleph.theme'
const THEME_ATTRIBUTE = 'data-theme'

function readStored(): ThemePreference {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (isThemePreference(raw)) return raw
  } catch {
    // why: a private window and cleared site data both throw here. The preference
    // is a convenience, so falling back to the system setting is correct.
  }
  return 'system'
}

/** The switch on its way, if one is: a second ask for its theme is the same switch. */
let switching: { pref: ThemePreference } | null = null

/**
 * Write the preference to the document root, and hand it to the main process.
 *
 * "System" removes the attribute rather than resolving it to a value, which is
 * what lets the `prefers-color-scheme` block in tokens.css take over. Were it
 * resolved here instead, the app would stop following the OS the moment it
 * changed underneath a running window.
 *
 * The same value goes to `nativeTheme`, because CSS reaches only what the
 * renderer paints: the sidebar's material, scrollbars and the popup of a
 * native `<select>` are drawn by the platform and would otherwise stay on
 * the desktop's own setting.
 */
function apply(pref: ThemePreference, animate = false): void {
  const root = document.documentElement
  const next = pref === 'system' ? null : pref
  if (switching?.pref === pref) return
  const startViewTransition = (
    document as Omit<Document, 'startViewTransition'> & { startViewTransition?: (cb: () => Promise<void> | void) => { ready: Promise<void>; finished: Promise<void> } }
  ).startViewTransition
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
  // Launch, and a window following the theme with nothing to change, set it
  // at once; so does reduced motion, telling the other windows first.
  if (!animate || (switching === null && next === root.getAttribute(THEME_ATTRIBUTE)) || reduced || !startViewTransition) {
    if (animate) void beginTheme(pref)
    // A switch with no fade changes every colour in one frame (D116, the
    // recording of 2026-12-24: under reduced motion 20 elements eased to
    // their colours over 120 ms, the staggered switch D116 removed). So
    // transitions are off for the change, as `.theme-switching` does for the
    // cross-fade: the class is on as the attribute changes, held through one
    // style flush so no element starts a transition, and gone before the
    // next frame.
    root.classList.add('theme-at-once')
    if (next === null) root.removeAttribute(THEME_ATTRIBUTE)
    else root.setAttribute(THEME_ATTRIBUTE, next)
    getComputedStyle(root).getPropertyValue('color')
    root.classList.remove('theme-at-once')
    void setNativeTheme(pref)
    return
  }
  // A chosen switch is one cross-fade of the whole window (your Inbox of
  // 2026-11-13: at once, over 300 ms and more, every part together): the
  // root pictured before and after, the pictures dissolving over 400 ms on
  // an even curve (the View Transitions API). Nothing runs a transition of
  // its own meanwhile (`.theme-switching`), so a chip or a button can't lag
  // behind the picture. What the system draws, the sidebar's material and
  // the traffic lights, changes the moment the native theme does, and no
  // picture can fade it: the sidebar's veil is drawn live beneath the
  // pictures, easing to its new colour, and a cover over the material rises
  // to full and falls again (`.theme-cover`); the native theme changes at
  // the fade's midpoint, under the cover, the lights with it, while every
  // part of the window is changing. Auto paints the system's scheme by name
  // until the end, since the page's media query follows the native theme.
  const run = { pref }
  switching = run
  void (async () => {
    const { scheme, material } = await beginTheme(pref)
    if (switching !== run) return
    root.classList.add('theme-switching')
    const transition = startViewTransition.call(document, () => {
      root.setAttribute(THEME_ATTRIBUTE, scheme)
    })
    await transition.ready.catch(() => { /* why: a skipped transition rejects here, and the theme is set already. */ })
    if (material && switching === run) {
      root.classList.add('theme-cover')
      const fade = parseFloat(getComputedStyle(root).getPropertyValue('--motion-theme')) || 400
      await new Promise((resolve) => window.setTimeout(resolve, fade / 2))
    }
    if (switching === run) await setNativeTheme(pref)
    await transition.finished.catch(() => { /* why: a skipped transition rejects here, and the theme is set already. */ })
    if (switching !== run) return
    switching = null
    if (next === null) root.removeAttribute(THEME_ATTRIBUTE)
    root.classList.remove('theme-switching', 'theme-cover')
  })()
}

function store(pref: ThemePreference): void {
  try {
    localStorage.setItem(STORAGE_KEY, pref)
  } catch {
    // why: not being able to remember the choice is survivable; not applying it
    // is not, so the caller applied it already.
  }
}

// The hooks mounted in this window (a Settings pane's, the palette's), told
// of a theme set in this window or another so each follows.
const mounted = new Set<(pref: ThemePreference) => void>()

/**
 * Hear the theme set in any window (W1, your answer of 2026-10-09: every
 * window takes the new theme at once, sidebar and page). Installed once
 * per window at launch, so a window with no Settings open takes it too;
 * it applies the theme as this window's own switch would, cross-fade and
 * all, and the same value sent back as it applies ends the round in the
 * main process. Returns the unsubscribe.
 */
export function followThemeAcrossWindows(): () => void {
  return onThemeChanged((next) => {
    if (!isThemePreference(next)) return
    store(next)
    apply(next, true)
    for (const tell of mounted) tell(next)
  })
}

export function useTheme(): {
  preference: ThemePreference
  setPreference: (next: ThemePreference) => void
} {
  const [preference, setPref] = useState<ThemePreference>(readStored)

  useEffect(() => {
    // At mount the early apply already set the attribute, so this no-ops
    // synchronously; a change of preference afterwards is a user's switch
    // and cross-fades.
    apply(preference, true)
  }, [preference])

  useEffect(() => {
    mounted.add(setPref)
    return () => {
      mounted.delete(setPref)
    }
  }, [])

  // Every holder in this window takes it, the palette's offer among them, as
  // the other windows do (Cmd+K offered the theme you were on, your Inbox of
  // 2026-11-18).
  const setPreference = useCallback((next: ThemePreference) => {
    store(next)
    for (const tell of mounted) tell(next)
    setPref(next)
  }, [])

  return { preference, setPreference }
}

/**
 * Apply the stored preference before React mounts.
 *
 * Without this the window paints light for a frame and then flips, which on a
 * dark desktop is a white flash in the face at every launch.
 */
export function applyStoredThemeEarly(): void {
  apply(readStored())
}

/** Which palette the window is drawing right now, following the OS when asked to. */
export function useEffectiveTheme(preference: ThemePreference): 'light' | 'dark' {
  const [systemDark, setSystemDark] = useState(
    () => window.matchMedia('(prefers-color-scheme: dark)').matches,
  )
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = () => { setSystemDark(media.matches) }
    media.addEventListener('change', onChange)
    return () => { media.removeEventListener('change', onChange) }
  }, [])
  return preference === 'system' ? (systemDark ? 'dark' : 'light') : preference
}
