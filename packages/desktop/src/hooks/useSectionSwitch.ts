import { useCallback, useRef, useState } from 'react'
import type { ConnectionsState } from '@aleph/shared'
import { getPlaces, type PlacesSettings } from '../lib/ipc.js'
import { getConnections } from '../lib/connections-ipc.js'
import type { SettingsSectionId } from '../lib/settings-catalog.js'

/* What a section reads before it can draw its page. A switch to a section
   listed here waits for its read, so the page in view stays until the new one
   can arrive whole (design-system D45: no frame of nothing between them), and
   the read is made at the switch, so the page shows what its settings are now.
   A section with no entry draws at once. */
const READS = {
  places: getPlaces,
  connections: getConnections,
} as const
type ReadId = keyof typeof READS

/** What the section in view read as it was switched to: its page's `initial`. */
export interface SectionReads {
  places?: PlacesSettings | null
  connections?: ConnectionsState | null
}

/** How long a switch waits for its section's read before showing the page anyway (design-system D45's gate). */
const SWITCH_WAIT_MS = 300

/**
 * The Settings pane's sections in view. `picked` is the one last pressed: the
 * rail's highlight and the title show it from the first frame after the press,
 * as ambient state does (D45). `shown` is the page in the content area: it
 * changes at once for a section that reads nothing first, and otherwise when
 * its read lands or after `SWITCH_WAIT_MS`, whichever is first, the old page
 * standing until then. A page shown after the wait reads for itself. A later
 * press overrides one still waiting.
 */
export function useSectionSwitch(first: SettingsSectionId) {
  const [picked, setPicked] = useState<SettingsSectionId>(first)
  const [shown, setShown] = useState<SettingsSectionId>(first)
  const [read, setRead] = useState<SectionReads>({})
  const turnRef = useRef(0)
  const switchTo = useCallback((id: SettingsSectionId) => {
    const turn = ++turnRef.current
    setPicked(id)
    if (!(id in READS)) {
      setShown(id)
      setRead({})
      return
    }
    const show = (data: SectionReads[ReadId]) => {
      if (turn !== turnRef.current) return
      turnRef.current++
      clearTimeout(giveUp)
      setShown(id)
      setRead(data === undefined ? {} : { [id]: data })
    }
    const giveUp = setTimeout(() => {
      show(undefined)
    }, SWITCH_WAIT_MS)
    void READS[id as ReadId]()
      .catch(() => {
        // why: a failed read leaves the section to make its own, as it does when it is the one the pane opens on.
        return undefined
      })
      .then(show)
  }, [])
  return { picked, section: shown, read, switchTo }
}
