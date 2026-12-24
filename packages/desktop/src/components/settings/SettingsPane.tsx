import { ConnectionsSection } from './ConnectionsSection.js'
import { PlacesSection } from './PlacesSection.js'
import { useCallback, useEffect, useRef, type ReactElement } from 'react'
import type { SettingsSectionId } from '../../lib/settings-catalog.js'
import { createPortal } from 'react-dom'
import { useAppearance } from '../../hooks/useAppearance.js'
import { useOverlayLeave } from '../../hooks/useOverlayLeave.js'
import { useEscapeLayer } from '../../hooks/useEscapeLayer.js'
import { Icon } from '../Icon.js'
import { Button } from '../buttons/Button.js'
import { AppearanceSection } from './AppearanceSection.js'
import { StorageSection } from './StorageSection.js'
import { AboutSection } from './AboutSection.js'
import { CalendarSettingsSection } from './CalendarSettingsSection.js'
import { ShortcutsSection } from './ShortcutsSection.js'
import { PreviewsSection } from './PreviewsSection.js'
import { PdfsSection } from './PdfsSection.js'
import { SidebarSettingsSection } from './SidebarSettingsSection.js'
import { FeaturesSection } from './FeaturesSection.js'
import { WorkspaceSettingsSection } from './WorkspaceSettingsSection.js'
import { useSectionSwitch, type SectionReads } from '../../hooks/useSectionSwitch.js'
import { useIdentity } from '../../hooks/useIdentity.js'
import { IdentitySection } from './IdentitySection.js'

/**
 * The Settings pane (docs/plans/appearance-settings.md): a floating window
 * with a section rail (`SECTIONS`), each section a page built from
 * SettingsLayout's primitives (design-system D92). It casts no
 * scrim on purpose — the app behind it IS the preview — and it behaves as a
 * window: a click outside does nothing, its title bar drags it, its corner
 * resizes it, and only Esc or the close button dismiss it.
 *
 * Laid out as macOS's System Settings (design-system D98): the rail is the
 * window's glass, with the window's controls at its top; the page is solid,
 * its name in the title bar's line over it.
 *
 * Edits preview live and commit on Save. Closing without saving discards
 * them (the user's rule, 2026-10-01: closing must not commit), which the
 * unmount cleanup guarantees whichever way the pane goes — Esc, the close
 * button, or Cmd+, toggling it away. The theme is the exception: a discrete
 * setting, applied and kept the moment it is chosen, as it was in the menu.
 */

type SectionId = SettingsSectionId

/* The rail, in order. A new section is an entry here and a component built
   from SettingsLayout's primitives (design-system D92); its icon is Fluent's,
   at the size the manifest draws it. */
// The rail's rows are the app sidebar's (your Inbox, 2026-10-17): its
// accent icons at its size, filled for the section in view, its selected
// fill and weight, no hover wash. Fluent draws no 16px dark_theme: the next
// size up.
interface Section {
  id: SectionId
  label: string
  icon: (active: boolean) => ReactElement
}
// A non-empty list: the window opens on its first entry.
const SECTIONS: readonly [Section, ...Section[]] = [
  { id: 'workspace', label: 'Workspace', icon: (on) => <Icon name="notebook" size={16} filled={on} /> },
  { id: 'appearance', label: 'Appearance', icon: (on) => <Icon name="dark_theme" size={20} filled={on} /> },
  { id: 'sidebar', label: 'Sidebar', icon: (on) => <Icon name="panel_left" size={16} filled={on} /> },
  { id: 'features', label: 'Features', icon: (on) => <Icon name="apps" size={16} filled={on} /> },
  { id: 'storage', label: 'Storage', icon: (on) => <Icon name="folder_open" size={16} filled={on} /> },
  { id: 'calendar', label: 'Calendar', icon: (on) => <Icon name="calendar_ltr" size={16} filled={on} /> },
  { id: 'pdfs', label: 'PDFs', icon: (on) => <Icon name="document_pdf" size={16} filled={on} /> },
  { id: 'shortcuts', label: 'Shortcuts', icon: (on) => <Icon name="keyboard" size={16} filled={on} /> },
  { id: 'previews', label: 'Previews', icon: (on) => <Icon name="globe" size={16} filled={on} /> },
  { id: 'places', label: 'Places', icon: (on) => <Icon name="location" size={16} filled={on} /> },
  { id: 'connections', label: 'Connections', icon: (on) => <Icon name="link" size={16} filled={on} /> },
  // Shown only where identity is on (docs/plans/n1-identity.md, D19): `SettingsPane` leaves it out while the view is `{ available: false }`.
  { id: 'identity', label: 'Identity', icon: (on) => <Icon name="key" size={16} filled={on} /> },
  { id: 'about', label: 'About', icon: (on) => <Icon name="info" size={16} filled={on} /> },
]

/** Where Cmd+K opens Settings: a row of `lib/settings-catalog.ts`, again each time it asks. */
export interface SettingsAt {
  section: SettingsSectionId
  row: string
  /** A new ask, even for the row already in view. */
  seq: number
}

/** The control of a row it opens at: what is typed into, a slider, the step it holds, or its button. */
const CONTROLS = [
  'input:not([tabindex="-1"]):not([type="hidden"])',
  '[role="slider"]',
  '[aria-checked="true"], [aria-pressed="true"]',
  'button:not([tabindex="-1"])',
]

/** The page of the section in view: a section's component, with what it read at the switch. */
function SectionPage({ section, read, draft, onClose }: { section: SectionId; read: SectionReads; draft: ReturnType<typeof useAppearance>; onClose: () => void }) {
  switch (section) {
    case 'workspace':
      return <WorkspaceSettingsSection onClose={onClose} />
    case 'appearance':
      return <AppearanceSection draft={draft} />
    case 'sidebar':
      return <SidebarSettingsSection />
    case 'features':
      return <FeaturesSection />
    case 'storage':
      return <StorageSection />
    case 'calendar':
      return <CalendarSettingsSection />
    case 'pdfs':
      return <PdfsSection />
    case 'shortcuts':
      return <ShortcutsSection />
    case 'places':
      return <PlacesSection initial={read.places} />
    case 'connections':
      return <ConnectionsSection initial={read.connections} />
    case 'identity':
      return <IdentitySection />
    case 'about':
      return <AboutSection />
    case 'previews':
      return <PreviewsSection />
  }
}

export function SettingsPane({ onClose, at = null }: { onClose: () => void; at?: SettingsAt | null }) {
  const { picked, section, read, switchTo } = useSectionSwitch(at?.section ?? SECTIONS[0].id)
  // Identity's page reads the window's identity store, which holds the view from the window's start, so it
  // needs no read at the switch (`useSectionSwitch`'s READS) and draws whole at once.
  const identityOn = useIdentity().available
  const sections = identityOn ? SECTIONS : SECTIONS.filter((s) => s.id !== 'identity')
  const paneRef = useRef<HTMLDivElement>(null)
  useOverlayLeave(paneRef)

  // Opened at a row, by Cmd+K's action for a value typed or slid (your
  // answer of 2026-11-13): its section, the row scrolled into view and its
  // control given focus, at once; the pane's own entrance is the motion, or
  // a section's switch is, as a press on the rail switches it. A section
  // that reads its rows (Storage's activity) shows the row a frame or two on.
  useEffect(() => {
    if (at !== null) switchTo(at.section)
  }, [at, switchTo])
  useEffect(() => {
    if (section !== at?.section) return
    let frame = 0
    let tries = 0
    const reach = () => {
      // The setting's row, or the row standing in for it while it's hidden (Recent's switch for its count).
      const row =
        paneRef.current?.querySelector<HTMLElement>(`[data-setting="${CSS.escape(at.row)}"]`) ??
        paneRef.current?.querySelector<HTMLElement>(`[data-setting-also="${CSS.escape(at.row)}"]`)
      if (row === null || row === undefined) {
        if (++tries < 30) frame = requestAnimationFrame(reach)
        return
      }
      row.scrollIntoView({ block: 'nearest' })
      const control = row.querySelector('.settings-item-control') ?? row
      for (const selector of CONTROLS) {
        const el = control.querySelector<HTMLElement>(selector)
        if (el !== null) {
          el.focus({ preventScroll: true })
          return
        }
      }
    }
    reach()
    return () => { cancelAnimationFrame(frame) }
  }, [at, section])
  // Appearance's colours live here, what they were when the pane opened
  // with them, so Revert outlasts a visit to another section.
  const draft = useAppearance()

  // Escape closes the topmost overlay alone: a dialog or popover opened over
  // the pane takes it first (lib/overlay-stack.ts).
  useEscapeLayer(onClose)

  /* The title bar drags the window: the controls' line over the rail and
     the page's name over the page. Position starts from the CSS-centred
     spot and becomes explicit on the first move; the title bar always stays
     reachable, so the window cannot be lost off screen. */
  const onTitlebarPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    if ((e.target as HTMLElement).closest('button')) return
    const pane = paneRef.current
    if (!pane) return
    const start = pane.getBoundingClientRect()
    const fromX = e.clientX
    const fromY = e.clientY
    // `--chrome-band` is a calc(), so its height is measured on a probe.
    const probe = document.body.appendChild(document.createElement('div'))
    probe.style.cssText = 'position:fixed;visibility:hidden;height:var(--chrome-band)'
    const band = probe.offsetHeight
    probe.remove()
    const bar = e.currentTarget
    bar.setPointerCapture(e.pointerId)
    const onMove = (ev: PointerEvent) => {
      const left = Math.min(
        Math.max(start.x + ev.clientX - fromX, 8),
        window.innerWidth - start.width - 8,
      )
      // Never into the band at the window's top: the main window's own
      // controls stand there (the Mac's lights, the overlay's buttons).
      const top = Math.min(
        Math.max(start.y + ev.clientY - fromY, band),
        window.innerHeight - 40,
      )
      pane.style.left = `${left}px`
      pane.style.top = `${top}px`
      pane.style.right = 'auto'
      pane.style.marginInline = '0'
    }
    const onUp = () => {
      bar.removeEventListener('pointermove', onMove)
      bar.removeEventListener('pointerup', onUp)
    }
    bar.addEventListener('pointermove', onMove)
    bar.addEventListener('pointerup', onUp)
  }, [])

  const title = sections.find((s) => s.id === picked)?.label ?? ''

  return createPortal(
    <div
      ref={paneRef}
      className="overlay-surface settings-pane"
      role="dialog"
      aria-label="Settings"
    >
      <nav className="settings-pane-nav" aria-label="Settings sections">
        {/* The rail's title bar holds nothing but the drag; the close × stands at the page's top right. */}
        <div className="settings-pane-titlebar" onPointerDown={onTitlebarPointerDown} />
        {/* The rows scroll under the title bar, which stays (2026-11-18). */}
        <div className="settings-pane-nav-list">
          {sections.map(({ id, label, icon }) => (
            <button
              key={id}
              type="button"
              className={picked === id ? 'sidebar-item sidebar-item--active' : 'sidebar-item'}
              aria-current={picked === id ? 'page' : undefined}
              onClick={() => { switchTo(id) }}
            >
              <span className="sidebar-item-icon">{icon(picked === id)}</span>
              <span className="sidebar-item-label">{label}</span>
            </button>
          ))}
        </div>
      </nav>
      <div className="settings-pane-main">
        <div className="settings-pane-titlebar settings-pane-toolbar" onPointerDown={onTitlebarPointerDown}>
          <h2 className="settings-pane-title">{title}</h2>
          <Button variant="ghost" size="chrome" iconOnly aria-label="Close settings" title="Close settings" onClick={onClose}>
            <Icon name="dismiss" size={16} />
          </Button>
        </div>
        <div className="settings-pane-content">
          <SectionPage section={section} read={read} draft={draft} onClose={onClose} />
        </div>
      </div>
    </div>,
    document.body,
  )
}
