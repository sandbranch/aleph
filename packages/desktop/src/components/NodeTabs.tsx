import type { ReactNode } from 'react'
import type { BlockWithPlacement } from '@aleph/shared'
import { contentToPlainText } from '../lib/render-links.js'
import { useShownText } from '../hooks/useShownText.js'
import { Icon } from './Icon.js'
import { Button } from './buttons/Button.js'
import { TabStrip } from './TabBar.js'
import { childDropPage, type DropPage } from '../lib/drop-page.js'

// A node laid out as tabs (docs/plans/page-layouts.md): its children as a
// strip, each by its text, ending in + Add tab, and the chosen child's row
// open under it as a heading, its rows under that. The strip is the window
// tabs' (`TabStrip`, rule §10), here neither closing nor dragging; its
// motion is theirs: a tab that comes fades in over `base`, one that goes
// fades out over `quick`, the others moving on the row spring; the chosen
// tab's fill tweens over `quick`. The panel changes at once (motion rule 2).

interface NodeTabsProps {
  /** The node whose children are the tabs. */
  nodeId: string
  /** Its children in the view's order. */
  tabs: readonly BlockWithPlacement[]
  chosenId: string | null
  onChoose: (tabId: string) => void
  /** Makes a tab; null where none can be made (a search node's results). */
  onAdd: (() => void) | null
  /** The open tab's row. */
  children: ReactNode
}

interface NodeTab {
  id: string
  title: string
  /** Where rows dragged onto the tab go. */
  drop: DropPage | null
}

/** A tab's name: its node's text, "Untitled" for none. */
function tabTitle(tab: NodeTab): string {
  return tab.title
}

/** A drop on a tab goes into its node, at its end (docs/plans/drag-to-a-tab.md). */
function useTabDropPage(tab: NodeTab): DropPage | null {
  return tab.drop
}

/** The node a tab shows: its own. */
function tabNode(tab: NodeTab): string {
  return tab.id
}

export function NodeTabs({ nodeId, tabs, chosenId, onChoose, onAdd, children }: NodeTabsProps) {
  const shown = useShownText()
  const strip: NodeTab[] = tabs.map((t) => ({
    id: t.block.id,
    title: shown(t.block.id, contentToPlainText(t.block.content), t.block.content).trim() || 'Untitled',
    drop: childDropPage(nodeId, t.block.id, t.block.kind),
  }))
  return (
    <div className="node-tabs" data-tabs-of={nodeId}>
      <TabStrip
        tabs={strip}
        activeId={chosenId}
        useTitle={tabTitle}
        useDropPage={useTabDropPage}
        nodeOf={tabNode}
        onSwitch={onChoose}
        onClose={null}
        onReorder={null}
        label="Tabs"
        showFrom={0}
        className="node-tabs-strip"
      >
        {onAdd === null ? undefined : (
          <Button variant="ghost" className="node-tabs-add" onClick={onAdd}>
            <Icon name="add" size={16} />
            Add tab
          </Button>
        )}
      </TabStrip>
      <div className="node-tabs-panel" role="tabpanel">
        {children}
      </div>
    </div>
  )
}
